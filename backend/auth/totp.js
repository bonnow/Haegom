// ==========================================
// TOTP (RFC 6238) + 복구 코드 — 외부 라이브러리 없이 Node 내장 crypto 만 사용
//   on-premise 설치 환경에서 인터넷 없이도 동작해야 하므로 의존성을 추가하지 않는다
// ==========================================
const crypto = require("crypto");

const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

const DIGITS = 6;
const PERIOD_SECONDS = 30;
const ALGORITHM = "sha1"; // 인증 앱들이 공통으로 지원하는 기본값
// 기기 시계가 조금 어긋나도 되도록 앞뒤 한 칸(±30초)까지 인정
const VERIFY_WINDOW = 1;

// ------------------------------------------
// base32 (RFC 4648, 패딩 없음) — 인증 앱이 읽는 형식
// ------------------------------------------
function base32Encode(buffer) {
  let bits = 0;
  let value = 0;
  let output = "";
  for (const byte of buffer) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) output += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  return output;
}

function base32Decode(input) {
  const clean = String(input || "").toUpperCase().replace(/[\s-]/g, "").replace(/=+$/, "");
  let bits = 0;
  let value = 0;
  const bytes = [];
  for (const char of clean) {
    const index = BASE32_ALPHABET.indexOf(char);
    if (index === -1) throw new Error("Invalid base32 character");
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

// ------------------------------------------
// 시크릿 / otpauth URI
// ------------------------------------------
/** 160비트 시크릿 (base32 32자) — RFC 4226 권장 길이 */
function generateSecret() {
  return base32Encode(crypto.randomBytes(20));
}

/** 인증 앱이 QR 로 읽는 주소. label 은 "발급자:계정" 형식 */
function buildOtpauthUrl({ secret, account, issuer }) {
  const label = `${encodeURIComponent(issuer)}:${encodeURIComponent(account)}`;
  const params = new URLSearchParams({
    secret,
    issuer,
    algorithm: ALGORITHM.toUpperCase(),
    digits: String(DIGITS),
    period: String(PERIOD_SECONDS),
  });
  return `otpauth://totp/${label}?${params.toString()}`;
}

// ------------------------------------------
// 코드 생성 / 검증
// ------------------------------------------
function hotp(key, counter) {
  const buffer = Buffer.alloc(8);
  buffer.writeUInt32BE(Math.floor(counter / 0x100000000), 0);
  buffer.writeUInt32BE(counter >>> 0, 4);
  const digest = crypto.createHmac(ALGORITHM, key).update(buffer).digest();
  const offset = digest[digest.length - 1] & 0x0f;
  const binary =
    ((digest[offset] & 0x7f) << 24) | ((digest[offset + 1] & 0xff) << 16) | ((digest[offset + 2] & 0xff) << 8) | (digest[offset + 3] & 0xff);
  return String(binary % 10 ** DIGITS).padStart(DIGITS, "0");
}

function generateCode(secret, atMs = Date.now()) {
  return hotp(base32Decode(secret), Math.floor(atMs / 1000 / PERIOD_SECONDS));
}

function normalizeCode(input) {
  return String(input || "").replace(/[\s-]/g, "");
}

/**
 * 코드가 맞으면 사용된 타임스텝을 돌려준다 (재사용 차단용). 틀리면 null.
 * 같은 타임스텝의 코드를 두 번 쓰지 못하게 호출하는 쪽에서 lastUsedStep 과 비교한다.
 */
function verifyCode(secret, input, { atMs = Date.now(), window = VERIFY_WINDOW } = {}) {
  const code = normalizeCode(input);
  if (!/^\d{6}$/.test(code)) return null;
  let key;
  try {
    key = base32Decode(secret);
  } catch (e) {
    return null;
  }
  const current = Math.floor(atMs / 1000 / PERIOD_SECONDS);
  let matched = null;
  // 타이밍 공격으로 어느 칸이 맞았는지 드러나지 않게 모든 후보를 끝까지 비교
  for (let offset = -window; offset <= window; offset += 1) {
    const step = current + offset;
    const expected = Buffer.from(hotp(key, step));
    const given = Buffer.from(code);
    if (expected.length === given.length && crypto.timingSafeEqual(expected, given)) matched = step;
  }
  return matched;
}

// ------------------------------------------
// 복구 코드 (인증 앱을 못 쓸 때 쓰는 일회용 코드)
// ------------------------------------------
const RECOVERY_CODE_COUNT = 10;
const RECOVERY_GROUPS = 4; // 4자 x 4묶음 = 20비트 x 4 = 80비트
const RECOVERY_GROUP_LENGTH = 4;
// 헷갈리는 글자(0/O, 1/I/L) 제외
const RECOVERY_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

function randomRecoveryCode() {
  const chars = [];
  const bytes = crypto.randomBytes(RECOVERY_GROUPS * RECOVERY_GROUP_LENGTH * 2);
  let i = 0;
  while (chars.length < RECOVERY_GROUPS * RECOVERY_GROUP_LENGTH) {
    const byte = bytes[i++];
    // 나머지 연산 편향을 없애려고 알파벳 길이의 배수를 넘는 값은 버린다
    if (byte >= 256 - (256 % RECOVERY_ALPHABET.length)) continue;
    chars.push(RECOVERY_ALPHABET[byte % RECOVERY_ALPHABET.length]);
  }
  const groups = [];
  for (let g = 0; g < RECOVERY_GROUPS; g += 1) {
    groups.push(chars.slice(g * RECOVERY_GROUP_LENGTH, (g + 1) * RECOVERY_GROUP_LENGTH).join(""));
  }
  return groups.join("-");
}

function normalizeRecoveryCode(input) {
  return String(input || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
}

// 복구 코드는 80비트 난수라 무차별 대입이 불가능하다 → 느린 KDF 없이 SHA-256 해시로 저장
// (게다가 auth 문서 전체가 DB 에서 필드 암호화된다)
function hashRecoveryCode(code) {
  return crypto.createHash("sha256").update(normalizeRecoveryCode(code)).digest("hex");
}

/** 새 복구 코드 묶음 — 사용자에게 한 번만 보여주고, 저장은 해시만 */
function generateRecoveryCodes(count = RECOVERY_CODE_COUNT) {
  const codes = [];
  while (codes.length < count) {
    const code = randomRecoveryCode();
    if (!codes.includes(code)) codes.push(code);
  }
  return { codes, hashes: codes.map((c) => ({ hash: hashRecoveryCode(c), usedAt: null })) };
}

/** 일치하는 미사용 복구 코드의 인덱스 (없으면 -1) */
function findRecoveryCode(entries, input) {
  const normalized = normalizeRecoveryCode(input);
  if (normalized.length !== RECOVERY_GROUPS * RECOVERY_GROUP_LENGTH) return -1;
  const target = Buffer.from(hashRecoveryCode(normalized), "hex");
  let found = -1;
  (entries || []).forEach((entry, index) => {
    if (entry.usedAt) return;
    let stored;
    try {
      stored = Buffer.from(String(entry.hash || ""), "hex");
    } catch (e) {
      return;
    }
    if (stored.length === target.length && crypto.timingSafeEqual(stored, target)) found = index;
  });
  return found;
}

module.exports = {
  DIGITS,
  PERIOD_SECONDS,
  ALGORITHM,
  RECOVERY_CODE_COUNT,
  base32Encode,
  base32Decode,
  generateSecret,
  buildOtpauthUrl,
  generateCode,
  verifyCode,
  normalizeCode,
  generateRecoveryCodes,
  findRecoveryCode,
  hashRecoveryCode,
  normalizeRecoveryCode,
};
