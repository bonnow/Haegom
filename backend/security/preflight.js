// ==========================================
// 시작 시 보안 점검 (Preflight)
//   NODE_ENV=production 또는 HAEGOM_SECURITY_MODE=strict 이면 critical 항목이 하나라도 있으면 서버를 시작하지 않는다.
//   개발 모드에서는 경고만 출력. 결과는 관리자 > Security 화면에도 표시.
// ==========================================
const fs = require("fs");
const path = require("path");
const db = require("../db");
const keyring = require("./keyring");
const tlsConfig = require("./tls");
const documents = require("../db/documents");

const ROOT = path.join(__dirname, "..");

function strictMode() {
  return process.env.NODE_ENV === "production" || process.env.HAEGOM_SECURITY_MODE === "strict";
}

function worldReadable(file) {
  if (process.platform === "win32") return false;
  try {
    return (fs.statSync(file).mode & 0o077) !== 0;
  } catch {
    return false;
  }
}

const LOOPBACK = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

/**
 * 관리자가 정한 공개 주소(Authentication › Public URL)가 실제 배치와 맞는가.
 * 브라우저가 오는 주소이자, SSO 콜백·같은 오리진 검사의 기준이다.
 */
function publicUrlFindings(serverTls) {
  const out = [];
  const add = (severity, id, title, fix) => out.push({ severity, id, title, fix });
  let config;
  try {
    config = documents.get("auth", {}) || {};
  } catch {
    return out; // 설정을 못 읽는 상황은 다른 항목이 이미 잡는다
  }
  const raw = config.publicBaseUrl || process.env.PUBLIC_BASE_URL || "";
  if (!raw) return out;
  let url;
  try {
    url = new URL(raw);
  } catch {
    add("critical", "web.public_url.invalid", `The public URL (${raw}) is not a valid address.`, "Set it in Admin › Authentication › Public URL to the address people type, e.g. https://haegom.corp.example.com");
    return out;
  }
  const host = url.hostname.toLowerCase();
  const loopback = LOOPBACK.has(host);
  const providers = Array.isArray(config.providers) ? config.providers.filter((p) => p && p.enabled !== false) : [];
  const reachableFromOutside = Boolean(serverTls.serverTls || serverTls.trustProxy || process.env.BIND_HOST);

  if (loopback && (reachableFromOutside || providers.length)) {
    add(
      strictMode() ? "critical" : "warning",
      "web.public_url.loopback",
      `The public URL is still ${url.origin}, but this server is set up to be reached from elsewhere.`,
      "Set Admin › Authentication › Public URL to the address people type in their browser. Single sign-on callback URLs and the same-origin check are built from it, so leaving it on localhost makes sign-in fail in ways that look like random logouts."
    );
  }
  if (!loopback && url.protocol === "http:") {
    add(
      "critical",
      "web.public_url.http",
      `The public URL (${url.origin}) is plain http://.`,
      "Serve the domain over https. Session cookies are only marked Secure on https, and identity providers refuse http callback URLs."
    );
  }
  if (url.protocol === "https:" && !serverTls.serverTls && !serverTls.trustProxy) {
    add(
      "critical",
      "web.public_url.proxy",
      `The public URL is https (${url.origin}) but this server does not know it is behind TLS.`,
      "Set TRUST_PROXY=1 when a reverse proxy terminates TLS, or give the app server TLS_CERT_FILE / TLS_KEY_FILE. Without it the session cookie is not marked Secure."
    );
  }
  for (const provider of providers) {
    const base = raw.replace(/\/+$/, "");
    const callback = provider.type === "oidc" ? `${base}/api/auth/oidc/${provider.id}/callback` : `${base}/api/auth/saml/${provider.id}/acs`;
    if (loopback) {
      add("info", `web.public_url.provider.${provider.id}`, `"${provider.name || provider.id}" would send people back to ${callback}.`, "Register the real address with the identity provider after you change the public URL.");
    }
  }
  return out;
}

function run() {
  const findings = [];
  const add = (severity, id, title, fix) => findings.push({ severity, id, title, fix });

  // ---------- 키 ----------
  const keys = keyring.status();
  const source = keys.kekSource || {};
  if (source.type === "generated") add("critical", "kek.generated", "The key encryption key was auto-generated next to the application (data/kek.key).", "Create a KEK outside the app folder and set HAEGOM_KEK_FILE, or use HAEGOM_KEK_COMMAND with your HSM / Vault.");
  if (source.type === "legacy-file" || source.type === "legacy-env") add("warning", "kek.legacy", "The previous version's master key is used as the key encryption key.", "Move it to a protected location and set HAEGOM_KEK_FILE (same value), then remove data/master.key and any copies.");
  if (source.type === "env") add("warning", "kek.env", "The key encryption key is passed in an environment variable (visible to other processes of the same user).", "Prefer HAEGOM_KEK_FILE (mode 600) or HAEGOM_KEK_COMMAND.");
  if (source.permissionProblem) add("critical", "kek.permissions", source.permissionProblem, "chmod 600 the key file and make it owned by the service account.");

  // ---------- DB ----------
  const conn = db.connectionSummary();
  const dbTls = db.status().tls || {};
  if (!dbTls.ssl && !conn.allLoopback) add("critical", "db.tls", "The connection to PostgreSQL is not encrypted.", "Enable ssl on PostgreSQL (ssl_min_protocol_version = TLSv1.2) and set DATABASE_SSLMODE=verify-full with DATABASE_SSL_CA_FILE.");
  else if (!dbTls.ssl) add("warning", "db.tls.local", "The connection to PostgreSQL is not encrypted (database on this server).", "Fine for a single server; turn on TLS before moving the database to another host.");
  if (dbTls.ssl && conn.sslMode === "require") add("critical", "db.tls.verify", "PostgreSQL TLS does not verify the server certificate (DATABASE_SSLMODE=require) — a machine in the middle could read the traffic.", "Set DATABASE_SSLMODE=verify-full and DATABASE_SSL_CA_FILE.");
  if (conn.passwordSource === "url") add("warning", "db.password.url", "The database password is inside DATABASE_URL.", "Move it to a file and set DATABASE_PASSWORD_FILE (mode 600), or use client certificates.");
  if (conn.passwordSource === "none" && !conn.clientCert) add("info", "db.password.none", "No database password or client certificate is configured (peer/trust authentication).", "Use scram-sha-256 or client certificates in pg_hba.conf.");

  // ---------- 브라우저 ↔ 앱 서버 ----------
  const serverTls = tlsConfig.status();
  if (!serverTls.serverTls && !serverTls.trustProxy) {
    add(strictMode() ? "critical" : "warning", "web.tls", "The app server serves plain HTTP and is not configured behind a TLS reverse proxy.", "Set TLS_CERT_FILE and TLS_KEY_FILE, or put nginx/HAProxy with TLS 1.2+ in front and set TRUST_PROXY=1.");
  }
  if (serverTls.serverTls && !serverTls.serverClientAuth && serverTls.trustProxy) {
    add("info", "web.mtls", "The reverse proxy connects to the app server without a client certificate.", "Set TLS_CLIENT_CA_FILE so only the proxy can reach the app server.");
  }
  if ((process.env.BIND_HOST || "") === "0.0.0.0" && !serverTls.serverTls) add("warning", "web.bind", "Plain HTTP is listening on all network interfaces.", "Bind to 127.0.0.1 (default) and let the reverse proxy connect locally, or enable TLS.");

  // ---------- 공개 주소 ----------
  // 사내 도메인을 붙일 때 리버스 프록시만 바꾸고 이 값을 그대로 두는 일이 잦다.
  // 그러면 SSO 콜백 주소와 같은 오리진 검사가 옛 주소를 가리켜, "로그인이 자꾸 풀린다" 로만 보인다.
  for (const finding of publicUrlFindings(serverTls)) findings.push(finding);

  // ---------- 남아 있는 평문 파일 ----------
  const leftovers = [
    ["data/session.secret", "The previous session signing secret file is still on disk (it was moved into the database)."],
    ["data/master copy.txt", "A copy of the master key is lying in the data folder."],
    [".env.bak", "A backup of .env (with secrets) is lying next to the app."],
    ["auth.json", "The previous authentication file (with password hashes) is still on disk."],
  ];
  for (const [rel, title] of leftovers) {
    if (fs.existsSync(path.join(ROOT, rel))) add("warning", `file.${rel}`, title, `Back it up somewhere safe if needed, then delete backend/${rel}.`);
  }
  try {
    const legacy = JSON.parse(fs.readFileSync(path.join(ROOT, "config.json"), "utf8"));
    if (legacy.snPassword || legacy.apiKey) add("critical", "file.config.json", "config.json still contains a plaintext password or API key.", "Remove snPassword/apiKey from backend/config.json (they were moved into the encrypted database).");
  } catch {
    // 없음
  }
  if (process.env.SESSION_SECRET) add("warning", "env.session_secret", "SESSION_SECRET is still set — it is no longer used after the first start (the key lives in the database).", "Remove SESSION_SECRET from .env.");
  if (fs.existsSync(path.join(ROOT, ".env")) && worldReadable(path.join(ROOT, ".env"))) add("warning", "file.env.permissions", ".env is readable by other accounts.", "chmod 600 backend/.env");
  if (process.env.DATABASE_SSL_REJECT_UNAUTHORIZED === "false") add("critical", "env.reject_unauthorized", "DATABASE_SSL_REJECT_UNAUTHORIZED=false turns off certificate checks.", "Remove it and provide DATABASE_SSL_CA_FILE.");
  if (process.env.NODE_TLS_REJECT_UNAUTHORIZED === "0") add("critical", "env.node_tls", "NODE_TLS_REJECT_UNAUTHORIZED=0 disables certificate checks for every outbound connection.", "Remove it; add your internal CA with HAEGOM_EXTRA_CA_FILE instead.");

  // ---------- 무결성 ----------
  const tampered = documents.tamperedKeys();
  if (tampered.length) add("critical", "integrity.documents", `Settings failed the integrity check and are locked: ${tampered.join(", ")}.`, "Review with: node security/cli.js verify — then reseal only if the change was legitimate.");

  return { strict: strictMode(), findings, checkedAt: new Date().toISOString() };
}

let lastResult = null;

function check() {
  lastResult = run();
  const { findings, strict } = lastResult;
  const icon = { critical: "🚨", warning: "⚠️", info: "ℹ️" };
  for (const f of findings) {
    const line = `[Haegom][preflight] ${icon[f.severity]} ${f.title} → ${f.fix}`;
    if (f.severity === "info") console.log(line);
    else console.warn(line);
  }
  const critical = findings.filter((f) => f.severity === "critical" && f.id !== "integrity.documents");
  if (strict && critical.length) {
    throw new Error(`Security preflight failed (${critical.length} critical): ${critical.map((f) => f.id).join(", ")}. Fix them or run without NODE_ENV=production for development.`);
  }
  return lastResult;
}

function last() {
  return lastResult ? { ...lastResult, findings: run().findings } : run();
}

module.exports = { check, last, strictMode, _internals: { publicUrlFindings } };
