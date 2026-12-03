// ==========================================
// 해곰 계정 점검 — 역할 셋, 초대 링크, 비밀번호 재설정, 잠금, 내보내기
//   PostgreSQL 없이 확인하려고 저장소·키·감사로그만 메모리 스텁으로 바꿔 끼우고,
//   실제 express 앱에 auth 라우터를 그대로 올려 HTTP 로 호출한다.
//   실행: npm run people:check
// ==========================================
const assert = require("assert");
const http = require("http");
const path = require("path");

function stub(request, exports) {
  const resolved = require.resolve(request);
  require.cache[resolved] = { id: resolved, filename: resolved, path: path.dirname(resolved), loaded: true, exports, children: [], paths: [] };
}

const documentStore = new Map();
stub("../db/documents", {
  get(key, fallback) {
    return documentStore.has(key) ? structuredClone(documentStore.get(key)) : fallback;
  },
  async mutate(key, fn, options) {
    const draft = documentStore.has(key) ? structuredClone(documentStore.get(key)) : structuredClone((options && options.fallback) || {});
    const value = await fn(draft);
    documentStore.set(key, structuredClone(draft));
    return value;
  },
});
stub("../security/envelope", {
  seal: (context, value) => `enc:${context}:${Buffer.from(String(value)).toString("base64")}`,
  open: (value, context) => {
    const prefix = `enc:${context}:`;
    return String(value).startsWith(prefix) ? Buffer.from(String(value).slice(prefix.length), "base64").toString() : value;
  },
  needsRewrap: () => false,
});
stub("../lib/secrets", {
  encryptSecret: (v) => `enc:${Buffer.from(String(v)).toString("base64")}`,
  decryptSecret: (v) => (String(v).startsWith("enc:") ? Buffer.from(String(v).slice(4), "base64").toString() : v),
  isEncrypted: (v) => String(v).startsWith("enc:"),
});
const auditLog = [];
stub("../security/audit", { record: async (entry) => void auditLog.push(entry) });
const failures = new Map();
stub("../security/loginThrottle", {
  isLocked: async (ip, username) => (failures.get(`${ip}|${username}`) || 0) >= 5,
  recordFailure: async (ip, username) => {
    const key = `${ip}|${username}`;
    failures.set(key, (failures.get(key) || 0) + 1);
    return failures.get(key);
  },
  clear: async (ip, username) => void failures.delete(`${ip}|${username}`),
});
stub("../security/httpGuards", { rateLimit: () => (req, res, next) => next() });
const session = require("express-session");
stub("../db/sessionStore", { PgSessionStore: session.MemoryStore });
stub("../security/keyring", { sessionSecrets: () => ["people-check-secret"] });
// 사무실 안 접속: 켜져 있는 것처럼
const lanState = { enabled: true };
stub("../system/lanAccess", { status: () => ({ enabled: lanState.enabled, addresses: lanState.enabled ? [{ url: "http://192.168.0.10:4747", host: "192.168.0.10" }] : [] }) });
// 내보낼 때 지우는 대화
const removedConversations = [];
stub("../agent/conversations", {
  removeAll: async (user) => {
    removedConversations.push(user.id);
    return 3;
  },
});

const express = require("express");
const store = require("./store");
const accounts = require("./accounts");
const totp = require("./totp");
const { hashPassword } = require("./password");
const { setupAuth, authErrorHandler } = require("./index");

const OWNER = { username: "boss", password: "owner-password-1234" };
const OLD_ADMIN = { username: "oldadmin", password: "admin-password-1234" };
const NEW_PASSWORD = "brand-new-password-99";

async function seed() {
  documentStore.set("auth", {
    publicBaseUrl: "http://localhost:5173",
    sessionTtlMinutes: 480,
    localLoginEnabled: true,
    mfa: { local: { mode: "off" }, sso: { mode: "off", appliesTo: "all" } },
    // 역할이 없는 예전 계정 둘 — 처음 것이 주인, 나머지는 관리자가 되어야 한다
    localAdmins: [
      { username: OWNER.username, displayName: "사장님", email: "", passwordHash: await hashPassword(OWNER.password), createdAt: new Date().toISOString() },
      { username: OLD_ADMIN.username, displayName: "총무", email: "", passwordHash: await hashPassword(OLD_ADMIN.password), createdAt: new Date().toISOString() },
    ],
    providers: [],
  });
}

function makeClient(baseUrl) {
  let cookie = "";
  return {
    async call(method, url, body) {
      const res = await fetch(baseUrl + url, {
        method,
        headers: { "content-type": "application/json", "x-haegom-csrf": "1", ...(cookie ? { cookie } : {}) },
        body: body === undefined ? undefined : JSON.stringify(body),
        redirect: "manual",
      });
      const setCookie = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
      for (const entry of setCookie) cookie = entry.split(";")[0];
      const text = await res.text();
      let data = null;
      try {
        data = JSON.parse(text);
      } catch (e) {
        data = text;
      }
      return { status: res.status, data };
    },
  };
}

let passed = 0;
let failed = 0;
async function check(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log("  ✅", name);
  } catch (e) {
    failed += 1;
    console.log("  ❌", name, "→", e.message);
  }
}

function tokenOf(link) {
  return link.split("/invite/")[1];
}

(async function run() {
  // 순수 함수
  console.log("\n역할 규칙");
  await check("주인은 주인 말고 누구든, 관리자는 직원만 다룬다", () => {
    assert.strictEqual(accounts.canManage("owner", "admin"), true);
    assert.strictEqual(accounts.canManage("owner", "member"), true);
    assert.strictEqual(accounts.canManage("owner", "owner"), false);
    assert.strictEqual(accounts.canManage("admin", "member"), true);
    assert.strictEqual(accounts.canManage("admin", "admin"), false);
    assert.strictEqual(accounts.canManage("admin", "owner"), false);
    assert.strictEqual(accounts.canManage("member", "member"), false);
  });
  await check("관리자 초대는 주인만", () => {
    assert.strictEqual(accounts.canInvite("owner", "admin"), true);
    assert.strictEqual(accounts.canInvite("admin", "admin"), false);
    assert.strictEqual(accounts.canInvite("admin", "member"), true);
    assert.strictEqual(accounts.canInvite("member", "member"), false);
  });
  await check("주인은 언제나 한 명", () => {
    const config = accounts.normalizeRanks({ localAdmins: [{ username: "a", rank: "owner" }, { username: "b", rank: "owner" }, { username: "c" }] });
    assert.deepStrictEqual(config.localAdmins.map((a) => a.rank), ["owner", "admin", "admin"]);
    const none = accounts.normalizeRanks({ localAdmins: [{ username: "a", rank: "member" }, { username: "b" }] });
    assert.deepStrictEqual(none.localAdmins.map((a) => a.rank), ["member", "owner"]);
  });

  const app = express();
  app.set("trust proxy", true);
  app.use(express.json());
  setupAuth(app);
  app.use(authErrorHandler);
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}/api`;
  const owner = makeClient(base);
  const admin = makeClient(base);
  const staff = makeClient(base);
  const stranger = makeClient(base);
  await seed();

  console.log("\n예전 계정");
  await check("처음 만든 계정이 주인, 나머지는 관리자", async () => {
    const a = await owner.call("POST", "/auth/local/login", OWNER);
    assert.strictEqual(a.status, 200, JSON.stringify(a.data));
    assert.strictEqual(a.data.user.rank, "owner");
    assert.strictEqual(a.data.user.role, "admin");
    const b = await admin.call("POST", "/auth/local/login", OLD_ADMIN);
    assert.strictEqual(b.data.user.rank, "admin");
    assert.strictEqual(b.data.user.role, "admin");
  });

  console.log("\n초대");
  const STAFF_EMAIL = "kim@office.example";
  let staffLink = null;
  await check("관리자가 직원을 초대하면 링크와 QR 이 한 번 나온다", async () => {
    const res = await admin.call("POST", "/admin/people/invites", { email: "Kim@Office.example", displayName: "김대리" });
    assert.strictEqual(res.status, 201, JSON.stringify(res.data));
    assert.strictEqual(res.data.created.username, STAFF_EMAIL);
    assert.strictEqual(res.data.created.rank, "member");
    assert.ok(res.data.created.link.startsWith("http://192.168.0.10:4747/invite/"), res.data.created.link);
    assert.strictEqual(res.data.created.reach, "office");
    assert.ok(String(res.data.created.qr).startsWith("data:image/"));
    staffLink = res.data.created.link;
    assert.strictEqual(res.data.invites.length, 1);
    assert.ok(!JSON.stringify(res.data.invites).includes(tokenOf(staffLink)), "목록에는 링크 값이 없어야 한다");
  });
  await check("링크의 값은 저장되지 않는다 (해시만)", () => {
    const raw = JSON.stringify(documentStore.get("auth"));
    assert.ok(!raw.includes(tokenOf(staffLink)));
    assert.ok(raw.includes(accounts.hashToken(tokenOf(staffLink))));
  });
  await check("사무실 안 접속이 꺼져 있으면 이 PC 에서만 열리는 링크라고 알려 준다", async () => {
    lanState.enabled = false;
    const res = await admin.call("POST", "/admin/people/invites", { email: "temp@office.example" });
    assert.strictEqual(res.data.created.reach, "this_pc");
    assert.ok(res.data.created.link.startsWith("http://127.0.0.1:"), res.data.created.link);
    lanState.enabled = true;
    const del = await admin.call("DELETE", `/admin/people/invites/${res.data.created.id}`);
    assert.strictEqual(del.status, 200);
    assert.strictEqual(del.data.invites.length, 1);
  });
  await check("관리자는 관리자를 초대할 수 없다", async () => {
    const res = await admin.call("POST", "/admin/people/invites", { email: "lee@office.example", rank: "admin" });
    assert.strictEqual(res.status, 403);
  });
  let adminLink = null;
  await check("주인은 관리자를 초대할 수 있다", async () => {
    const res = await owner.call("POST", "/admin/people/invites", { email: "lee@office.example", rank: "admin" });
    assert.strictEqual(res.status, 201, JSON.stringify(res.data));
    adminLink = res.data.created.link;
  });
  await check("메일 주소가 아니면 거절", async () => {
    const res = await admin.call("POST", "/admin/people/invites", { email: "not-an-email" });
    assert.strictEqual(res.status, 400);
  });
  await check("없는 링크는 404", async () => {
    const res = await stranger.call("GET", "/auth/invite/" + "x".repeat(43));
    assert.strictEqual(res.status, 404);
    assert.strictEqual(res.data.code, "invite_gone");
  });
  await check("링크를 열면 누가 초대했는지 보인다", async () => {
    const res = await staff.call("GET", "/auth/invite/" + tokenOf(staffLink));
    assert.strictEqual(res.status, 200, JSON.stringify(res.data));
    assert.strictEqual(res.data.kind, "invite");
    assert.strictEqual(res.data.username, STAFF_EMAIL);
    assert.strictEqual(res.data.displayName, "김대리");
    assert.strictEqual(res.data.invitedBy, "총무");
  });
  await check("짧은 비밀번호는 거절하고 링크는 살아 있다", async () => {
    const res = await staff.call("POST", "/auth/invite/" + tokenOf(staffLink), { password: "short" });
    assert.strictEqual(res.status, 400);
    const again = await staff.call("GET", "/auth/invite/" + tokenOf(staffLink));
    assert.strictEqual(again.status, 200);
  });
  await check("이름과 비밀번호를 정하면 직원으로 바로 들어온다", async () => {
    const res = await staff.call("POST", "/auth/invite/" + tokenOf(staffLink), { displayName: "김민수", password: "staff-password-1234" });
    assert.strictEqual(res.status, 200, JSON.stringify(res.data));
    assert.strictEqual(res.data.user.rank, "member");
    assert.strictEqual(res.data.user.role, "user");
    assert.strictEqual(res.data.user.email, STAFF_EMAIL);
    assert.strictEqual(res.data.user.displayName, "김민수");
    const me = await staff.call("GET", "/auth/me");
    assert.strictEqual(me.status, 200);
  });
  await check("같은 링크는 두 번 쓸 수 없다", async () => {
    const get = await stranger.call("GET", "/auth/invite/" + tokenOf(staffLink));
    assert.strictEqual(get.status, 404);
    const post = await stranger.call("POST", "/auth/invite/" + tokenOf(staffLink), { password: "another-password-1234" });
    assert.strictEqual(post.status, 404);
  });
  await check("직원은 설정 화면 API 에 못 들어간다", async () => {
    assert.strictEqual((await staff.call("GET", "/admin/people")).status, 403);
    assert.strictEqual((await staff.call("GET", "/admin/auth/settings")).status, 403);
    assert.strictEqual((await staff.call("POST", "/admin/people/invites", { email: "x@office.example" })).status, 403);
  });
  await check("이미 들어온 메일 주소는 다시 초대할 수 없다", async () => {
    const res = await admin.call("POST", "/admin/people/invites", { email: STAFF_EMAIL });
    assert.strictEqual(res.status, 409);
  });
  await check("기간이 지난 링크는 쓸 수 없다", async () => {
    const res = await admin.call("POST", "/admin/people/invites", { email: "late@office.example" });
    const doc = documentStore.get("auth");
    doc.invites.find((i) => i.username === "late@office.example").expiresAt = new Date(Date.now() - 1000).toISOString();
    documentStore.set("auth", doc);
    const get = await stranger.call("GET", "/auth/invite/" + tokenOf(res.data.created.link));
    assert.strictEqual(get.status, 404);
    const post = await stranger.call("POST", "/auth/invite/" + tokenOf(res.data.created.link), { password: "late-password-12345" });
    assert.strictEqual(post.status, 404);
    assert.ok(!store.readAuthConfig().localAdmins.some((a) => a.username === "late@office.example"));
  });

  console.log("\n목록과 권한");
  await check("목록에는 이름 · 역할 · 상태만 있다 (비밀번호 해시 · 2단계 비밀 값 없음)", async () => {
    const res = await admin.call("GET", "/admin/people");
    assert.strictEqual(res.status, 200);
    const text = JSON.stringify(res.data);
    assert.ok(!text.includes("scrypt$"));
    assert.ok(!text.includes("passwordHash"));
    assert.ok(!text.includes("tokenHash"));
    const kim = res.data.people.find((p) => p.username === STAFF_EMAIL);
    assert.strictEqual(kim.rank, "member");
    assert.strictEqual(kim.canManage, true);
    assert.strictEqual(res.data.people.find((p) => p.username === OWNER.username).canManage, false);
    assert.strictEqual(res.data.me.rank, "admin");
  });
  await check("관리자는 주인과 다른 관리자를 건드리지 못한다", async () => {
    assert.strictEqual((await admin.call("PUT", `/admin/people/${OWNER.username}`, { disabled: true })).status, 403);
    assert.strictEqual((await admin.call("DELETE", `/admin/people/${OWNER.username}`)).status, 403);
    assert.strictEqual((await admin.call("POST", `/admin/people/${OWNER.username}/reset-link`)).status, 403);
    assert.strictEqual((await admin.call("DELETE", `/admin/auth/local-admins/${OWNER.username}`)).status, 403);
  });
  await check("관리자는 역할을 바꿀 수 없다", async () => {
    const res = await admin.call("PUT", `/admin/people/${STAFF_EMAIL}`, { rank: "admin" });
    assert.strictEqual(res.status, 403);
  });
  await check("주인도 자기 계정은 잠그거나 지울 수 없다", async () => {
    assert.strictEqual((await owner.call("PUT", `/admin/people/${OWNER.username}`, { disabled: true })).status, 400);
    assert.strictEqual((await owner.call("DELETE", `/admin/people/${OWNER.username}`)).status, 400);
    assert.strictEqual((await owner.call("DELETE", `/admin/auth/local-admins/${OWNER.username}`)).status, 400);
  });
  await check("주인이 직원을 관리자로 올리면 다시 로그인하지 않아도 설정에 들어간다", async () => {
    const up = await owner.call("PUT", `/admin/people/${STAFF_EMAIL}`, { rank: "admin" });
    assert.strictEqual(up.status, 200, JSON.stringify(up.data));
    assert.strictEqual((await staff.call("GET", "/admin/people")).status, 200);
    const me = await staff.call("GET", "/auth/me");
    assert.strictEqual(me.data.user.rank, "admin");
  });
  await check("다시 직원으로 내리면 바로 닫힌다", async () => {
    const down = await owner.call("PUT", `/admin/people/${STAFF_EMAIL}`, { rank: "member" });
    assert.strictEqual(down.status, 200);
    assert.strictEqual((await staff.call("GET", "/admin/people")).status, 403);
    assert.strictEqual((await staff.call("GET", "/auth/me")).status, 200);
  });

  console.log("\n비밀번호");
  await check("본인이 비밀번호를 바꾸면 이 세션은 남고 다른 세션은 끊긴다", async () => {
    const other = makeClient(base);
    await other.call("POST", "/auth/local/login", { username: STAFF_EMAIL, password: "staff-password-1234" });
    assert.strictEqual((await other.call("GET", "/auth/me")).status, 200);
    await new Promise((r) => setTimeout(r, 5));
    const wrong = await staff.call("POST", "/auth/password", { currentPassword: "nope", newPassword: NEW_PASSWORD });
    assert.strictEqual(wrong.status, 401);
    const res = await staff.call("POST", "/auth/password", { currentPassword: "staff-password-1234", newPassword: NEW_PASSWORD });
    assert.strictEqual(res.status, 200, JSON.stringify(res.data));
    assert.strictEqual((await staff.call("GET", "/auth/me")).status, 200);
    assert.strictEqual((await other.call("GET", "/auth/me")).status, 401);
    const oldLogin = await other.call("POST", "/auth/local/login", { username: STAFF_EMAIL, password: "staff-password-1234" });
    assert.strictEqual(oldLogin.status, 401);
  });
  await check("잊었을 때: 관리자가 링크를 만들고 본인이 새로 정한다 (관리자는 비밀번호를 모른다)", async () => {
    const res = await admin.call("POST", `/admin/people/${STAFF_EMAIL}/reset-link`);
    assert.strictEqual(res.status, 201, JSON.stringify(res.data));
    assert.strictEqual(res.data.created.kind, "reset");
    const token = tokenOf(res.data.created.link);
    const info = await stranger.call("GET", "/auth/invite/" + token);
    assert.strictEqual(info.data.kind, "reset");
    await new Promise((r) => setTimeout(r, 5));
    const fresh = makeClient(base);
    const set = await fresh.call("POST", "/auth/invite/" + token, { password: "after-reset-password-1" });
    assert.strictEqual(set.status, 200, JSON.stringify(set.data));
    assert.strictEqual(set.data.user.username, STAFF_EMAIL);
    // 예전 세션은 끊기고 새 비밀번호로만 들어온다
    assert.strictEqual((await staff.call("GET", "/auth/me")).status, 401);
    const login = await staff.call("POST", "/auth/local/login", { username: STAFF_EMAIL, password: "after-reset-password-1" });
    assert.strictEqual(login.status, 200);
    assert.strictEqual((await stranger.call("GET", "/auth/invite/" + token)).status, 404);
  });

  console.log("\n2단계 인증");
  await check("필수로 바꾸면 초대받은 사람은 가입 직후 인증 앱을 등록해야 들어온다", async () => {
    const policy = await owner.call("PUT", "/admin/auth/mfa", { local: { mode: "required" } });
    assert.strictEqual(policy.status, 200, JSON.stringify(policy.data));
    const lee = makeClient(base);
    const res = await lee.call("POST", "/auth/invite/" + tokenOf(adminLink), { displayName: "이과장", password: "lee-password-123456" });
    assert.strictEqual(res.status, 200, JSON.stringify(res.data));
    assert.strictEqual(res.data.mfaRequired, true);
    assert.strictEqual(res.data.step, "enroll");
    assert.strictEqual((await lee.call("GET", "/auth/me")).status, 401);
    const enroll = await lee.call("GET", "/auth/local/mfa/enroll");
    assert.strictEqual(enroll.status, 200);
    const done = await lee.call("POST", "/auth/local/mfa/enroll", { code: totp.generateCode(enroll.data.secret) });
    assert.strictEqual(done.status, 200, JSON.stringify(done.data));
    assert.strictEqual(done.data.user.rank, "admin");
    assert.strictEqual(done.data.recoveryCodes.length, 10);
    await owner.call("PUT", "/admin/auth/mfa", { local: { mode: "off" } });
  });
  await check("관리자가 휴대폰을 잃어버린 직원의 2단계 인증을 초기화한다 (관리자끼리는 안 된다)", async () => {
    const people = await admin.call("GET", "/admin/people");
    assert.strictEqual(people.data.people.find((p) => p.username === "lee@office.example").mfaEnrolled, true);
    assert.strictEqual((await admin.call("DELETE", "/admin/people/lee@office.example/mfa")).status, 403);
    assert.strictEqual((await owner.call("DELETE", "/admin/people/lee@office.example/mfa")).status, 200);
    assert.strictEqual((await owner.call("DELETE", "/admin/people/lee@office.example/mfa")).status, 409);
  });

  console.log("\n잠금과 내보내기");
  await check("잠그면 열려 있던 세션이 끊기고 로그인도 안 된다", async () => {
    await new Promise((r) => setTimeout(r, 5));
    const res = await admin.call("PUT", `/admin/people/${STAFF_EMAIL}`, { disabled: true });
    assert.strictEqual(res.status, 200, JSON.stringify(res.data));
    assert.strictEqual(res.data.people.find((p) => p.username === STAFF_EMAIL).disabled, true);
    assert.strictEqual((await staff.call("GET", "/auth/me")).status, 401);
    const login = await staff.call("POST", "/auth/local/login", { username: STAFF_EMAIL, password: "after-reset-password-1" });
    assert.strictEqual(login.status, 403);
    const wrong = await staff.call("POST", "/auth/local/login", { username: STAFF_EMAIL, password: "wrong-password" });
    assert.strictEqual(wrong.status, 401, "비밀번호가 틀리면 잠겼다는 것도 알려 주지 않는다");
    assert.strictEqual((await admin.call("POST", `/admin/people/${STAFF_EMAIL}/reset-link`)).status, 400);
  });
  await check("잠금을 풀면 다시 들어온다", async () => {
    await admin.call("PUT", `/admin/people/${STAFF_EMAIL}`, { disabled: false });
    const login = await staff.call("POST", "/auth/local/login", { username: STAFF_EMAIL, password: "after-reset-password-1" });
    assert.strictEqual(login.status, 200);
  });
  await check("내보내면 계정과 대화가 지워지고 세션이 끊긴다", async () => {
    const res = await admin.call("DELETE", `/admin/people/${STAFF_EMAIL}`);
    assert.strictEqual(res.status, 200, JSON.stringify(res.data));
    assert.strictEqual(res.data.removed.conversations, 3);
    assert.deepStrictEqual(removedConversations, [`local:${STAFF_EMAIL}`]);
    assert.ok(!res.data.people.some((p) => p.username === STAFF_EMAIL));
    assert.strictEqual((await staff.call("GET", "/auth/me")).status, 401);
    const login = await staff.call("POST", "/auth/local/login", { username: STAFF_EMAIL, password: "after-reset-password-1" });
    assert.strictEqual(login.status, 401);
  });
  await check("주인이 관리자를 내보낼 수 있다", async () => {
    const res = await owner.call("DELETE", "/admin/people/lee@office.example");
    assert.strictEqual(res.status, 200);
    assert.deepStrictEqual(res.data.people.map((p) => p.rank).sort(), ["admin", "owner"]);
  });
  await check("한 일은 감사 기록에 남는다", () => {
    const events = auditLog.map((e) => e.event);
    for (const name of ["people.invited", "auth.invite.accepted", "people.updated", "people.resetLink.created", "auth.password.reset", "auth.password.changed", "people.mfaReset", "people.removed"]) {
      assert.ok(events.includes(name), `${name} 이 없다`);
    }
    assert.ok(!JSON.stringify(auditLog.map((e) => [e.event, e.actor, e.detail])).includes("after-reset-password-1"), "감사 기록에 비밀번호가 있으면 안 된다");
  });

  server.close();
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
