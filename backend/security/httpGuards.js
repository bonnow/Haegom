// ==========================================
// HTTP 방어 미들웨어
//   securityHeaders  모든 응답: HSTS(HTTPS 일 때), nosniff, 프레임 제한, Referrer/Permissions 정책, API 캐시 금지
//   csrfGuard        쿠키 세션으로 상태를 바꾸는 요청은 X-Haegom-CSRF 헤더 + 같은 오리진만 허용
//                    (브라우저 확장·다른 사이트의 스크립트가 로그인된 세션으로 몰래 요청하는 것을 차단)
//   corsFor          관리자가 허용한 오리진에만 CORS 응답 (예전의 origin: "*" 제거)
//   rateLimit        서버별 요청 수 제한 (로그인·서비스 토큰 API·일반 API)
// ==========================================
const { getPolicy } = require("./policy");

const STATE_CHANGING = new Set(["POST", "PUT", "PATCH", "DELETE"]);
// IdP 가 브라우저를 통해 POST 하는 경로 (SAML HTTP-POST 바인딩) — 세션이 없는 요청이고 서명으로 검증된다
const CSRF_EXEMPT = [/^\/api\/auth\/saml\/[^/]+\/acs$/];

function securityHeaders(req, res, next) {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("X-Frame-Options", "SAMEORIGIN");
  res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
  // 마이크는 해곰 화면 자신에게만 준다 (말로 시키기) — 안에 끼워 넣은 다른 사이트의 화면은 못 쓴다
  res.setHeader("Permissions-Policy", "camera=(), microphone=(self), geolocation=(), payment=(), usb=()");
  if (req.secure) res.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  // Express 라우팅은 대소문자를 가리지 않는다 — /API/... 도 같은 라우터에 닿으므로 여기서도 같게 본다
  if (req.path.toLowerCase().startsWith("/api/")) {
    res.setHeader("Cache-Control", "no-store");
    // API 응답(JSON)은 문서로 렌더링될 일이 없다 — 위젯 프레임 라우트는 자체 CSP 로 덮어쓴다
    res.setHeader("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'; base-uri 'none'");
  }
  next();
}

function sameOrigin(req, originHeader) {
  let origin;
  try {
    origin = new URL(originHeader);
  } catch {
    return false;
  }
  const host = req.headers["x-forwarded-host"] && req.app.get("trust proxy") ? String(req.headers["x-forwarded-host"]).split(",")[0].trim() : req.headers.host;
  if (origin.host === host) return true;
  try {
    const { readAuthConfig } = require("../auth/store");
    return new URL(readAuthConfig().publicBaseUrl).origin === origin.origin;
  } catch {
    return false;
  }
}

function csrfGuard(req, res, next) {
  if (!STATE_CHANGING.has(req.method) || !req.path.toLowerCase().startsWith("/api/")) return next();
  if (CSRF_EXEMPT.some((re) => re.test(req.path))) return next();
  // 서비스 토큰 요청·쿠키가 없는 요청은 브라우저 세션을 악용할 수 없으므로 CSRF 대상이 아니다 (인증은 라우트에서)
  if (/^Bearer\s+dsn_/i.test(req.headers.authorization || "")) return next();
  const origin = req.headers.origin;
  if (origin && !sameOrigin(req, origin)) {
    return res.status(403).json({ error: "Cross-site request blocked" });
  }
  if (!/(?:^|;\s*)haegom\.sid=/.test(req.headers.cookie || "")) return next();
  if (req.headers["x-haegom-csrf"] !== "1") {
    return res.status(403).json({ error: "Missing request header — reload the page and try again" });
  }
  next();
}

/** 다른 오리진의 브라우저(예: ServiceNow 폼 스크립트)에서 호출하는 API 용 CORS — 허용 목록에 있을 때만 */
function corsFor({ methods = ["GET", "POST", "OPTIONS"] } = {}) {
  return function (req, res, next) {
    const origin = req.headers.origin;
    if (origin) {
      let allowed = false;
      try {
        allowed = getPolicy().cors.allowedOrigins.includes(origin);
      } catch {
        allowed = false;
      }
      if (allowed) {
        res.setHeader("Access-Control-Allow-Origin", origin);
        res.setHeader("Vary", "Origin");
        res.setHeader("Access-Control-Allow-Methods", methods.join(", "));
        res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
        res.setHeader("Access-Control-Max-Age", "600");
      }
      if (req.method === "OPTIONS") return res.status(allowed ? 204 : 403).end();
    }
    next();
  };
}

/**
 * 고정 창(window) 방식 요청 제한 (서버별 메모리)
 * @param {{ windowMs: number, max: number, key?: (req) => string, name: string }} options
 */
function rateLimit({ windowMs, max, key, name }) {
  const buckets = new Map();
  let lastSweep = Date.now();
  return function (req, res, next) {
    const now = Date.now();
    if (now - lastSweep > windowMs) {
      for (const [k, b] of buckets) if (now - b.start > windowMs) buckets.delete(k);
      lastSweep = now;
    }
    const id = (key ? key(req) : null) || req.ip || "unknown";
    let bucket = buckets.get(id);
    if (!bucket || now - bucket.start > windowMs) {
      bucket = { start: now, count: 0 };
      buckets.set(id, bucket);
    }
    bucket.count += 1;
    if (bucket.count > max) {
      res.setHeader("Retry-After", String(Math.ceil((bucket.start + windowMs - now) / 1000)));
      return res.status(429).json({ error: `Too many requests (${name}). Try again shortly.` });
    }
    next();
  };
}

module.exports = { securityHeaders, csrfGuard, corsFor, rateLimit };
