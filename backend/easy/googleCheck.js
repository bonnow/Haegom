// ==========================================
// Google 연결 점검 (npm run google:check) — 진짜 Google 대신 가짜 서버, PostgreSQL 없이 돈다
//   확인하는 것: 로그인 흐름(state · PKCE · 권한), 저장되는 내용, 메일 찾기·읽기·보내기, 일정, 본인만 쓰는지
// ==========================================
const PORT = 18765;
process.env.GOOGLE_OAUTH_CLIENT_ID = "test-client";
process.env.GOOGLE_OAUTH_CLIENT_SECRET = "test-secret";
process.env.GOOGLE_TOKEN_URL = `http://127.0.0.1:${PORT}/token`;
process.env.GOOGLE_AUTH_URL = `http://127.0.0.1:${PORT}/auth`;
process.env.GOOGLE_GMAIL_BASE = `http://127.0.0.1:${PORT}`;
process.env.GOOGLE_API_BASE = `http://127.0.0.1:${PORT}`;

const assert = require("assert");
const crypto = require("crypto");
const http = require("http");
const express = require("express");

const documents = require("../db/documents");
const mem = new Map();
const clone = (v) => (v === undefined ? v : JSON.parse(JSON.stringify(v)));
documents.get = (key, fallback) => (mem.has(key) ? clone(mem.get(key)) : typeof fallback === "function" ? fallback() : clone(fallback));
documents.has = (key) => mem.has(key);
documents.mutate = async (key, fn, options = {}) => {
  const initial = typeof options.fallback === "function" ? options.fallback() : options.fallback === undefined ? {} : clone(options.fallback);
  const draft = mem.has(key) ? clone(mem.get(key)) : initial;
  const result = await fn(draft);
  mem.set(key, clone(draft));
  return result;
};
const envelope = require("../security/envelope");
envelope.seal = (_c, plain) => `enc:test:${Buffer.from(String(plain)).toString("base64")}`;
envelope.open = (value) => Buffer.from(String(value).replace(/^enc:test:/, ""), "base64").toString();
envelope.isEncrypted = (value) => String(value).startsWith("enc:");
const audit = require("../security/audit");
const events = [];
audit.record = async (entry) => {
  events.push(`${entry.event}:${entry.outcome || "ok"}`);
};

const store = require("../integrations/store");
const outboundContext = require("../security/outboundContext");
const google = require("../integrations/connectors/google");
const signIn = require("./google");

// ---- 가짜 Google ----
const b64 = (s) => Buffer.from(s, "utf8").toString("base64url");
const MESSAGES = {
  msg0000001: { id: "msg0000001", snippet: "12월 견적서 보내드립니다", labelIds: ["UNREAD"], payload: { headers: [{ name: "From", value: "이대리 <lee@partner.co.kr>" }, { name: "Subject", value: "12월 견적서" }, { name: "Date", value: "Mon, 30 Nov 2026 09:00:00 +0900" }], mimeType: "multipart/alternative", parts: [{ mimeType: "text/plain", body: { data: b64("안녕하세요. 견적서 첨부드립니다.") } }, { mimeType: "text/html", body: { data: b64("<p>html</p>") } }] } },
  msg0000002: { id: "msg0000002", snippet: "회의 안내", labelIds: [], payload: { headers: [{ name: "From", value: "kim@acme.kr" }, { name: "Subject", value: "주간 회의" }], mimeType: "text/html", body: { data: b64("<p>목요일 <b>3시</b></p>") } } },
};
const seen = { tokenForms: [], sent: [], auth: [] };
let refreshOk = true;
const fake = http.createServer((req, res) => {
  const url = new URL(req.url, "http://x");
  const json = (body, status = 200) => {
    res.writeHead(status, { "Content-Type": "application/json" });
    res.end(JSON.stringify(body));
  };
  let raw = "";
  req.on("data", (c) => (raw += c));
  req.on("end", () => {
    if (url.pathname === "/token") {
      const form = Object.fromEntries(new URLSearchParams(raw));
      seen.tokenForms.push(form);
      if (form.grant_type === "authorization_code") {
        if (form.code !== "good-code") return json({ error: "invalid_grant" }, 400);
        return json({ access_token: "at-1", refresh_token: "rt-secret-1", expires_in: 3600, scope: form.scopeOverride || google.oauth.scopes.join(" ") });
      }
      if (!refreshOk || form.refresh_token !== "rt-secret-1") return json({ error: "invalid_grant", error_description: "Token has been expired or revoked." }, 400);
      return json({ access_token: "at-2", expires_in: 3600 });
    }
    seen.auth.push(req.headers.authorization);
    if (!/^Bearer at-/.test(req.headers.authorization || "")) return json({ error: { message: "unauthorized" } }, 401);
    if (url.pathname === "/gmail/v1/users/me/profile") return json({ emailAddress: "owner@gmail.com" });
    if (url.pathname === "/gmail/v1/users/me/messages" && req.method === "GET") return json({ messages: Object.keys(MESSAGES).map((id) => ({ id })) });
    if (url.pathname === "/gmail/v1/users/me/messages/send") {
      seen.sent.push(JSON.parse(raw).raw);
      return json({ id: "sent00001" });
    }
    const m = url.pathname.match(/^\/gmail\/v1\/users\/me\/messages\/(\w+)$/);
    if (m && MESSAGES[m[1]]) return json(MESSAGES[m[1]]);
    if (url.pathname === "/calendar/v3/calendars/primary/events") return json({ items: [{ summary: "거래처 미팅", start: { dateTime: "2026-12-01T10:00:00+09:00" }, end: { dateTime: "2026-12-01T11:00:00+09:00" }, attendees: [{ email: "lee@partner.co.kr" }] }, { start: { date: "2026-12-02" }, end: { date: "2026-12-03" } }] });
    json({ error: { message: "not found" } }, 404);
  });
});

let passed = 0;
async function check(name, fn) {
  await fn();
  passed++;
  console.log(`  ✓ ${name}`);
}

async function main() {
  await new Promise((resolve) => fake.listen(PORT, "127.0.0.1", resolve));

  // ---- 앱: 세션 하나짜리 가짜 로그인 ----
  const session = { save: (cb) => cb() };
  let currentUser = { username: "owner", role: "admin" };
  const app = express();
  app.use((req, _res, next) => {
    req.user = currentUser;
    req.session = session;
    next();
  });
  app.use("/g", signIn.createRouter());
  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}/g`;
  const get = (path) => fetch(base + path, { redirect: "manual" });

  console.log("Google 로 로그인");
  await check("연결 전 상태", async () => {
    const body = await (await get("/status")).json();
    assert.deepStrictEqual(body, { configured: true, here: true, allowed: true, connected: null });
  });
  let state;
  await check("시작: 동의 화면으로 보내고 state · PKCE 를 세션에 적는다", async () => {
    const res = await get("/start?returnTo=/welcome%3Fstep%3Dmessenger");
    assert.strictEqual(res.status, 302);
    const to = new URL(res.headers.get("location"));
    assert.strictEqual(to.pathname, "/auth");
    assert.strictEqual(to.searchParams.get("access_type"), "offline");
    assert.strictEqual(to.searchParams.get("code_challenge_method"), "S256");
    assert.ok(to.searchParams.get("scope").includes("gmail.readonly"));
    assert.ok(to.searchParams.get("redirect_uri").endsWith("/api/account/google/callback"));
    state = to.searchParams.get("state");
    assert.strictEqual(session.googleFlow.state, state);
    assert.strictEqual(to.searchParams.get("code_challenge"), crypto.createHash("sha256").update(session.googleFlow.verifier).digest("base64url"));
  });
  await check("돌아갈 곳은 같은 사이트 안의 경로만", async () => {
    for (const bad of ["https://evil.example", "//evil.example", "/\\evil"]) assert.strictEqual(signIn._internals.safeReturnTo(bad), "/account");
    assert.strictEqual(signIn._internals.safeReturnTo("/welcome?step=mail"), "/welcome?step=mail");
  });
  await check("state 가 다르면 거절하고, 같은 흐름은 다시 쓸 수 없다", async () => {
    const res = await get("/callback?code=good-code&state=wrong");
    assert.match(res.headers.get("location"), /^\/welcome\?step=messenger&connect_error=state$/);
    const again = await get(`/callback?code=good-code&state=${state}`);
    assert.match(again.headers.get("location"), /connect_error=expired/);
    assert.strictEqual(store.listIntegrations().length, 0);
  });
  await check("사용자가 동의를 취소하면 그렇게 알려 준다", async () => {
    const start = new URL((await get("/start?returnTo=/welcome")).headers.get("location"));
    const res = await get(`/callback?error=access_denied&state=${start.searchParams.get("state")}`);
    assert.strictEqual(res.headers.get("location"), "/welcome?connect_error=denied");
  });
  await check("성공: 연결이 만들어지고, 토큰은 암호화 저장, 연결한 사람 것으로 표시", async () => {
    const start = new URL((await get("/start?returnTo=/welcome")).headers.get("location"));
    const res = await get(`/callback?code=good-code&state=${start.searchParams.get("state")}`);
    assert.strictEqual(res.headers.get("location"), "/welcome?connected=google");
    const form = seen.tokenForms.find((f) => f.grant_type === "authorization_code" && f.code === "good-code");
    assert.ok(form.code_verifier && form.client_secret === "test-secret");
    const [saved] = store.listIntegrations();
    assert.strictEqual(saved.type, "google");
    assert.strictEqual(saved.config.email, "owner@gmail.com");
    assert.strictEqual(saved.config.ownerUsername, "owner");
    assert.ok(saved.secrets.refreshToken.startsWith("enc:"));
    assert.ok(!JSON.stringify(saved).includes("rt-secret-1"));
    assert.ok(saved.tools.send_mail.confirm === true, "보내기는 실행 전에 확인");
    assert.ok(saved.tools.search_mail.confirm === false);
    const status = await (await get("/status")).json();
    assert.strictEqual(status.connected.email, "owner@gmail.com");
    assert.ok(!JSON.stringify(status).includes("rt-secret"));
    assert.ok(events.includes("easy.google.connect:ok"));
  });
  await check("다시 연결해도 연결이 늘지 않는다", async () => {
    const start = new URL((await get("/start")).headers.get("location"));
    await get(`/callback?code=good-code&state=${start.searchParams.get("state")}`);
    assert.strictEqual(store.listIntegrations().length, 1);
  });
  await check("다른 관리자에게는 연결 안 됨으로 보인다", async () => {
    currentUser = { username: "manager", role: "admin" };
    assert.strictEqual((await (await get("/status")).json()).connected, null);
    currentUser = { username: "owner", role: "admin" };
  });

  console.log("사람마다 자기 연결");
  await check("직원이 연결하면 그 사람 것이 따로 생긴다", async () => {
    currentUser = { username: "staff1", role: "user", kind: "employee" };
    const start = new URL((await get("/start?returnTo=/account")).headers.get("location"));
    const res = await get(`/callback?code=good-code&state=${start.searchParams.get("state")}`);
    assert.strictEqual(res.headers.get("location"), "/account?connected=google");
    const all = store.listIntegrations();
    assert.strictEqual(all.length, 2);
    assert.deepStrictEqual(all.map((i) => i.config.ownerUsername).sort(), ["owner", "staff1"]);
    assert.notStrictEqual(all[0].id, all[1].id);
    const mineNow = all.find((i) => i.config.ownerUsername === "staff1");
    assert.strictEqual(google.allowedFor(mineNow, google.actions[0], { username: "owner" }), false, "주인도 직원의 편지함은 못 쓴다");
    assert.strictEqual(google.personal, true);
    assert.strictEqual(google.ownerOf(mineNow), "staff1");
  });
  await check("내 연결만 끊긴다", async () => {
    const res = await fetch(base + "/", { method: "DELETE" });
    assert.strictEqual(res.status, 200);
    const all = store.listIntegrations();
    assert.strictEqual(all.length, 1);
    assert.strictEqual(all[0].config.ownerUsername, "owner");
    assert.strictEqual((await (await get("/status")).json()).connected, null);
    assert.ok(events.includes("easy.google.disconnect:ok"));
  });
  await check("내보내면 그 사람 연결이 지워진다", async () => {
    const start = new URL((await get("/start")).headers.get("location"));
    await get(`/callback?code=good-code&state=${start.searchParams.get("state")}`);
    assert.strictEqual(store.listIntegrations().length, 2);
    await signIn.removeOf("staff1");
    assert.deepStrictEqual(store.listIntegrations().map((i) => i.config.ownerUsername), ["owner"]);
    currentUser = { username: "owner", role: "admin" };
  });
  await check("사무실의 다른 기기에서는 시작하지 않는다 (Google 이 이 PC 주소로 돌려보내서 길을 잃는다)", async () => {
    const { canConnectHere } = signIn._internals;
    assert.strictEqual(canConnectHere({ hostname: "localhost" }), true);
    assert.strictEqual(canConnectHere({ hostname: "192.168.0.7" }), false);
    assert.strictEqual(canConnectHere({ hostname: "" }), false);
  });

  console.log("Gmail · 캘린더 도구");
  const saved = store.listIntegrations()[0];
  const runtime = store.toRuntime(saved);
  const ctx = { integration: runtime, config: runtime.config, secrets: runtime.secrets, user: { username: "owner", displayName: "주인" }, timeoutMs: 5000 };
  const action = (name) => google.actions.find((a) => a.name === name);
  const run = (name, args) => outboundContext.run({}, () => action(name).run(ctx, args));

  await check("앱에서 시작한 로그인만 앱으로 돌려보낸다", async () => {
    const { appUrl } = require("../auth/appReturn");
    const env = { HAEGOM_DESKTOP: "1" };
    const req = (over = {}) => ({ method: "GET", hostname: "localhost", headers: { "user-agent": "Chrome" }, session: {}, path: "/api/account/google/callback", query: { state: "s" }, originalUrl: "/api/account/google/callback?state=s&code=c", ...over });
    assert.strictEqual(appUrl(req(), env), "haegom://return?to=%2Fapi%2Faccount%2Fgoogle%2Fcallback%3Fstate%3Ds%26code%3Dc");
    assert.ok(appUrl(req({ path: "/api/auth/oidc/okta/callback" }), env));
    assert.strictEqual(appUrl(req({ session: { googleFlow: {} } }), env), null, "브라우저에서 시작했으면 브라우저에서 끝낸다");
    assert.strictEqual(appUrl(req({ headers: { "user-agent": "AppleWebKit HaegomApp/1" } }), env), null, "앱 창은 다시 넘기지 않는다");
    assert.strictEqual(appUrl(req({ hostname: "192.168.0.7" }), env), null);
    assert.strictEqual(appUrl(req({ path: "/api/account/google/start" }), env), null);
    assert.strictEqual(appUrl(req(), {}), null, "서버로 설치한 해곰에는 앱이 없다");
  });
  await check("본인에게만 도구가 보인다", async () => {
    assert.strictEqual(google.allowedFor(saved, action("search_mail"), { username: "owner" }), true);
    assert.strictEqual(google.allowedFor(saved, action("search_mail"), { username: "staff1" }), false);
    assert.strictEqual(google.allowedFor(saved, action("search_mail"), null), false);
  });
  await check("메일 찾기: refresh token 으로 access token 을 받아 쓴다", async () => {
    const out = await run("search_mail", { query: "is:unread" });
    assert.strictEqual(out.count, 2);
    assert.strictEqual(out.messages[0].subject, "12월 견적서");
    assert.strictEqual(out.messages[0].unread, true);
    assert.ok(seen.auth.includes("Bearer at-2"));
  });
  await check("메일 읽기: 글자 본문 우선, HTML 만 있으면 글자로 바꿔서", async () => {
    assert.strictEqual((await run("read_mail", { id: "msg0000001" })).body, "안녕하세요. 견적서 첨부드립니다.");
    assert.match((await run("read_mail", { id: "msg0000002" })).body, /목요일\s*3시/);
    await assert.rejects(run("read_mail", { id: "../../etc" }), /메일 ID/);
  });
  await check("메일 보내기: 한글 제목·본문이 깨지지 않는다", async () => {
    const out = await run("send_mail", { to: "lee@partner.co.kr, park@partner.co.kr", subject: "12월 견적서 회신", body: "확인했습니다.\n감사합니다." });
    assert.strictEqual(out.sent, true);
    const text = Buffer.from(seen.sent.pop(), "base64url").toString("utf8");
    assert.match(text, /^From: owner@gmail\.com\r\nTo: lee@partner\.co\.kr, park@partner\.co\.kr\r\n/);
    const subject = text.match(/Subject: =\?UTF-8\?B\?(.+?)\?=/)[1];
    assert.strictEqual(Buffer.from(subject, "base64").toString("utf8"), "12월 견적서 회신");
    const body = text.split("\r\n\r\n")[1].replace(/\r\n/g, "");
    assert.strictEqual(Buffer.from(body, "base64").toString("utf8"), "확인했습니다.\n감사합니다.");
  });
  await check("메일 보내기: 헤더에 다른 줄을 끼워 넣을 수 없다", async () => {
    await assert.rejects(run("send_mail", { to: "a@b.com\r\nBcc: spy@evil.com", subject: "x", body: "y" }), /메일 주소가 아니에요/);
    const raw = google._internals.buildRawMessage({ from: "o@g.com", to: ["a@b.com"], subject: "hi\r\nBcc: spy@evil.com", text: "y" });
    assert.ok(!/^Bcc:/m.test(Buffer.from(raw, "base64url").toString("utf8")));
    await assert.rejects(run("send_mail", { to: "a@b.com", subject: "", body: "y" }), /제목/);
    assert.strictEqual(seen.sent.length, 0);
  });
  await check("일정 보기", async () => {
    const out = await run("list_events", {});
    assert.strictEqual(out.events[0].title, "거래처 미팅");
    assert.strictEqual(out.events[1].allDay, true);
    assert.strictEqual(out.events[1].title, "(제목 없음)");
  });
  await check("Google 에서 접근을 끊으면 다시 연결하라고 알려 준다", async () => {
    refreshOk = false;
    google._internals.tokenCache.clear();
    await assert.rejects(run("search_mail", {}), /다시 연결/);
  });

  server.close();
  fake.close();
  console.log(`\n${passed} checks passed`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
