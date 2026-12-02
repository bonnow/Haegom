// ==========================================
// 암호 기본 도구 (Node 내장 crypto 만 사용 — 외부 라이브러리 없음)
//   AES-256-GCM (인증 암호화) · HMAC-SHA256 · 정규화 JSON
// ==========================================
const crypto = require("crypto");

const b64u = (buf) => Buffer.from(buf).toString("base64url");
const unb64u = (str) => Buffer.from(String(str), "base64url");

/** AES-256-GCM 암호화 → { iv, tag, data } (Buffer) */
function aeadEncrypt(key, plaintext, aad) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  if (aad) cipher.setAAD(Buffer.from(aad, "utf8"));
  const data = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return { iv, tag: cipher.getAuthTag(), data };
}

/** 복호화 — 키·AAD·태그가 하나라도 다르면 throw (위·변조 탐지) */
function aeadDecrypt(key, { iv, tag, data }, aad) {
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
  if (aad) decipher.setAAD(Buffer.from(aad, "utf8"));
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(data), decipher.final()]);
}

/**
 * 부분 사이에 US(0x1f) 구분자를 넣는다 — 이어 붙여 같은 값을 만들 수 없다.
 * ⚠️ 이 결과는 DB 에 저장돼 나중에 다시 계산해 대조된다 (감사 로그 체인, 설정 무결성,
 *    서비스 토큰, 블라인드 색인, KEK 식별자). 한 바이트라도 바꾸면 기존 데이터가 전부 어긋나
 *    서버가 뜨지 않는다. security/cryptoCheck.js 의 고정 벡터가 이것을 지킨다.
 */
function hmac(key, ...parts) {
  const h = crypto.createHmac("sha256", key);
  parts.forEach((p, i) => {
    if (i) h.update("");
    h.update(typeof p === "string" ? p : Buffer.isBuffer(p) ? p : String(p));
  });
  return h.digest();
}

function safeEqual(a, b) {
  const x = Buffer.isBuffer(a) ? a : Buffer.from(String(a));
  const y = Buffer.isBuffer(b) ? b : Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

/**
 * 정규화 JSON — 키를 정렬해서 직렬화 (PostgreSQL jsonb 는 키 순서를 바꾸므로 MAC 계산 전에 필요)
 * undefined 는 JSON.stringify 와 같게 처리 (객체에서는 빠지고 배열에서는 null)
 */
function canonicalJson(value) {
  if (value === null || typeof value !== "object") {
    const s = JSON.stringify(value);
    return s === undefined ? "null" : s;
  }
  if (Array.isArray(value)) return `[${value.map((v) => (v === undefined ? "null" : canonicalJson(v))).join(",")}]`;
  if (typeof value.toJSON === "function") return canonicalJson(value.toJSON());
  const keys = Object.keys(value)
    .filter((k) => value[k] !== undefined && typeof value[k] !== "function")
    .sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(",")}}`;
}

module.exports = {
  b64u, unb64u, aeadEncrypt, aeadDecrypt, hmac, safeEqual, canonicalJson };
