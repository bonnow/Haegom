// ==========================================
// 저장용 시크릿 암호화 (API 키, 연동 비밀번호, OIDC client secret, TLS 클라이언트 키 …)
//   키 계층·형식은 security/keyring.js, security/envelope.js 참고
//   - 새 값: enc:v2 (DB 의 data 키, KEK 로 감싸져 있음)
//   - 이전 enc:v1 값도 읽을 수 있고, 시작 시 백그라운드 작업이 v2 로 다시 암호화한다
// ==========================================
const envelope = require("../security/envelope");

const CONTEXT = "secret";

function encryptSecret(plain) {
  if (!plain) return "";
  return envelope.seal(CONTEXT, String(plain));
}

function decryptSecret(value) {
  if (!value) return "";
  if (!envelope.isEncrypted(value)) {
    // 평문으로 저장된 시크릿 — 백그라운드 작업이 곧 암호화한다
    return value;
  }
  return envelope.open(value, value.startsWith("enc:v1:") ? undefined : CONTEXT);
}

function isEncrypted(value) {
  return envelope.isEncrypted(value);
}

/**
 * 객체 안의 암호문 중 이전 키/형식으로 된 것을 현재 키로 다시 암호화 (제자리 수정)
 * @returns 바뀐 개수
 */
function rewrapDeep(node) {
  let changed = 0;
  if (!node || typeof node !== "object") return 0;
  for (const [k, v] of Object.entries(node)) {
    if (typeof v === "string" && envelope.needsRewrap(v)) {
      const context = envelope.contextOf(v) || CONTEXT;
      node[k] = envelope.seal(context, envelope.open(v));
      changed += 1;
    } else if (v && typeof v === "object") {
      changed += rewrapDeep(v);
    }
  }
  return changed;
}

module.exports = { encryptSecret, decryptSecret, isEncrypted, rewrapDeep };
