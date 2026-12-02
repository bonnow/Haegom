#!/usr/bin/env node
// ==========================================
// 보안 적용 자가 점검 — "추가한 보안 기능이 실제 DB·서버에 적용됐는지" 확인
//
//   node security/selftest.js                         DB 점검만 (backend/.env 사용)
//   node security/selftest.js --url http://localhost:3000   + 실행 중인 서버에 HTTP 점검
//   npm run security:check -- --url https://haegom.corp.local
//
// 읽기 전용: 데이터나 설정을 바꾸지 않는다 (로그인 시도·계정 잠금도 하지 않음)
// 결과: ✅ 통과 · ⚠️ 확인 필요 · ❌ 실패  — 실패가 하나라도 있으면 종료 코드 1
// ==========================================
require("dotenv").config({ path: require("path").join(__dirname, "..", ".env"), quiet: true });
const tls = require("tls");
const db = require("../db");
const keyring = require("./keyring");
const documents = require("../db/documents");
const integrity = require("./integrity");
const catalog = require("./catalog");
const fieldCrypto = require("./fieldCrypto");
const envelope = require("./envelope");
const audit = require("./audit");
const preflight = require("./preflight");

const results = [];
let section = "";
const out = (status, title, detail) => {
  results.push({ status, section, title });
  const icon = { pass: "✅", warn: "⚠️ ", fail: "❌" }[status];
  console.log(`  ${icon} ${title}${detail ? `\n       ${detail}` : ""}`);
};
const pass = (t, d) => out("pass", t, d);
const warn = (t, d) => out("warn", t, d);
const fail = (t, d) => out("fail", t, d);
const head = (name) => {
  section = name;
  console.log(`\n■ ${name}`);
};

const argUrl = (() => {
  const i = process.argv.indexOf("--url");
  return i > -1 ? String(process.argv[i + 1] || "").replace(/\/+$/, "") : null;
})();

// ------------------------------------------
// DB 점검
// ------------------------------------------
async function checkDatabase() {
  head("1. 마이그레이션 · 키 계층");
  const { rows: mig } = await db.query("SELECT id FROM schema_migrations");
  const applied = new Set(mig.map((r) => r.id));
  for (const id of ["003_security", "004_audit_purge_function"]) {
    applied.has(id) ? pass(`마이그레이션 ${id} 적용됨`) : fail(`마이그레이션 ${id} 없음`, "서버를 새 코드로 한 번 시작하세요");
  }
  const keys = keyring.status();
  pass(`KEK 가 DB 의 키와 일치 (KEK ${keys.kekId}, 출처: ${keys.kekSource.type})`);
  for (const [purpose, info] of Object.entries(keys.purposes)) {
    info.activeId ? pass(`${purpose} 키 활성 (${info.activeId})`) : fail(`${purpose} 키 없음`);
  }
  if (["legacy-file", "legacy-env", "env", "generated"].includes(keys.kekSource.type)) {
    warn("KEK 가 운영 권장 방식(파일 600 / HSM·Vault 명령)이 아님", "HAEGOM_KEK_FILE 또는 HAEGOM_KEK_COMMAND 로 옮기세요 (docs/security.md 8장)");
  }

  head("2. 설정 문서 안의 비밀값 (DB 에 평문이 남았는지)");
  const { rows: docs } = await db.query("SELECT key, value::text AS text, value, mac FROM app_documents");
  const v1 = docs.filter((d) => d.text.includes("enc:v1:")).map((d) => d.key);
  v1.length ? warn(`이전 형식(enc:v1) 암호문 남음: ${v1.join(", ")}`, "서버 시작 1분 후 자동 전환 — Security › Encryption › Update existing rows now") : pass("이전 형식(enc:v1) 암호문 없음");
  const plain = [];
  const byKey = Object.fromEntries(docs.map((d) => [d.key, d.value]));
  for (const c of (byKey["llm.registry"] && byKey["llm.registry"].connections) || []) {
    if (c.apiKey && !envelope.isEncrypted(c.apiKey)) plain.push(`AI 모델 '${c.name}' API 키`);
    if (c.tlsClientKey && !envelope.isEncrypted(c.tlsClientKey)) plain.push(`AI 모델 '${c.name}' TLS 개인키`);
  }
  for (const i of (byKey.integrations && byKey.integrations.integrations) || []) {
    for (const [k, v] of Object.entries(i.secrets || {})) if (v && !envelope.isEncrypted(v)) plain.push(`연동 '${i.name}' ${k}`);
  }
  for (const p of (byKey.auth && byKey.auth.providers) || []) if (p.oidc && p.oidc.clientSecret && !envelope.isEncrypted(p.oidc.clientSecret)) plain.push(`SSO '${p.name}' client secret`);
  for (const a of (byKey.auth && byKey.auth.localAdmins) || []) {
    if (a.email && !envelope.isEncrypted(a.email)) plain.push(`로컬 관리자 '${a.username}' 이메일`);
    if (a.passwordHash && !String(a.passwordHash).startsWith("scrypt$")) plain.push(`로컬 관리자 '${a.username}' 비밀번호가 해시가 아님`);
  }
  plain.length ? fail(`평문 비밀값 ${plain.length}개`, plain.join(" · ")) : pass("API 키·연동 비밀번호·SSO secret·관리자 이메일 모두 암호화됨");

  // 비밀값 복호화 왕복 (키가 실제로 맞는지)
  const sample = docs.map((d) => (d.text.match(/enc:v2:[^"]+/) || [])[0]).find(Boolean);
  if (sample) {
    try {
      envelope.open(sample);
      pass("저장된 암호문을 현재 키로 복호화 가능");
    } catch (err) {
      fail("저장된 암호문 복호화 실패", err.message);
    }
  }

  head("3. 위·변조 탐지");
  let tampered = 0;
  for (const d of docs) {
    if (!integrity.isProtected(d.key)) continue;
    if (!integrity.verifyDocument(d.key, d.value, d.mac)) {
      tampered += 1;
      fail(`'${d.key}' 설정 서명 불일치 — 서버가 이 설정을 잠급니다`, "node security/cli.js verify 로 내용 확인");
    }
  }
  if (!tampered) pass(`보안 설정 서명 정상 (${docs.filter((d) => integrity.isProtected(d.key)).map((d) => d.key).join(", ")})`);
  const { rows: tokens } = await db.query("SELECT * FROM api_tokens");
  const iso = (v) => (v ? new Date(v).toISOString() : "");
  const badTokens = tokens.filter((t) => !integrity.verifyRecord(t.mac, "api_token", t.id, t.token_hash, (t.scopes || []).join(","), (t.allowed_cidrs || []).join(","), iso(t.expires_at), iso(t.revoked_at)));
  badTokens.length ? fail(`서비스 토큰 ${badTokens.length}개 서명 불일치`) : pass(`서비스 토큰 서명 정상 (${tokens.length}개, 활성 ${tokens.filter((t) => !t.revoked_at && (!t.expires_at || new Date(t.expires_at) > new Date())).length}개)`);
  if (!tokens.some((t) => !t.revoked_at)) warn("활성 서비스 토큰 없음", "ServiceNow 가 /api/assist 를 쓰려면 Security › Service tokens 에서 발급");
  const chain = await audit.verifyChain({ limit: 100000 });
  if (chain.truncated) fail(`감사 로그가 끝에서 잘렸습니다 — ${chain.truncated}`, "체인만 보면 멀쩡해 보입니다. 머리 고정점(app_meta: security.audit.anchor)과 어긋났습니다");
  else if (!chain.ok) fail(`감사 로그 체인 끊김 (행 ${chain.brokenIds.slice(0, 5).join(", ")})`, "누군가 DB 에서 감사 로그를 수정·삭제했습니다");
  else if (!chain.anchored) warn(`감사 로그 체인 정상 (${chain.checked}행) — 머리 고정점 없음`, "이 버전으로 올린 뒤 첫 감사 기록이 남으면 자동으로 생깁니다. 그전까지는 끝에서 자르는 조작을 잡지 못합니다");
  else pass(`감사 로그 체인 정상 (${chain.checked}행, 머리 고정점 확인됨)`);
  try {
    await db.tx(async (client) => {
      await client.query("SAVEPOINT t");
      await client.query("UPDATE security_audit_log SET event = event WHERE id = (SELECT min(id) FROM security_audit_log)");
      throw Object.assign(new Error("update allowed"), { allowed: true });
    });
  } catch (err) {
    if (err.allowed) {
      const { rows } = await db.query("SELECT count(*)::int AS n FROM security_audit_log");
      rows[0].n ? fail("감사 로그를 UPDATE 할 수 있음 (트리거 없음?)") : warn("감사 로그가 비어 있어 수정 금지를 확인하지 못함");
    } else pass("감사 로그 수정 금지 (트리거/권한이 UPDATE 를 거부)");
  }

  head("4. 컬럼 암호화 (정책대로 암호화됐는지)");
  const activeData = keyring.activeKey("data").id;
  let pending = 0;
  for (const col of catalog.COLUMNS) {
    const c = `"${col.column}"`;
    const textOf = col.kind === "json" ? `(CASE WHEN jsonb_typeof(${c}) = 'string' THEN ${c} #>> '{}' END)` : c;
    const nonEmpty = col.kind === "json" || col.hash ? `${c} IS NOT NULL` : `${c} IS NOT NULL AND ${c} <> ''`;
    const encrypted = col.hash ? `${c} LIKE 'u1.%'` : `${textOf} LIKE 'enc:%'`;
    const { rows } = await db.query(
      `SELECT count(*) FILTER (WHERE ${nonEmpty})::int AS total, count(*) FILTER (WHERE ${nonEmpty} AND ${encrypted})::int AS enc,
              (SELECT ${c} FROM "${col.table}" WHERE ${nonEmpty} AND ${encrypted} LIMIT 1) AS sample${col.pk.includes(",") ? "" : `, (SELECT "${col.pk}" FROM "${col.table}" WHERE ${nonEmpty} AND ${encrypted} LIMIT 1) AS sample_pk`}
       FROM "${col.table}"`
    );
    const { total, enc, sample: s, sample_pk: spk } = rows[0];
    const want = fieldCrypto.isEnabled(col.id);
    const label = `${col.table}.${col.column}${catalog.isMandatory(col) ? " (필수)" : want ? " (선택: 켬)" : " (선택: 끔)"}`;
    if (!total) {
      console.log(`  ·  ${label} — 아직 데이터 없음`);
      continue;
    }
    if (want && enc < total) {
      pending += 1;
      (catalog.isMandatory(col) ? fail : warn)(`${label}: ${total - enc}/${total} 행이 평문`, "서버 시작 1분 뒤 자동 전환 — 계속 남으면 Security › Encryption › Update existing rows now");
      continue;
    }
    if (!want && enc > 0) {
      warn(`${label}: 끈 컬럼인데 ${enc}행이 아직 암호문`, "백그라운드 작업이 곧 복호화");
      continue;
    }
    // 실제로 풀리는지 한 행 확인
    if (want && s && !col.hash) {
      try {
        const binding = col.binding ? String(spk) : undefined;
        col.kind === "json" ? fieldCrypto.openJson(col.id, s, { binding }) : fieldCrypto.openText(col.id, s, { binding });
      } catch (err) {
        fail(`${label}: 암호문 복호화 실패`, err.message);
        continue;
      }
    }
    pass(`${label}: ${want ? `${enc}/${total} 암호화` : `${total}행 평문 (정책대로)`}`);
  }
  const { rows: staleKey } = await db.query("SELECT count(*)::int AS n FROM conversation_messages WHERE content LIKE 'enc:v2:%' AND content NOT LIKE $1", [`enc:v2:${activeData}:%`]);
  if (staleKey[0].n) warn(`대화 메시지 ${staleKey[0].n}행이 이전 data 키로 암호화돼 있음 (키 교체 후 전환 중)`);

  head("5. DB 연결 · 이중화");
  const st = db.status();
  const conn = db.connectionSummary();
  if (st.tls && st.tls.ssl) {
    const verified = ["verify-full", "verify-ca"].includes(conn.sslMode);
    (verified ? pass : fail)(`DB 연결 TLS ${st.tls.version} (${st.tls.cipher}), 인증서 검증: ${conn.sslMode}`);
  } else {
    (conn.allLoopback ? warn : fail)(`DB 연결이 암호화되지 않음${conn.allLoopback ? " (같은 서버의 DB)" : ""}`, "DATABASE_SSLMODE=verify-full + DB 쪽 ssl=on");
  }
  conn.passwordSource === "url" ? warn("DB 비밀번호가 DATABASE_URL 안에 있음", "DATABASE_PASSWORD_FILE 로 옮기세요") : pass(`DB 인증정보 출처: ${conn.passwordSource}${conn.clientCert ? " + 클라이언트 인증서" : ""}`);
  const { rows: rep } = await db.query("SELECT count(*)::int AS n FROM pg_stat_replication").catch(() => ({ rows: [{ n: null }] }));
  if (rep[0].n === null) warn("복제 상태를 볼 권한 없음 (pg_stat_replication)");
  else if (rep[0].n > 0) pass(`스트리밍 복제 standby ${rep[0].n}대 연결됨`);
  else warn("연결된 standby 없음 — 단일 DB", "이중화하려면 docs/security.md 3장");
  conn.hosts.length > 1 ? pass(`앱 자동 페일오버 대상: ${conn.hosts.join(", ")}`) : warn("DATABASE_HOSTS 에 DB 주소가 하나뿐 (VIP/HAProxy 를 쓰면 정상)");
  const { rows: vec } = await db.query("SELECT collection, count(*)::int AS n FROM vector_items GROUP BY collection");
  vec.length ? pass(`티켓 어시스턴트 벡터가 DB 에 있음 (${vec.map((v) => `${v.collection} ${v.n}`).join(", ")})`) : warn("vector_items 비어 있음", "Integrations › ServiceNow › Data Sync 를 한 번 실행");

  head("6. 시작 점검 (서버가 보는 설정 문제)");
  const pre = preflight.last();
  if (!pre.findings.length) pass("치명·경고 항목 없음");
  for (const f of pre.findings) (f.severity === "critical" ? fail : f.severity === "warning" ? warn : pass)(f.title, f.fix);
}

// ------------------------------------------
// HTTP 점검 (실행 중인 서버)
// ------------------------------------------
async function request(path, options = {}) {
  const res = await fetch(argUrl + path, { redirect: "manual", ...options });
  return { status: res.status, headers: res.headers, body: await res.text() };
}

async function checkHttp() {
  head(`7. 실행 중인 서버 (${argUrl})`);
  let r;
  try {
    r = await request("/readyz");
  } catch (err) {
    const code = err.cause ? err.cause.code || err.cause.message : err.message;
    fail("서버에 연결할 수 없음", `${code}${/localhost/.test(argUrl) ? " — 백엔드는 127.0.0.1 에서만 열립니다. --url http://127.0.0.1:3000 으로 실행하세요" : ""}`);
    return;
  }
  let ready = null;
  try {
    ready = JSON.parse(r.body);
  } catch {
    ready = null;
  }
  if (!ready || typeof ready.ready !== "boolean") {
    fail(`${argUrl} 은 Haegom 백엔드가 아닙니다 (프론트 개발 서버 등)`, "백엔드 주소로 실행하세요: --url http://127.0.0.1:3000");
    return;
  }
  r.status === 200 ? pass("/readyz 200 (DB primary·키 준비됨)") : fail(`/readyz ${r.status}`);

  r = await request("/api/assist", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ message: "selftest", caller_name: "selftest" }) });
  r.status === 401 ? pass("POST /api/assist 인증 없이 호출 → 401") : fail(`POST /api/assist 인증 없이 ${r.status} — 데이터 유출 경로`, r.body.slice(0, 120));
  r = await request("/api/mapping");
  r.status === 401 ? pass("GET /api/mapping 인증 없이 → 401") : fail(`GET /api/mapping 인증 없이 ${r.status}`);
  r = await request("/api/mapping", { headers: { Authorization: "Bearer dsn_0000000000000000_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA" } });
  r.status === 401 ? pass("가짜 서비스 토큰 → 401") : fail(`가짜 서비스 토큰 → ${r.status}`);
  r = await request("/api/admin/security");
  r.status === 401 ? pass("관리자 API 로그인 없이 → 401") : fail(`관리자 API 로그인 없이 → ${r.status}`);

  r = await request("/api/assist", { method: "OPTIONS", headers: { Origin: "https://evil.example", "Access-Control-Request-Method": "POST" } });
  !r.headers.get("access-control-allow-origin") && r.status >= 400 ? pass("허용 안 된 오리진의 CORS 요청 거부 (와일드카드 없음)") : fail(`CORS: ${r.status} ${r.headers.get("access-control-allow-origin") || ""}`);
  r = await request("/api/auth/logout", { method: "POST", headers: { Origin: "https://evil.example", Cookie: "haegom.sid=s%3Aselftest" } });
  r.status === 403 ? pass("다른 사이트에서 온 쿠키 요청(CSRF) 거부") : fail(`CSRF 요청 → ${r.status}`);
  r = await request("/api/auth/logout", { method: "POST", headers: { Cookie: "haegom.sid=s%3Aselftest" } });
  r.status === 403 ? pass("CSRF 헤더(X-Haegom-CSRF) 없는 쿠키 요청 거부") : fail(`CSRF 헤더 없는 요청 → ${r.status}`);

  r = await request("/api/auth/providers");
  const h = r.headers;
  h.get("x-content-type-options") === "nosniff" ? pass("X-Content-Type-Options: nosniff") : fail("nosniff 헤더 없음");
  (h.get("content-security-policy") || "").includes("default-src 'none'") ? pass("API 응답 CSP default-src 'none'") : fail("API 응답 CSP 없음");
  !h.get("x-powered-by") ? pass("X-Powered-By 숨김") : fail("X-Powered-By 노출");
  (h.get("cache-control") || "").includes("no-store") ? pass("API 응답 캐시 금지") : warn("API Cache-Control no-store 없음");

  const url = new URL(argUrl);
  if (url.protocol === "https:") {
    h.get("strict-transport-security") ? pass("HSTS 켜짐") : warn("HSTS 헤더 없음 (TRUST_PROXY / X-Forwarded-Proto 확인)");
    const port = Number(url.port || 443);
    const probe = (opts) =>
      new Promise((resolve) => {
        const socket = tls.connect({ host: url.hostname, port, servername: url.hostname, rejectUnauthorized: false, ...opts }, () => {
          const v = socket.getProtocol();
          const c = socket.getCipher();
          socket.end();
          resolve({ ok: true, version: v, cipher: c && c.name });
        });
        socket.on("error", (err) => resolve({ ok: false, error: err.code || err.message }));
        socket.setTimeout(5000, () => {
          socket.destroy();
          resolve({ ok: false, error: "timeout" });
        });
      });
    const best = await probe({});
    best.ok ? pass(`TLS 협상: ${best.version} · ${best.cipher}`) : fail(`TLS 연결 실패: ${best.error}`);
    const old = await probe({ minVersion: "TLSv1", maxVersion: "TLSv1.1", ciphers: "DEFAULT@SECLEVEL=0" });
    !old.ok ? pass("TLS 1.0/1.1 연결 거부") : fail(`TLS ${old.version} 연결이 허용됨`);
  } else if (!["localhost", "127.0.0.1", "::1"].includes(url.hostname)) {
    fail("원격 주소인데 http:// 로 응답함", "리버스 프록시 TLS 또는 TLS_CERT_FILE 설정");
  } else {
    warn("http://localhost 점검 — TLS 항목은 운영 주소(https://…)로 다시 실행하세요");
  }
}

async function main() {
  console.log("Haegom 보안 자가 점검 (읽기 전용)");
  await db.init({ migrateSchema: false, attempts: 2 });
  await keyring.init(db, { allowGenerate: false });
  await documents.load();
  try {
    await checkDatabase();
    if (argUrl) await checkHttp();
    else console.log("\n  (실행 중인 서버까지 보려면: node security/selftest.js --url http://localhost:3000)");
  } finally {
    documents.stop();
    keyring.stop();
    await db.close();
  }
  const count = (s) => results.filter((r) => r.status === s).length;
  console.log(`\n결과: ✅ ${count("pass")}  ⚠️  ${count("warn")}  ❌ ${count("fail")}`);
  process.exitCode = count("fail") ? 1 : 0;
}

main().catch((err) => {
  console.error(`\n❌ 점검을 시작하지 못했습니다: ${err.message}`);
  if (/KEK|key encryption/i.test(err.message)) console.error("   → 서버와 같은 .env(KEK·DB 설정)로 실행했는지 확인하세요");
  process.exit(1);
});
