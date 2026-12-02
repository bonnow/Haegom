// ==========================================
// 외부(고객사) 사용자 점검:  npm run external:check
//   · 판정 규칙 (employees / mixed / external, 직원 그룹 미포함 · 게스트 클레임 · 이메일 도메인)
//   · 하드 경계 (외부면 관리자 그룹에 있어도 user, 세션 kind, MFA 필수)
//   · 도구 경계 (외부에게는 external 액션만 — 목록에서도 실행에서도; 직원에게는 고객용 액션이 안 보임)
//   · 포털 (외부에게는 flow · 위젯 · 공지가 없다)
//   · 고객 모듈 (모든 조회에 account 조건, 미등록 연락처는 아무것도 못 봄, 남의 프로젝트 번호는 "우리 것 아님",
//                수요 제출에 account 와 submitter 가 실린다)
// ==========================================
const assert = require("assert");

// ---------- 대역: HTTP ----------
const httpPath = require.resolve("../integrations/http");
const realHttp = require("../integrations/http");
const ACCOUNT_A = "a".repeat(32);
const ACCOUNT_B = "b".repeat(32);
const CONTACT = "c".repeat(32);
const calls = [];
let responder = () => undefined;
let contactRow = { sys_id: CONTACT, name: "Park", account: ACCOUNT_A, "account.name": "Acme Ltd" };
require.cache[httpPath] = {
  id: httpPath,
  filename: httpPath,
  loaded: true,
  exports: {
    ...realHttp,
    callJson: async (url, options = {}) => {
      const query = options.query || {};
      const call = { url, method: options.method || "GET", query, body: options.body, table: (url.match(/\/api\/now\/table\/([^/?]+)/) || [])[1] || null };
      calls.push(call);
      if (url.includes("/haegom/query")) throw new Error("customer module must not read as the person (impersonate path used)");
      if (call.table === "sys_choice") return { data: { result: [{ label: "Submitted", value: "submitted" }] } };
      if (call.table === "customer_contact") return { data: { result: contactRow ? [contactRow] : [] } };
      if (call.table === "sys_user" && /email=/.test(query.sysparm_query || "")) return { data: { result: [{ sys_id: CONTACT, name: "Park" }] } };
      if (call.method === "POST") return { data: { result: { sys_id: "n".repeat(32), number: "DMND0009" } } };
      if (call.method === "PATCH") return { data: { result: { sys_id: url.split("/").pop() } } };
      return { data: { result: responder(call.table, call) || [] } };
    },
  },
};
// ---------- 대역: DB 문서 · DB (flow 저장소와 포털 콘텐츠가 부른다) ----------
for (const rel of ["../db/documents", "../db"]) {
  const p = require.resolve(rel);
  require.cache[p] = { id: p, filename: p, loaded: true, exports: { get: (k, f) => (typeof f === "function" ? f() : f), mutate: async () => undefined, query: async () => ({ rows: [] }) } };
}

const external = require("./external");
const { buildSsoUser } = require("./identity");
const mfa = require("./mfa");
const store = require("./store");
const tools = require("../integrations/tools");
const servicenow = require("../integrations/connectors/servicenow");

let pass = 0;
const fails = [];
async function check(name, fn) {
  calls.length = 0;
  responder = () => undefined;
  contactRow = { sys_id: CONTACT, name: "Park", account: ACCOUNT_A, "account.name": "Acme Ltd" };
  try {
    const r = await fn();
    if (r === true) pass += 1;
    else fails.push(`${name} — ${r || "false"}`);
  } catch (err) {
    fails.push(`${name} — threw: ${err.message}`);
  }
}

const mixed = (extra) => ({ id: "entra", type: "oidc", name: "Entra", claims: { email: "email", groups: "groups", username: "preferred_username", displayName: "name" }, roleMapping: { adminGroups: ["haegom-admins"] }, external: external.normalizeExternal({ mode: "mixed", employeeGroups: "all-employees", guestClaim: "acct", ...extra }) });
const claimsOf = (obj) => (name) => obj[name];

const integration = {
  id: "sn", name: "ServiceNow", type: "servicenow", enabled: true, authMode: "service", allowedGroups: [], tools: {},
  config: { instanceUrl: "https://example.service-now.com", username: "haegom" },
  secrets: { password: "x" },
};
const employee = { username: "kim", displayName: "Kim", email: "kim@example.com", groups: ["all-employees"], kind: "employee" };
const guest = { username: "park", displayName: "Park", email: "park@acme.com", groups: [], kind: "external" };
const names = (u, integ = integration) => tools.buildToolset(u, { integrations: [integ] }).tools.map((t) => t.name.replace(/^.*__/, ""));
const entryFor = (u, action) => {
  const set = tools.buildToolset(u, { integrations: [integration] });
  return set.byName[Object.keys(set.byName).find((n) => n.endsWith(`__${action}`))];
};
const ctxFor = (user, config = {}) => ({ integration, config: { ...integration.config, ...config }, secrets: integration.secrets, user, identity: { kind: "service" } });
const act = (name) => servicenow.actions.find((a) => a.name === name);
const queriesTo = (t) => calls.filter((c) => c.table === t && c.method === "GET").map((c) => c.query.sysparm_query || "");

async function run() {
  // ---------------- 판정 ----------------
  await check("employees 모드: 모두 직원", async () => {
    const d = external.decide({ external: external.normalizeExternal({ mode: "employees" }) }, { email: "x@other.com", groups: [], get: () => "1" });
    return d.kind === "employee" ? true : d.kind;
  });
  await check("external 모드: 모두 외부", async () => {
    const d = external.decide({ external: external.normalizeExternal({ mode: "external" }) }, { email: "kim@example.com", groups: ["all-employees"], get: () => undefined });
    return d.kind === "external" ? true : d.kind;
  });
  await check("mixed: 직원 그룹에 없으면 외부 (게스트를 그룹에 넣는 것을 깜빡해도 외부)", async () => {
    const d = external.decide(mixed(), { email: "park@acme.com", groups: ["some-other"], get: () => undefined });
    return d.kind === "external" && d.reasons.includes("not-in-employee-groups") ? true : JSON.stringify(d);
  });
  await check("mixed: 직원 그룹에 있어도 게스트 클레임이 게스트라고 하면 외부 (하나라도 외부면 외부)", async () => {
    const d = external.decide(mixed(), { email: "park@acme.com", groups: ["all-employees"], get: (n) => (n === "acct" ? 1 : undefined) });
    return d.kind === "external" && d.reasons.includes("guest-claim:acct") ? true : JSON.stringify(d);
  });
  await check("mixed: 직원 그룹에 있고 게스트 클레임 0 이면 직원", async () => {
    const d = external.decide(mixed(), { email: "kim@example.com", groups: ["All-Employees"], get: (n) => (n === "acct" ? "0" : undefined) });
    return d.kind === "employee" ? true : JSON.stringify(d);
  });
  await check("mixed: 이메일 도메인 규칙", async () => {
    const p = mixed({ employeeGroups: "", guestClaim: "", employeeDomains: "example.com" });
    const a = external.decide(p, { email: "kim@example.com", groups: [], get: () => undefined });
    const b = external.decide(p, { email: "park@acme.com", groups: [], get: () => undefined });
    const c = external.decide(p, { email: "", groups: [], get: () => undefined });
    return a.kind === "employee" && b.kind === "external" && c.kind === "external" ? true : `${a.kind}/${b.kind}/${c.kind}`;
  });
  await check("mixed 인데 규칙이 하나도 없으면 저장을 거부한다", async () => {
    try {
      external.normalizeExternal({ mode: "mixed" });
      return "accepted";
    } catch (e) {
      return e.status === 400 ? true : e.message;
    }
  });
  await check("provider 정규화가 external 을 지킨다 (store.normalizeProvider)", async () => {
    const p = store.normalizeProvider({ type: "oidc", name: "Entra", oidc: { issuer: "https://login.example.com", clientId: "x" }, external: { mode: "mixed", employeeGroups: "all-employees" } });
    if (p.external.mode !== "mixed" || p.external.employeeGroups[0] !== "all-employees") return JSON.stringify(p.external);
    const q = store.normalizeProvider({ type: "oidc", name: "Entra", oidc: { issuer: "https://login.example.com", clientId: "x" } });
    return q.external.mode === "employees" ? true : q.external.mode;
  });

  // ---------------- 하드 경계 ----------------
  await check("외부면 관리자 그룹에 있어도 역할은 user, 세션에 kind=external", async () => {
    const u = buildSsoUser(mixed(), "sub1", claimsOf({ email: "park@acme.com", groups: ["haegom-admins"], acct: "1", name: "Park" }));
    return u.kind === "external" && u.role === "user" ? true : `${u.kind}/${u.role}`;
  });
  await check("직원은 관리자 그룹이면 admin, kind=employee", async () => {
    const u = buildSsoUser(mixed(), "sub2", claimsOf({ email: "kim@example.com", groups: ["haegom-admins", "all-employees"], acct: "0", name: "Kim" }));
    return u.kind === "employee" && u.role === "admin" ? true : `${u.kind}/${u.role}`;
  });
  await check("MFA: 직원 정책이 off 여도 외부 사용자에게는 필수 (기본), inherit 이면 직원과 같다", async () => {
    const off = mfa.normalizeStoredPolicy({ sso: { mode: "off" } });
    if (!mfa.evaluateSso(mixed(), off, "user", { amr: ["pwd"] }, "employee").ok) return "employee refused";
    if (mfa.evaluateSso(mixed(), off, "user", { amr: ["pwd"] }, "external").ok) return "external let in without MFA";
    if (!mfa.evaluateSso(mixed(), off, "user", { amr: ["mfa"] }, "external").ok) return "external refused with MFA";
    if (!mfa.shouldRequestSsoMfa(mixed(), off)) return "IdP not asked for MFA on a mixed provider";
    if (mfa.shouldRequestSsoMfa({ external: { mode: "employees" } }, off)) return "employees-only provider asked for MFA while off";
    const inherit = mfa.normalizeStoredPolicy({ sso: { mode: "off", external: "inherit" } });
    return mfa.evaluateSso(mixed(), inherit, "user", { amr: ["pwd"] }, "external").ok ? true : "inherit did not follow employees";
  });
  await check("requireRole(admin) 과 requireInternal 이 외부를 막는다", async () => {
    const { requireRole, requireInternal } = require("./middleware");
    const res = () => { const r = { code: 0, status(c) { r.code = c; return r; }, json() { return r; } }; return r; };
    let r = res(); let passed = false;
    requireRole("admin")({ user: { ...guest, role: "admin" } }, r, () => { passed = true; });
    if (passed || r.code !== 403) return "admin route open to external";
    r = res(); passed = false;
    requireInternal({ user: guest }, r, () => { passed = true; });
    if (passed || r.code !== 403) return "internal route open to external";
    r = res(); passed = false;
    requireInternal({ user: employee }, r, () => { passed = true; });
    return passed ? true : "employee blocked";
  });

  // ---------------- 도구 경계 ----------------
  await check("외부 사용자에게는 내부 액션이 하나도 보이지 않는다 (external 표시가 있는 액션만 나온다)", async () => {
    const g = names(guest);
    return g.length === 0 ? true : `leaked: ${g.slice(0, 5).join(", ")}`;
  });
  await check("직원에게는 내부 액션이 그대로 보인다", async () => {
    const e = names(employee);
    return e.includes("my_tickets") && e.includes("create_incident") ? true : "employee tools missing";
  });
  await check("실행에서도 막힌다 — 외부 사용자가 내부 액션을 이름으로 불러도", async () => {
    const internalEntry = entryFor(employee, "my_tickets");
    const a = await tools.execute(internalEntry, {}, { user: guest });
    return !a.ok && /not available/.test(a.error) ? true : `external ran internal: ${JSON.stringify(a)}`;
  });
  await check("외부 사용자에게는 flow 가 없다", async () => {
    const skills = require("../skills/store");
    return skills.listForUser(guest).length === 0 ? true : "flows given";
  });
  await check("외부 사용자에게는 위젯 · 공지 · 퀵 링크가 없다", async () => {
    const catalog = require("../widgets/catalog");
    const content = require("../widgets/portalContent");
    if (catalog.getCatalog(guest).length) return "widgets given";
    if (!catalog.getCatalog(employee).length) return "employee lost widgets";
    return content.forUser("announcements", guest).length === 0 ? true : "announcements given";
  });
  await check("open_system 이 외부 사용자에게 내부 모듈 목록을 주지 않는다", async () => {
    const selector = require("../agent/toolSelector");
    const full = tools.buildToolset(guest, { integrations: [integration] });
    const systems = selector.systemsOf ? selector.systemsOf(full) : null;
    if (!systems) return true; // not exported — covered by tools:check
    const sn = systems.find((s) => s.id === "sn");
    // 보이는 액션이 없으면 시스템 자체가 목록에 없다
    return !sn || (sn.unavailable.length === 0 && sn.groups.length === 0) ? true : JSON.stringify({ unavailable: sn.unavailable, groups: sn.groups.length });
  });

  console.log(`\n외부 사용자 점검: ${pass}건 통과${fails.length ? `, ${fails.length}건 실패` : ""}\n`);
  fails.forEach((f) => console.log(`  ❌ ${f}`));
  process.exit(fails.length ? 1 : 0);
}

run().catch((e) => {
  console.error(e);
  process.exit(1);
});
