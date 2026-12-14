// ==========================================
// AI 모델 관리 API: /api/admin/llm/*  (admin)
// + 앱 코드에서 쓰는 게이트웨이(generate / embedText) 내보내기
// ==========================================
const crypto = require("crypto");
const express = require("express");
const { requireRole } = require("../auth/index.js");
const registry = require("./registry");
const usage = require("./usage");
const costRate = require("./costRate");
const gateway = require("./gateway");
const { getProvider, listProviderTypes } = require("./providers");

// 관리자 변경 사항 → 보안 감사 로그 (해시 체인, 암호화) + stdout 한 줄
function audit(req, event, detail) {
  require("../security/audit").record({ event, req, detail: detail || {} }).catch(() => {});
}

// ------------------------------------------
// 모델 내려받기 작업 (메모리, 최근 20개)
// ------------------------------------------
const jobs = new Map();

function startPullJob(connection, modelName) {
  const running = [...jobs.values()].find(
    (j) => j.status === "running" && j.connectionId === connection.id && j.model === modelName
  );
  if (running) return running;

  const job = {
    id: crypto.randomBytes(8).toString("hex"),
    connectionId: connection.id,
    model: modelName,
    status: "running",
    phase: "starting",
    total: 0,
    completed: 0,
    error: null,
    startedAt: new Date().toISOString(),
    finishedAt: null,
  };
  jobs.set(job.id, job);
  while (jobs.size > 20) jobs.delete(jobs.keys().next().value);

  const provider = getProvider(connection.type);
  provider
    .pull(registry.toRuntimeConnection(connection), modelName, {
      onProgress: ({ status, total, completed }) => {
        job.phase = status;
        if (total) {
          job.total = total;
          job.completed = completed;
        }
      },
    })
    .then(() => {
      job.status = "success";
      job.phase = "success";
    })
    .catch((err) => {
      job.status = "error";
      job.error = err.message;
    })
    .finally(() => {
      job.finishedAt = new Date().toISOString();
    });
  return job;
}

// ------------------------------------------
// 라우터
// ------------------------------------------
function modelNames(data) {
  return Object.fromEntries(data.models.map((m) => [m.id, m.displayName]));
}

function modelInfo(data) {
  return Object.fromEntries(
    data.models.map((m) => {
      const connection = data.connections.find((c) => c.id === m.connectionId);
      return [
        m.id,
        {
          priced: Boolean(m.pricing),
          provider: connection ? connection.type : null,
          external: connection ? registry.isExternal(connection) : null,
          // 어느 AI 인지 사람 말로 (예: Claude, ChatGPT) — 요금 화면에서 묶는다
          connectionName: connection ? String(connection.name || "").replace(/\s*\(.*\)\s*$/, "") : null,
        },
      ];
    })
  );
}

// 연결 확인 + (지원하면) 모델 목록 + 메모리에 올라간 모델
async function checkConnection(provider, runtime) {
  const status = await provider.ping(runtime);
  const [installed, running] = await Promise.all([
    provider.features.listModels ? status.models || provider.listModels(runtime) : [],
    provider.features.running ? provider.listRunning(runtime) : [],
  ]);
  return {
    summary: status.summary,
    version: status.version || "",
    latencyMs: status.latencyMs,
    installed,
    running,
  };
}

function overview() {
  const exists = registry.registryExists();
  const data = registry.readRegistry();
  const legacy = registry.readLegacyConfig();
  return {
    providers: listProviderTypes(),
    purposes: registry.PURPOSES,
    connections: data.connections.map(registry.toPublicConnection),
    models: data.models,
    routes: data.routes,
    routing: data.routing,
    // 작업 반장 자리: 지금 누구인지, 누구를 앉힐 수 있는지 (llm/planner.js)
    planner: require("./planner").status(),
    legacy: exists ? null : { provider: legacy.llmProvider || "ollama", model: legacy.llmModel || null },
  };
}

function createAdminRouter() {
  const router = express.Router();

  router.get("/", (req, res) => {
    res.json(overview());
  });

  // ---------- 모델 서버 ----------
  router.post("/connections/test", async (req, res) => {
    const body = req.body || {};
    const existing = body.id ? registry.readRegistry().connections.find((c) => c.id === body.id) : undefined;
    const draft = { ...registry.normalizeConnection(body, existing), id: "test" };
    const provider = getProvider(draft.type);
    const runtime = registry.toRuntimeConnection(draft);
    try {
      const status = await checkConnection(provider, runtime);
      res.json({
        ok: true,
        summary: status.summary,
        version: status.version,
        latencyMs: status.latencyMs,
        modelCount: provider.features.listModels ? status.installed.length : null,
        external: registry.isExternal(draft),
      });
    } catch (err) {
      res.status(502).json({ ok: false, error: err.message });
    }
  });

  router.post("/connections", async (req, res) => {
    const connection = await registry.createConnection(req.body);
    audit(req, "llm.connection.created", { id: connection.id, baseUrl: connection.baseUrl });
    res.status(201).json(registry.toPublicConnection(connection));
  });

  router.put("/connections/:id", async (req, res) => {
    const connection = await registry.updateConnection(req.params.id, req.body);
    audit(req, "llm.connection.updated", { id: connection.id, baseUrl: connection.baseUrl });
    res.json(registry.toPublicConnection(connection));
  });

  router.delete("/connections/:id", async (req, res) => {
    await registry.deleteConnection(req.params.id);
    audit(req, "llm.connection.deleted", { id: req.params.id });
    res.json({ success: true });
  });

  // 서버 상태 + 설치된 모델 + 메모리에 올라간 모델
  router.get("/connections/:id/status", async (req, res) => {
    const connection = registry.getConnection(req.params.id);
    const provider = getProvider(connection.type);
    const runtime = registry.toRuntimeConnection(connection);
    try {
      res.json({ online: true, ...(await checkConnection(provider, runtime)) });
    } catch (err) {
      res.json({ online: false, error: err.message, installed: [], running: [] });
    }
  });

  router.get("/connections/:id/capabilities", async (req, res) => {
    const connection = registry.getConnection(req.params.id);
    const model = String(req.query.model || "");
    if (!model) return res.status(400).json({ error: "모델을 입력해 주세요" });
    const capabilities = await getProvider(connection.type).detectCapabilities(registry.toRuntimeConnection(connection), model);
    res.json({ model, capabilities });
  });

  router.post("/connections/:id/pull", (req, res) => {
    const connection = registry.getConnection(req.params.id);
    if (!getProvider(connection.type).features.pull) {
      return res.status(400).json({ error: "모델 다운로드는 Ollama 연결에서만 돼요" });
    }
    const model = String((req.body && req.body.model) || "").trim();
    if (!/^[\w.:/-]{1,200}$/.test(model)) return res.status(400).json({ error: "llama3.1:8b 같은 모델 이름을 입력해 주세요" });
    const job = startPullJob(connection, model);
    audit(req, "llm.model.pull_started", { connection: connection.id, model });
    res.status(202).json(job);
  });

  router.get("/jobs/:id", (req, res) => {
    const job = jobs.get(req.params.id);
    if (!job) return res.status(404).json({ error: "작업을 찾을 수 없어요" });
    res.json(job);
  });

  // ---------- 모델 ----------
  router.post("/models", async (req, res) => {
    const model = await registry.createModel(req.body);
    audit(req, "llm.model.added", { id: model.id, model: model.model, connection: model.connectionId });
    res.status(201).json(model);
  });

  router.put("/models/:id", async (req, res) => {
    const model = await registry.updateModel(req.params.id, req.body);
    audit(req, "llm.model.updated", { id: model.id });
    res.json(model);
  });

  router.delete("/models/:id", async (req, res) => {
    await registry.deleteModel(req.params.id);
    audit(req, "llm.model.removed", { id: req.params.id });
    res.json({ success: true });
  });

  router.post("/models/:id/test", async (req, res) => {
    const prompt = String((req.body && req.body.prompt) || "").slice(0, 4000);
    try {
      res.json({ ok: true, ...(await gateway.testModel(req.params.id, prompt)) });
    } catch (err) {
      if (err.status === 404 && err instanceof registry.RegistryError) throw err;
      res.status(502).json({ ok: false, error: err.message });
    }
  });

  // ---------- 용도별 모델 ----------
  router.put("/routes", async (req, res) => {
    const result = await registry.updateRoutes(req.body);
    audit(req, "llm.routes.updated", result.routes);
    res.json(result);
  });

  // 답변을 누가 할지: 해곰이 고르기(auto) / 직접 정하기(fixed)
  router.put("/routing", async (req, res) => {
    const routing = await registry.updateRouting(req.body);
    audit(req, "llm.routing.updated", { mode: routing.mode, planner: routing.planner || "auto" });
    res.json({ routing, planner: require("./planner").status() });
  });

  // ---------- 사용량 ----------
  router.get("/usage", async (req, res) => {
    // month=1 → 이번 달 1일부터 오늘까지 (요금은 달 단위로 본다)
    const days = req.query.month ? usage.dayOfMonth() : [7, 30, 90].includes(Number(req.query.days)) ? Number(req.query.days) : 7;
    const data = registry.readRegistry();
    const summary = await usage.summarize(days, modelNames(data), modelInfo(data));
    res.json({ ...summary, krwPerUsd: await costRate.get(), daysInMonth: usage.daysInMonth() });
  });

  // 원으로 보여 줄 때 쓰는 환율 — 주인이 고친다 (자동으로 가져오지 않는다: 인터넷이 막힌 사무실도 있다)
  router.put("/usage/rate", async (req, res) => {
    try {
      res.json({ krwPerUsd: await costRate.set(req.body && req.body.krwPerUsd, req.user && req.user.username) });
    } catch (err) {
      res.status(err.status || 500).json({ error: err.message });
    }
  });

  return router;
}

function setupLlm(app) {
  app.use("/api/admin/llm", requireRole("admin"), createAdminRouter());
}

// DB 준비 후 호출: 최초 실행 시 config.json 의 LLM 설정을 옮기고, 사용량 기록을 주기적으로 저장
async function startLlm() {
  try {
    await registry.migrateFromLegacyConfig();
  } catch (err) {
    console.error("[Haegom][llm] 기존 설정 이전 실패:", err.message);
  }
  usage.start();
}

module.exports = {
  setupLlm,
  startLlm,
  generate: gateway.generate,
  chat: gateway.chat,
  describeRoute: gateway.describeRoute,
  embedText: gateway.embedText,
};
