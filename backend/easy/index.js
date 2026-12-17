// ==========================================
// 쉬운 설정 API: /api/admin/easy/*  (admin)
//   IT 담당자가 없는 사무실용 화면이 쓰는 얇은 층.
//   새 저장소를 만들지 않는다 — AI Models(llm.registry)·Integrations·Authentication 의 같은 설정을
//   "사양을 보고 알아서 정한 값" 으로 채워 줄 뿐이다. 그래서 회사가 커져 IT 담당자가 생기면
//   세부 설정에서 같은 값을 그대로 이어서 세부 조정할 수 있다.
//
//   GET  /            한눈 요약 (사양, AI, 업무 도구, 직원, 안심, 다음에 할 일)
//   GET  /mode        easy | expert
//   PUT  /mode
//   GET  /ai          AI 고르기 화면: 지금 쓰는 AI + 이 컴퓨터 추천 모델 + 가져올 수 있는 AI
//   POST /ai/local    이 컴퓨터에서 돌리기 (모델 내려받기 → 등록 → 기본 지정)
//   GET  /ai/jobs/:id 내려받기 진행
//   POST /ai/external 가져온 AI 연결 (키 확인 → 모델 고르기 → 등록 → 기본 지정)
//   GET  /lan         사무실 다른 기기에서도 쓰기: 켜져 있는지, 알려 줄 주소와 QR
//   PUT  /lan         켜기 / 끄기
//   GET  /outside             사무실 밖에서도 쓰기: 상태, 주소, QR
//   GET  /outside/check?name= 그 이름을 쓸 수 있나
//   PUT  /outside             켜기({ enabled: true, name }) / 끄기({ enabled: false, release })
//   POST /outside/recover     PC 를 바꿨을 때 쓰던 주소 되찾기
// ==========================================
const os = require("os");
const fs = require("fs");
const crypto = require("crypto");
const express = require("express");
const { requireRole, requireAuth } = require("../auth/middleware");
const documents = require("../db/documents");
const audit = require("../security/audit");
const policy = require("../security/policy");
const registry = require("../llm/registry");
const gateway = require("../llm/gateway");
const aiRouter = require("../llm/router");
const planner = require("../llm/planner");
const { getProvider } = require("../llm/providers");
const authStore = require("../auth/store");
const integrationStore = require("../integrations/store");
const { listConnectors } = require("../integrations/connectors");
const profile = require("./profile");
const googleSignIn = require("./google");
const engineControl = require("./engine");
const lanAccess = require("../system/lanAccess");
const outsideAccess = require("../system/outsideAccess");
const mfaPolicy = require("../auth/mfa");
const { requireOwner } = require("../auth/middleware");
const localUse = require("../llm/localUse");
const qr = require("../auth/qr");

const MODE_DOC = "app.experience";
const BUILTIN_OLLAMA_ID = "builtin-ollama";

function record(req, event, detail, outcome = "ok") {
  return audit.record({ event, req, outcome, detail: detail || {} }).catch(() => {});
}

// ------------------------------------------
// 모드
// ------------------------------------------
function getMode() {
  const saved = documents.get(MODE_DOC, null);
  // 한 번도 고른 적이 없으면 쉬운 설정으로 연다
  return (saved && profile.normalizeMode(saved.mode)) || "easy";
}

// ------------------------------------------
// 사양
// ------------------------------------------
async function readHardware() {
  let diskFreeBytes = null;
  try {
    const stat = await fs.promises.statfs(process.cwd());
    diskFreeBytes = Number(stat.bavail) * Number(stat.bsize);
  } catch {
    diskFreeBytes = null; // 예전 Node 또는 권한 없음 — 화면에서 생략
  }
  return profile.describeHardware({
    totalMemBytes: os.totalmem(),
    cpus: os.cpus(),
    platform: process.platform,
    arch: process.arch,
    diskFreeBytes,
    // 그래픽카드는 OS 마다 알아내는 방법이 달라서, 설치 프로그램이 알아낸 값을 받는다
    gpuVramGb: Number(process.env.HAEGOM_GPU_VRAM_GB) || 0,
  });
}

// ------------------------------------------
// 요약 조각
// ------------------------------------------
// 이 컴퓨터의 AI 엔진(Ollama)에 지금 받아져 있는 모델 이름들. 엔진이 꺼져 있으면 null
async function installedLocalModels(connection) {
  const provider = getProvider(connection.type);
  const runtime = registry.toRuntimeConnection(connection);
  try {
    await provider.ping(runtime);
    return (await provider.listModels(runtime)).map((m) => m.name);
  } catch {
    return null;
  }
}

function hasModel(installed, name) {
  return Array.isArray(installed) && (installed.includes(name) || installed.includes(`${name}:latest`));
}

// 지금 답변에 쓰는 AI.
//   "기본 모델이 지정되어 있다" 만으로는 준비된 게 아니다 — 새로 설치하면 내장 Ollama 의 llama3.1 이
//   지정된 채로 시작하지만, 엔진이 꺼져 있거나 모델을 받은 적이 없으면 첫 질문에서 실패한다.
//   그래서 이 컴퓨터의 AI 는 실제로 받아져 있는지까지 본다. 바깥 AI 는 연결할 때 키를 확인했으므로 다시 부르지 않는다.
async function aiSummary() {
  const empty = { ready: false, state: "none", where: null, name: null, model: null, connectionName: null, provider: null, local: null, externals: [], routing: "auto" };
  if (!registry.registryExists()) return empty;
  const data = registry.readRegistry();
  const routing = aiRouter.routingMode(data);

  // 직접 정하기(세부 설정): 예전처럼 지정된 답변 모델 하나를 본다
  if (routing === "fixed") {
    const model = data.models.find((m) => m.id === (data.routes.chat && data.routes.chat.modelId));
    const connection = model && data.connections.find((c) => c.id === model.connectionId);
    if (!model || !connection) return { ...empty, routing };
    const external = registry.isExternal(connection);
    const base = { ...empty, routing, where: external ? "external" : "local", name: model.displayName || model.model, model: model.model, modelId: model.id, connectionName: connection.name, provider: connection.type };
    if (external || !getProvider(connection.type).features.pull) return { ...base, ready: true, state: "ready" };
    const installed = await installedLocalModels(connection);
    if (installed === null) return { ...base, state: "engine_offline" };
    if (!hasModel(installed, model.model)) return { ...base, state: "model_missing" };
    return { ...base, ready: true, state: "ready" };
  }

  // 해곰이 고르기: 이 PC 의 AI 와 연결한 바깥 AI 를 따로 보여 준다. 하나라도 쓸 수 있으면 준비된 것
  const chat = data.models
    .filter((m) => m.capabilities.includes("chat"))
    .map((model) => ({ model, connection: data.connections.find((c) => c.id === model.connectionId) }))
    .filter((c) => c.connection);
  // 바깥 AI 는 연결(회사) 하나에 한 줄 — 같은 연결의 모델이 여럿이어도 사용자에게는 "Claude" 하나다
  const seenConnections = new Set();
  const externals = chat
    .filter((c) => registry.isExternal(c.connection))
    .map((c) => ({ name: String(c.connection.name || "").replace(/\s*\(.*\)\s*$/, ""), connectionName: c.connection.name, model: c.model.displayName || c.model.model, provider: c.connection.type }))
    .filter((e) => (seenConnections.has(e.name) ? false : seenConnections.add(e.name)));

  let local = null;
  const locals = chat.filter((c) => !registry.isExternal(c.connection) && getProvider(c.connection.type).features.pull);
  if (locals.length) {
    // 받아져 있는 것 중 가장 잘하는 것
    const installedByConnection = new Map();
    for (const c of locals) {
      if (!installedByConnection.has(c.connection.id)) installedByConnection.set(c.connection.id, await installedLocalModels(c.connection));
    }
    const offline = [...installedByConnection.values()].every((v) => v === null);
    const have = locals
      .filter((c) => hasModel(installedByConnection.get(c.connection.id), c.model.model))
      .sort((a, b) => aiRouter.localAbility(b.model.model) - aiRouter.localAbility(a.model.model));
    if (have.length) {
      const best = have[0];
      const ability = aiRouter.localAbility(best.model.model);
      local = { ready: true, state: "ready", name: best.model.displayName || best.model.model, model: best.model.model, ability, connectionName: best.connection.name };
    } else {
      local = { ready: false, state: offline ? "engine_offline" : "model_missing", name: null, model: null, ability: 0 };
    }
  }

  const localReady = Boolean(local && local.ready);
  if (!localReady && !externals.length) {
    return { ...empty, state: local ? local.state : "none", where: local ? "local" : null, local, externals, routing };
  }
  const first = externals[0];
  return {
    ...empty,
    ready: true,
    state: "ready",
    where: localReady && externals.length ? "both" : localReady ? "local" : "external",
    name: localReady && externals.length ? `이 PC 의 AI + ${externals.map((e) => e.name).join(", ")}` : localReady ? local.name : first.name,
    model: localReady ? local.model : first.model,
    connectionName: localReady ? local.connectionName : first.connectionName,
    provider: localReady ? "ollama" : first.provider,
    local,
    externals,
    routing,
  };
}

function toolsSummary() {
  const connectors = listConnectors();
  const byType = Object.fromEntries(connectors.map((c) => [c.type, c]));
  const items = integrationStore.listIntegrations().map((i) => {
    const c = byType[i.type] || {};
    return {
      id: i.id,
      name: i.name,
      type: i.type,
      typeLabel: c.label || i.type,
      icon: c.icon || "🔌",
      enabled: i.enabled !== false,
      leavesNetwork: Boolean(c.leavesNetwork),
    };
  });
  return {
    total: items.length,
    enabled: items.filter((i) => i.enabled).length,
    items,
    available: connectors.map((c) => ({
      type: c.type,
      label: c.label,
      icon: c.icon || "🔌",
      category: c.category || "",
      description: c.description || "",
      leavesNetwork: Boolean(c.leavesNetwork),
      oauthSignIn: Boolean(c.oauthSignIn),
    })),
  };
}

function peopleSummary() {
  const config = authStore.readAuthConfig();
  const providers = (config.providers || []).filter((p) => p.enabled);
  return {
    // 설정을 바꿀 수 있는 사람(주인 · 관리자)과 직원을 따로 센다
    adminCount: (config.localAdmins || []).filter((a) => a.rank !== "member").length,
    memberCount: (config.localAdmins || []).filter((a) => a.rank === "member").length,
    admins: (config.localAdmins || []).filter((a) => a.rank !== "member").map((a) => ({ username: a.username, displayName: a.displayName || a.username })),
    loginMethods: providers.map((p) => ({ id: p.id, name: p.name, type: p.type })),
    localLoginEnabled: config.localLoginEnabled !== false,
  };
}

function safetySummary(ai, tools) {
  const p = policy.getPolicy();
  const agent = integrationStore.getAgentSettings();
  return {
    assistantEnabled: agent.enabled !== false,
    // AI 가 바깥에 있으면 질문 내용이 사무실 밖으로 나간다
    // 해곰이 고르는 설치에서 바깥 AI 가 하나라도 연결되어 있으면, 어떤 질문은 밖으로 나간다
    aiLeavesOffice: ai.where === "external" || ai.where === "both",
    toolsLeavingOffice: tools.items.filter((i) => i.enabled && i.leavesNetwork).map((i) => i.name),
    outboundLimited: p.egress.mode === "allowlist",
    httpsOnly: p.transport.requireHttps === true,
  };
}

async function overview() {
  const hardware = await readHardware();
  const ai = await aiSummary();
  const tools = toolsSummary();
  const people = peopleSummary();
  return {
    mode: getMode(),
    hardware,
    ai,
    tools,
    people,
    safety: safetySummary(ai, tools),
    checklist: profile.buildChecklist({
      aiReady: ai.ready,
      toolsEnabled: tools.enabled,
      loginMethods: people.loginMethods.length,
      adminCount: people.adminCount,
      peopleCount: people.adminCount + people.memberCount,
    }),
  };
}

// ------------------------------------------
// 이 컴퓨터에서 돌리기 — 내려받기 작업 (메모리, 최근 10개)
// ------------------------------------------
const jobs = new Map();

function findLocalConnection() {
  const data = registry.readRegistry();
  return (
    data.connections.find((c) => c.id === BUILTIN_OLLAMA_ID) ||
    data.connections.find((c) => c.type === "ollama" && !registry.isExternal(c)) ||
    null
  );
}

async function ensureLocalConnection() {
  const existing = findLocalConnection();
  if (existing) return existing;
  return registry.createConnection({ type: "ollama", name: "내장 Ollama", baseUrl: getProvider("ollama").defaultBaseUrl, external: false });
}

// 등록(없으면) → 답변용 기본 모델로 지정. 예비 모델은 비운다:
//   전에 바깥 AI 를 쓰고 있었다면, 예비로 남겨 둘 경우 로컬이 실패할 때 조용히 바깥으로 나가게 된다
async function registerChatModel(connection, modelName, displayName) {
  const data = registry.readRegistry();
  let model = data.models.find((m) => m.connectionId === connection.id && m.model === modelName);
  if (!model) {
    model = await registry.createModel({ connectionId: connection.id, model: modelName, displayName: displayName || modelName, capabilities: ["chat"] });
  } else if (!model.capabilities.includes("chat")) {
    model = await registry.updateModel(model.id, { ...model, capabilities: [...model.capabilities, "chat"] });
  }
  return model;
}

async function useAsChatModel(connection, modelName, displayName) {
  const model = await registerChatModel(connection, modelName, displayName);
  await registry.updateRoutes({ chat: { modelId: model.id, fallbackModelId: null } });
  return model;
}

// 검색용 모델: 쓸 수 있는 것이 이미 지정되어 있으면 바꾸지 않는다 (바꾸면 색인을 다시 만들어야 한다).
//   지정이 없거나, 이 컴퓨터의 모델로 지정되어 있는데 받은 적이 없으면(새 설치의 기본값) 다국어 모델로 채운다
async function ensureEmbeddingModel(connection, provider, runtime, job) {
  const data = registry.readRegistry();
  const current = data.models.find((m) => m.id === (data.routes.embedding && data.routes.embedding.modelId));
  if (current) {
    if (current.connectionId !== connection.id) return; // 다른 서버·바깥 모델 — 관리자가 고른 것
    const installed = (await provider.listModels(runtime)).map((m) => m.name);
    if (hasModel(installed, current.model)) return;
  }
  const name = profile.LOCAL_EMBEDDING_MODEL;
  job.phase = "search-model";
  job.total = 0;
  job.completed = 0;
  await provider.pull(runtime, name, {
    onProgress: ({ total, completed }) => {
      if (total) {
        job.total = total;
        job.completed = completed;
      }
    },
  });
  let model = registry.readRegistry().models.find((m) => m.connectionId === connection.id && m.model === name);
  if (!model) model = await registry.createModel({ connectionId: connection.id, model: name, displayName: name, capabilities: ["embedding"] });
  await registry.updateRoutes({ embedding: { modelId: model.id, fallbackModelId: null } });
}

function startLocalJob(req, connection, choice) {
  const running = [...jobs.values()].find((j) => j.status === "running");
  if (running) return running;

  const job = {
    id: crypto.randomBytes(8).toString("hex"),
    model: choice.model,
    title: choice.title,
    status: "running",
    phase: "download", // (engine-download → engine-start →) download → search-model → finishing
    total: 0,
    completed: 0,
    error: null,
    warning: null,
    // 받는 동안 관리자가 다른 AI 를 골랐으면(가져온 AI 연결) 다 받은 뒤에도 그 선택을 뒤집지 않는다
    setDefault: true,
    startedAt: new Date().toISOString(),
    finishedAt: null,
  };
  jobs.set(job.id, job);
  while (jobs.size > 10) jobs.delete(jobs.keys().next().value);

  const provider = getProvider(connection.type);
  const runtime = registry.toRuntimeConnection(connection);
  (async () => {
    // 엔진이 꺼져 있거나 없으면 런처가 (받아서) 켤 때까지 기다린다 — 사용자는 버튼을 한 번만 누른다
    await engineControl.waitUntilUp({
      isUp: () => provider.ping(runtime).then(() => true, () => false),
      onProgress: ({ phase, received, total }) => {
        job.phase = phase;
        job.total = total;
        job.completed = received;
      },
    });
    job.phase = "download";
    job.total = 0;
    job.completed = 0;
    const installed = await provider.listModels(runtime).catch(() => []);
    const have = hasModel(installed.map((m) => m.name), choice.model);
    if (!have) {
      await provider.pull(runtime, choice.model, {
        onProgress: ({ total, completed }) => {
          if (total) {
            job.total = total;
            job.completed = completed;
          }
        },
      });
    }
    job.phase = "finishing";
    if (job.setDefault) await useAsChatModel(connection, choice.model, `${choice.title} (${choice.model})`);
    else await registerChatModel(connection, choice.model, `${choice.title} (${choice.model})`);
    // 검색용 모델은 있으면 좋은 것 — 실패해도 대화는 되므로 경고만 남긴다
    try {
      await ensureEmbeddingModel(connection, provider, runtime, job);
    } catch (err) {
      job.warning = "검색용 모델은 받지 못했어요. 대화는 정상적으로 돼요.";
      console.warn("[Haegom][easy] 검색용 모델 준비 실패:", err.message);
    }
    // 업무 도구를 부르려면 도구 호출이 되어야 한다
    if (typeof provider.supportsTools === "function") {
      const ok = await provider.supportsTools(runtime, choice.model).catch(() => null);
      if (ok === false) job.warning = "이 모델은 업무 도구를 직접 부르지 못해요. 다른 모델을 고르는 걸 권해요.";
    }
    job.status = "success";
    record(req, "easy.ai.local", { model: choice.model });
  })()
    .catch((err) => {
      job.status = "error";
      job.error = profile.friendlyAiError(err.message);
      record(req, "easy.ai.local", { model: choice.model, error: err.message }, "error");
    })
    .finally(() => {
      job.finishedAt = new Date().toISOString();
    });
  return job;
}

// ------------------------------------------
// 가져온 AI 연결
// ------------------------------------------
async function connectExternal(req, body) {
  const meta = profile.EXTERNAL_PROVIDERS[String(body.provider || "")];
  if (!meta) throw Object.assign(new Error("어떤 AI 인지 골라 주세요."), { status: 400 });
  const apiKey = typeof body.apiKey === "string" ? body.apiKey.trim() : "";
  if (!apiKey) throw Object.assign(new Error("키를 붙여 넣어 주세요."), { status: 400 });
  // 예전 화면은 "빠르게 / 똑똑하게" 를 골랐다. 이제는 둘 다 등록하고 해곰이 일에 따라 고른다 (llm/router.js)
  const quality = body.quality === "smart" ? "smart" : "fast";

  const providerId = String(body.provider);
  const provider = getProvider(meta.type);
  // 주소: 정해진 AI 는 정해진 주소, "다른 AI" 는 관리자가 넣은 주소 (형식·보안 정책은 레지스트리가 검사한다)
  let baseUrl = meta.baseUrl || provider.defaultBaseUrl;
  if (meta.custom) {
    baseUrl = typeof body.baseUrl === "string" ? body.baseUrl.trim().replace(/\/+$/, "") : "";
    if (!baseUrl) throw Object.assign(new Error("AI 주소를 넣어 주세요. (예: https://api.example.com/v1)"), { status: 400 });
  }
  // 같은 AI 를 이미 연결해 둔 적이 있으면 그 연결의 키만 바꾼다 (연결이 계속 늘어나지 않게)
  const data = registry.readRegistry();
  const existing = data.connections.find((c) => c.type === meta.type && c.baseUrl === baseUrl);

  // 저장하기 전에 키가 맞는지부터 확인
  let draft;
  try {
    draft = registry.normalizeConnection({ type: meta.type, name: meta.connectionName, apiKey, baseUrl }, existing);
  } catch (err) {
    throw Object.assign(new Error(profile.friendlyAiError(err.message)), { status: 400 });
  }
  let models;
  try {
    models = await provider.listModels(registry.toRuntimeConnection({ ...draft, id: "test" }));
  } catch (err) {
    throw Object.assign(new Error(profile.friendlyAiError(err.message)), { status: 400 });
  }
  // "다른 AI" 는 모델 이름을 직접 넣을 수 있다 (비우면 목록에서 고른다)
  const typed = meta.custom && typeof body.model === "string" ? body.model.trim() : "";
  const modelName = typed || profile.pickExternalModel(providerId, models, quality);
  if (!modelName) {
    throw Object.assign(new Error("키는 맞는데 쓸 수 있는 대화 모델을 찾지 못했어요. 세부 설정 > AI Models 에서 직접 골라 주세요."), { status: 400 });
  }

  const connection = existing
    ? await registry.updateConnection(existing.id, { name: existing.name, apiKey })
    : await registry.createConnection({ type: meta.type, name: meta.connectionName, apiKey, baseUrl });
  const label = meta.custom ? "직접 넣은 AI" : meta.title;
  const model = await useAsChatModel(connection, modelName, `${label} · ${modelName}`);
  // 같은 회사의 다른 급 모델도 같이 둔다 — 간단한 일엔 싼 쪽, 복잡한 일엔 좋은 쪽
  const other = typed ? null : profile.pickExternalModel(providerId, models, quality === "smart" ? "fast" : "smart");
  if (other && other !== modelName) await registerChatModel(connection, other, `${label} · ${other}`);
  // 이 컴퓨터용 모델을 받는 중이면, 다 받은 뒤에 방금 고른 AI 를 밀어내지 않게 한다
  for (const job of jobs.values()) if (job.status === "running") job.setDefault = false;
  record(req, "easy.ai.external", { provider: providerId, model: modelName, connection: connection.id });
  return { provider: providerId, connectionName: connection.name, model: modelName, modelId: model.id, name: model.displayName };
}

// ------------------------------------------
// 연결한 바깥 AI 목록 · 연결 끊기 (쉬운 설정 › AI 의 "연결된 AI")
// ------------------------------------------
function providerIdOf(connection) {
  for (const [id, meta] of Object.entries(profile.EXTERNAL_PROVIDERS)) {
    if (meta.custom || meta.type !== connection.type) continue;
    const base = (meta.baseUrl || getProvider(meta.type).defaultBaseUrl || "").replace(/\/+$/, "");
    if (String(connection.baseUrl || "").replace(/\/+$/, "") === base) return id;
  }
  return "custom";
}

function connectedAis() {
  if (!registry.registryExists()) return [];
  const data = registry.readRegistry();
  return data.connections
    .filter((c) => registry.isExternal(c))
    .map((c) => {
      const models = data.models.filter((m) => m.connectionId === c.id && m.capabilities.includes("chat"));
      return {
        id: c.id,
        providerId: providerIdOf(c),
        name: String(c.name || "").replace(/\s*\(.*\)\s*$/, "") || c.name,
        title: c.name,
        // 사람에게는 모델 이름 대신 급으로 — 간단한 일용 / 어려운 일용
        models: models.map((m) => ({ model: m.model, grade: /haiku|mini|flash|nano|lite|fast/i.test(m.model) ? "fast" : "smart" })),
        searches: typeof getProvider(c.type).webSearch === "function",
      };
    })
    .filter((c) => c.models.length);
}

async function disconnectExternal(req, connectionId) {
  const data = registry.readRegistry();
  const connection = data.connections.find((c) => c.id === connectionId);
  if (!connection || !registry.isExternal(connection)) throw Object.assign(new Error("그 연결을 찾을 수 없어요"), { status: 404 });
  const ids = data.models.filter((m) => m.connectionId === connectionId).map((m) => m.id);
  // 지울 모델이 기본 · 예비로 지정되어 있으면 먼저 풀어 준다 (해곰이 고르는 설치에서는 다른 AI 가 이어받는다)
  const routes = {};
  for (const [purpose, route] of Object.entries(data.routes)) {
    if (!registry.PURPOSES[purpose]) continue;
    const modelId = ids.includes(route.modelId) ? null : route.modelId || null;
    const fallbackModelId = ids.includes(route.fallbackModelId) ? null : route.fallbackModelId || null;
    if (modelId !== (route.modelId || null) || fallbackModelId !== (route.fallbackModelId || null)) {
      routes[purpose] = modelId || !fallbackModelId ? { modelId, fallbackModelId } : { modelId: fallbackModelId, fallbackModelId: null };
    }
  }
  if (Object.keys(routes).length) await registry.updateRoutes(routes);
  for (const id of ids) await registry.deleteModel(id);
  await registry.deleteConnection(connectionId);
  record(req, "easy.ai.disconnected", { connection: connectionId, provider: connection.type, models: ids.length });
  return { removed: connectionId };
}

// ------------------------------------------
// 인터넷 검색 — 키 하나만 붙여 넣으면 되게
//   세부 설정의 Integrations › 인터넷 검색 과 같은 연결을 채운다 (새 저장소를 만들지 않는다).
//   저장하기 전에 그 키로 실제로 한 번 찾아본다. 안 되면 아무것도 저장하지 않는다.
// ------------------------------------------
const websearch = require("../integrations/connectors/websearch");
const outboundContext = require("../security/outboundContext");

// 쉬운 설정에서 고를 수 있는 검색 서비스. 키 없이 되는 곳은 넣지 않았다 —
// DuckDuckGo 는 프로그램이 물으면 사람인지 확인하는 문제를 내서 믿고 쓸 수 없다 (2026-12 확인).
const EASY_SEARCH = {
  // 연결해 둔 바깥 AI 가 직접 찾아본다 — 키가 필요 없다. 그런 AI 가 연결되어 있을 때만 고를 수 있다
  ai: { label: "연결한 AI 의 검색", needsKey: false },
  // 한국어 질문에는 다음 검색이 먼저다 — 카카오 계정만 있으면 키를 받는다
  kakao: {
    needsKey: true,
    label: "다음 검색 (카카오)",
    signupUrl: "https://developers.kakao.com/console/app",
    free: "하루 3만 번까지 무료",
    good: "한국어 웹문서 · 블로그",
    keyHint: "영문 · 숫자 32자리예요",
    keyPlaceholder: "REST API 키",
    steps: [
      "카카오 계정으로 로그인해서 '애플리케이션 추가' 를 눌러요. 앱 이름은 회사 이름이면 돼요.",
      "만든 앱의 '앱 키' 에서 REST API 키를 복사해요 (영문 · 숫자 32자리).",
    ],
  },
  tavily: {
    needsKey: true,
    label: "Tavily",
    signupUrl: "https://app.tavily.com",
    free: "한 달에 1,000번까지 무료 (카드 등록 없음)",
    good: "영어 · 해외 자료",
    keyHint: "tvly- 로 시작해요",
    keyPlaceholder: "tvly-…",
    steps: ["가입해요 (카드 등록 없음).", "가입하면 나오는 API 키를 복사해요 (tvly- 로 시작해요)."],
  },
};

function searchIntegration() {
  return integrationStore.listIntegrations().find((i) => i.type === "websearch") || null;
}

function searchStatus() {
  const found = searchIntegration();
  const providers = Object.entries(EASY_SEARCH).filter(([, p]) => p.needsKey).map(([id, p]) => ({ id, ...p }));
  // 바깥 AI 의 검색을 쓸 수 있는가 (Claude 를 연결해 두었으면 된다)
  const ai = gateway.webSearchSupport();
  if (!found) return { connected: false, providers, ai };
  const provider = (found.config && found.config.provider) || "";
  return {
    connected: true,
    id: found.id,
    name: found.name,
    enabled: found.enabled !== false,
    provider,
    providerLabel: (websearch.internals.PROVIDERS[provider] || {}).label || provider,
    easy: Boolean(EASY_SEARCH[provider]),
    providers,
    ai,
  };
}

/** 이 설정으로 실제로 한 번 찾아본다. 실패하면 사람이 읽을 말로 던진다 */
async function probeSearch(config, secrets) {
  const ctx = { integration: { name: "인터넷 검색", type: "websearch", config }, config, secrets, user: null, timeoutMs: 15000 };
  try {
    const results = await outboundContext.run({ publicOnly: true }, () => websearch.internals.callProvider(ctx, "오늘 서울 날씨", 3));
    return { results: results.length };
  } catch (err) {
    throw Object.assign(new Error(websearch.internals.plainFailure(err, config.provider)), { status: 400 });
  }
}

async function connectSearch(req, body) {
  const provider = String(body.provider || "kakao");
  if (!EASY_SEARCH[provider]) throw Object.assign(new Error("고를 수 없는 검색 서비스예요"), { status: 400 });
  const needsKey = EASY_SEARCH[provider].needsKey;
  const apiKey = needsKey ? String(body.apiKey || "").trim() : "";
  if (needsKey) {
    if (!apiKey) throw Object.assign(new Error("키를 붙여 넣어 주세요"), { status: 400 });
    if (apiKey.length > 300 || /\s/.test(apiKey)) throw Object.assign(new Error("키가 맞지 않아 보여요. 처음부터 끝까지 그대로 복사했는지 확인해 주세요."), { status: 400 });
  } else if (!gateway.webSearchSupport().available) {
    throw Object.assign(new Error("검색을 할 수 있는 AI 가 아직 연결되지 않았어요. 설정 › AI 에서 Claude 를 먼저 연결해 주세요."), { status: 400 });
  }
  const secrets = needsKey ? { apiKey } : {};

  const probe = await probeSearch({ provider }, secrets);

  const existing = searchIntegration();
  const saved = await (existing
    ? integrationStore.updateIntegration(existing.id, { name: existing.name, enabled: true, config: { provider, endpoint: "" }, secrets })
    : integrationStore.createIntegration({
        type: "websearch",
        name: "인터넷 검색",
        // 작은 사무실에는 먼저 찾아볼 사내 지식이 없다 — 세부 설정에서 다시 켤 수 있다
        config: { provider, language: "", fetchPages: true, internalFirst: false },
        secrets,
      }));
  record(req, "easy.search.connected", { provider, integration: saved.id, replaced: Boolean(existing) });
  return { ...searchStatus(), tested: probe };
}

async function testSearch() {
  const found = searchIntegration();
  if (!found) throw Object.assign(new Error("인터넷 검색이 아직 연결되지 않았어요"), { status: 404 });
  const runtime = integrationStore.toRuntime(found);
  const probe = await probeSearch(runtime.config, runtime.secrets);
  return { ok: true, ...probe };
}

// ------------------------------------------
// 라우터
// ------------------------------------------
function fail(res, err) {
  const status = err.status && err.status >= 400 && err.status < 600 ? err.status : 500;
  if (status >= 500) console.warn("[Haegom][easy]", err.message);
  res.status(status).json({ error: status >= 500 ? "잠시 문제가 생겼어요. 다시 시도해 주세요." : err.message });
}

function createRouter() {
  const router = express.Router();

  router.get("/", async (req, res) => {
    try {
      res.json(await overview());
    } catch (err) {
      fail(res, err);
    }
  });

  // Google 로 로그인해서 Gmail · 캘린더 연결 (/google/status, /google/start, /google/callback)
  router.use("/google", googleSignIn.createRouter());

  router.get("/mode", (req, res) => {
    res.json({ mode: getMode() });
  });

  router.put("/mode", async (req, res) => {
    const mode = profile.normalizeMode(req.body && req.body.mode);
    if (!mode) return res.status(400).json({ error: "mode 는 'easy' 또는 'expert' 여야 해요" });
    try {
      await documents.set(MODE_DOC, { mode, updatedAt: new Date().toISOString() }, { updatedBy: req.user && req.user.username });
      record(req, "easy.mode.changed", { mode });
      res.json({ mode });
    } catch (err) {
      fail(res, err);
    }
  });

  // 사무실 다른 기기에서도 쓰기 (system/lanAccess.js)
  const lanView = () => {
    const status = lanAccess.status();
    const main = status.addresses[0];
    return { ...status, qr: main ? qr.toDataUrl(main.url, { moduleSize: 6, margin: 3 }) : null };
  };
  router.get("/lan", (req, res) => {
    res.json(lanView());
  });
  router.put("/lan", async (req, res) => {
    const enabled = Boolean(req.body && req.body.enabled === true);
    try {
      await lanAccess.setEnabled(enabled, { updatedBy: req.user && req.user.username });
      record(req, "easy.lan.changed", { enabled });
      res.json(lanView());
    } catch (err) {
      fail(res, err);
    }
  });

  // 사무실 밖에서도 쓰기 (system/outsideAccess.js) — 회사.haegom.com
  //   보는 것은 관리자도, 켜고 끄고 이름을 정하는 것은 주인만.
  const outsideView = (req, extra = {}) => {
    const status = outsideAccess.status();
    const config = authStore.readAuthConfig();
    const me = (config.localAdmins || []).find((a) => a.username === (req.user && req.user.username));
    return {
      ...status,
      qr: status.enabled && status.url ? qr.toDataUrl(status.url, { moduleSize: 6, margin: 3 }) : null,
      // 밖에서 들어오려면 2단계 인증이 필요하다 — 켜는 사람 자신의 것부터 알려 준다
      myMfa: mfaPolicy.isEnrolled(me),
      mfaRequired: mfaPolicy.localRequired(config.mfa),
      ...extra,
    };
  };
  router.get("/outside", async (req, res) => {
    await outsideAccess.refreshInfo().catch(() => {});
    res.json(outsideView(req));
  });
  router.get("/outside/check", async (req, res) => {
    try {
      res.json(await outsideAccess.checkName(req.query.name));
    } catch (err) {
      fail(res, err);
    }
  });
  router.put("/outside", requireOwner, async (req, res) => {
    const body = req.body || {};
    const actor = { updatedBy: req.user && req.user.username };
    try {
      if (body.enabled === true) {
        const result = await outsideAccess.enable({ name: body.name }, actor);
        // 인터넷에서 닿게 되는 순간부터 2단계 인증은 모두에게 필수다 (큰 그림 A-4)
        await authStore.updateAuthConfig((config) => {
          config.mfa = mfaPolicy.normalizePolicyInput({ local: { mode: "required" } }, config.mfa);
        }, actor.updatedBy);
        await require("../auth/outsideSeats").sync(actor.updatedBy);
        record(req, "easy.outside.changed", { enabled: true, address: result.address });
        return res.json(outsideView(req, { recoveryCode: result.recoveryCode }));
      }
      await outsideAccess.disable({ release: body.release === true }, actor);
      record(req, "easy.outside.changed", { enabled: false, released: body.release === true });
      return res.json(outsideView(req));
    } catch (err) {
      return fail(res, err);
    }
  });
  // 해곰 Pro 코드 넣기
  router.post("/outside/license", requireOwner, async (req, res) => {
    try {
      await outsideAccess.applyLicense(req.body && req.body.code, { updatedBy: req.user && req.user.username });
      await require("../auth/outsideSeats").sync(req.user && req.user.username);
      record(req, "easy.pro.code_applied", {});
      res.json(outsideView(req));
    } catch (err) {
      record(req, "easy.pro.code_applied", { reason: err.code || "error" }, "failed");
      fail(res, err);
    }
  });
  // 해곰 Pro 단계 고르기 (Pro 10 · 25 · 50)
  //   더 큰 단계: 확인(confirm) 전에는 409 code "upgrade_needed" 와 needs(얼마)를 돌려준다 — 확인하면 바로 바뀌고 차액이 결제된다.
  //   더 작은 단계: 다음 결제부터. 지금 단계: 내리기로 해 둔 것을 그만둔다.
  router.post("/outside/plan", requireOwner, async (req, res) => {
    const body = req.body || {};
    try {
      await outsideAccess.changePlan(body.plan, { confirm: body.confirm === true });
      record(req, "easy.pro.plan_changed", { plan: String(body.plan || "").slice(0, 40), confirmed: body.confirm === true });
      res.json(outsideView(req));
    } catch (err) {
      if (err.code === "upgrade_needed" && err.needs) return res.status(409).json({ code: "upgrade_needed", error: err.message, needs: err.needs });
      record(req, "easy.pro.plan_changed", { plan: String(body.plan || "").slice(0, 40), reason: err.code || "error" }, "failed");
      if (err.code === "payment_failed") return res.status(402).json({ code: "payment_failed", error: err.message });
      fail(res, err);
    }
  });
  // 구독하기 — 결제 화면 주소를 받아 온다 (결제는 결제 회사의 화면에서)
  router.post("/outside/checkout", requireOwner, async (req, res) => {
    try {
      const result = await outsideAccess.checkout();
      record(req, "easy.outside.checkout", {});
      res.json(result);
    } catch (err) {
      fail(res, err);
    }
  });
  // 결제하고 돌아왔을 때 — 구독 상태를 지금 다시 확인한다
  router.post("/outside/refresh", requireOwner, async (req, res) => {
    try {
      await outsideAccess.refreshBilling({ askPolar: true });
      res.json(outsideView(req));
    } catch (err) {
      fail(res, err);
    }
  });
  router.post("/outside/recover", requireOwner, async (req, res) => {
    try {
      const result = await outsideAccess.recover(req.body || {}, { updatedBy: req.user && req.user.username });
      await require("../auth/outsideSeats").sync(req.user && req.user.username);
      await authStore.updateAuthConfig((config) => {
        config.mfa = mfaPolicy.normalizePolicyInput({ local: { mode: "required" } }, config.mfa);
      }, req.user && req.user.username);
      record(req, "easy.outside.recovered", { address: result.address });
      res.json(outsideView(req, { recoveryCode: result.recoveryCode }));
    } catch (err) {
      fail(res, err);
    }
  });

  router.get("/ai", async (req, res) => {
    try {
      const hardware = await readHardware();
      const ai = await aiSummary();
      // 이 컴퓨터의 AI 엔진(Ollama)이 켜져 있는지 — 꺼져 있으면 화면에서 먼저 알려 준다
      const local = findLocalConnection();
      const names = local ? await installedLocalModels(local) : null;
      // managed: 런처가 엔진을 받아서 켜 줄 수 있다 — 그러면 꺼져 있어도 "받을게요" 를 누를 수 있다
      const control = engineControl.readStatus();
      const engine = { installed: Boolean(local), online: names !== null, models: names || [], managed: control.managed, state: control.state };
      const running = [...jobs.values()].find((j) => j.status === "running") || null;
      res.json({
        hardware,
        current: ai,
        // 작업 반장: 지금 누구인지 + 이 컴퓨터 사양에 맞는 반장 (llm/planner.js)
        planner: { ...planner.status(), advice: planner.adviseFor(hardware) },
        engine,
        job: running,
        // 이 PC 를 어떻게 쓰는지 — 모델을 메모리에 얼마나 둘지 (llm/localUse.js)
        localUse: await localUse.status().catch(() => ({ use: localUse.use(), models: [] })),
        // 지금 연결되어 있는 바깥 AI
        connected: connectedAis(),
        external: Object.entries(profile.EXTERNAL_PROVIDERS).map(([id, p]) => ({ id, title: p.title, keyHint: p.keyHint, keyUrl: p.keyUrl, custom: Boolean(p.custom) })),
      });
    } catch (err) {
      fail(res, err);
    }
  });

  // 이 PC 를 어떻게 쓰나요? — 해곰 전용 / 다른 일도 같이 / 메모리 아끼기
  router.put("/ai/local-use", async (req, res) => {
    try {
      const use = await localUse.set(String((req.body && req.body.use) || ""), { updatedBy: req.user.username });
      await record(req, "easy.ai.local_use", { use });
      res.json({ use });
    } catch (err) {
      fail(res, err);
    }
  });

  router.post("/ai/local", async (req, res) => {
    try {
      const hardware = await readHardware();
      const choices = [hardware.recommended, ...hardware.alternatives].filter(Boolean);
      const wanted = String((req.body && req.body.model) || (hardware.recommended && hardware.recommended.model) || "");
      // 쉬운 설정에서는 사양에 맞는 후보만 — 그 밖의 모델은 세부 설정에서 직접 받는다
      const choice = choices.find((c) => c.model === wanted);
      if (!choice) {
        return res.status(400).json({ error: "이 컴퓨터에 맞는 모델이 아니에요. 다른 모델은 세부 설정 > AI Models 에서 받을 수 있어요." });
      }
      if (hardware.diskFreeGb !== null && hardware.diskFreeGb < choice.sizeGb + 2) {
        return res.status(400).json({ error: `저장 공간이 부족해요. ${choice.sizeGb + 2}GB 이상 비워 주세요. (지금 ${hardware.diskFreeGb}GB 남음)` });
      }
      const connection = await ensureLocalConnection();
      const engineUp = await getProvider(connection.type)
        .ping(registry.toRuntimeConnection(connection))
        .then(() => true, () => false);
      const control = engineControl.readStatus();
      if (!engineUp && control.managed && !control.installed) {
        // 엔진도 같이 받아야 한다 — 공간을 더 본다
        const need = choice.sizeGb + 2 + (process.platform === "darwin" ? 1 : 5);
        if (hardware.diskFreeGb !== null && hardware.diskFreeGb < need) {
          return res.status(400).json({ error: `저장 공간이 부족해요. ${need}GB 이상 비워 주세요. (지금 ${hardware.diskFreeGb}GB 남음)` });
        }
      }
      if (!engineUp && !control.managed) {
        return res.status(502).json({
          code: "engine_offline",
          error: "이 컴퓨터의 AI 엔진(Ollama)이 꺼져 있거나 설치되어 있지 않아요. 켠 다음 다시 눌러 주세요.",
        });
      }
      res.status(202).json(startLocalJob(req, connection, choice));
    } catch (err) {
      fail(res, err);
    }
  });

  router.get("/ai/jobs/:id", (req, res) => {
    const job = jobs.get(req.params.id);
    if (!job) return res.status(404).json({ error: "작업을 찾지 못했어요." });
    res.json(job);
  });

  router.post("/ai/external", async (req, res) => {
    try {
      res.json(await connectExternal(req, req.body || {}));
    } catch (err) {
      fail(res, err);
    }
  });

  // 바깥 AI 연결 끊기 — 키와 모델을 지운다
  router.delete("/ai/external/:id", async (req, res) => {
    try {
      res.json(await disconnectExternal(req, req.params.id));
    } catch (err) {
      fail(res, err);
    }
  });

  // 회사의 메일 방식 — 세 갈래 (easy/mailSetup.js)
  router.use("/mail-setup", express.json({ limit: "16kb" }), require("./mailSetup").createRouter());

  // 인터넷 검색: 지금 상태 / 키로 연결 / 지금 연결로 한 번 찾아보기
  router.get("/search", (req, res) => {
    res.json(searchStatus());
  });
  router.post("/search", async (req, res) => {
    try {
      res.json(await connectSearch(req, req.body || {}));
    } catch (err) {
      fail(res, err);
    }
  });
  router.post("/search/test", async (req, res) => {
    try {
      res.json(await testSearch());
    } catch (err) {
      fail(res, err);
    }
  });

  return router;
}

function setupEasy(app) {
  app.use("/api/admin/easy", requireRole("admin"), createRouter());
  // 내 메일 · 일정 연결 — 직원 누구나 자기 것을 (고객 계정은 아니다)
  app.use(
    "/api/account/google",
    requireAuth,
    (req, res, next) => (req.user.kind === "external" ? res.status(403).json({ error: "고객 계정에서는 쓸 수 없어요" }) : next()),
    googleSignIn.createRouter()
  );
  app.use(
    "/api/account/mail",
    requireAuth,
    (req, res, next) => (req.user.kind === "external" ? res.status(403).json({ error: "고객 계정에서는 쓸 수 없어요" }) : next()),
    express.json({ limit: "16kb" }),
    require("./mail").createRouter()
  );
}

module.exports = {
  setupEasy,
  // 점검용으로 내보낸다 (npm run easy:check)
  _internals: { createRouter, MODE_DOC },
};
