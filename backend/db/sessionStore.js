// ==========================================
// express-session 저장소 (user_sessions) — 재시작·여러 서버에서도 로그인 유지
//   sess(누가 로그인했는지, 이메일, 그룹, SSO 토큰)는 항상 암호화하고 세션 ID 에 묶는다
//   → DB 를 읽어도 내용을 알 수 없고, 관리자 세션 암호문을 내 세션 행에 붙여 넣어도 복호화되지 않는다
// 만료된 세션은 정리 작업(db/retention.js)이 지운다
// ==========================================
const { Store } = require("express-session");
const db = require("./index");
const fieldCrypto = require("../security/fieldCrypto");

const DEFAULT_TTL_MS = 8 * 60 * 60 * 1000;
const TOUCH_INTERVAL_MS = 60 * 1000;
const COLUMN = "user_sessions.sess";

function expiresAt(sess) {
  const cookie = sess && sess.cookie;
  if (cookie && cookie.expires) return new Date(cookie.expires);
  if (cookie && typeof cookie.maxAge === "number") return new Date(Date.now() + cookie.maxAge);
  return new Date(Date.now() + DEFAULT_TTL_MS);
}

class PgSessionStore extends Store {
  get(sid, callback) {
    db.query("SELECT sess FROM user_sessions WHERE sid = $1 AND expires_at > now()", [sid])
      .then(({ rows }) => {
        if (!rows.length) return callback(null, null);
        let sess;
        try {
          sess = fieldCrypto.openJson(COLUMN, rows[0].sess, { binding: sid });
        } catch (err) {
          // 복호화 실패 = 행이 변조됐거나 다른 세션에서 복사됨 → 로그인하지 않은 것으로 처리
          console.warn(`[Haegom][auth] 세션 복호화 실패 — 무시합니다 (${err.message})`);
          return callback(null, null);
        }
        callback(null, sess);
      })
      .catch((err) => callback(err));
  }

  set(sid, sess, callback) {
    let payload;
    try {
      payload = fieldCrypto.sealJson(COLUMN, sess, { binding: sid });
    } catch (err) {
      return callback && callback(err);
    }
    db.query(
      `INSERT INTO user_sessions (sid, sess, expires_at) VALUES ($1, $2::jsonb, $3)
       ON CONFLICT (sid) DO UPDATE SET sess = EXCLUDED.sess, expires_at = EXCLUDED.expires_at`,
      [sid, payload, expiresAt(sess)]
    )
      .then(() => callback && callback(null))
      .catch((err) => callback && callback(err));
  }

  destroy(sid, callback) {
    db.query("DELETE FROM user_sessions WHERE sid = $1", [sid])
      .then(() => callback && callback(null))
      .catch((err) => callback && callback(err));
  }

  // 요청마다 만료 시간을 늘리되, 1분에 한 번만 쓴다
  touch(sid, sess, callback) {
    const next = expiresAt(sess);
    db.query("UPDATE user_sessions SET expires_at = $2 WHERE sid = $1 AND expires_at < $3", [sid, next, new Date(next.getTime() - TOUCH_INTERVAL_MS)])
      .then(() => callback && callback(null))
      .catch((err) => callback && callback(err));
  }
}

module.exports = { PgSessionStore };
