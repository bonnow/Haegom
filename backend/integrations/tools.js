// ==========================================
// 연동 → LLM 도구 목록 만들기 + 도구 실행 (인자 검증, 시간 제한, 실행 기록)
// 도구 이름: <연동 ID>__<동작>  (예: servicenow__search_knowledge)
// ==========================================
const store = require("./store");
const activity = require("./activity");
const { getConnector, actionsOf, describe } = require("./connectors");
const { ConnectorError } = require("./http");
const outboundContext = require("../security/outboundContext");
const identity = require("./identity");
const externalUsers = require("../auth/external");

const TOOL_TIMEOUT_MS = 60 * 1000;
const CALL_TIMEOUT_MS = 30 * 1000;

const { toolName } = require("./toolNames");

function userAllowed(integration, user) {
  const allowed = integration.allowedGroups || [];
  if (!allowed.length) return true;
  const groups = ((user && user.groups) || []).map((g) => String(g).toLowerCase());
  return allowed.some((g) => groups.includes(String(g).toLowerCase()));
}

/**
 * 직원 / 외부(고객사) 경계 — 그룹 설정과 무관한 하드 경계 (auth/external.js)
 *   외부 사용자: `external: true` 로 표시한 액션만. 내부 액션에 "외부면 조건 추가" 를 심는 대신
 *                고객용 액션을 따로 두고 나머지는 목록에도 실행에도 내놓지 않는다.
 *   직원:        `externalOnly: true` 인 고객용 액션은 보이지 않는다 (혼동만 준다)
 *   user 가 없으면(예약 실행·관리자 미리보기) 제한하지 않는다
 */
function allowedForKind(action, user) {
  if (!user) return true;
  if (externalUsers.isExternal(user)) return action.external === true;
  if (user.kind === "employee" && action.externalOnly === true) return false;
  return true;
}

/**
 * 사용자에게 허용된 도구 목록
 * @returns {{ tools: Array<{name, description, parameters}>, byName: Object }}
 */
function buildToolset(user, { integrations } = {}) {
  const list = integrations || store.listIntegrations();
  const tools = [];
  const byName = {};
  // 자격이 없어 뺀 연동 — 모델에게는 주지 않지만, 화면은 "연결하세요" 라고 말할 수 있어야 한다
  const blocked = [];
  for (const integration of list) {
    if (!integration.enabled || !userAllowed(integration, user)) continue;
    // 위임 자격이 없고 통합 계정 폴백도 허용하지 않았다면 도구 자체를 주지 않는다 —
    // 남의 권한으로 읽은 데이터가 나갈 수 있는 경로를 아예 없앤다 (docs/permissions.md)
    if (!identity.usable(integration, user)) {
      const decision = identity.resolve(integration, user);
      blocked.push({ integrationId: integration.id, name: integration.name, type: integration.type, reason: decision.reason, message: decision.message });
      continue;
    }
    let actions;
    try {
      actions = actionsOf(integration);
    } catch {
      continue; // 알 수 없는 유형 (코드에서 커넥터를 뺀 경우)
    }
    const connector = getConnector(integration.type);
    // 저장된 상태를 지금의 기본값 규칙으로 다시 읽는다 (기본값이 바뀐 동작이 예전 값에 묶이지 않게)
    const states = store.normalizeToolStates(integration, integration.tools || {});
    for (const action of actions) {
      const state = states[action.name] || { enabled: true, confirm: action.risk === "write" };
      if (!state.enabled) continue;
      // 직원 / 외부 경계 — 외부 사용자에게는 고객용 액션만
      if (!allowedForKind(action, user)) continue;
      // 모듈별 사용자 제한 (한 연결 안의 일부 모듈만 특정 그룹에게)
      if (connector.allowedFor && !connector.allowedFor(integration, action, user)) continue;
      const name = toolName(integration, action);
      const description = `[${integration.name}] ${describe(action, integration)}`.slice(0, 1000);
      // internal: 해곰의 코드만 부르는 동작 (예: 챙김 장부의 메일 훑어보기) — 답하는 AI 의 도구 목록에는 넣지 않는다
      if (action.internal !== true) tools.push({ name, description, parameters: action.parameters || { type: "object", properties: {} } });
      byName[name] = { name, integration, connector, action, state };
    }
  }
  return { tools, byName, blocked, external: externalUsers.isExternal(user) };
}

// ------------------------------------------
// 인자 검증 (JSON Schema 일부: object / string / integer / number / boolean / array<string>, enum, required)
// ------------------------------------------
function validateArgs(schema, rawArgs) {
  let args = rawArgs;
  if (typeof args === "string") {
    try {
      args = JSON.parse(args || "{}");
    } catch {
      return { errors: ["arguments must be a JSON object"] };
    }
  }
  if (!args || typeof args !== "object" || Array.isArray(args)) args = {};
  const properties = (schema && schema.properties) || {};
  const value = {};
  const errors = [];

  for (const [key, prop] of Object.entries(properties)) {
    let v = args[key];
    if (v === undefined || v === null || v === "") continue;
    switch (prop.type) {
      case "integer":
      case "number": {
        const n = typeof v === "number" ? v : Number(String(v).trim());
        if (!Number.isFinite(n) || (prop.type === "integer" && !Number.isInteger(n))) {
          errors.push(`${key} must be ${prop.type === "integer" ? "a whole number" : "a number"}`);
          continue;
        }
        v = n;
        break;
      }
      case "boolean":
        if (typeof v !== "boolean") {
          if (v === "true" || v === "false") v = v === "true";
          else {
            errors.push(`${key} must be true or false`);
            continue;
          }
        }
        break;
      case "array": {
        const list = Array.isArray(v) ? v : String(v).split(/[,;]\s*/);
        v = list.map((item) => (typeof item === "string" ? item.trim() : String(item))).filter(Boolean).slice(0, 100);
        break;
      }
      default:
        if (typeof v === "object") v = JSON.stringify(v);
        v = String(v);
        if (v.length > 20000) {
          errors.push(`${key} is too long`);
          continue;
        }
    }
    if (prop.enum && !prop.enum.map(String).includes(String(v))) {
      errors.push(`${key} must be one of: ${prop.enum.join(", ")}`);
      continue;
    }
    value[key] = v;
  }
  for (const key of (schema && schema.required) || []) {
    if (value[key] === undefined) errors.push(`${key} is required`);
  }
  return errors.length ? { errors } : { value };
}

function withTimeout(promise, ms, label) {
  let timer;
  return Promise.race([
    promise.finally(() => clearTimeout(timer)),
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new ConnectorError(`${label} took longer than ${Math.round(ms / 1000)} seconds`, { retryable: true })), ms);
    }),
  ]);
}

// 확인 카드에 보여줄 한 줄 요약
function summarize(entry, args) {
  try {
    if (entry.action.summarize) return entry.action.summarize(args, entry.integration);
  } catch {
    // 요약 실패는 무시
  }
  return entry.action.label;
}

/**
 * 도구 실행
 * @returns {Promise<{ok:boolean, result?:any, error?:string, latencyMs:number}>}
 */
async function execute(entry, args, { user, source = "portal", confirmed = null, conversationId = null, skillId = null, skillRunId = null } = {}) {
  const started = Date.now();
  const runtime = store.toRuntime(entry.integration);

  // 누구의 권한으로 부를 것인가 — 정하지 못하면 통합 계정으로 대신 읽지 않고 멈춘다
  const who = identity.forCall(entry.integration, user);
  if (who.denied) {
    const outcome = { ok: false, error: who.denied.message, needsConnection: who.denied.reason, latencyMs: Date.now() - started };
    recordActivity(entry, args, { user, source, confirmed, conversationId, skillId, skillRunId }, outcome, { kind: "denied", actor: who.denied.reason });
    return outcome;
  }

  // 목록에서 뺀 것과 같은 규칙을 실행 때도 — flow 안에서 불리거나 이름을 알고 직접 불러도 막힌다
  if (!allowedForKind(entry.action, user)) {
    const outcome = { ok: false, error: `${entry.action.label} is not available to this person.`, latencyMs: Date.now() - started };
    recordActivity(entry, args, { user, source, confirmed, conversationId, skillId, skillRunId }, outcome, { kind: "denied", actor: "external_boundary" });
    return outcome;
  }
  const connector = entry.connector || null;
  if (connector && connector.allowedFor && !connector.allowedFor(entry.integration, entry.action, user)) {
    const outcome = { ok: false, error: `${entry.action.label} is limited to certain groups in ${entry.integration.name}, and this person is not in them.`, latencyMs: Date.now() - started };
    recordActivity(entry, args, { user, source, confirmed, conversationId, skillId, skillRunId }, outcome, { kind: "denied", actor: "module_groups" });
    return outcome;
  }

  const ctx = {
    integration: runtime,
    config: runtime.config,
    secrets: runtime.secrets,
    user,
    identity: who.identity,
    timeoutMs: CALL_TIMEOUT_MS,
  };
  let outcome;
  try {
    // 공개 인터넷 전용 커넥터(웹 검색)는 사내 주소로 되돌아오지 못하게 한다
    const result = await outboundContext.run({ tls: runtime.tls, publicOnly: entry.connector && entry.connector.publicOnly === true }, () =>
      withTimeout(Promise.resolve().then(() => entry.action.run(ctx, args)), TOOL_TIMEOUT_MS, entry.action.label)
    );
    outcome = { ok: true, result: result === undefined ? { done: true } : result };
  } catch (err) {
    const known = err instanceof ConnectorError || (err && err.status && err.status < 500);
    if (!known) console.error(`[Haegom][integrations] ${entry.name} 실행 오류:`, err);
    outcome = { ok: false, error: known ? err.message : `${entry.action.label} failed unexpectedly (${err && err.message ? err.message : "unknown error"})` };
  }
  outcome.latencyMs = Date.now() - started;
  recordActivity(entry, args, { user, source, confirmed, conversationId, skillId, skillRunId }, outcome, who.identity);
  return outcome;
}

// 어느 신원으로 불렀는지까지 남긴다 — 나중에 "이건 누구 권한으로 읽은 건가" 를 답할 수 있어야 한다
function recordActivity(entry, args, { user, source, confirmed, conversationId, skillId, skillRunId }, outcome, who) {
  activity.record({
    source,
    conversationId,
    user: user ? user.username : null,
    userName: user ? user.displayName : null,
    integrationId: entry.integration.id,
    integrationName: entry.integration.name,
    integrationType: entry.integration.type,
    action: entry.action.name,
    actionLabel: entry.action.label,
    risk: entry.action.risk,
    skillId,
    skillRunId,
    confirmed,
    ok: outcome.ok,
    error: outcome.error,
    latencyMs: outcome.latencyMs,
    arguments: args,
    // 종류만 남긴다 — 누구였는지는 user_name 에 이미 있으므로 이메일을 한 번 더 쌓지 않는다
    identity: who ? `${who.kind}${who.fallbackFrom ? `:fallback-from-${who.fallbackFrom}` : ""}` : null,
  });
}

module.exports = { buildToolset, validateArgs, execute, summarize, toolName, userAllowed, allowedForKind };
