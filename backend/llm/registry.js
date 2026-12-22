// ==========================================
// LLM 레지스트리 (PostgreSQL app_documents 'llm.registry')
//   connections — 모델 연결 (내장 Ollama, GPU 서버, OpenAI 호환 API, Anthropic, Gemini, Azure OpenAI)
//   models      — 연결에 있는 모델 중 Haegom 에서 쓰도록 등록한 것 (+ 토큰 단가)
//   routes      — 용도별 기본 모델 (chat: 답변 생성, embedding: 벡터 검색/동기화) + 예비 모델
// ==========================================
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const documents = require("../db/documents");
const { encryptSecret, decryptSecret } = require("../lib/secrets");
const tlsConfig = require("../security/tls");
const outbound = require("../security/outbound");
const { getProvider } = require("./providers");
const { DEFAULT_API_VERSION } = require("./providers/azure-openai");

const DOC_KEY = "llm.registry";
const LEGACY_CONFIG_FILE = process.env.HAEGOM_CONFIG_FILE || path.join(__dirname, "..", "config.json");

const PURPOSES = {
  chat: { label: "해곰의 답변", capability: "chat" },
  embedding: { label: "임베딩 (검색 · 동기화)", capability: "embedding" },
};
const CAPABILITIES = ["chat", "embedding"];
const ID_RE = /^[a-z0-9][a-z0-9-]{1,40}$/;

class RegistryError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

function emptyRegistry() {
  return {
    connections: [],
    models: [],
    routes: {
      chat: { modelId: null, fallbackModelId: null },
      embedding: { modelId: null, fallbackModelId: null, changedAt: null },
    },
    // 답변을 누가 할지: "auto" = 해곰이 질문마다 고른다 (llm/router.js), "fixed" = routes.chat 의 기본 · 예비 모델
    routing: { mode: "auto" },
  };
}

function withDefaults(parsed) {
  const base = emptyRegistry();
  return {
    ...base,
    ...(parsed || {}),
    routes: { ...base.routes, ...((parsed && parsed.routes) || {}) },
    routing: { ...base.routing, ...((parsed && parsed.routing) || {}) },
  };
}

function readRegistry() {
  return withDefaults(documents.get(DOC_KEY, null));
}

// 잠금 후 수정: fn(registry) 가 registry 를 바꾸고 결과를 반환
function updateRegistry(fn) {
  return documents.mutate(
    DOC_KEY,
    async (draft) => {
      const registry = withDefaults(draft);
      const result = await fn(registry);
      Object.keys(draft).forEach((k) => delete draft[k]);
      Object.assign(draft, registry);
      return result;
    },
    { fallback: emptyRegistry }
  );
}

function registryExists() {
  return documents.has(DOC_KEY);
}

// ------------------------------------------
// 검증 도우미
// ------------------------------------------
function text(value, max, label, { required = false } = {}) {
  const v = typeof value === "string" ? value.trim() : "";
  if (required && !v) throw new RegistryError(`${label} 을(를) 입력해 주세요`);
  if (v.length > max) throw new RegistryError(`${label} 은(는) ${max}자 이하여야 해요`);
  return v;
}

function slug(value) {
  const s = String(value || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32);
  return s.length >= 2 ? s : crypto.randomBytes(3).toString("hex");
}

function uniqueId(base, existing) {
  let id = base;
  for (let n = 2; existing.some((item) => item.id === id); n++) id = `${base}-${n}`;
  return id;
}

function httpUrl(value, label, example) {
  const raw = text(value, 300, label, { required: true });
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new RegistryError(`${label} 은(는) 올바른 주소여야 해요. 예: ${example}`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new RegistryError(`${label} 은(는) http:// 또는 https:// 로 시작해야 해요`);
  if (url.username || url.password) throw new RegistryError(`${label} 에 아이디나 비밀번호를 넣을 수 없어요. API 키 칸을 쓰세요`);
  if (url.search) throw new RegistryError(`${label} 에 쿼리 문자열(?…)을 넣을 수 없어요. 키는 API 키 칸에 넣으세요`);
  return raw.replace(/\/+$/, "");
}

// 사내망 주소인지 추정 (외부 전송 여부 기본값). 관리자가 화면에서 바꿀 수 있음
function looksInternal(baseUrl) {
  let host;
  try {
    host = new URL(baseUrl).hostname.toLowerCase().replace(/^\[|\]$/g, "");
  } catch {
    return false;
  }
  if (host.includes(":")) return host === "::1" || /^f[cd][0-9a-f]{2}:/.test(host) || /^fe80:/.test(host); // IPv6
  if (host === "localhost" || !host.includes(".") || /\.(local|internal|corp|lan|intranet|home\.arpa)$/.test(host)) return true;
  const ipv4 = host.match(/^(\d+)\.(\d+)\.\d+\.\d+$/);
  if (ipv4) {
    const [a, b] = [Number(ipv4[1]), Number(ipv4[2])];
    return a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254) || (a === 100 && b >= 64 && b <= 127);
  }
  return false;
}

// 프롬프트(티켓 내용 포함)가 회사 밖으로 나가는 연결인지
function isExternal(connection) {
  const provider = getProvider(connection.type);
  if (provider.external === "always") return true;
  if (typeof connection.external === "boolean") return connection.external;
  return !looksInternal(connection.baseUrl);
}

// ------------------------------------------
// 서버(connection)
// ------------------------------------------
function normalizeConnection(input, existing) {
  const body = input || {};
  const type = existing ? existing.type : text(body.type, 40, "Provider") || "ollama";
  const provider = getProvider(type);
  const timeoutSeconds = body.timeoutSeconds === undefined ? (existing ? existing.timeoutSeconds : 120) : Number(body.timeoutSeconds);
  if (!Number.isInteger(timeoutSeconds) || timeoutSeconds < 5 || timeoutSeconds > 1800) {
    throw new RegistryError("대기 시간은 5초에서 1800초 사이여야 해요");
  }
  const apiKeyInput = typeof body.apiKey === "string" ? body.apiKey.trim() : "";
  let apiKey = existing ? existing.apiKey : "";
  if (body.clearApiKey === true) apiKey = "";
  else if (apiKeyInput) {
    if (apiKeyInput.length > 4096 || /\s/.test(apiKeyInput)) throw new RegistryError("API 키가 올바르지 않아 보여요 (공백 없이, 최대 4096자)");
    apiKey = encryptSecret(apiKeyInput);
  }
  if (provider.apiKey === "required" && !apiKey) throw new RegistryError(`${provider.label} 은(는) API 키가 필요해요`);

  const baseUrlInput = typeof body.baseUrl === "string" && body.baseUrl.trim() ? body.baseUrl : provider.defaultBaseUrl;
  const baseUrl = httpUrl(baseUrlInput, provider.baseUrlLabel || "Base URL", provider.baseUrlPlaceholder || provider.defaultBaseUrl);

  const connection = {
    id: existing ? existing.id : null,
    type,
    name: text(body.name, 60, "Name", { required: true }),
    baseUrl,
    apiKey,
    timeoutSeconds,
  };

  if (provider.apiVersion) {
    const version = text(body.apiVersion, 40, "API version") || (existing && existing.apiVersion) || DEFAULT_API_VERSION;
    if (!/^(v1|\d{4}-\d{2}-\d{2}(-preview)?)$/.test(version)) {
      throw new RegistryError('API 버전은 2024-10-21, 2025-01-01-preview, v1 같은 형식이어야 해요');
    }
    connection.apiVersion = version;
  }

  if (provider.external === "always") {
    connection.external = true;
  } else if (typeof body.external === "boolean") {
    connection.external = body.external;
  } else if (existing && typeof existing.external === "boolean") {
    connection.external = existing.external;
  } else {
    connection.external = !looksInternal(baseUrl);
  }

  // 전송 암호화 정책: http:// 는 예외로 등록된 호스트만 (저장 시점에 바로 알려준다)
  const transportProblem = outbound.transportProblem(baseUrl, connection.name);
  if (transportProblem) throw new RegistryError(transportProblem);

  // 연결별 TLS: 사내 CA (공개 인증서라 평문), 클라이언트 인증서 + 개인 키 (키는 암호화 저장)
  const pick = (key) => (body[key] !== undefined ? tlsConfig.normalizePem(body[key]) : existing ? existing[key] || "" : "");
  const tlsCaPem = pick("tlsCaPem");
  const tlsClientCertPem = pick("tlsClientCertPem");
  let tlsClientKey = existing ? existing.tlsClientKey || "" : "";
  if (body.clearTlsClientKey === true) tlsClientKey = "";
  const keyInput = typeof body.tlsClientKeyPem === "string" ? tlsConfig.normalizePem(body.tlsClientKeyPem) : "";
  if ((tlsCaPem + tlsClientCertPem + keyInput).length > 64 * 1024) throw new RegistryError("인증서가 너무 커요 (최대 64 KB)");
  const pemProblem = tlsConfig.validatePem({ caPem: tlsCaPem, certPem: tlsClientCertPem, keyPem: keyInput || (tlsClientKey ? decryptSecret(tlsClientKey) : "") });
  if (pemProblem) throw new RegistryError(pemProblem);
  if (keyInput) tlsClientKey = encryptSecret(keyInput);
  if (Boolean(tlsClientCertPem) !== Boolean(tlsClientKey)) throw new RegistryError("클라이언트 인증서에는 인증서와 개인 키가 모두 필요해요");
  if (tlsCaPem) connection.tlsCaPem = tlsCaPem;
  if (tlsClientCertPem) connection.tlsClientCertPem = tlsClientCertPem;
  if (tlsClientKey) connection.tlsClientKey = tlsClientKey;
  return connection;
}

// 어댑터에 넘길 실행용 객체 (시크릿 복호화)
function toRuntimeConnection(connection) {
  const { tlsCaPem, tlsClientCertPem, tlsClientKey, ...rest } = connection;
  const tls = tlsCaPem || tlsClientCertPem ? { caPem: tlsCaPem || "", certPem: tlsClientCertPem || "", keyPem: tlsClientKey ? decryptSecret(tlsClientKey) : "" } : undefined;
  return {
    ...rest,
    apiKey: decryptSecret(connection.apiKey),
    timeoutMs: connection.timeoutSeconds * 1000,
    tls,
  };
}

function toPublicConnection(connection) {
  const { apiKey, tlsClientKey, ...rest } = connection;
  let transport = null;
  try {
    transport = outbound.transportProblem(connection.baseUrl, connection.name);
  } catch {
    transport = null;
  }
  return { ...rest, external: isExternal(connection), hasApiKey: Boolean(apiKey), hasTlsClientKey: Boolean(tlsClientKey), transportProblem: transport };
}

function createConnection(input) {
  const connection = normalizeConnection(input);
  return updateRegistry((registry) => {
    connection.id = uniqueId(slug(connection.name), registry.connections);
    registry.connections.push(connection);
    return connection;
  });
}

function updateConnection(id, input) {
  return updateRegistry((registry) => {
    const index = registry.connections.findIndex((c) => c.id === id);
    if (index === -1) throw new RegistryError("연결을 찾을 수 없어요", 404);
    const connection = normalizeConnection(input, registry.connections[index]);
    registry.connections[index] = connection;
    return connection;
  });
}

function deleteConnection(id) {
  return updateRegistry((registry) => {
    if (!registry.connections.some((c) => c.id === id)) throw new RegistryError("연결을 찾을 수 없어요", 404);
    const inUse = registry.models.filter((m) => m.connectionId === id);
    if (inUse.length) {
      throw new RegistryError(`먼저 이 연결의 모델을 삭제해 주세요: ${inUse.map((m) => m.displayName).join(", ")}`);
    }
    registry.connections = registry.connections.filter((c) => c.id !== id);
  });
}

function getConnection(id) {
  const connection = readRegistry().connections.find((c) => c.id === id);
  if (!connection) throw new RegistryError("연결을 찾을 수 없어요", 404);
  return connection;
}

// ------------------------------------------
// 모델
// ------------------------------------------
function normalizeModel(input, registry, existing) {
  const body = input || {};
  const connectionId = existing ? existing.connectionId : text(body.connectionId, 60, "Connection", { required: true });
  const connection = registry.connections.find((c) => c.id === connectionId);
  if (!connection) throw new RegistryError("연결을 골라 주세요");
  const provider = getProvider(connection.type);
  const nameLabel = provider.modelLabel && provider.modelLabel !== "Model" ? provider.modelLabel : "Model name";

  const modelName = existing ? existing.model : text(body.model, 200, nameLabel, { required: true });
  if (!/^[\w.:/@+-]+$/.test(modelName)) throw new RegistryError(`${nameLabel} 에는 영문, 숫자와 . : / @ + - _ 만 쓸 수 있어요`);

  const capabilities = Array.isArray(body.capabilities) ? body.capabilities.filter((c) => CAPABILITIES.includes(c)) : [];
  if (capabilities.length === 0) throw new RegistryError("쓰임새를 하나 이상 골라 주세요: 답변 또는 임베딩");
  const unsupported = capabilities.filter((c) => !provider.capabilities.includes(c));
  if (unsupported.includes("embedding")) throw new RegistryError(`${provider.label} 모델은 임베딩에 쓸 수 없어요`);
  if (unsupported.length) throw new RegistryError(`${provider.label} 모델은 ${unsupported.join(", ")} 에 쓸 수 없어요`);

  const optionsIn = body.options || {};
  const options = {};
  if (present(optionsIn.temperature)) {
    const t = Number(optionsIn.temperature);
    if (!Number.isFinite(t) || t < 0 || t > 2) throw new RegistryError("Temperature 는 0에서 2 사이여야 해요");
    options.temperature = t;
  }
  if (present(optionsIn.maxOutputTokens)) {
    const n = Number(optionsIn.maxOutputTokens);
    if (!Number.isInteger(n) || n < 1 || n > 1000000) throw new RegistryError("최대 출력 토큰은 1에서 1,000,000 사이의 정수여야 해요");
    options.maxOutputTokens = n;
  }
  // 아래 두 옵션은 Ollama 전용
  if (provider.features.localOptions && present(optionsIn.numCtx)) {
    const n = Number(optionsIn.numCtx);
    if (!Number.isInteger(n) || n < 256 || n > 1048576) throw new RegistryError("컨텍스트 길이는 256에서 1,048,576 토큰 사이여야 해요");
    options.numCtx = n;
  }
  const keepAlive = provider.features.localOptions ? text(optionsIn.keepAlive, 20, "Keep alive") : "";
  if (keepAlive) {
    if (!/^(-1|0|\d+[smh]?)$/.test(keepAlive)) throw new RegistryError("메모리 유지 시간은 5m, 1h, 0, -1 같은 형식이어야 해요");
    options.keepAlive = keepAlive;
  }

  return {
    id: existing ? existing.id : null,
    connectionId,
    model: modelName,
    displayName: text(body.displayName, 60, "Display name") || modelName,
    capabilities,
    options,
    pricing: normalizePricing(body.pricing),
    createdAt: existing ? existing.createdAt : new Date().toISOString(),
  };
}

function present(value) {
  return value !== undefined && value !== null && value !== "";
}

// 토큰 단가 (USD / 100만 토큰). 비워 두면 비용을 계산하지 않음
function normalizePricing(input) {
  if (!input || (!present(input.inputPerMillion) && !present(input.outputPerMillion))) return null;
  const price = (value, label) => {
    if (!present(value)) return 0;
    const n = Number(value);
    if (!Number.isFinite(n) || n < 0 || n > 10000) throw new RegistryError(`${label} 가격은 100만 토큰당 0에서 10,000 USD 사이여야 해요`);
    return Math.round(n * 1e6) / 1e6;
  };
  return {
    currency: "USD",
    inputPerMillion: price(input.inputPerMillion, "Input"),
    outputPerMillion: price(input.outputPerMillion, "Output"),
  };
}

function costOf(pricing, promptTokens, completionTokens) {
  if (!pricing) return null;
  return ((promptTokens || 0) * pricing.inputPerMillion + (completionTokens || 0) * pricing.outputPerMillion) / 1e6;
}

function createModel(input) {
  return updateRegistry((registry) => {
    const model = normalizeModel(input, registry);
    if (registry.models.some((m) => m.connectionId === model.connectionId && m.model === model.model)) {
      throw new RegistryError(`${model.model} 은(는) 이 연결에 이미 추가되어 있어요`);
    }
    model.id = uniqueId(slug(model.model), registry.models);
    registry.models.push(model);
    return model;
  });
}

function updateModel(id, input) {
  return updateRegistry((registry) => {
    const index = registry.models.findIndex((m) => m.id === id);
    if (index === -1) throw new RegistryError("모델을 찾을 수 없어요", 404);
    const model = normalizeModel(input, registry, registry.models[index]);
    for (const [purpose, route] of Object.entries(registry.routes)) {
      const used = route.modelId === id || route.fallbackModelId === id;
      if (used && !model.capabilities.includes(PURPOSES[purpose].capability)) {
        throw new RegistryError(`이 모델은 "${PURPOSES[purpose].label}" 에 쓰이고 있어요. 먼저 그곳에서 다른 모델을 골라 주세요.`);
      }
    }
    registry.models[index] = model;
    return model;
  });
}

function deleteModel(id) {
  return updateRegistry((registry) => {
    if (!registry.models.some((m) => m.id === id)) throw new RegistryError("모델을 찾을 수 없어요", 404);
    for (const [purpose, route] of Object.entries(registry.routes)) {
      if (route.modelId === id || route.fallbackModelId === id) {
        throw new RegistryError(`이 모델은 "${PURPOSES[purpose].label}" 에 쓰이고 있어요. 먼저 그곳에서 다른 모델을 골라 주세요.`);
      }
    }
    registry.models = registry.models.filter((m) => m.id !== id);
  });
}

function getModel(id) {
  const model = readRegistry().models.find((m) => m.id === id);
  if (!model) throw new RegistryError("모델을 찾을 수 없어요", 404);
  return model;
}

// ------------------------------------------
// 용도별 라우팅
// ------------------------------------------
function updateRoutes(input) {
  return updateRegistry((registry) => {
    const body = input || {};
    let reindexRequired = false;

    for (const purpose of Object.keys(PURPOSES)) {
      if (!body[purpose]) continue;
      const { capability, label } = PURPOSES[purpose];
      const check = (modelId, role) => {
        if (!modelId) return null;
        const model = registry.models.find((m) => m.id === modelId);
        if (!model) throw new RegistryError(`${label}: ${role} 모델을 찾을 수 없어요`);
        if (!model.capabilities.includes(capability)) throw new RegistryError(`${label}: ${model.displayName} 은(는) 이 쓰임새로 켜져 있지 않아요`);
        return modelId;
      };
      const modelId = check(body[purpose].modelId, "default");
      const fallbackModelId = check(body[purpose].fallbackModelId, "fallback");
      if (!modelId && fallbackModelId) throw new RegistryError(`${label}: 예비 모델보다 기본 모델을 먼저 골라 주세요`);
      if (modelId && modelId === fallbackModelId) throw new RegistryError(`${label}: 예비 모델은 기본 모델과 달라야 해요`);

      const previous = registry.routes[purpose] || {};
      const next = { ...previous, modelId, fallbackModelId };
      if (purpose === "embedding" && previous.modelId && previous.modelId !== modelId) {
        next.changedAt = new Date().toISOString();
        reindexRequired = true;
      }
      registry.routes[purpose] = next;
    }
    return { routes: registry.routes, reindexRequired };
  });
}

/**
 * 답변을 누가 할지 — 해곰이 고르기(auto) / 직접 정하기(fixed)
 * 작업 반장 자리(planner) — "auto" (재 본 모델 중에서 해곰이 고른다) / "off" / 대화 모델 id (llm/planner.js)
 * 준 것만 바꾼다.
 */
function updateRouting(input) {
  const mode = input && input.mode;
  const planner = input && input.planner;
  // defaultModelId — 주인이 AI 목록에서 직접 고른 기본 AI (llm/router.js). 처음 설치가 정한 routes.chat 과 구별한다
  const defaultModelId = input && input.defaultModelId;
  if (mode === undefined && planner === undefined && defaultModelId === undefined) throw new RegistryError("바꿀 것이 없어요");
  if (mode !== undefined && mode !== "auto" && mode !== "fixed") throw new RegistryError("mode 는 'auto' 또는 'fixed' 여야 해요");
  return updateRegistry((registry) => {
    if (planner !== undefined && planner !== "auto" && planner !== "off") {
      const model = registry.models.find((m) => m.id === planner);
      if (!model || !model.capabilities.includes("chat")) throw new RegistryError("작업 반장은 등록된 대화 모델 중에서 골라 주세요");
    }
    if (defaultModelId !== undefined && defaultModelId !== null) {
      const model = registry.models.find((m) => m.id === defaultModelId);
      if (!model || !model.capabilities.includes("chat")) throw new RegistryError("기본 AI 는 등록된 대화 모델 중에서 골라 주세요");
    }
    registry.routing = { ...registry.routing, ...(mode !== undefined ? { mode } : {}), ...(planner !== undefined ? { planner } : {}), ...(defaultModelId !== undefined ? { defaultModelId } : {}), changedAt: new Date().toISOString() };
    return registry.routing;
  });
}

// ------------------------------------------
// 최초 실행: config.json 의 LLM 설정을 레지스트리로 옮김
//   llmProvider "ollama"(또는 없음) → 내장 Ollama 하나로 답변·임베딩
//   그 외(OpenAI 등)                → 답변은 OpenAI 호환 API 연결, 임베딩은 예전처럼 내장 Ollama
// ------------------------------------------
function builtinOllama() {
  return {
    id: "builtin-ollama",
    type: "ollama",
    name: "내장 Ollama",
    baseUrl: "http://127.0.0.1:11434",
    apiKey: "",
    timeoutSeconds: 120,
    external: false,
  };
}

function legacyModel(id, connectionId, modelName, capabilities) {
  return { id, connectionId, model: modelName, displayName: modelName, capabilities, options: {}, pricing: null, createdAt: new Date().toISOString() };
}

async function migrateFromLegacyConfig() {
  if (registryExists()) return false;
  const legacy = readLegacyConfig();
  const registry = emptyRegistry();
  registry.connections.push(builtinOllama());

  if (!legacy.llmProvider || legacy.llmProvider === "ollama") {
    const modelName = legacy.llmModel || "llama3.1";
    const modelId = slug(modelName);
    registry.models.push(legacyModel(modelId, "builtin-ollama", modelName, ["chat", "embedding"]));
    registry.routes.chat.modelId = modelId;
    registry.routes.embedding.modelId = modelId;
    await documents.insertIfMissing(DOC_KEY, registry, "config.json");
    console.log(`[Haegom][llm] config.json 의 Ollama 설정(${modelName})을 AI 모델 설정으로 옮겼습니다.`);
    return true;
  }

  // 예전 코드: customEndpoint(…/chat/completions) 또는 api.openai.com, Bearer apiKey
  let baseUrl = String(legacy.customEndpoint || "").trim().replace(/\/+$/, "").replace(/\/chat\/completions$/i, "");
  if (!baseUrl) baseUrl = "https://api.openai.com/v1";
  try {
    baseUrl = httpUrl(baseUrl, "Base URL", "https://api.openai.com/v1");
  } catch {
    baseUrl = "https://api.openai.com/v1";
  }
  const chatName = String(legacy.llmModel || "gpt-4o-mini");
  const connection = {
    id: "legacy-openai",
    type: "openai",
    name: legacy.customEndpoint ? "OpenAI-compatible API" : "OpenAI",
    baseUrl,
    apiKey: legacy.apiKey ? encryptSecret(String(legacy.apiKey)) : "",
    timeoutSeconds: 120,
  };
  connection.external = !looksInternal(baseUrl);
  registry.connections.push(connection);

  const chatId = uniqueId(slug(chatName), registry.models);
  registry.models.push(legacyModel(chatId, connection.id, /^[\w.:/@+-]+$/.test(chatName) ? chatName : "gpt-4o-mini", ["chat"]));
  registry.models.push(legacyModel(uniqueId("llama3-1", registry.models), "builtin-ollama", "llama3.1", ["chat", "embedding"]));
  registry.routes.chat.modelId = chatId;
  registry.routes.embedding.modelId = registry.models[1].id;
  await documents.insertIfMissing(DOC_KEY, registry, "config.json");
  console.log(`[Haegom][llm] config.json 의 ${legacy.llmProvider} 설정(${chatName})을 AI 모델 설정으로 옮겼습니다. 임베딩은 내장 Ollama(llama3.1)를 씁니다.`);
  return true;
}

function readLegacyConfig() {
  try {
    return JSON.parse(fs.readFileSync(LEGACY_CONFIG_FILE, "utf8"));
  } catch {
    return {};
  }
}

module.exports = {
  PURPOSES,
  CAPABILITIES,
  RegistryError,
  readRegistry,
  registryExists,
  createConnection,
  updateConnection,
  deleteConnection,
  getConnection,
  normalizeConnection,
  toRuntimeConnection,
  toPublicConnection,
  createModel,
  updateModel,
  deleteModel,
  getModel,
  updateRoutes,
  updateRouting,
  costOf,
  isExternal,
  looksInternal,
  migrateFromLegacyConfig,
  readLegacyConfig,
  ID_RE,
};
