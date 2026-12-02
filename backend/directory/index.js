// ==========================================
// 디렉터리 — 사람과 팀의 "기준 시스템"
//
//   "인프라팀이 누구예요?" 에 어떻게 답할지는 묻는 사람이 누구냐에 달려 있다.
//     IT 담당자      → 그 팀 사람들을 알려줘도 된다
//     일반 사용자    → 사람 이름 대신 요청을 대신 올려 주는 것이 맞다 (티켓 우선)
//
//   그 판단에 쓰는 사실(역할·그룹)과 팀 연락 창구를 어느 시스템에서 가져올지는 고객사마다 다르다.
//   지금은 ServiceNow 가 유일한 제공자지만, IAM 솔루션이 들어오면 그쪽이 더 정확하다.
//   그래서 "사람의 기준" 과 "팀의 기준" 을 관리자가 따로 고를 수 있게 하고,
//   커넥터는 directory 능력(person/team)만 선언하면 후보로 잡힌다.
//
//   ⚠️ 이것은 권한 통제가 아니라 답변 방식(라우팅) 정책이다.
//      무엇을 볼 수 있는지는 docs/permissions.md 의 신원 규칙이 정한다.
// ==========================================
const documents = require("../db/documents");
const store = require("../integrations/store");
const { getConnector } = require("../integrations/connectors");
const outboundContext = require("../security/outboundContext");

const KEY = "directory";
const LOOKUP_TIMEOUT_MS = 15 * 1000;
const CACHE_TTL_MS = 5 * 60 * 1000;
const cache = new Map(); // `person:${email}` → { at, value }

// ServiceNow 에서 IT 담당자를 뜻하는 흔한 역할 — 관리자가 바꿀 수 있다
const DEFAULT_STAFF_ROLES = ["itil", "admin", "sn_incident_write", "sn_request_write"];

function defaults() {
  return { personSource: "", teamSource: "", staffRoles: [...DEFAULT_STAFF_ROLES], staffGroups: [], version: 0, updatedAt: null, updatedBy: null };
}

function list(value, max = 40) {
  const items = Array.isArray(value) ? value : String(value || "").split(/[,\n;]+/);
  return [...new Set(items.map((v) => String(v).trim()).filter(Boolean))].slice(0, max);
}

/** 사람·팀을 조회할 수 있는 연결 (커넥터가 directory 능력을 선언한 것) */
function candidates() {
  return store
    .listIntegrations()
    .filter((integration) => {
      if (!integration.enabled) return false;
      try {
        return Boolean(getConnector(integration.type).directory);
      } catch {
        return false;
      }
    })
    .map((integration) => ({ id: integration.id, name: integration.name, type: integration.type }));
}

function read() {
  const stored = documents.get(KEY, null);
  const base = defaults();
  if (!stored || typeof stored !== "object") return base;
  return {
    ...base,
    personSource: String(stored.personSource || ""),
    teamSource: String(stored.teamSource || ""),
    staffRoles: stored.staffRoles ? list(stored.staffRoles) : base.staffRoles,
    staffGroups: list(stored.staffGroups),
    version: Number(stored.version) || 0,
    updatedAt: stored.updatedAt || null,
    updatedBy: stored.updatedBy || null,
  };
}

function save(input, updatedBy) {
  const body = input || {};
  const available = new Set(candidates().map((c) => c.id));
  const pick = (value) => {
    const id = String(value || "").trim();
    if (!id) return "";
    if (!available.has(id)) {
      const err = new Error("That connection cannot look people up");
      err.status = 400;
      throw err;
    }
    return id;
  };
  const next = {
    personSource: pick(body.personSource),
    teamSource: pick(body.teamSource),
    staffRoles: list(body.staffRoles),
    staffGroups: list(body.staffGroups),
  };
  return documents.mutate(
    KEY,
    (previous) => {
      Object.assign(previous, next, {
        version: (Number(previous.version) || 0) + 1,
        updatedAt: new Date().toISOString(),
        updatedBy: updatedBy || null,
      });
      cache.clear();
      return { ...previous };
    },
    { fallback: defaults, updatedBy }
  );
}

/**
 * 기준 연결을 고른다.
 *   관리자가 정했으면 그것, 아니면 조회할 수 있는 연결 중 첫 번째 (ServiceNow 가 보통 하나뿐)
 */
function sourceFor(kind) {
  const settings = read();
  const wanted = kind === "team" ? settings.teamSource : settings.personSource;
  const available = candidates();
  const chosen = available.find((c) => c.id === wanted) || available[0] || null;
  if (!chosen) return null;
  const integration = store.listIntegrations().find((i) => i.id === chosen.id);
  return integration ? { integration, connector: getConnector(integration.type) } : null;
}

function ctxFor(integration, user) {
  const runtime = store.toRuntime(integration);
  return { integration: runtime, config: runtime.config, secrets: runtime.secrets, user, timeoutMs: LOOKUP_TIMEOUT_MS, identity: { kind: "service" } };
}

async function run(source, fn) {
  const runtime = store.toRuntime(source.integration);
  return outboundContext.run({ tls: runtime.tls }, fn);
}

/**
 * 묻는 사람이 IT 담당자인가.
 * 판단이 불가능하면(기준 시스템 없음·조회 실패) **일반 사용자로 본다** — 모르면 덜 알려주는 쪽.
 */
async function audienceFor(user) {
  const email = (user && user.email) || "";
  if (!email) return { audience: "end_user", reason: "no_email" };

  const cached = cache.get(`person:${email.toLowerCase()}`);
  if (cached && Date.now() - cached.at < CACHE_TTL_MS) return cached.value;

  const settings = read();
  const source = sourceFor("person");
  let verdict = { audience: "end_user", reason: "no_source" };

  if (source && source.connector.directory && source.connector.directory.person) {
    try {
      const found = await run(source, () => source.connector.directory.person(ctxFor(source.integration, user), { email }));
      if (!found) {
        verdict = { audience: "end_user", reason: "not_found", source: source.integration.name };
      } else {
        const roles = (found.roles || []).map((r) => r.toLowerCase());
        const groups = (found.groups || []).map((g) => g.toLowerCase());
        const byRole = settings.staffRoles.find((r) => roles.includes(r.toLowerCase()));
        const byGroup = settings.staffGroups.find((g) => groups.includes(g.toLowerCase()));
        verdict = byRole || byGroup
          ? { audience: "staff", reason: byRole ? `role:${byRole}` : `group:${byGroup}`, person: found, source: source.integration.name }
          : { audience: "end_user", reason: "no_staff_role", person: found, source: source.integration.name };
      }
    } catch (err) {
      console.warn("[Haegom][directory] 사람 조회 실패:", err.message);
      verdict = { audience: "end_user", reason: "lookup_failed", source: source.integration.name };
    }
  }

  cache.set(`person:${email.toLowerCase()}`, { at: Date.now(), value: verdict });
  return verdict;
}

/** 팀 하나 — 구성원은 IT 담당자에게만 */
async function lookupTeam(user, name, { withMembers }) {
  const source = sourceFor("team");
  if (!source || !source.connector.directory || !source.connector.directory.team) return null;
  return run(source, () => source.connector.directory.team(ctxFor(source.integration, user), { name, withMembers }));
}

function describe() {
  const settings = read();
  const available = candidates();
  const effective = (kind) => {
    const source = sourceFor(kind);
    return source ? { id: source.integration.id, name: source.integration.name, type: source.integration.type } : null;
  };
  return {
    ...settings,
    candidates: available,
    effectivePersonSource: effective("person"),
    effectiveTeamSource: effective("team"),
  };
}

/** 연결이 바뀌면 판단 근거도 달라진다 — 설정을 저장할 때와 연동을 고칠 때 비운다 */
function clearCache() {
  cache.clear();
}

module.exports = { KEY, read, save, describe, candidates, audienceFor, lookupTeam, sourceFor, clearCache, DEFAULT_STAFF_ROLES };
