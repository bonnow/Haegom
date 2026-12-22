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
// 메일 보내기 도구 — 켜면 관리자에게 연결된 메일이 있는 것처럼 군다. 보낸 것은 mailState.sent 에 쌓인다
const mailState = { on: false, fail: false, sent: [] };
stub("../integrations/tools", {
  buildToolset: () => ({ byName: mailState.on ? { mail__send_mail: { action: { name: "send_mail" } } } : {} }),
  execute: async (entry, args, context) => (mailState.fail ? { ok: false, error: "서버가 받지 않았어요" } : (mailState.sent.push({ args, context }), { ok: true })),
});
stub("../system/lanAccess", { status: () => ({ enabled: lanState.enabled, addresses: lanState.enabled ? [{ url: "http://192.168.0.10:4747", host: "192.168.0.10" }] : [] }) });
// 사무실 밖 접속과 해곰 Pro 단계 — 중계 서버 대신. 여기서는 Pro 10 이 두 명까지라고 친다 (주인 + 한 명)
const outsideState = { on: false, limited: false, tier: { id: "pro10", name: "Pro 10", seats: 2, price: 9900, yearPrice: 99000 }, calls: [], payFails: false };
stub("../system/outsideAccess", {
  seatLimited: () => outsideState.limited,
  isEnabled: () => outsideState.limited || outsideState.on,
  status: () => ({ enabled: outsideState.on, url: outsideState.on ? "https://bon.haegom.example" : null, billing: outsideState.limited ? { tier: outsideState.tier, pendingTier: null, interval: "month" } : null }),
  setSeats: async (count, { upgradeTo = null } = {}) => {
    outsideState.calls.push({ count, upgradeTo });
    if (count > outsideState.tier.seats) {
      const next = { id: "pro25", name: "Pro 25", seats: 25, price: 19900, yearPrice: 199000 };
      if (upgradeTo !== next.id) throw Object.assign(new Error("지금 단계에는 자리가 없어요."), { code: "upgrade_needed", status: 409, needs: { kind: "upgrade", plan: next, from: outsideState.tier, interval: "month", price: 19900, chargeNow: 5000 } });
      if (outsideState.payFails) throw Object.assign(new Error("결제가 되지 않아서 단계를 바꾸지 못했어요."), { code: "payment_failed", status: 402 });
      outsideState.tier = next;
    }
    return { tier: outsideState.tier, seatsUsed: count };
  },
});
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

function makeClient(baseUrl, extraHeaders = {}) {
  const jar = new Map(); // 쿠키 여러 개 (세션 + 등록한 기기)
  return {
    jar,
    headers: extraHeaders, // 점검 도중에 바꿀 수 있다 (같은 로그인으로 사무실 밖에서 온 요청을 흉내 낼 때)
    async call(method, url, body) {
      const res = await fetch(baseUrl + url, {
        method,
        headers: { "content-type": "application/json", "x-haegom-csrf": "1", ...this.headers, ...(jar.size ? { cookie: [...jar].map(([k, v]) => `${k}=${v}`).join("; ") } : {}) },
        body: body === undefined ? undefined : JSON.stringify(body),
        redirect: "manual",
      });
      const setCookie = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
      for (const entry of setCookie) {
        const pair = entry.split(";")[0];
        jar.set(pair.slice(0, pair.indexOf("=")), pair.slice(pair.indexOf("=") + 1));
      }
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
  // 사무실 밖 접속(system/outsideAccess.js 의 guard)이 붙이는 표시를 흉내 낸다
  app.use((req, res, next) => {
    if (req.headers["x-test-outside"] === "1") req.haegomOutside = true;
    next();
  });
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
  await check("초대 메일: 켜고 초대하면 내 메일로 그 주소 하나에만, 정해진 글과 링크가 간다", async () => {
    mailState.on = true;
    const res = await admin.call("POST", "/admin/people/invites", { email: "mail@office.example", displayName: "박주임", sendMail: true });
    assert.deepStrictEqual(res.data.created.mail, { sent: true });
    assert.strictEqual(res.data.canMail, true);
    assert.strictEqual(mailState.sent.length, 1);
    const { args, context } = mailState.sent[0];
    assert.strictEqual(args.to, "mail@office.example");
    assert.ok(args.body.includes(res.data.created.link) && args.body.includes("박주임 님") && args.body.includes("사무실 와이파이"), args.body);
    assert.ok(args.subject.startsWith("[해곰] ") && !args.cc && !args.bcc);
    assert.strictEqual(context.confirmed, true);
    await admin.call("DELETE", `/admin/people/invites/${res.data.created.id}`);
  });
  await check("초대 메일: 안 켜면 안 보내고, 메일이 없거나 · 이 PC 에서만 열리는 링크거나 · 보내기에 실패하면 이유를 알려 주고 초대는 그대로 만든다", async () => {
    mailState.sent.length = 0;
    const quiet = await admin.call("POST", "/admin/people/invites", { email: "q1@office.example" });
    assert.strictEqual(quiet.data.created.mail, null);
    lanState.enabled = false;
    const local = await admin.call("POST", "/admin/people/invites", { email: "q2@office.example", sendMail: true });
    lanState.enabled = true;
    assert.strictEqual(local.data.created.mail.sent, false);
    mailState.fail = true;
    const failed = await admin.call("POST", "/admin/people/invites", { email: "q3@office.example", sendMail: true });
    mailState.fail = false;
    assert.ok(failed.status === 201 && failed.data.created.link && failed.data.created.mail.reason.includes("서버가 받지 않았어요"), JSON.stringify(failed.data.created.mail));
    mailState.on = false;
    const none = await admin.call("POST", "/admin/people/invites", { email: "q4@office.example", sendMail: true });
    assert.ok(none.data.created.mail.sent === false && none.data.created.mail.reason.includes("연결되어 있지 않아서"));
    assert.strictEqual(mailState.sent.length, 0);
    for (const r of [quiet, local, failed, none]) await admin.call("DELETE", `/admin/people/invites/${r.data.created.id}`);
  });

  console.log("\n등록한 기기 (사무실 밖에서는 등록한 기기만)");
  const OUTSIDE = { "x-test-outside": "1" };
  const DEV = "dev@office.example";
  const DEV_PW = "device-person-password-1";
  const phone = makeClient(base, OUTSIDE); // 초대 링크를 여는 휴대폰
  const laptop = makeClient(base, OUTSIDE); // 등록 안 된 다른 기기
  const person = (res, name = DEV) => res.data.people.find((p) => p.username === name);
  const deviceToken = (link) => link.split("/device/")[1];
  await check("밖에서 쓰기가 켜져 있으면 초대 링크는 밖 주소로 만들어지고, 그 링크를 연 기기가 등록된다", async () => {
    outsideState.on = true;
    mailState.on = true;
    mailState.sent.length = 0;
    const made = await admin.call("POST", "/admin/people/invites", { email: DEV, sendMail: true });
    assert.ok(made.data.created.link.startsWith("https://bon.haegom.example/invite/"), made.data.created.link);
    assert.strictEqual(made.data.created.reach, "outside");
    assert.deepStrictEqual(made.data.devices, { active: true, max: 5, days: 90 });
    assert.ok(mailState.sent[0].args.body.includes("이 링크를 연 기기가 등록돼요"), mailState.sent[0].args.body);
    mailState.on = false;
    const token = tokenOf(made.data.created.link);
    assert.strictEqual((await phone.call("GET", `/auth/invite/${token}`)).data.registersDevice, true);
    const joined = await phone.call("POST", `/auth/invite/${token}`, { password: DEV_PW, displayName: "기기 사람" });
    assert.strictEqual(joined.status, 200, JSON.stringify(joined.data));
    assert.ok(phone.jar.has("haegom_device"), "기기 쿠키를 받아야 한다");
    assert.strictEqual(person(await admin.call("GET", "/admin/people")).devices, 1);
    assert.ok(!JSON.stringify(documentStore.get("auth")).includes(phone.jar.get("haegom_device")), "쿠키의 값은 저장하지 않는다 (해시만)");
  });
  await check("등록한 기기는 밖에서 비밀번호만으로 들어오고, 다른 기기는 비밀번호가 맞아도 막힌다 (등록 요청이 남는다)", async () => {
    await phone.call("POST", "/auth/logout");
    assert.strictEqual((await phone.call("POST", "/auth/local/login", { username: DEV, password: DEV_PW })).status, 200);
    const blocked = await laptop.call("POST", "/auth/local/login", { username: DEV, password: DEV_PW });
    assert.strictEqual(blocked.status, 403);
    assert.strictEqual(blocked.data.code, "device_needed_outside");
    assert.ok(blocked.data.hint.includes("등록 링크"));
    assert.strictEqual((await laptop.call("POST", "/auth/local/login", { username: DEV, password: "wrong-password-000" })).status, 401, "비밀번호가 틀리면 기기 이야기를 하지 않는다");
    assert.strictEqual(person(await admin.call("GET", "/admin/people")).deviceRequested, true);
    laptop.headers = {};
    assert.strictEqual((await laptop.call("POST", "/auth/local/login", { username: DEV, password: DEV_PW })).status, 200, "사무실 안에서는 기기를 보지 않는다");
    await laptop.call("POST", "/auth/logout");
    laptop.headers = OUTSIDE;
  });
  await check("관리자가 기기 등록 링크를 만들어 주면, 그 링크를 밖 주소에서 연 기기가 등록된다 (한 번만)", async () => {
    const made = await admin.call("POST", `/admin/people/${DEV}/device-link`);
    assert.strictEqual(made.status, 201, JSON.stringify(made.data));
    assert.ok(made.data.created.link.startsWith("https://bon.haegom.example/device/") && made.data.created.kind === "device");
    assert.ok(!made.data.invites.some((i) => i.kind === "device"), "기기 링크는 초대 목록에 나오지 않는다");
    assert.strictEqual(person(made).deviceRequested, false, "요청에 답했다");
    const token = deviceToken(made.data.created.link);
    assert.strictEqual((await laptop.call("GET", `/auth/invite/${token}`)).status, 404, "초대 화면으로는 못 쓴다");
    assert.strictEqual((await laptop.call("GET", `/auth/device/${token}`)).data.displayName, "기기 사람");
    laptop.headers = {};
    const inside = await laptop.call("POST", `/auth/device/${token}`);
    assert.strictEqual(inside.data.code, "device_wrong_address");
    laptop.headers = OUTSIDE;
    const done = await laptop.call("POST", `/auth/device/${token}`);
    assert.ok(done.status === 200 && done.data.registered === true, JSON.stringify(done.data));
    assert.strictEqual((await laptop.call("GET", "/auth/me")).status, 401, "링크만으로 들어오지는 못한다");
    assert.strictEqual((await makeClient(base, OUTSIDE).call("POST", `/auth/device/${token}`)).status, 404);
    assert.strictEqual((await laptop.call("POST", "/auth/local/login", { username: DEV, password: DEV_PW })).status, 200);
    assert.strictEqual(person(await admin.call("GET", "/admin/people")).devices, 2);
  });
  await check("내 기기: 목록에 이 기기가 표시되고, 직접 추가 링크(10분)를 만들고, 하나를 끊으면 그 기기는 밖에서 막힌다", async () => {
    const list = await phone.call("GET", "/auth/devices");
    assert.strictEqual(list.data.devices.length, 2);
    assert.deepStrictEqual(list.data.devices.filter((d) => d.current).map((d) => d.via), ["invite"]);
    assert.ok(!JSON.stringify(list.data).includes("hash"));
    const link = await phone.call("POST", "/auth/devices/link");
    assert.ok(link.status === 201 && link.data.link.startsWith("https://bon.haegom.example/device/") && Date.parse(link.data.expiresAt) - Date.now() <= 10 * 60 * 1000);
    const tablet = makeClient(base, OUTSIDE);
    assert.strictEqual((await tablet.call("POST", `/auth/device/${deviceToken(link.data.link)}`)).status, 200);
    const other = (await phone.call("GET", "/auth/devices")).data.devices.find((d) => d.via === "admin");
    assert.strictEqual((await phone.call("DELETE", `/auth/devices/${other.id}`)).data.devices.length, 2);
    await laptop.call("POST", "/auth/logout");
    assert.strictEqual((await laptop.call("POST", "/auth/local/login", { username: DEV, password: DEV_PW })).data.code, "device_needed_outside");
  });
  await check("기기는 5대까지 · 90일 동안 안 쓰면 등록이 풀린다", async () => {
    for (let i = 0; i < 3; i += 1) {
      const link = await phone.call("POST", "/auth/devices/link");
      assert.strictEqual((await makeClient(base, OUTSIDE).call("POST", `/auth/device/${deviceToken(link.data.link)}`)).status, 200);
    }
    assert.strictEqual((await phone.call("GET", "/auth/devices")).data.devices.length, 5);
    const full = await phone.call("POST", "/auth/devices/link");
    assert.ok(full.status === 409 && full.data.code === "device_limit", JSON.stringify(full.data));
    assert.strictEqual((await admin.call("POST", `/admin/people/${DEV}/device-link`)).status, 409);
    // 이 휴대폰을 91일 전에 마지막으로 쓴 것으로 만든다
    const doc = documentStore.get("auth");
    const me = doc.localAdmins.find((a) => a.username === DEV);
    const mine = me.devices.find((d) => d.via === "invite");
    mine.lastSeenAt = new Date(Date.now() - 91 * 24 * 60 * 60 * 1000).toISOString();
    await phone.call("POST", "/auth/logout");
    assert.strictEqual((await phone.call("POST", "/auth/local/login", { username: DEV, password: DEV_PW })).data.code, "device_needed_outside");
    assert.strictEqual(person(await admin.call("GET", "/admin/people")).devices, 4);
  });
  await check("관리자가 기기를 모두 끊으면 열려 있던 화면도 닫히고, 밖에서 쓰기를 끄면 기기를 보지 않는다", async () => {
    const tablet = makeClient(base, OUTSIDE);
    const made = await admin.call("POST", `/admin/people/${DEV}/device-link`);
    await tablet.call("POST", `/auth/device/${deviceToken(made.data.created.link)}`);
    assert.strictEqual((await tablet.call("POST", "/auth/local/login", { username: DEV, password: DEV_PW })).status, 200);
    const cleared = await admin.call("DELETE", `/admin/people/${DEV}/devices`);
    assert.strictEqual(person(cleared).devices, 0);
    assert.strictEqual((await tablet.call("GET", "/auth/me")).status, 401);
    outsideState.on = false;
    assert.strictEqual((await admin.call("GET", "/admin/people")).data.devices.active, false);
    assert.strictEqual((await admin.call("POST", `/admin/people/${DEV}/device-link`)).status, 409);
    assert.strictEqual((await admin.call("DELETE", `/admin/people/${DEV}`)).status, 200);
    removedConversations.length = 0; // 뒤의 "내보내기" 점검이 처음부터 센다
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

  console.log("\n사무실 밖에서도 쓰기 (해곰 Pro 단계)");
  // 회사.haegom.com 으로 들어온 것처럼. 밖에서 비밀번호로 로그인하려면 2단계 인증이 있어야 하므로 (다른 점검),
  // 여기서는 로그인만 표시 없이 하고 그 뒤의 요청에 "밖에서 왔다" 는 표시를 붙인다
  const outsider = makeClient(base);
  const OUT = { "x-test-outside": "1" };
  const outsideLogin = async () => {
    outsider.headers = {};
    const res = await outsider.call("POST", "/auth/local/login", { username: STAFF_EMAIL, password: "after-reset-password-1" });
    outsider.headers = OUT;
    return res;
  };
  await check("단계가 없는 구독에서는 사람마다 켜지 않는다 — 밖에서도 누구나 들어온다", async () => {
    const people = await owner.call("GET", "/admin/people");
    assert.strictEqual(people.data.outside.limited, false);
    assert.strictEqual((await owner.call("PUT", `/admin/people/${STAFF_EMAIL}/outside`, { enabled: true })).status, 409);
    assert.strictEqual((await outsideLogin()).status, 200);
    assert.strictEqual((await outsider.call("GET", "/auth/me")).status, 200);
  });
  await check("단계가 있으면: 주인만 들어오고, 켜 주지 않은 사람은 밖에서 막힌다 (요청이 남는다)", async () => {
    outsideState.limited = true;
    assert.strictEqual((await outsider.call("GET", "/auth/me")).status, 401, "열려 있던 밖 세션도 닫힌다");
    const login = await outsider.call("POST", "/auth/local/login", { username: STAFF_EMAIL, password: "after-reset-password-1" });
    assert.strictEqual(login.status, 403);
    assert.strictEqual(login.data.code, "outside_not_allowed");
    const inside = await staff.call("GET", "/auth/me");
    assert.strictEqual(inside.status, 200, "사무실 안에서는 그대로 쓴다");
    const people = await owner.call("GET", "/admin/people");
    assert.deepStrictEqual(people.data.outside, { limited: true, used: 1, tier: outsideState.tier, pendingTier: null, interval: "month" });
    const kim = people.data.people.find((p) => p.username === STAFF_EMAIL);
    assert.strictEqual(kim.outside, false);
    assert.strictEqual(kim.outsideRequested, true);
    const boss = people.data.people.find((p) => p.rank === "owner");
    assert.strictEqual(boss.outside, true);
    assert.strictEqual(boss.outsideFixed, true);
    assert.strictEqual(people.data.me.canSetOutside, true);
  });
  await check("밖에서 쓸 사람은 주인만 정한다 · 주인은 끌 수 없다", async () => {
    assert.strictEqual((await admin.call("PUT", `/admin/people/${STAFF_EMAIL}/outside`, { enabled: true })).status, 403);
    assert.strictEqual((await owner.call("PUT", `/admin/people/${OWNER.username}/outside`, { enabled: false })).status, 400);
    assert.strictEqual(outsideState.calls.length, 0);
  });
  await check("자리가 있으면 켜는 대로 들어온다", async () => {
    const res = await owner.call("PUT", `/admin/people/${STAFF_EMAIL}/outside`, { enabled: true });
    assert.strictEqual(res.status, 200, JSON.stringify(res.data));
    assert.deepStrictEqual(outsideState.calls.pop(), { count: 2, upgradeTo: null });
    const kim = res.data.people.find((p) => p.username === STAFF_EMAIL);
    assert.strictEqual(kim.outside, true);
    assert.strictEqual(kim.outsideRequested, false);
    assert.strictEqual(res.data.outside.used, 2);
    assert.strictEqual((await outsideLogin()).status, 200);
    assert.strictEqual((await outsider.call("GET", "/auth/me")).status, 200);
  });
  await check("자리가 없으면 켜지 않고 '어느 단계로 · 얼마' 를 돌려준다 — 확인하면 단계가 오르고 켜진다", async () => {
    const asked = await owner.call("PUT", `/admin/people/${OLD_ADMIN.username}/outside`, { enabled: true });
    assert.strictEqual(asked.status, 409);
    assert.strictEqual(asked.data.code, "upgrade_needed");
    assert.strictEqual(asked.data.needs.plan.id, "pro25");
    assert.strictEqual(asked.data.needs.chargeNow, 5000);
    assert.strictEqual(asked.data.person, "총무");
    let people = await owner.call("GET", "/admin/people");
    assert.strictEqual(people.data.people.find((p) => p.username === OLD_ADMIN.username).outside, false);

    outsideState.payFails = true;
    const unpaid = await owner.call("PUT", `/admin/people/${OLD_ADMIN.username}/outside`, { enabled: true, upgradeTo: "pro25" });
    outsideState.payFails = false;
    assert.strictEqual(unpaid.status, 402);
    assert.strictEqual(unpaid.data.code, "payment_failed");
    people = await owner.call("GET", "/admin/people");
    assert.strictEqual(people.data.people.find((p) => p.username === OLD_ADMIN.username).outside, false, "결제가 안 되면 켜지 않는다");

    const done = await owner.call("PUT", `/admin/people/${OLD_ADMIN.username}/outside`, { enabled: true, upgradeTo: "pro25" });
    assert.strictEqual(done.status, 200, JSON.stringify(done.data));
    assert.strictEqual(done.data.people.find((p) => p.username === OLD_ADMIN.username).outside, true);
    assert.strictEqual(done.data.outside.tier.id, "pro25");
    assert.strictEqual(done.data.outside.used, 3);
    const logged = auditLog.filter((e) => e.event === "people.outside.changed").pop();
    assert.strictEqual(logged.detail.upgradedTo, "pro25");
  });
  await check("끄면 밖에서 열어 둔 화면이 닫히고, 줄어든 사람 수를 알린다", async () => {
    outsideState.calls.length = 0;
    const res = await owner.call("PUT", `/admin/people/${STAFF_EMAIL}/outside`, { enabled: false });
    assert.strictEqual(res.status, 200);
    assert.deepStrictEqual(outsideState.calls, [{ count: 2, upgradeTo: null }]);
    assert.strictEqual((await outsider.call("GET", "/auth/me")).status, 401);
    assert.strictEqual((await staff.call("GET", "/auth/me")).status, 200);
  });
  await check("잠그면 밖에서 쓰는 사람 수에서 빠지고, 풀어도 저절로 다시 켜지지 않는다", async () => {
    await owner.call("PUT", `/admin/people/${STAFF_EMAIL}/outside`, { enabled: true });
    outsideState.calls.length = 0;
    await owner.call("PUT", `/admin/people/${STAFF_EMAIL}`, { disabled: true });
    assert.deepStrictEqual(outsideState.calls, [{ count: 2, upgradeTo: null }]);
    const res = await owner.call("PUT", `/admin/people/${STAFF_EMAIL}`, { disabled: false });
    assert.strictEqual(res.data.people.find((p) => p.username === STAFF_EMAIL).outside, false);
    await staff.call("POST", "/auth/local/login", { username: STAFF_EMAIL, password: "after-reset-password-1" });
    await owner.call("PUT", `/admin/people/${OLD_ADMIN.username}/outside`, { enabled: false });
    outsideState.limited = false;
  });

  await check("초대를 받아 들어온 사람은 자리가 남아 있으면 저절로 밖에서도 쓴다 — 자리가 없으면 켜지 않고 요청으로 남긴다 (단계는 저절로 오르지 않는다)", async () => {
    outsideState.limited = true;
    const used = (await owner.call("GET", "/admin/people")).data.outside.used;
    outsideState.tier = { id: "pro10", name: "Pro 10", seats: used + 1, price: 9900, yearPrice: 99000 };
    outsideState.calls.length = 0;
    const join = async (email) => {
      const made = await owner.call("POST", "/admin/people/invites", { email });
      assert.strictEqual(made.status, 201, JSON.stringify(made.data));
      const res = await makeClient(base).call("POST", "/auth/invite/" + tokenOf(made.data.created.link), { password: "auto-outside-password-1", displayName: email.split("@")[0] });
      assert.strictEqual(res.status, 200, JSON.stringify(res.data));
    };
    await join("auto1@office.example");
    let people = (await owner.call("GET", "/admin/people")).data;
    assert.strictEqual(people.people.find((p) => p.username === "auto1@office.example").outside, true, "자리가 남아 있었다");
    assert.strictEqual(people.outside.used, used + 1);
    await join("auto2@office.example");
    people = (await owner.call("GET", "/admin/people")).data;
    const second = people.people.find((p) => p.username === "auto2@office.example");
    assert.strictEqual(second.outside, false, "자리가 없다");
    assert.strictEqual(second.outsideRequested, true, "주인이 보고 켜 줄 수 있게 남는다");
    assert.ok(outsideState.calls.every((c) => c.upgradeTo === null), "단계를 올리겠다는 말은 주인만 한다");
    assert.strictEqual(outsideState.tier.id, "pro10");
    // 단계가 없는 구독에서는 아무것도 하지 않는다
    outsideState.limited = false;
    outsideState.calls.length = 0;
    await join("auto3@office.example");
    assert.strictEqual(outsideState.calls.length, 0);
    // 뒤의 점검이 사람 수를 세므로 여기서 들인 사람은 내보낸다
    for (const email of ["auto1@office.example", "auto2@office.example", "auto3@office.example"]) {
      assert.strictEqual((await owner.call("DELETE", `/admin/people/${email}`)).status, 200);
    }
    removedConversations.length = 0;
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
