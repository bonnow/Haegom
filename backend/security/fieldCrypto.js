// ==========================================
// 컬럼 암호화 — 읽기/쓰기 코드가 쓰는 도우미
//   sealText(id, value)   → DB 에 넣을 문자열 (정책상 꺼져 있으면 그대로)
//   sealJson(id, value)   → $n::jsonb 에 넣을 JSON 텍스트 (꺼져 있으면 JSON.stringify(value))
//   openText / openJson   → 암호문이면 복호화, 아니면 그대로 (전환 중 섞여 있어도 동작)
//   userKey(user)         → 사용자 ID 의 검색용 HMAC (blind index)
// 정책: 설정 문서 'security.encryption' { columns: { "<id>": true|false } } — 필수 컬럼은 항상 켜짐
// ==========================================
const documents = require("../db/documents");
const envelope = require("./envelope");
const keyring = require("./keyring");
const catalog = require("./catalog");
const { hmac } = require("./primitives");

const POLICY_KEY = "security.encryption";

function policy() {
  let stored = {};
  try {
    stored = documents.get(POLICY_KEY, {}) || {};
  } catch {
    stored = {};
  }
  return stored.columns || {};
}

function column(id) {
  const col = catalog.byId.get(id);
  if (!col) throw new Error(`Unknown encrypted column '${id}'`);
  return col;
}

function isEnabled(id) {
  const col = column(id);
  if (catalog.isMandatory(col)) return true;
  const chosen = policy()[id];
  return typeof chosen === "boolean" ? chosen : catalog.CLASSES[col.class].defaultOn;
}

function sealText(id, value, { binding } = {}) {
  if (value === null || value === undefined || value === "") return value;
  if (!isEnabled(id)) return String(value);
  return envelope.seal(id, String(value), { binding });
}

function openText(id, value, { binding } = {}) {
  if (typeof value !== "string") return value;
  return envelope.open(value, id, { binding });
}

/** 화면 표시용: 복호화에 실패하면 throw 하지 않고 대체 문구 (한 행이 손상돼도 목록 전체가 깨지지 않게) */
function openTextSafe(id, value, fallback = "[unreadable]") {
  try {
    return openText(id, value);
  } catch (err) {
    console.warn(`[Haegom][security] ${id} 복호화 실패: ${err.message}`);
    return fallback;
  }
}

function openJsonSafe(id, value, fallback = null) {
  try {
    return openJson(id, value);
  } catch (err) {
    console.warn(`[Haegom][security] ${id} 복호화 실패: ${err.message}`);
    return fallback;
  }
}

/** jsonb 파라미터용 텍스트. null/undefined → null */
function sealJson(id, value, { binding } = {}) {
  if (value === null || value === undefined) return null;
  const json = JSON.stringify(value);
  if (!isEnabled(id)) return json;
  return JSON.stringify(envelope.seal(id, json, { binding }));
}

/** pg 가 파싱한 jsonb 값 → 원래 값 */
function openJson(id, value, { binding } = {}) {
  if (typeof value === "string" && envelope.isEncrypted(value)) {
    return JSON.parse(envelope.open(value, id, { binding }));
  }
  return value;
}

// ------------------------------------------
// Blind index (검색용 해시)
// ------------------------------------------
const USER_KEY_PREFIX = "u1.";

function indexHash(namespace, value) {
  const { key } = keyring.activeKey("index");
  // ⚠️ 이 값도 DB 에 저장돼 조회 때 다시 계산해 대조한다 — 계산 방식을 바꾸면 조회가 조용히 빈다
  return hmac(key, namespace, String(value)).toString("base64url").slice(0, 32);
}

/** 사용자 → DB 에 저장·조회할 소유자 키 */
function userKey(user) {
  const id = typeof user === "string" ? user : user && (user.id || user.username);
  if (!id) return null;
  return USER_KEY_PREFIX + indexHash("user", id);
}

/** 이전 버전 skill_runs.user_id (username 저장) 호환 */
function legacyUsernameKey(username) {
  return USER_KEY_PREFIX + indexHash("legacy-username", username);
}

function isUserKey(value) {
  return typeof value === "string" && value.startsWith(USER_KEY_PREFIX);
}

module.exports = { POLICY_KEY, isEnabled, sealText, openText, openTextSafe, sealJson, openJson, openJsonSafe, userKey, legacyUsernameKey, isUserKey, indexHash, policy };
