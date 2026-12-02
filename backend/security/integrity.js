// ==========================================
// 위·변조 탐지 (Integrity MAC)
//
// DB 에 쓰기 권한만 얻은 공격자가 흔히 노리는 것:
//   - SSO 설정의 issuer / 관리자 그룹을 자기 것으로 바꿔 관리자로 로그인
//   - 로컬 관리자 비밀번호 해시를 자기 것으로 교체
//   - 연동 URL 을 외부 서버로 바꿔 인증정보·데이터를 빼돌림
// 이런 "보안에 중요한 설정 문서"는 저장할 때 HMAC(integrity 키, KEK 로 보호)을 같이 저장하고
// 읽을 때 검증한다. 맞지 않으면 그 설정은 사용하지 않고(fail closed) 관리자에게 알린다.
// 복구: 서버에서  node security/cli.js verify  →  확인 후  node security/cli.js reseal <key>
// ==========================================
const keyring = require("./keyring");
const { b64u, hmac, safeEqual, canonicalJson } = require("./primitives");

const PROTECTED_KEYS = new Set(["auth", "integrations", "llm.registry", "security.encryption", "security.policy"]);
const MARKER_KEY = "security.integrity";

class IntegrityError extends Error {
  constructor(key) {
    super(
      `Security lock: the '${key}' settings failed the integrity check (changed outside Haegom). ` +
        "An administrator must review them on the server with: node security/cli.js verify"
    );
    this.status = 503;
    this.code = "integrity_lock";
    this.key = key;
  }
}

function isProtected(key) {
  return PROTECTED_KEYS.has(key);
}

function macWith(entry, ...parts) {
  return `m1:${entry.id}:${b64u(hmac(entry.key, ...parts))}`;
}

function macDocument(key, value) {
  return macWith(keyring.activeKey("integrity"), "doc", key, canonicalJson(value));
}

function verifyWith(mac, ...parts) {
  if (typeof mac !== "string" || !mac.startsWith("m1:")) return false;
  const [, keyId, digest] = mac.split(":");
  let entry;
  try {
    entry = keyring.keyById(keyId);
  } catch {
    return false;
  }
  if (entry.purpose !== "integrity") return false;
  return safeEqual(b64u(hmac(entry.key, ...parts)), digest);
}

function verifyDocument(key, value, mac) {
  return verifyWith(mac, "doc", key, canonicalJson(value));
}

function macRecord(kind, ...parts) {
  return macWith(keyring.activeKey("integrity"), kind, ...parts);
}

function verifyRecord(mac, kind, ...parts) {
  return verifyWith(mac, kind, ...parts);
}

/**
 * 최초 1회: 보호 대상 문서에 MAC 을 붙이고 표식(marker)을 남긴다.
 * 표식이 이미 있는데 MAC 이 없는 문서 → 누군가 DB 에서 직접 넣거나 지운 것 → 잠금 대상
 */
async function ensureSealed(db) {
  const { rows: markers } = await db.query("SELECT value FROM app_meta WHERE key = $1", [MARKER_KEY]);
  const kekId = keyring.status().kekId;
  if (markers.length) {
    const marker = markers[0].value || {};
    if (!verifyRecord(marker.mac, "marker", marker.sealedAt || "")) {
      console.error("[Haegom][integrity] 🚨 무결성 표식(app_meta.security.integrity)이 변조되었습니다");
      return { sealed: 0, markerValid: false };
    }
    return { sealed: 0, markerValid: true };
  }
  if (!keyring.createdThisBoot()) {
    // 키는 예전부터 있었는데 표식만 없다 → 표식이 지워졌다. 자동으로 다시 봉인하면 공격자가 넣은 값까지 인정하게 되므로 하지 않는다
    console.error("[Haegom][integrity] 🚨 무결성 표식이 없습니다 (DB 에서 삭제됨?) — MAC 이 없는 보안 설정은 사용하지 않습니다. node security/cli.js verify 로 확인하세요");
    return { sealed: 0, markerValid: false };
  }
  let sealed = 0;
  await db.tx(async (client) => {
    const { rows } = await client.query("SELECT key, value FROM app_documents WHERE mac IS NULL FOR UPDATE");
    for (const row of rows) {
      if (!isProtected(row.key)) continue;
      await client.query("UPDATE app_documents SET mac = $2 WHERE key = $1", [row.key, macDocument(row.key, row.value)]);
      sealed += 1;
    }
    const sealedAt = new Date().toISOString();
    await client.query(
      "INSERT INTO app_meta (key, value, updated_at) VALUES ($1, $2::jsonb, now()) ON CONFLICT (key) DO NOTHING",
      [MARKER_KEY, JSON.stringify({ sealedAt, kekId, mac: macRecord("marker", sealedAt) })]
    );
  });
  if (sealed) console.log(`[Haegom][integrity] 보안 설정 문서 ${sealed}개에 무결성 MAC 을 붙였습니다`);
  return { sealed, markerValid: true };
}

module.exports = { PROTECTED_KEYS, MARKER_KEY, IntegrityError, isProtected, macDocument, verifyDocument, macRecord, verifyRecord, ensureSealed };
