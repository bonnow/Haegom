// ==========================================
// 공개 주소 점검:  npm run preflight:check
//
//   사내 도메인을 붙일 때 가장 흔한 사고는 리버스 프록시만 바꾸고
//   Admin › Authentication › Public URL 을 localhost 로 두는 것이다.
//   그러면 SSO 콜백과 같은 오리진 검사가 옛 주소를 가리켜
//   "로그인이 자꾸 풀린다" 로만 보인다. 그래서 여기서 계속 확인한다.
//     (1) 주소가 주소가 아니면 critical
//     (2) 외부에서 닿는 배치인데 아직 localhost 면 알린다
//     (3) 사내 도메인을 http 로 두면 critical (Secure 쿠키가 안 붙는다)
//     (4) https 인데 서버가 TLS 뒤인 줄 모르면 critical
//     (5) 제대로 맞춘 배치에서는 아무것도 나오지 않는다
// ==========================================
const documentsPath = require.resolve("../db/documents");
let authDoc = {};
require.cache[documentsPath] = {
  id: documentsPath,
  filename: documentsPath,
  loaded: true,
  exports: { get: (key, fallback) => (key === "auth" ? authDoc : fallback) },
};

// preflight 는 db / keyring / tls 도 불러온다 — 여기서는 공개 주소 항목만 보므로 가볍게 막아둔다
for (const [rel, exports] of [
  ["../db", { connectionSummary: () => ({}), status: () => ({}) }],
  ["./keyring", { status: () => ({}) }],
  ["./tls", { status: () => ({}) }],
]) {
  const p = require.resolve(rel);
  require.cache[p] = { id: p, filename: p, loaded: true, exports };
}

const { _internals } = require("./preflight");
const { publicUrlFindings } = _internals;

let pass = 0;
const failures = [];
function check(name, fn) {
  try {
    const problem = fn();
    if (problem) failures.push(`${name}: ${problem}`);
    else pass += 1;
  } catch (err) {
    failures.push(`${name}: threw ${err.message}`);
  }
}

const ids = (findings) => findings.map((f) => f.id);
const sev = (findings, id) => (findings.find((f) => f.id === id) || {}).severity;

function run({ publicBaseUrl, providers = [], tls = {}, env = {}, strict = false }) {
  authDoc = { publicBaseUrl, providers };
  const saved = { ...process.env };
  const before = { NODE_ENV: process.env.NODE_ENV, HAEGOM_SECURITY_MODE: process.env.HAEGOM_SECURITY_MODE, BIND_HOST: process.env.BIND_HOST };
  delete process.env.NODE_ENV;
  delete process.env.HAEGOM_SECURITY_MODE;
  delete process.env.BIND_HOST;
  if (strict) process.env.HAEGOM_SECURITY_MODE = "strict";
  for (const [k, v] of Object.entries(env)) process.env[k] = v;
  try {
    return publicUrlFindings({ serverTls: false, trustProxy: false, ...tls });
  } finally {
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    for (const [k, v] of Object.entries(before)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
}

const oidc = { id: "corp", name: "Corp SSO", type: "oidc", enabled: true };
const saml = { id: "adfs", name: "ADFS", type: "saml", enabled: true };

// (1) 주소 자체가 잘못된 경우
check("주소가 아니면 critical", () => {
  const f = run({ publicBaseUrl: "haegom.corp.example.com" });
  if (sev(f, "web.public_url.invalid") !== "critical") return `expected invalid/critical, got ${JSON.stringify(ids(f))}`;
  return f.length === 1 ? null : "다른 항목까지 같이 내면 안 된다 (주소를 못 읽었으니)";
});

// (2) 아직 localhost
check("localhost + 프록시 뒤 → 알림", () => {
  const f = run({ publicBaseUrl: "http://localhost:5173", tls: { trustProxy: true } });
  return sev(f, "web.public_url.loopback") === "warning" ? null : `expected loopback/warning, got ${JSON.stringify(f)}`;
});
check("localhost + SSO 설정 → 알림", () => {
  const f = run({ publicBaseUrl: "http://localhost:5173", providers: [oidc] });
  return sev(f, "web.public_url.loopback") === "warning" ? null : `expected loopback/warning, got ${JSON.stringify(ids(f))}`;
});
check("strict 모드에서는 localhost 가 critical", () => {
  const f = run({ publicBaseUrl: "http://localhost:5173", providers: [oidc], strict: true });
  return sev(f, "web.public_url.loopback") === "critical" ? null : `expected loopback/critical, got ${JSON.stringify(f)}`;
});
check("혼자 쓰는 개발 서버는 조용하다", () => {
  const f = run({ publicBaseUrl: "http://localhost:5173" });
  return f.length === 0 ? null : `expected no findings, got ${JSON.stringify(ids(f))}`;
});
check("BIND_HOST 를 열어두면 localhost 는 알림", () => {
  const f = run({ publicBaseUrl: "http://localhost:5173", env: { BIND_HOST: "0.0.0.0" } });
  return ids(f).includes("web.public_url.loopback") ? null : `expected loopback, got ${JSON.stringify(ids(f))}`;
});
check("127.0.0.1 도 localhost 로 본다", () => {
  const f = run({ publicBaseUrl: "http://127.0.0.1:5173", providers: [oidc] });
  return ids(f).includes("web.public_url.loopback") ? null : `expected loopback, got ${JSON.stringify(ids(f))}`;
});

// (3) 사내 도메인인데 http
check("사내 도메인 http → critical", () => {
  const f = run({ publicBaseUrl: "http://haegom.corp.example.com", tls: { trustProxy: true } });
  if (sev(f, "web.public_url.http") !== "critical") return `expected http/critical, got ${JSON.stringify(ids(f))}`;
  return ids(f).includes("web.public_url.loopback") ? "사내 도메인인데 localhost 항목이 왜 나오나" : null;
});

// (4) https 인데 서버가 TLS 뒤인 줄 모른다
check("https + TRUST_PROXY 없음 → critical", () => {
  const f = run({ publicBaseUrl: "https://haegom.corp.example.com" });
  return sev(f, "web.public_url.proxy") === "critical" ? null : `expected proxy/critical, got ${JSON.stringify(ids(f))}`;
});
check("https + TRUST_PROXY=1 → 통과", () => {
  const f = run({ publicBaseUrl: "https://haegom.corp.example.com", providers: [oidc, saml], tls: { trustProxy: true } });
  return f.length === 0 ? null : `expected no findings, got ${JSON.stringify(ids(f))}`;
});
check("https + 앱 서버 자체 TLS → 통과", () => {
  const f = run({ publicBaseUrl: "https://haegom.corp.example.com", providers: [oidc], tls: { serverTls: true } });
  return f.length === 0 ? null : `expected no findings, got ${JSON.stringify(ids(f))}`;
});

// (5) 콜백 주소를 그대로 보여준다 — 관리자가 IdP 에 다시 등록해야 하는 값
check("OIDC 콜백 주소를 알려준다", () => {
  const f = run({ publicBaseUrl: "http://localhost:5173", providers: [oidc] });
  const info = f.find((x) => x.id === "web.public_url.provider.corp");
  if (!info) return `expected provider info, got ${JSON.stringify(ids(f))}`;
  if (info.severity !== "info") return `expected info, got ${info.severity}`;
  return info.title.includes("http://localhost:5173/api/auth/oidc/corp/callback") ? null : `콜백 주소가 빠졌다: ${info.title}`;
});
check("SAML 은 ACS 주소를 알려준다", () => {
  const f = run({ publicBaseUrl: "http://localhost:5173", providers: [saml] });
  const info = f.find((x) => x.id === "web.public_url.provider.adfs");
  if (!info) return `expected provider info, got ${JSON.stringify(ids(f))}`;
  return info.title.includes("http://localhost:5173/api/auth/saml/adfs/acs") ? null : `ACS 주소가 빠졌다: ${info.title}`;
});
check("꺼둔 공급자는 세지 않는다", () => {
  const f = run({ publicBaseUrl: "http://localhost:5173", providers: [{ ...oidc, enabled: false }] });
  return f.length === 0 ? null : `expected no findings, got ${JSON.stringify(ids(f))}`;
});

// 끝에 슬래시가 붙어 있어도 콜백 주소가 // 로 깨지지 않아야 한다
check("끝 슬래시를 흘리지 않는다", () => {
  const f = run({ publicBaseUrl: "http://localhost:5173/", providers: [oidc] });
  const info = f.find((x) => x.id === "web.public_url.provider.corp");
  if (!info) return "expected provider info";
  return info.title.includes("//api/auth") ? "슬래시가 겹쳤다" : null;
});

// 설정이 비어 있을 때 (설치 직후) 조용해야 한다
check("설정이 없으면 조용하다", () => {
  const f = run({ publicBaseUrl: "" });
  return f.length === 0 ? null : `expected no findings, got ${JSON.stringify(ids(f))}`;
});

const total = pass + failures.length;
if (failures.length) {
  console.error(`[preflight:check] ${pass}/${total} passed`);
  for (const f of failures) console.error(`  ✗ ${f}`);
  process.exit(1);
}
console.log(`[preflight:check] ${pass}/${total} passed — 공개 주소 점검이 제 몫을 한다`);
