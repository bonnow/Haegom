// ==========================================
// 브라우저에서 한 로그인을 해곰 앱 창으로 돌려보낸다
//
//   Google 은 앱 안의 창에서 로그인하는 것을 막는다. 그래서 앱은 그 화면만 진짜 브라우저로 연다.
//   그런데 로그인을 시작한 세션(state · PKCE)은 앱 창에 있다 — 브라우저로 돌아온 요청은 끝낼 수 없다.
//   그래서 돌아온 주소를 그대로 haegom:// 주소에 실어 앱에게 넘기고, 앱 창이 자기 세션으로 마저 끝낸다.
//
//   여기서는 아무것도 연결하지 않는다. state 확인은 앱 창이 다시 부른 callback 이 그대로 한다 —
//   남이 만든 로그인을 끼워 넣어도 앱 세션의 state 와 맞지 않아 거절된다.
// ==========================================
const APP_AGENT = /\bHaegomApp\//;
const GOOGLE = /^\/api\/account\/google\/callback$/;
const OIDC = /^\/api\/auth\/oidc\/[^/]+\/callback$/;

/** 이 요청을 앱으로 넘겨야 하면 앱이 열 주소, 아니면 null */
function appUrl(req, env = process.env) {
  if (env.HAEGOM_DESKTOP !== "1" || req.method !== "GET") return null;
  if (!["localhost", "127.0.0.1"].includes(String(req.hostname || "").toLowerCase())) return null; // 앱은 이 PC 에만 있다
  if (APP_AGENT.test(String(req.headers["user-agent"] || ""))) return null; // 이미 앱 창이다
  const session = req.session || {};
  const waiting = GOOGLE.test(req.path) ? session.googleFlow : OIDC.test(req.path) ? session.oidcFlow : true;
  if (waiting || !req.query.state) return null; // 이 브라우저에서 시작한 로그인이면 여기서 끝낸다
  return `haegom://return?to=${encodeURIComponent(req.originalUrl)}`;
}

function appReturn(req, res, next) {
  const url = appUrl(req);
  if (!url) return next();
  res.setHeader("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'");
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Referrer-Policy", "no-referrer");
  // encodeURIComponent 를 거친 값이라 따옴표나 꺾쇠가 남지 않는다. 작은따옴표만 따로 바꾼다
  const href = url.replace(/'/g, "%27");
  res.type("html").send(`<!doctype html>
<html lang="ko"><head><meta charset="utf-8"><title>해곰으로 돌아가기</title>
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="refresh" content="0;url=${href}">
<style>
 body{font:16px/1.6 system-ui,-apple-system,"Segoe UI",sans-serif;margin:0;background:#f9fafb;color:#111827;display:flex;min-height:100vh;align-items:center;justify-content:center;text-align:center}
 h1{margin:0 0 8px;font-size:1.25rem} p{margin:0 0 20px;color:#4b5563}
 a{display:inline-block;background:#2f3cf0;color:#fff;border-radius:8px;padding:10px 20px;text-decoration:none}
</style></head>
<body><main><h1>해곰 앱에서 마무리할게요</h1>
<p>브라우저가 물어보면 "열기" 를 눌러 주세요. 앱이 열리면 이 탭은 닫아도 돼요.</p>
<a href="${href}">해곰 앱 열기</a></main></body></html>`);
}

module.exports = { appReturn, appUrl };
