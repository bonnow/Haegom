// ==========================================
// 로컬 로그인 + 2단계 인증 흐름 통합 점검
//   PostgreSQL 없이 확인하려고 저장소·키·감사로그만 메모리 스텁으로 바꿔 끼우고,
//   실제 express 앱에 auth 라우터를 그대로 올려 HTTP 로 호출한다.
//   실행: npm run mfa:check
// ==========================================
const assert = require("assert");
const http = require("http");
const path = require("path");

// ------------------------------------------
// 1. 인프라 의존성 스텁 (require 되기 전에 캐시에 심는다)
// ------------------------------------------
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
// 암호화는 여기서는 "enc:" 접두어만 붙여 왕복을 흉내낸다 (실제 동작은 security/* 가 담당)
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
    const count = (failures.get(key) || 0) + 1;
    failures.set(key, count);
    return count;
  },
  clear: async (ip, username) => void failures.delete(`${ip}|${username}`),
});
stub("../security/httpGuards", { rateLimit: () => (req, res, next) => next() });

const session = require("express-session");
stub("../db/sessionStore", { PgSessionStore: session.MemoryStore });
stub("../security/keyring", { sessionSecrets: () => ["mfa-flow-test-secret"] });

// ------------------------------------------
// 2. 앱 구성
// ------------------------------------------
const express = require("express");
const store = require("./store");
const totp = require("./totp");
const { hashPassword } = require("./password");
const { setupAuth, authErrorHandler } = require("./index");

const USERNAME = "breakglass";
const PASSWORD = "correct-horse-battery-staple";

async function seed(mfaPolicy) {
  documentStore.set("auth", {
    publicBaseUrl: "http://localhost:5173",
    sessionTtlMinutes: 480,
    localLoginEnabled: true,
    mfa: mfaPolicy,
    localAdmins: [
      { username: USERNAME, displayName: "Break glass", email: "", passwordHash: await hashPassword(PASSWORD), createdAt: new Date().toISOString() },
    ],
    providers: [],
  });
}

function setPolicy(policy) {
  const doc = documentStore.get("auth");
  doc.mfa = policy;
  documentStore.set("auth", doc);
}

function currentAdmin() {
  return store.readAuthConfig().localAdmins.find((a) => a.username === USERNAME);
}

// ------------------------------------------
// 3. 쿠키를 들고 다니는 작은 클라이언트
// ------------------------------------------
function makeClient(baseUrl) {
  let cookie = "";
  return {
    reset: () => {
      cookie = "";
    },
    async call(method, url, body) {
      const res = await fetch(baseUrl + url, {
        method,
        headers: {
          "content-type": "application/json",
          "x-haegom-csrf": "1",
          ...(cookie ? { cookie } : {}),
        },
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

// ------------------------------------------
// 4. 실행
// ------------------------------------------
// 이미 쓴 코드는 재사용할 수 없으므로 다음 30초 구간이 시작될 때까지 기다린다
function waitForNextCode() {
  const period = totp.PERIOD_SECONDS * 1000;
  const wait = period - (Date.now() % period) + 1200;
  console.log(`  ⏳ 다음 코드까지 ${Math.round(wait / 1000)}초 대기`);
  return new Promise((resolve) => setTimeout(resolve, wait));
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

const OFF = { local: { mode: "off" }, sso: { mode: "off", appliesTo: "all" } };
const REQUIRED = { local: { mode: "required" }, sso: { mode: "off", appliesTo: "all" } };
const OPTIONAL = { local: { mode: "optional" }, sso: { mode: "off", appliesTo: "all" } };

(async function run() {
  const app = express();
  app.set("trust proxy", true);
  app.use(express.json());
  setupAuth(app);
  app.use(authErrorHandler);
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const client = makeClient(`http://127.0.0.1:${server.address().port}/api/auth`);

  console.log("\n로컬 로그인 (MFA 꺼짐)");
  await seed(OFF);
  await check("잘못된 비밀번호는 401", async () => {
    const res = await client.call("POST", "/local/login", { username: USERNAME, password: "nope" });
    assert.strictEqual(res.status, 401);
  });
  await check("맞는 비밀번호는 바로 로그인", async () => {
    client.reset();
    const res = await client.call("POST", "/local/login", { username: USERNAME, password: PASSWORD });
    assert.strictEqual(res.status, 200, JSON.stringify(res.data));
    assert.strictEqual(res.data.user.username, USERNAME);
    assert.strictEqual(res.data.user.mfa.verified, false);
    const me = await client.call("GET", "/me");
    assert.strictEqual(me.status, 200);
  });

  console.log("\nMFA 필수 — 로그인 직후 등록");
  setPolicy(REQUIRED);
  let secret = null;
  await check("비밀번호만으로는 세션이 열리지 않는다", async () => {
    client.reset();
    const res = await client.call("POST", "/local/login", { username: USERNAME, password: PASSWORD });
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.data.mfaRequired, true);
    assert.strictEqual(res.data.step, "enroll");
    const me = await client.call("GET", "/me");
    assert.strictEqual(me.status, 401, "2단계 전에는 /me 가 열리면 안 된다");
  });
  await check("등록 화면은 QR + 시크릿을 준다", async () => {
    const res = await client.call("GET", "/local/mfa/enroll");
    assert.strictEqual(res.status, 200, JSON.stringify(res.data));
    assert.ok(res.data.qrSvg.startsWith("<svg "));
    assert.ok(res.data.otpauthUrl.startsWith("otpauth://totp/Haegom:"));
    assert.strictEqual(res.data.digits, 6);
    secret = res.data.secret;
    assert.strictEqual(currentAdmin().mfa, undefined, "확인 전에는 저장되면 안 된다");
  });
  await check("틀린 코드는 거부", async () => {
    const res = await client.call("POST", "/local/mfa/enroll", { code: "000000" });
    assert.strictEqual(res.status, 401);
    assert.strictEqual(currentAdmin().mfa, undefined);
  });
  let recoveryCodes = null;
  await check("맞는 코드로 등록 + 복구 코드 10개 발급", async () => {
    const res = await client.call("POST", "/local/mfa/enroll", { code: totp.generateCode(secret) });
    assert.strictEqual(res.status, 200, JSON.stringify(res.data));
    assert.strictEqual(res.data.recoveryCodes.length, 10);
    assert.strictEqual(res.data.user.mfa.verified, true);
    recoveryCodes = res.data.recoveryCodes;
    const admin = currentAdmin();
    assert.strictEqual(admin.mfa.secret, secret, "시크릿이 복호화돼 읽혀야 한다");
    assert.strictEqual(admin.mfa.recoveryCodes.length, 10);
    assert.ok(admin.mfa.recoveryCodes.every((c) => !String(c.hash).includes("-")), "복구 코드는 해시로만 저장");
  });
  await check("DB 에는 시크릿이 암호문으로 들어간다", () => {
    const raw = documentStore.get("auth").localAdmins[0];
    assert.ok(String(raw.mfa.secret).startsWith("enc:"), raw.mfa.secret);
    assert.notStrictEqual(raw.mfa.secret, secret);
  });
  await check("등록 직후 세션은 열려 있다", async () => {
    const me = await client.call("GET", "/me");
    assert.strictEqual(me.status, 200);
    assert.strictEqual(me.data.user.mfa.method, "totp");
  });

  console.log("\n두 번째 로그인 — 코드 확인");
  await check("비밀번호 뒤에 verify 단계", async () => {
    await client.call("POST", "/logout");
    client.reset();
    const res = await client.call("POST", "/local/login", { username: USERNAME, password: PASSWORD });
    assert.strictEqual(res.data.step, "verify");
    assert.strictEqual(res.data.recoveryAvailable, true);
  });
  await check("틀린 코드는 401, 세션은 아직 닫혀 있다", async () => {
    const res = await client.call("POST", "/local/mfa/verify", { code: "123456" });
    assert.strictEqual(res.status, 401);
    assert.strictEqual((await client.call("GET", "/me")).status, 401);
  });
  let usedCode = null;
  await check("맞는 코드로 로그인", async () => {
    // 등록에 쓴 코드의 타임스텝은 이미 소모됐으므로 다음 코드가 나올 때까지 기다린다
    await waitForNextCode();
    usedCode = totp.generateCode(secret);
    const res = await client.call("POST", "/local/mfa/verify", { code: usedCode });
    assert.strictEqual(res.status, 200, JSON.stringify(res.data));
    assert.strictEqual(res.data.method, "totp");
    assert.strictEqual((await client.call("GET", "/me")).status, 200);
  });
  await check("같은 코드 재사용은 거부 (replay 방지)", async () => {
    await client.call("POST", "/logout");
    client.reset();
    await client.call("POST", "/local/login", { username: USERNAME, password: PASSWORD });
    const res = await client.call("POST", "/local/mfa/verify", { code: usedCode });
    assert.strictEqual(res.status, 401);
    assert.match(res.data.error, /already used/);
  });
  await check("복구 코드로도 로그인되고, 한 번 쓰면 끝", async () => {
    const code = recoveryCodes[0];
    const res = await client.call("POST", "/local/mfa/verify", { code });
    assert.strictEqual(res.status, 200, JSON.stringify(res.data));
    assert.strictEqual(res.data.method, "recovery");
    assert.strictEqual(res.data.recoveryCodesRemaining, 9);

    await client.call("POST", "/logout");
    client.reset();
    await client.call("POST", "/local/login", { username: USERNAME, password: PASSWORD });
    const again = await client.call("POST", "/local/mfa/verify", { code });
    assert.strictEqual(again.status, 401);
  });
  await check("만료된 2단계 세션은 410", async () => {
    client.reset();
    const res = await client.call("POST", "/local/mfa/verify", { code: totp.generateCode(secret) });
    assert.strictEqual(res.status, 410);
    assert.strictEqual(res.data.code, "mfa_expired");
  });

  console.log("\n본인 관리 / 정책 상호작용");
  await check("필수 정책에서는 본인도 끌 수 없다", async () => {
    client.reset();
    await client.call("POST", "/local/login", { username: USERNAME, password: PASSWORD });
    await client.call("POST", "/local/mfa/verify", { code: recoveryCodes[1] });
    const status = await client.call("GET", "/mfa/status");
    assert.strictEqual(status.data.enrolled, true);
    assert.strictEqual(status.data.required, true);
    const res = await client.call("POST", "/mfa/disable", { password: PASSWORD, code: totp.generateCode(secret) });
    assert.strictEqual(res.status, 403);
  });
  await check("복구 코드 재발급은 이전 것을 무효화", async () => {
    const res = await client.call("POST", "/mfa/recovery-codes", { code: totp.generateCode(secret) });
    assert.strictEqual(res.status, 200, JSON.stringify(res.data));
    assert.strictEqual(res.data.recoveryCodes.length, 10);
    assert.strictEqual(res.data.recoveryCodesRemaining, 10);
    const old = recoveryCodes[2];
    recoveryCodes = res.data.recoveryCodes;
    await client.call("POST", "/logout");
    client.reset();
    await client.call("POST", "/local/login", { username: USERNAME, password: PASSWORD });
    const stale = await client.call("POST", "/local/mfa/verify", { code: old });
    assert.strictEqual(stale.status, 401, "예전 복구 코드는 더 이상 통하지 않아야 한다");
  });
  await check("정책을 꺼도 등록한 사람은 계속 코드를 요구받는다", async () => {
    setPolicy(OFF);
    client.reset();
    const res = await client.call("POST", "/local/login", { username: USERNAME, password: PASSWORD });
    assert.strictEqual(res.data.step, "verify");
  });
  await check("선택 정책에서는 본인이 끌 수 있다 (비밀번호 + 코드)", async () => {
    setPolicy(OPTIONAL);
    const login = await client.call("POST", "/local/mfa/verify", { code: recoveryCodes[0] });
    assert.strictEqual(login.status, 200, JSON.stringify(login.data));
    const wrong = await client.call("POST", "/mfa/disable", { password: "nope", code: totp.generateCode(secret) });
    assert.strictEqual(wrong.status, 401);
    const res = await client.call("POST", "/mfa/disable", { password: PASSWORD, code: totp.generateCode(secret) });
    assert.strictEqual(res.status, 200, JSON.stringify(res.data));
    assert.strictEqual(res.data.enrolled, false);
    assert.strictEqual(currentAdmin().mfa, undefined);
  });
  await check("끈 뒤에는 비밀번호만으로 로그인", async () => {
    await client.call("POST", "/logout");
    client.reset();
    const res = await client.call("POST", "/local/login", { username: USERNAME, password: PASSWORD });
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.data.mfaRequired, undefined);
  });
  await check("본인이 다시 켜기 (선택 정책)", async () => {
    const start = await client.call("POST", "/mfa/enroll/start");
    assert.strictEqual(start.status, 200, JSON.stringify(start.data));
    const bad = await client.call("POST", "/mfa/enroll/confirm", { code: "000000" });
    assert.strictEqual(bad.status, 401);
    const ok = await client.call("POST", "/mfa/enroll/confirm", { code: totp.generateCode(start.data.secret) });
    assert.strictEqual(ok.status, 200, JSON.stringify(ok.data));
    assert.strictEqual(ok.data.enrolled, true);
    assert.strictEqual(ok.data.recoveryCodes.length, 10);
  });
  await check("감사 로그에 기록이 남는다", () => {
    const events = auditLog.map((e) => e.event);
    for (const expected of ["auth.local.mfa.enrolled", "auth.local.mfa.ok", "auth.local.mfa.failed", "auth.local.mfa.recovery.used", "auth.local.mfa.disabled"]) {
      assert.ok(events.includes(expected), `${expected} 누락 (${[...new Set(events)].join(", ")})`);
    }
  });

  server.close();
  console.log(failed === 0 ? `\n로그인 흐름 ${passed}건 모두 통과 ✅` : `\n실패 ${failed}건 ❌`);
  process.exit(failed === 0 ? 0 : 1);
})();
