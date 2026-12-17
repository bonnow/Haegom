// ==========================================
// 인증/인가 미들웨어
// ==========================================
const { readAuthConfig } = require("./store");
const external = require("./external");
const accounts = require("./accounts");

/**
 * 더는 유효하지 않은 세션을 끊는다.
 *   끊은 뒤 빈 세션을 새로 열어 둔다 — 같은 요청이 로그인이면 (잠겼다 풀린 사람이 예전 쿠키를 든 채 다시 로그인)
 *   뒤의 로그인 처리가 req.session 을 쓴다. 비워 두면 거기서 죽는다.
 */
function dropSession(req, next) {
  req.session.destroy(() => {
    if (req.sessionStore && typeof req.sessionStore.generate === "function") req.sessionStore.generate(req);
    next();
  });
}

function attachUser(req, res, next) {
  const user = req.session && req.session.user;
  if (!user) return next();

  // 이 기능 전에 만든 세션에는 kind 가 없다 — 그때는 직원만 들어올 수 있었다
  if (!user.kind) user.kind = "employee";

  // 세션 절대 만료 (마지막 활동과 무관하게 로그인 후 sessionTtlMinutes 경과 시 재로그인)
  // 외부(고객사) 사용자는 externalSessionTtlMinutes (기본 60분)
  let ttlMinutes = external.isExternal(user) ? 60 : 480;
  try {
    const config = readAuthConfig();
    ttlMinutes = (external.isExternal(user) ? config.externalSessionTtlMinutes : config.sessionTtlMinutes) || ttlMinutes;
  } catch (e) {
    // auth.json 손상 시에도 기존 세션 검사는 기본값으로 진행
  }
  if (Date.now() - user.loginAt > ttlMinutes * 60 * 1000) {
    return dropSession(req, next);
  }
  // 로컬 계정은 이름·이메일이 관리자 화면에서 바뀔 수 있다 → 다시 로그인하지 않아도 반영.
  // 더 중요한 것: 계정이 사라졌거나 자격이 바뀌었으면 살아 있는 세션을 여기서 끊는다.
  // 예전에는 계정을 지워도 세션이 최대 7일(설정 상한)까지 /api/admin/* 에 그대로 들어갔다.
  if (user.authType === "local") {
    let config = null;
    try {
      config = readAuthConfig();
    } catch (e) {
      // 설정을 읽지 못하면 세션에 있는 값을 그대로 쓴다 (읽기 실패로 전원을 로그아웃시키지 않는다)
    }
    if (config) {
      if (config.localLoginEnabled === false) return dropSession(req, next);
      const admin = config.localAdmins.find((a) => a.username === user.username);
      if (!admin) return dropSession(req, next); // 삭제된 계정
      if (admin.disabled) return dropSession(req, next); // 잠근 계정
      // 사무실 밖에서 온 요청: 주인이 "밖에서도 쓰기" 를 켜 준 사람만 (단계가 있는 해곰 Pro 일 때)
      if (req.haegomOutside && !accounts.outsideAllowed(admin) && require("../system/outsideAccess").seatLimited()) return dropSession(req, next);
      // 비밀번호·MFA·역할이 바뀐 뒤에 만들어진 세션만 유효하다
      const validFrom = Date.parse(admin.sessionsValidFrom || "");
      if (Number.isFinite(validFrom) && user.loginAt < validFrom) return dropSession(req, next);
      // 역할이 바뀌면 다시 로그인하지 않아도 다음 요청부터 그 역할이다
      user.rank = admin.rank;
      user.role = accounts.roleFor(admin.rank);
      user.displayName = admin.displayName || admin.username;
      user.email = admin.email || (/^[^@\s]+@[^@\s]+$/.test(admin.username) ? admin.username : "");
    }
  }
  // 회사 계정(SSO)으로 들어온 사람은 "밖에서도 쓰기" 를 사람마다 켤 수 없다.
  //   해곰 Pro 의 단계가 사람 수를 세는 동안에는 밖에서 들어오지 못한다 (세지 않는 사람이 생기지 않게).
  if (user.authType !== "local" && req.haegomOutside && require("../system/outsideAccess").seatLimited()) return dropSession(req, next);
  req.user = user;
  next();
}

function requireAuth(req, res, next) {
  if (!req.user) return res.status(401).json({ error: "unauthenticated" });
  next();
}

function requireRole(role) {
  return function (req, res, next) {
    if (!req.user) return res.status(401).json({ error: "unauthenticated" });
    if (req.user.role !== role) return res.status(403).json({ error: "forbidden" });
    // 외부 사용자는 로그인 때 역할이 user 로 고정되지만, 여기서 한 번 더 막는다 (하드 경계)
    if (role === "admin" && external.isExternal(req.user)) return res.status(403).json({ error: "forbidden" });
    next();
  };
}

/** 직원만 — 외부(고객사) 사용자에게는 닫혀 있는 API (위젯·포털 콘텐츠·퀵 링크 등) */
function requireInternal(req, res, next) {
  if (!req.user) return res.status(401).json({ error: "unauthenticated" });
  if (external.isExternal(req.user)) return res.status(403).json({ error: "forbidden", reason: "external_user" });
  next();
}

/** 주인만 — 관리자를 정하거나 내보내는 일 */
function requireOwner(req, res, next) {
  if (!req.user) return res.status(401).json({ error: "unauthenticated" });
  if (req.user.authType !== "local" || req.user.rank !== "owner") return res.status(403).json({ error: "주인만 할 수 있어요" });
  next();
}

module.exports = { attachUser, requireAuth, requireRole, requireInternal, requireOwner };
