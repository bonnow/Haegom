// ==========================================
// 연동 저장소 (PostgreSQL app_documents 'integrations')
//   integrations — 솔루션 연결 (설정 + 암호화된 인증정보 + 도구별 켜기/확인 설정)
//   agent        — 어시스턴트(에이전트) 동작 설정
// ==========================================
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const documents = require("../db/documents");
const { encryptSecret, decryptSecret } = require("../lib/secrets");
const tlsConfig = require("../security/tls");
const outbound = require("../security/outbound");
const { getConnector, actionsOf } = require("./connectors");

const DOC_KEY = "integrations";
const LEGACY_CONFIG_FILE = process.env.HAEGOM_CONFIG_FILE || path.join(__dirname, "..", "config.json");
const RESERVED_IDS = ["new", "agent", "assistant", "activity", "test", "skill", "skills"];

class StoreError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

const DEFAULT_AGENT = {
  enabled: true,
  instructions: "",
  maxSteps: 6,
  maxResultChars: 8000,
  // What the model is offered as tools
  //   both    — skills and connector actions (the default, matches the old behaviour)
  //   skills  — skills only (recommended: the model picks a whole task, the server runs the steps)
  //   actions — connector actions only (the old behaviour)
  toolMode: "both",
  // 모델에게 도구를 어떻게 보여 줄지
  //   smart — 질문과 가까운 것 몇 개만 (카탈로그가 커져도 프롬프트 크기가 일정)
  //   all   — 전부 (예전 동작; 도구가 20개 안쪽일 때만 권함)
  toolSelection: "smart",
  toolLimit: 12,
};

const TOOL_MODES = ["both", "skills", "actions"];
const TOOL_SELECTION = ["smart", "all"];

function emptyStore() {
  return { version: 1, integrations: [], agent: { ...DEFAULT_AGENT } };
}

function withDefaults(parsed) {
  return { ...emptyStore(), ...(parsed || {}), agent: { ...DEFAULT_AGENT, ...((parsed && parsed.agent) || {}) } };
}

function readStore() {
  return withDefaults(documents.get(DOC_KEY, null));
}

// 잠금 후 수정: fn(store) 가 store 를 바꾸고 결과를 반환
function updateStore(fn) {
  // 연결이 바뀌면 "이 사람이 IT 담당자인가" 의 근거도 달라진다
  try {
    require("../directory").clearCache();
  } catch {
    // 디렉터리 모듈이 아직 없으면 무시
  }
  return documents.mutate(
    DOC_KEY,
    async (draft) => {
      const store = withDefaults(draft);
      const result = await fn(store);
      Object.keys(draft).forEach((k) => delete draft[k]);
      Object.assign(draft, store);
      return result;
    },
    { fallback: emptyStore }
  );
}

function storeExists() {
  return documents.has(DOC_KEY);
}

// ------------------------------------------
// 검증 도우미
// ------------------------------------------
function text(value, max, label, { required = false } = {}) {
  const v = typeof value === "string" ? value.trim() : typeof value === "number" ? String(value) : "";
  if (required && !v) throw new StoreError(`${label} 을(를) 입력해 주세요`);
  if (v.length > max) throw new StoreError(`${label} 은(는) ${max}자 이하여야 해요`);
  return v;
}

function slug(value) {
  const s = String(value || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32);
  return s.length >= 2 && !RESERVED_IDS.includes(s) ? s : `int-${crypto.randomBytes(3).toString("hex")}`;
}

function uniqueId(base, existing) {
  let id = base;
  for (let n = 2; existing.some((item) => item.id === id) || RESERVED_IDS.includes(id); n++) id = `${base}-${n}`;
  return id;
}

function httpUrl(value, label) {
  const raw = text(value, 500, label, { required: true });
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new StoreError(`${label} 은(는) https:// 또는 http:// 로 시작하는 올바른 주소여야 해요`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new StoreError(`${label} 은(는) http:// 또는 https:// 로 시작해야 해요`);
  if (url.username || url.password) throw new StoreError(`${label} 에 아이디나 비밀번호를 넣을 수 없어요`);
  if (url.search) throw new StoreError(`${label} 에 쿼리 문자열(?…)을 넣을 수 없어요`);
  return raw.replace(/\/+$/, "");
}

function fieldVisible(field, config) {
  if (!field.showIf) return true;
  return Object.entries(field.showIf).every(([key, values]) => values.includes(config[key]));
}

function groupList(value) {
  const list = Array.isArray(value) ? value : String(value || "").split(/[,\n]/);
  const seen = new Set();
  const groups = list
    .map((g) => String(g).trim())
    .filter((g) => g && !seen.has(g.toLowerCase()) && seen.add(g.toLowerCase()));
  if (groups.length > 50) throw new StoreError("그룹은 최대 50개까지 돼요");
  groups.forEach((g) => {
    if (g.length > 200) throw new StoreError("그룹 이름은 200자 이하여야 해요");
  });
  return groups;
}

// 연결 설정 정규화 — 커넥터의 fields 정의대로 config / secrets 로 나눠 저장
// 인증 모드: 커넥터가 실제로 할 수 있는 것만 받는다
function authMode(body, existing, type) {
  const identity = require("./identity");
  const requested = body.authMode === undefined ? (existing ? existing.authMode : undefined) : body.authMode;
  const supported = identity.supportedModes(type);
  if (!requested) return supported.includes("service") ? "service" : supported[0];
  if (!supported.includes(requested)) throw new StoreError(`이 연결은 아직 "${requested}" 방식으로 사람마다 따로 읽을 수 없어요`);
  return requested;
}

function normalizeIntegration(input, existing) {
  const body = input || {};
  const type = existing ? existing.type : text(body.type, 40, "Integration type", { required: true });
  const connector = getConnector(type);
  const configIn = body.config || {};
  const secretsIn = body.secrets || {};
  const clearSecrets = Array.isArray(body.clearSecrets) ? body.clearSecrets : [];

  const config = {};
  // 1차: select/boolean 값 먼저 결정 (showIf 판단용)
  for (const field of connector.fields) {
    if (field.type === "select") {
      const value = configIn[field.key] !== undefined ? configIn[field.key] : existing && existing.config[field.key] !== undefined ? existing.config[field.key] : field.default;
      const allowed = field.options.map((o) => o.value);
      config[field.key] = allowed.includes(value) ? value : field.default || allowed[0];
    }
  }

  const secrets = {};
  for (const field of connector.fields) {
    if (field.type === "select") continue;
    const visible = fieldVisible(field, config);
    if (field.type === "secret") {
      let incoming = typeof secretsIn[field.key] === "string" ? secretsIn[field.key].trim() : "";
      if (incoming && field.pem) incoming = tlsConfig.normalizePem(incoming);
      let stored = existing && existing.secrets ? existing.secrets[field.key] || "" : "";
      if (clearSecrets.includes(field.key)) stored = "";
      if (incoming) {
        if (incoming.length > 8192) throw new StoreError(`${field.label} 이(가) 너무 길어요`);
        if (field.pattern && !new RegExp(field.pattern).test(incoming)) throw new StoreError(field.patternHint || `${field.label} looks invalid`);
        stored = encryptSecret(incoming);
      }
      if (!visible) continue;
      if (field.required && !stored) throw new StoreError(`${field.label} 을(를) 입력해 주세요`);
      if (stored) secrets[field.key] = stored;
      continue;
    }
    if (!visible) continue;
    if (field.type === "boolean") {
      const value = configIn[field.key] !== undefined ? configIn[field.key] : existing && existing.config[field.key] !== undefined ? existing.config[field.key] : field.default;
      config[field.key] = value === true || value === "true";
      continue;
    }
    const raw = configIn[field.key] !== undefined ? configIn[field.key] : existing ? existing.config[field.key] : undefined;
    const provided = typeof raw === "string" ? raw.trim() : raw;
    const value = provided === undefined || provided === null || provided === "" ? field.default : provided;
    if (value === undefined || value === null || value === "") {
      if (field.required) throw new StoreError(`${field.label} 을(를) 입력해 주세요`);
      continue;
    }
    if (field.type === "url") {
      config[field.key] = httpUrl(value, field.label);
      const problem = outbound.transportProblem(config[field.key], field.label);
      if (problem) throw new StoreError(problem);
    } else if (field.pem) {
      const v = tlsConfig.normalizePem(text(value, field.maxLength || 32000, field.label));
      if (v) config[field.key] = v;
    } else {
      const v = text(value, field.maxLength || (field.type === "textarea" ? 4000 : 300), field.label, { required: field.required });
      if (field.pattern && v && !new RegExp(field.pattern).test(v)) throw new StoreError(field.patternHint || `${field.label} looks invalid`);
      config[field.key] = v;
    }
  }

  const integration = {
    id: existing ? existing.id : null,
    type,
    name: text(body.name, 60, "Name", { required: true }),
    enabled: body.enabled === undefined ? (existing ? existing.enabled : true) : Boolean(body.enabled),
    allowedGroups: body.allowedGroups === undefined ? (existing ? existing.allowedGroups : []) : groupList(body.allowedGroups),
    // 누구의 권한으로 읽는가 (docs/permissions.md). 커넥터가 못 하는 모드는 service 로 떨어진다
    authMode: authMode(body, existing, type),
    whenNoDelegated: body.whenNoDelegated === undefined ? (existing ? existing.whenNoDelegated || "hide" : "hide") : body.whenNoDelegated === "service" ? "service" : "hide",
    config,
    secrets,
    tools: existing ? existing.tools : {},
    customActions: existing ? existing.customActions || [] : [],
    primary: existing ? Boolean(existing.primary) : false,
    createdAt: existing ? existing.createdAt : new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  integration.tools = normalizeToolStates(integration, integration.tools);
  const pemProblem = tlsConfig.validatePem({
    caPem: config.tlsCaPem,
    certPem: config.tlsClientCertPem,
    keyPem: secrets.tlsClientKeyPem ? decryptSecret(secrets.tlsClientKeyPem) : "",
  });
  if (pemProblem) throw new StoreError(pemProblem);
  if (Boolean(config.tlsClientCertPem) !== Boolean(secrets.tlsClientKeyPem)) throw new StoreError("클라이언트 인증서에는 인증서와 개인 키가 모두 필요해요");
  return integration;
}

// 도구 켜기/확인 상태 — 새 동작은 기본으로 켜고, 쓰기 동작은 실행 전에 사용자 확인
function normalizeToolStates(integration, states) {
  const result = {};
  for (const action of actionsOf(integration)) {
    const current = (states && states[action.name]) || {};
    const byDefault = action.risk === "write" || action.confirmByDefault === true;
    // 기본값이 바뀐 동작: 관리자가 직접 고른 적이 없으면 새 기본값을 따른다 (예: 인터넷 검색, 2026-12-03 에 확인을 뺐다)
    const stale = action.followDefaultUnlessChosen === true && !current.chosen;
    result[action.name] = {
      enabled: current.enabled === undefined ? true : Boolean(current.enabled),
      // 쓰기는 늘 확인을 받고, 읽기라도 회사 밖으로 나가는 동작은 스스로 확인을 요구할 수 있다
      confirm: current.confirm === undefined || stale ? byDefault : Boolean(current.confirm),
      ...(current.chosen ? { chosen: true } : {}),
    };
  }
  return result;
}

// 실행용 (시크릿 복호화)
function toRuntime(integration) {
  const secrets = {};
  for (const [key, value] of Object.entries(integration.secrets || {})) secrets[key] = decryptSecret(value);
  const config = integration.config || {};
  const tls = config.tlsCaPem || config.tlsClientCertPem ? { caPem: config.tlsCaPem || "", certPem: config.tlsClientCertPem || "", keyPem: secrets.tlsClientKeyPem || "" } : undefined;
  return { ...integration, secrets, tls };
}

function toPublic(integration) {
  const { secrets, ...rest } = integration;
  const secretsSet = {};
  for (const field of getConnector(integration.type).fields.filter((f) => f.type === "secret")) {
    secretsSet[field.key] = Boolean(secrets && secrets[field.key]);
  }
  return { ...rest, secretsSet };
}

// ------------------------------------------
// CRUD
// ------------------------------------------
function listIntegrations() {
  return readStore().integrations;
}

function getIntegration(id) {
  const integration = readStore().integrations.find((i) => i.id === id);
  if (!integration) throw new StoreError("연결을 찾을 수 없어요", 404);
  return integration;
}

function createIntegration(input) {
  const integration = normalizeIntegration(input);
  return updateStore((store) => {
    integration.id = uniqueId(slug(input.id || integration.name), store.integrations);
    if (integration.type === "servicenow" && !store.integrations.some((i) => i.type === "servicenow" && i.primary)) integration.primary = true;
    store.integrations.push(integration);
    return integration;
  });
}

function updateIntegration(id, input) {
  return updateStore((store) => {
    const index = store.integrations.findIndex((i) => i.id === id);
    if (index === -1) throw new StoreError("연결을 찾을 수 없어요", 404);
    const integration = normalizeIntegration(input, store.integrations[index]);
    store.integrations[index] = integration;
    return integration;
  });
}

function deleteIntegration(id) {
  return updateStore((store) => {
    const target = store.integrations.find((i) => i.id === id);
    if (!target) throw new StoreError("연결을 찾을 수 없어요", 404);
    store.integrations = store.integrations.filter((i) => i.id !== id);
    if (target.primary) {
      const next = store.integrations.find((i) => i.type === target.type);
      if (next) next.primary = true;
    }
  });
}

function setEnabled(id, enabled) {
  return updateStore((store) => {
    const integration = store.integrations.find((i) => i.id === id);
    if (!integration) throw new StoreError("연결을 찾을 수 없어요", 404);
    integration.enabled = Boolean(enabled);
    integration.updatedAt = new Date().toISOString();
    return integration;
  });
}

function setPrimary(id) {
  return updateStore((store) => {
    const integration = store.integrations.find((i) => i.id === id);
    if (!integration) throw new StoreError("연결을 찾을 수 없어요", 404);
    if (integration.type !== "servicenow") throw new StoreError("티켓 도우미는 ServiceNow 연결만 쓸 수 있어요");
    store.integrations.forEach((i) => {
      if (i.type === integration.type) i.primary = i.id === id;
    });
    return integration;
  });
}

// 도구 설정 저장 (+ REST 동작 정의)
function updateTools(id, input) {
  return updateStore((store) => {
    const integration = store.integrations.find((i) => i.id === id);
    if (!integration) throw new StoreError("연결을 찾을 수 없어요", 404);
    const connector = getConnector(integration.type);
    const body = input || {};
    if (connector.customActions && body.customActions !== undefined) {
      try {
        integration.customActions = connector.normalizeCustomActions(body.customActions);
      } catch (err) {
        throw new StoreError(err.message);
      }
    }
    const incoming = body.tools && typeof body.tools === "object" ? body.tools : {};
    const merged = { ...integration.tools };
    for (const [name, state] of Object.entries(incoming)) {
      // 관리자가 확인 여부를 직접 고른 것은 기억해 둔다 (기본값이 바뀌어도 그 선택을 지킨다)
      merged[name] = { ...(merged[name] || {}), ...(state || {}), ...(state && state.confirm !== undefined ? { chosen: true } : {}) };
    }
    integration.tools = normalizeToolStates(integration, merged);
    integration.updatedAt = new Date().toISOString();
    return integration;
  });
}

// ------------------------------------------
// 어시스턴트 설정
// ------------------------------------------
function getAgentSettings() {
  return readStore().agent;
}

function updateAgentSettings(input) {
  const body = input || {};
  return updateStore((store) => {
    const next = { ...store.agent };
    if (body.enabled !== undefined) next.enabled = Boolean(body.enabled);
    if (body.instructions !== undefined) next.instructions = text(body.instructions, 4000, "Instructions");
    if (body.maxSteps !== undefined) {
      const n = Number(body.maxSteps);
      if (!Number.isInteger(n) || n < 1 || n > 15) throw new StoreError("질문당 동작 횟수는 1에서 15 사이여야 해요");
      next.maxSteps = n;
    }
    if (body.toolSelection !== undefined) {
      if (!TOOL_SELECTION.includes(body.toolSelection)) throw new StoreError(`도구 고르기 방식은 다음 중 하나여야 해요: ${TOOL_SELECTION.join(", ")}`);
      next.toolSelection = body.toolSelection;
    }
    if (body.toolLimit !== undefined) {
      const n = Number(body.toolLimit);
      if (!Number.isInteger(n) || n < 4 || n > 40) throw new StoreError("보여 줄 도구 수는 4에서 40 사이여야 해요");
      next.toolLimit = n;
    }
    if (body.toolMode !== undefined) {
      // 고르는 것을 없앴다 (2026-12-15) — 해곰은 언제나 플로우와 동작을 둘 다 쓴다. 예전 화면이 보내는 값은 받되 "both" 로만 적는다
      if (!TOOL_MODES.includes(body.toolMode)) throw new StoreError(`도구 방식은 다음 중 하나여야 해요: ${TOOL_MODES.join(", ")}`);
      next.toolMode = "both";
    }
    if (body.maxResultChars !== undefined) {
      const n = Number(body.maxResultChars);
      if (!Number.isInteger(n) || n < 1000 || n > 50000) throw new StoreError("동작 결과 크기는 1,000자에서 50,000자 사이여야 해요");
      next.maxResultChars = n;
    }
    store.agent = next;
    return next;
  });
}

// ------------------------------------------
// ServiceNow 티켓 어시스턴트(/api/assist, Data Sync, 필드 매핑) 가 쓰는 연결
// ------------------------------------------
function getServiceNowCredentials() {
  const integration = readStore().integrations.find((i) => i.type === "servicenow" && i.primary) || readStore().integrations.find((i) => i.type === "servicenow");
  if (!integration) return { snInstance: "", snUsername: "", snPassword: "", integrationId: null };
  const runtime = toRuntime(integration);
  return {
    snInstance: runtime.config.instanceUrl || "",
    snUsername: runtime.config.username || "",
    snPassword: runtime.secrets.password || "",
    tls: runtime.tls,
    integrationId: integration.id,
    name: integration.name,
  };
}

// ------------------------------------------
// 최초 실행: config.json 의 ServiceNow 연결정보를 연동으로 옮기고 평문 비밀번호는 지운다
// ------------------------------------------
async function migrateFromLegacyConfig() {
  if (storeExists()) return false;
  const store = emptyStore();
  let legacy = {};
  try {
    legacy = JSON.parse(fs.readFileSync(LEGACY_CONFIG_FILE, "utf8"));
  } catch {
    legacy = {};
  }
  let migrated = false;
  if (legacy.snInstance && legacy.snUsername && legacy.snPassword) {
    let instanceUrl = "";
    try {
      instanceUrl = httpUrl(legacy.snInstance, "Instance URL");
    } catch {
      instanceUrl = "";
    }
    if (instanceUrl) {
      const integration = {
        id: "servicenow",
        type: "servicenow",
        name: "ServiceNow",
        enabled: true,
        allowedGroups: [],
        config: { instanceUrl, username: String(legacy.snUsername), restrictToRequester: true },
        secrets: { password: encryptSecret(String(legacy.snPassword)) },
        tools: {},
        customActions: [],
        primary: true,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      integration.tools = normalizeToolStates(integration, {});
      store.integrations.push(integration);
      migrated = true;
    }
  }
  // 다른 서버가 먼저 만들었으면 아무것도 하지 않음
  if (!(await documents.insertIfMissing(DOC_KEY, store, "config.json"))) return false;

  if (migrated) {
    console.log(`[Haegom][integrations] config.json 의 ServiceNow 연결(${legacy.snInstance})을 연동 설정으로 옮겼습니다 (비밀번호 암호화).`);
    try {
      const { snPassword, ...rest } = legacy;
      void snPassword;
      const tmp = LEGACY_CONFIG_FILE + ".tmp";
      fs.writeFileSync(tmp, JSON.stringify(rest, null, 2), { encoding: "utf8", mode: 0o600 });
      fs.renameSync(tmp, LEGACY_CONFIG_FILE);
      console.log("[Haegom][integrations] config.json 에서 평문 snPassword 를 제거했습니다.");
    } catch (err) {
      console.warn("[Haegom][integrations] config.json 의 snPassword 를 지우지 못했습니다 — 직접 지워 주세요:", err.message);
    }
  }
  return migrated;
}

module.exports = {
  StoreError,
  DEFAULT_AGENT,
  TOOL_MODES,
  readStore,
  storeExists,
  listIntegrations,
  getIntegration,
  createIntegration,
  updateIntegration,
  deleteIntegration,
  setEnabled,
  setPrimary,
  updateTools,
  normalizeIntegration,
  normalizeToolStates,
  toRuntime,
  toPublic,
  getAgentSettings,
  updateAgentSettings,
  getServiceNowCredentials,
  migrateFromLegacyConfig,
  fieldVisible,
  normalizeToolStates,
};
