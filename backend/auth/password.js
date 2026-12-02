// ==========================================
// 로컬(break-glass) 관리자 비밀번호 해시 — Node 내장 scrypt 사용
// 저장 형식: scrypt$N$r$p$salt(base64url)$hash(base64url)
// ==========================================
const crypto = require("crypto");
const { promisify } = require("util");

const scrypt = promisify(crypto.scrypt);
const PARAMS = { N: 32768, r: 8, p: 1 };
const KEY_LENGTH = 64;
const MAX_MEM = 128 * 1024 * 1024;

async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const key = await scrypt(password, salt, KEY_LENGTH, { ...PARAMS, maxmem: MAX_MEM });
  return ["scrypt", PARAMS.N, PARAMS.r, PARAMS.p, salt.toString("base64url"), key.toString("base64url")].join("$");
}

async function verifyPassword(password, stored) {
  const parts = typeof stored === "string" ? stored.split("$") : [];
  if (parts.length !== 6 || parts[0] !== "scrypt") return false;
  const [, N, r, p, saltB64, hashB64] = parts;
  const expected = Buffer.from(hashB64, "base64url");
  const key = await scrypt(String(password), Buffer.from(saltB64, "base64url"), expected.length, {
    N: Number(N),
    r: Number(r),
    p: Number(p),
    maxmem: MAX_MEM,
  });
  return crypto.timingSafeEqual(key, expected);
}

// 존재하지 않는 계정일 때도 같은 시간만큼 연산해서 계정 존재 여부가 드러나지 않도록
let dummyHashPromise = null;
function getDummyHash() {
  if (!dummyHashPromise) dummyHashPromise = hashPassword(crypto.randomBytes(16).toString("hex"));
  return dummyHashPromise;
}

function validatePasswordStrength(password) {
  if (typeof password !== "string" || password.length < 12) {
    return "Password must be at least 12 characters";
  }
  if (password.length > 256) {
    return "Password is too long";
  }
  return null;
}

module.exports = { hashPassword, verifyPassword, getDummyHash, validatePasswordStrength };
