// ==========================================
// 인증 모듈 진입점
//   setupAuth(app) → 세션 + /api/auth + /api/admin/auth 등록 (startAuth() 는 DB 준비 후)
//   requireAuth / requireRole('admin') → 기존 API 보호용
// ==========================================
const store = require("./store");
const { createSessionMiddleware } = require("./session");
const { attachUser, requireAuth, requireRole, requireInternal, requireOwner } = require("./middleware");
const authRoutes = require("./routes");
const { appReturn } = require("./appReturn");
const adminAuthRoutes = require("./adminRoutes");
const peopleRoutes = require("./peopleRoutes");

function setupAuth(app) {
  // 리버스 프록시(HTTPS 종료) 뒤에서 운영 시: TRUST_PROXY=1
  if (process.env.TRUST_PROXY) {
    const value = process.env.TRUST_PROXY;
    app.set("trust proxy", /^\d+$/.test(value) ? Number(value) : value);
  }

  app.use(createSessionMiddleware());
  // 앱 창에서 시작해 브라우저에서 한 로그인은 앱으로 돌려보낸다 (로그인 확인보다 먼저 — 브라우저에는 세션이 없다)
  app.use(appReturn);
  app.use(attachUser);

  app.use("/api/auth", authRoutes);
  app.use("/api/admin/auth", requireRole("admin"), adminAuthRoutes);
  // 사람 관리 (초대 · 역할 · 잠금 · 내보내기) — 쉬운 설정 › 직원
  app.use("/api/admin/people", requireRole("admin"), peopleRoutes);
}

// DB 준비 후 호출: 설치 직후라면 콘솔에 초기 설정 코드 출력
function startAuth() {
  store.ensureSetupToken();
}

// 인증 라우트에서 발생한 검증 오류를 JSON으로 응답 (app.listen 전에 마지막으로 등록)
function authErrorHandler(err, req, res, next) {
  if (res.headersSent) return next(err);
  const status = err.status || err.statusCode || 500;
  // 무결성 잠금(503)은 관리자가 원인을 알 수 있게 메시지를 그대로 보여준다
  if (err.code === "integrity_lock") return res.status(503).json({ error: err.message, code: err.code });
  if (err.type === "entity.too.large") return res.status(413).json({ error: "요청이 너무 커요" });
  if (status >= 500) console.error("[Haegom] 🚨 Unhandled error:", err && err.message, err && err.stack ? err.stack.split("\n").slice(1, 4).join(" | ") : "");
  res.status(status).json({ error: status >= 500 ? "Internal server error" : err.message });
}

module.exports = { setupAuth, startAuth, requireAuth, requireRole, requireInternal, requireOwner, authErrorHandler };
