// ==========================================
// 서버 세션 (httpOnly 쿠키) — 토큰은 브라우저로 내려보내지 않는다 (BFF 패턴)
//   쿠키 서명 키는 코드·환경변수·파일이 아니라 DB 의 키 계층(session 키, KEK 로 보호)에서 가져온다
//   (이전 버전의 SESSION_SECRET / data/session.secret 은 처음 시작할 때 DB 로 옮겨진다)
//   키를 교체하면 모든 서버가 새 키로 서명하고, 이전 키로 서명된 쿠키도 만료 전까지 인정한다
// ==========================================
const session = require("express-session");
const { PgSessionStore } = require("../db/sessionStore");
const keyring = require("../security/keyring");

const SESSION_COOKIE_NAME = "haegom.sid";

function buildMiddleware(secrets, store) {
  return session({
    name: SESSION_COOKIE_NAME,
    store,
    secret: secrets,
    resave: false,
    saveUninitialized: false,
    cookie: {
      httpOnly: true,
      // Lax: 외부 사이트에서 오는 POST/fetch에는 쿠키가 실리지 않아 CSRF를 기본 차단 (+ X-Haegom-CSRF 헤더 검사)
      sameSite: "lax",
      // HTTPS(리버스 프록시 포함, TRUST_PROXY 설정 시)에서는 자동으로 Secure 쿠키
      secure: "auto",
      maxAge: 8 * 60 * 60 * 1000,
    },
  });
}

// 세션은 PostgreSQL(user_sessions)에 암호화 저장 — 서버 재시작·여러 대 운영에도 로그인 유지
function createSessionMiddleware() {
  const store = new PgSessionStore();
  let current = null;
  let fingerprint = "";
  return function sessionMiddleware(req, res, next) {
    let secrets;
    try {
      secrets = keyring.sessionSecrets();
    } catch (err) {
      return res.status(503).json({ error: "시작하는 중이에요. 잠시 뒤에 다시 해 보세요" });
    }
    const fp = secrets.join("|");
    if (!current || fp !== fingerprint) {
      current = buildMiddleware(secrets, store);
      fingerprint = fp;
    }
    return current(req, res, next);
  };
}

module.exports = { createSessionMiddleware, SESSION_COOKIE_NAME };
