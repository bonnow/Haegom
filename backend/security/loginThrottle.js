// ==========================================
// 로그인 실패 제한 — 여러 서버가 DB 로 공유 (서버가 2대여도 시도 횟수가 2배가 되지 않게)
//   계정+IP: 5번 실패하면 15분 잠금 · IP 전체: 30번 실패하면 15분 잠금 (여러 계정을 돌아가며 시도하는 경우)
//   키는 HMAC(ip|username) 이라 DB 에 IP·계정 이름이 남지 않는다
// ==========================================
const db = require("../db");
const fieldCrypto = require("./fieldCrypto");

const LOCK_MINUTES = 15;
const RULES = [
  { scope: "account", max: 5 },
  { scope: "ip", max: 30 },
];

function keysFor(ip, username) {
  return {
    account: fieldCrypto.indexHash("login-account", `${ip}|${String(username || "").toLowerCase()}`),
    ip: fieldCrypto.indexHash("login-ip", String(ip)),
  };
}

async function isLocked(ip, username) {
  const keys = keysFor(ip, username);
  const { rows } = await db.query("SELECT 1 FROM auth_login_failures WHERE key = ANY($1::text[]) AND locked_until > now() LIMIT 1", [[keys.account, keys.ip]]);
  return rows.length > 0;
}

async function recordFailure(ip, username) {
  const keys = keysFor(ip, username);
  let count = 0;
  for (const rule of RULES) {
    // 잠금이 끝난 기록은 1부터 다시 센다
    const { rows } = await db.query(
      `INSERT INTO auth_login_failures (key, count, locked_until, updated_at) VALUES ($1, 1, NULL, now())
       ON CONFLICT (key) DO UPDATE SET
         count = CASE WHEN auth_login_failures.locked_until IS NOT NULL AND auth_login_failures.locked_until <= now()
                        OR auth_login_failures.updated_at < now() - make_interval(mins => $2) THEN 1
                      ELSE auth_login_failures.count + 1 END,
         locked_until = CASE WHEN auth_login_failures.locked_until > now() THEN auth_login_failures.locked_until ELSE NULL END,
         updated_at = now()
       RETURNING count`,
      [keys[rule.scope], LOCK_MINUTES]
    );
    const n = rows[0].count;
    if (rule.scope === "account") count = n;
    if (n >= rule.max) {
      await db.query("UPDATE auth_login_failures SET locked_until = now() + make_interval(mins => $2) WHERE key = $1 AND (locked_until IS NULL OR locked_until <= now())", [
        keys[rule.scope],
        LOCK_MINUTES,
      ]);
    }
  }
  return count;
}

async function clear(ip, username) {
  const keys = keysFor(ip, username);
  await db.query("DELETE FROM auth_login_failures WHERE key = $1", [keys.account]);
}

async function purge() {
  const { rowCount } = await db.query("DELETE FROM auth_login_failures WHERE updated_at < now() - interval '1 day' AND (locked_until IS NULL OR locked_until < now())");
  return rowCount;
}

module.exports = { isLocked, recordFailure, clear, purge, LOCK_MINUTES };
