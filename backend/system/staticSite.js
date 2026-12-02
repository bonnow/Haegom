// ==========================================
// 빌드된 화면을 앱 서버가 직접 서빙한다
//
//   한 대짜리 설치에서 웹서버를 따로 두면 "켤 것" 이 하나 더 늘고,
//   화면은 뜨는데 API 만 죽은 애매한 상태가 생긴다. 같은 프로세스가 둘 다 내보내면
//   살아 있으면 둘 다 살아 있고, 죽으면 둘 다 죽는다 — 진단이 단순해진다.
//
//   nginx 는 없애는 게 아니라 선택지가 된다: TLS 종료나 이중화가 필요하면 앞에 얹으면 되고,
//   그때는 이 미들웨어가 하는 일이 없어질 뿐이다 (nginx 가 dist 를 먼저 내보내므로).
//
//   개발 중에는 Vite 가 화면을 내보내므로 여기로 오지 않는다. dist 가 없으면
//   404 로 조용히 넘기지 않고, 무엇을 해야 하는지 적힌 안내 화면을 보여 준다.
// ==========================================
const fs = require("fs");
const path = require("path");
const express = require("express");

const DIST = process.env.HAEGOM_WEB_ROOT || path.join(__dirname, "..", "..", "frontend", "dist");
const INDEX = path.join(DIST, "index.html");

// 화면(HTML)의 콘텐츠 정책 — nginx 설정(deploy/nginx/haegom.conf)과 같은 내용을 여기서도 건다.
// 스크립트는 같은 출처의 번들만 실행한다: 외부 CDN·인라인 스크립트 주입을 막는다.
function contentSecurityPolicy() {
  const formAction = process.env.HAEGOM_CSP_FORM_ACTION || "'self'";
  return [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: https:",
    "font-src 'self' data:",
    "connect-src 'self'",
    "frame-src 'self'",
    "frame-ancestors 'none'",
    "object-src 'none'",
    "base-uri 'self'",
    `form-action ${formAction}`,
  ].join("; ");
}

function built() {
  try {
    return fs.statSync(INDEX).isFile();
  } catch {
    return false;
  }
}

// dist 가 없을 때 보여 줄 안내 — 빈 화면이나 404 보다 낫다
function notBuiltPage() {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Haegom — not built yet</title>
<meta name="viewport" content="width=device-width,initial-scale=1">
<style>
 body{font:16px/1.6 system-ui,-apple-system,"Segoe UI",sans-serif;margin:0;background:#f9fafb;color:#111827;
      display:flex;min-height:100vh;align-items:center;justify-content:center;padding:24px}
 main{max-width:34rem;background:#fff;border:1px solid #e5e7eb;border-radius:10px;padding:28px}
 h1{margin:0 0 8px;font-size:1.25rem}
 p{margin:0 0 12px;color:#4b5563}
 code{background:#f3f4f6;border-radius:4px;padding:2px 6px;font-size:.9em}
 pre{background:#111827;color:#e5e7eb;border-radius:6px;padding:12px 14px;overflow:auto;font-size:.85rem}
 .ok{color:#16a34a;font-weight:600}
</style></head>
<body><main>
 <h1>The Haegom API is running. The screens are not built yet.</h1>
 <p>This server answers <code>/api/…</code> normally — <span class="ok">it is up</span>. It just has no built
    front end to hand your browser.</p>
 <p>Build it once, then reload this page:</p>
 <pre>cd frontend
npm install
npm run build</pre>
 <p>During development, open the Vite dev server instead (usually
    <code>http://localhost:5173</code>) — it proxies <code>/api</code> here.</p>
 <p>Looking somewhere else? Set <code>HAEGOM_WEB_ROOT</code> to the folder that holds
    <code>index.html</code>.</p>
</main></body></html>`;
}

/**
 * 모든 API 라우트 뒤에, 오류 처리기 앞에 붙인다.
 * /api · /healthz · /readyz 는 건드리지 않는다.
 */
function setupStaticSite(app) {
  const has = built();
  if (!has) {
    console.warn(`[Haegom] 화면(dist)을 찾지 못했습니다 — API 만 제공합니다 (${DIST})`);
  }

  // 해시가 붙은 번들은 영구 캐시, 그 밖의 파일은 매번 확인
  app.use(
    express.static(DIST, {
      index: false,
      fallthrough: true,
      redirect: false,
      setHeaders(res, filePath) {
        if (filePath.includes(`${path.sep}assets${path.sep}`)) res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
        else res.setHeader("Cache-Control", "no-cache");
        // /index.html 을 직접 부르면 SPA fallback 을 거치지 않는다 — 같은 화면인데 정책이 빠지면 안 된다
        if (filePath.endsWith(".html")) res.setHeader("Content-Security-Policy", contentSecurityPolicy());
      },
    })
  );

  // 나머지 GET 은 전부 index.html — 주소창에 /admin/system 을 직접 쳐도 열리게 (SPA)
  app.use((req, res, next) => {
    if (req.method !== "GET" && req.method !== "HEAD") return next();
    // API·상태 확인 경로는 여기서 잡지 않는다 (앞에서 처리되지 않았다면 진짜 404 다)
    const lower = req.path.toLowerCase();
    if (lower.startsWith("/api/") || lower === "/healthz" || lower === "/readyz") return next();
    // 확장자가 있는데 위에서 못 찾았다면 없는 파일이다 — index.html 을 내보내면 오히려 헷갈린다
    if (path.extname(req.path)) return next();

    res.setHeader("Content-Security-Policy", contentSecurityPolicy());
    res.setHeader("Cache-Control", "no-cache");
    if (!built()) return res.status(503).type("html").send(notBuiltPage());
    return res.sendFile(INDEX, (err) => (err ? next(err) : undefined));
  });
}

module.exports = { setupStaticSite, contentSecurityPolicy, built, DIST };
