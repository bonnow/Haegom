// ==========================================
// 값 암호화 형식
//   enc:v2:<keyId>:<context>:<iv>:<tag>:<ciphertext>     (모두 base64url, AES-256-GCM)
//   AAD = keyId + context (+ 행 바인딩)  → 암호문을 다른 컬럼/다른 행으로 옮겨 붙이면 복호화 실패
//   enc:v1:<iv>:<tag>:<ciphertext>   이전 버전 (master.key 로 직접 암호화) — 읽기만 지원, 백그라운드에서 v2 로 다시 암호화
// ==========================================
const keyring = require("./keyring");
const { b64u, unb64u, aeadEncrypt, aeadDecrypt } = require("./primitives");

const V2 = "enc:v2:";
const V1 = "enc:v1:";
const CONTEXT_RE = /^[a-z0-9_.-]{1,80}$/;

class EnvelopeError extends Error {
  constructor(message) {
    super(message);
    this.status = 500;
  }
}

function isEncrypted(value) {
  return typeof value === "string" && (value.startsWith(V2) || value.startsWith(V1));
}

function aadOf(keyId, context, binding) {
  return `haegom/v2|${keyId}|${context}|${binding || ""}`;
}

/** 문자열 암호화 */
function seal(context, plaintext, { binding } = {}) {
  if (!CONTEXT_RE.test(context)) throw new EnvelopeError(`Invalid encryption context '${context}'`);
  const { id, key } = keyring.activeKey("data");
  const { iv, tag, data } = aeadEncrypt(key, Buffer.from(String(plaintext), "utf8"), aadOf(id, context, binding));
  return `${V2}${id}:${context}:${b64u(iv)}:${b64u(tag)}:${b64u(data)}`;
}

function parse(value) {
  if (value.startsWith(V2)) {
    const parts = value.slice(V2.length).split(":");
    if (parts.length !== 5) throw new EnvelopeError("Malformed encrypted value");
    const [keyId, context, iv, tag, data] = parts;
    return { version: 2, keyId, context, iv: unb64u(iv), tag: unb64u(tag), data: unb64u(data) };
  }
  const parts = value.slice(V1.length).split(":");
  if (parts.length !== 3) throw new EnvelopeError("Malformed encrypted value");
  return { version: 1, iv: unb64u(parts[0]), tag: unb64u(parts[1]), data: unb64u(parts[2]) };
}

/**
 * 복호화. 암호화되지 않은 값은 그대로 돌려준다 (암호화 전환 중인 행 호환)
 * @param expectedContext 지정하면 다른 컬럼의 암호문이 붙여 넣어진 경우를 거부
 */
function open(value, expectedContext, { binding } = {}) {
  if (!isEncrypted(value)) return value;
  const env = parse(value);
  if (env.version === 1) {
    const legacy = keyring.legacyKey();
    if (!legacy) throw new EnvelopeError("This value was encrypted by the previous version (enc:v1) but the old master.key is not available");
    return aeadDecrypt(legacy, env).toString("utf8");
  }
  if (expectedContext && env.context !== expectedContext) {
    throw new EnvelopeError(`Encrypted value belongs to '${env.context}', not '${expectedContext}' — possible tampering`);
  }
  const { key } = keyring.keyById(env.keyId);
  try {
    return aeadDecrypt(key, env, aadOf(env.keyId, env.context, binding)).toString("utf8");
  } catch {
    throw new EnvelopeError(`Could not decrypt a '${env.context}' value — it was modified or moved from another row`);
  }
}

/** 현재 키가 아닌 키(또는 v1)로 암호화돼 있어 다시 암호화가 필요한지 */
function needsRewrap(value) {
  if (!isEncrypted(value)) return false;
  if (value.startsWith(V1)) return true;
  const keyId = value.slice(V2.length, value.indexOf(":", V2.length));
  return keyId !== keyring.activeKey("data").id;
}

function contextOf(value) {
  if (!isEncrypted(value) || value.startsWith(V1)) return null;
  return parse(value).context;
}

module.exports = { seal, open, isEncrypted, needsRewrap, contextOf, EnvelopeError };
