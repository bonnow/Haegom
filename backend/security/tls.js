// ==========================================
// TLS 설정
//   applyGlobalDefaults()  프로세스 전체 최소 TLS 버전(기본 TLSv1.2) · 강한 암호군 · 사내 CA 추가
//   dispatcherFor(conn)    연결별 사내 CA / 클라이언트 인증서(mTLS) 로 fetch 하기 위한 dispatcher
//   serverOptions()        앱 서버를 직접 HTTPS 로 띄울 때 옵션 (TLS_CERT_FILE, TLS_KEY_FILE …)
// ==========================================
const fs = require("fs");
const tls = require("tls");
const crypto = require("crypto");

const VERSIONS = ["TLSv1.2", "TLSv1.3"];
// TLS 1.2 에서 허용할 암호군: ECDHE(전방향 안전성) + AEAD 만. TLS 1.3 암호군은 모두 안전해 기본값 사용
const TLS12_CIPHERS = [
  "ECDHE-ECDSA-AES256-GCM-SHA384",
  "ECDHE-RSA-AES256-GCM-SHA384",
  "ECDHE-ECDSA-CHACHA20-POLY1305",
  "ECDHE-RSA-CHACHA20-POLY1305",
  "ECDHE-ECDSA-AES128-GCM-SHA256",
  "ECDHE-RSA-AES128-GCM-SHA256",
];
const TLS13_CIPHERS = ["TLS_AES_256_GCM_SHA384", "TLS_CHACHA20_POLY1305_SHA256", "TLS_AES_128_GCM_SHA256"];

const state = { minVersion: "TLSv1.2", extraCa: null, applied: false };

function minVersion() {
  const v = process.env.TLS_MIN_VERSION || "TLSv1.2";
  if (!VERSIONS.includes(v)) throw new Error(`TLS_MIN_VERSION must be TLSv1.2 or TLSv1.3 (got ${v})`);
  return v;
}

function applyGlobalDefaults() {
  if (state.applied) return state;
  state.minVersion = minVersion();
  tls.DEFAULT_MIN_VERSION = state.minVersion;
  tls.DEFAULT_CIPHERS = [...TLS13_CIPHERS, ...TLS12_CIPHERS].join(":");
  // 사내 CA 로 발급된 모델 서버·연동 시스템 인증서를 신뢰 (NODE_EXTRA_CA_CERTS 와 같은 효과, 재시작 없이 파일 경로로)
  if (process.env.HAEGOM_EXTRA_CA_FILE) {
    const pem = fs.readFileSync(process.env.HAEGOM_EXTRA_CA_FILE, "utf8");
    if (typeof tls.setDefaultCACertificates === "function") {
      tls.setDefaultCACertificates([...tls.getCACertificates("default"), pem]);
      state.extraCa = process.env.HAEGOM_EXTRA_CA_FILE;
    } else {
      console.warn("[Haegom][tls] 이 Node 버전은 setDefaultCACertificates 가 없습니다 — NODE_EXTRA_CA_CERTS 환경변수를 사용하세요");
    }
  }
  state.applied = true;
  return state;
}

// Node 내장 fetch(undici)의 Agent 클래스 — 별도 패키지 설치 없이 전역 dispatcher 에서 가져온다
let AgentClass = null;
async function agentClass() {
  if (AgentClass) return AgentClass;
  const symbol = Symbol.for("undici.globalDispatcher.1");
  if (!globalThis[symbol]) {
    // 전역 dispatcher 는 첫 fetch 때 만들어진다
    await fetch("data:,").catch(() => {});
  }
  const dispatcher = globalThis[symbol];
  if (!dispatcher || typeof dispatcher.constructor !== "function") throw new Error("This Node.js version does not expose the fetch dispatcher — per-connection TLS settings need Node 18.17+");
  AgentClass = dispatcher.constructor;
  return AgentClass;
}

const dispatchers = new Map();

/**
 * @param {{ caPem?: string, certPem?: string, keyPem?: string, serverName?: string }} options
 * @returns dispatcher 또는 undefined (특별한 설정 없음)
 */
async function dispatcherFor(options) {
  const o = options || {};
  if (!o.caPem && !o.certPem && !o.keyPem && !o.serverName) return undefined;
  if (Boolean(o.certPem) !== Boolean(o.keyPem)) throw new Error("A client certificate needs both the certificate and its private key");
  const fingerprint = crypto.createHash("sha256").update(JSON.stringify([o.caPem || "", o.certPem || "", o.keyPem || "", o.serverName || ""])).digest("hex");
  if (dispatchers.has(fingerprint)) return dispatchers.get(fingerprint);
  const Agent = await agentClass();
  const connect = { minVersion: state.minVersion || minVersion(), rejectUnauthorized: true };
  if (o.caPem) connect.ca = [...tls.rootCertificates, o.caPem];
  if (o.certPem) {
    connect.cert = o.certPem;
    connect.key = o.keyPem;
  }
  if (o.serverName) connect.servername = o.serverName;
  // 잘못된 PEM 은 연결 시점이 아니라 저장/테스트 시점에 알려주기 위해 미리 검증
  tls.createSecureContext({ ca: connect.ca, cert: connect.cert, key: connect.key });
  const agent = new Agent({ connect });
  if (dispatchers.size > 50) dispatchers.clear();
  dispatchers.set(fingerprint, agent);
  return agent;
}

/** 한 줄로 붙여 넣은 PEM(비밀번호 입력칸 등)을 원래 줄바꿈 형식으로 되돌린다 */
function normalizePem(text) {
  const raw = String(text || "").trim();
  if (!raw) return "";
  const blocks = raw.match(/-----BEGIN ([A-Z0-9 ]+)-----([\s\S]*?)-----END \1-----/g);
  if (!blocks) return raw;
  return blocks
    .map((block) => {
      const m = block.match(/-----BEGIN ([A-Z0-9 ]+)-----([\s\S]*?)-----END \1-----/);
      const body = m[2].replace(/\s+/g, "");
      return `-----BEGIN ${m[1]}-----\n${body.match(/.{1,64}/g).join("\n")}\n-----END ${m[1]}-----`;
    })
    .join("\n") + "\n";
}

/** PEM 검증 (저장 시) — 문제 있으면 사람이 읽을 메시지로 throw */
function validatePem({ caPem, certPem, keyPem }) {
  try {
    if (caPem) new crypto.X509Certificate(caPem);
    if (certPem) new crypto.X509Certificate(certPem);
    if (keyPem) crypto.createPrivateKey(keyPem);
    if (certPem && keyPem && !new crypto.X509Certificate(certPem).checkPrivateKey(crypto.createPrivateKey(keyPem))) {
      return "The client private key does not match the client certificate";
    }
  } catch (err) {
    return `Certificate or key is not valid PEM (${err.message})`;
  }
  return null;
}

/** 앱 서버 HTTPS 옵션. TLS_CERT_FILE/TLS_KEY_FILE 이 없으면 null (리버스 프록시에서 TLS 종료) */
function serverOptions() {
  if (!process.env.TLS_CERT_FILE && !process.env.TLS_KEY_FILE) return null;
  if (!process.env.TLS_CERT_FILE || !process.env.TLS_KEY_FILE) throw new Error("Set both TLS_CERT_FILE and TLS_KEY_FILE to serve HTTPS");
  const options = {
    cert: fs.readFileSync(process.env.TLS_CERT_FILE),
    key: fs.readFileSync(process.env.TLS_KEY_FILE),
    minVersion: minVersion(),
    ciphers: [...TLS13_CIPHERS, ...TLS12_CIPHERS].join(":"),
    honorCipherOrder: true,
    ecdhCurve: "X25519:P-256:P-384",
  };
  // 리버스 프록시 ↔ 앱 서버 구간도 상호 인증(mTLS)
  if (process.env.TLS_CLIENT_CA_FILE) {
    options.ca = fs.readFileSync(process.env.TLS_CLIENT_CA_FILE);
    options.requestCert = true;
    options.rejectUnauthorized = true;
  }
  return options;
}

function status() {
  return {
    minVersion: state.minVersion,
    extraCaFile: state.extraCa,
    serverTls: Boolean(process.env.TLS_CERT_FILE && process.env.TLS_KEY_FILE),
    serverClientAuth: Boolean(process.env.TLS_CLIENT_CA_FILE),
    trustProxy: Boolean(process.env.TRUST_PROXY),
  };
}

module.exports = { applyGlobalDefaults, dispatcherFor, validatePem, normalizePem, serverOptions, status, TLS12_CIPHERS, TLS13_CIPHERS };
