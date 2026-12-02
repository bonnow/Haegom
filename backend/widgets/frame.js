// ==========================================
// 커스텀 위젯 HTML 을 격리해서 내려주기
//
// 보안 모델
// 1) CSP `sandbox` 헤더 → 문서가 항상 불투명(opaque) 오리진으로 실행된다.
//    직접 URL 로 열어도 포털 쿠키·localStorage·API 에 접근할 수 없다.
// 2) connect-src 'none' → 위젯이 fetch/XHR/WebSocket 으로 데이터를 빼낼 수 없다.
// 3) frame-ancestors 'self' → 포털 안에서만 표시된다.
// 4) 포털과는 아래 SDK(window.Haegom) 의 postMessage 로만 통신한다.
//    포털은 허용된 메시지(openUrl, startChat)만 처리하고 민감하지 않은 컨텍스트만 보낸다.
// ==========================================

const CONTENT_SECURITY_POLICY = [
  "sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox",
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  "img-src data: https:",
  "font-src data:",
  "media-src data: https:",
  "connect-src 'none'",
  "form-action 'none'",
  "base-uri 'none'",
  "frame-ancestors 'self'",
].join("; ");

// 위젯 안에서 쓰는 SDK — 문서 가장 앞에 주입 (작성자 스타일이 뒤에서 덮어쓸 수 있음)
const BOOTSTRAP = `<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>html,body{margin:0;padding:0;background:transparent;color:#111827;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,"Noto Sans KR",sans-serif;font-size:14px;line-height:1.45}*{box-sizing:border-box}</style>
<script>
(function () {
  var listeners = {};
  var context = null;
  function send(type, payload) {
    window.parent.postMessage({ source: "haegom-widget", type: type, payload: payload || {} }, "*");
  }
  function emit(type, payload) {
    (listeners[type] || []).forEach(function (fn) {
      try { fn(payload); } catch (err) { console.error(err); }
    });
  }
  window.addEventListener("message", function (event) {
    if (event.source !== window.parent) return;
    var data = event.data;
    if (!data || data.source !== "haegom-portal" || typeof data.type !== "string") return;
    if (data.type === "context") context = data.payload;
    if (data.type === "resize" && context) context.size = data.payload;
    emit(data.type, data.payload);
  });
  window.Haegom = Object.freeze({
    version: 1,
    getContext: function () { return context; },
    on: function (type, fn) {
      (listeners[type] = listeners[type] || []).push(fn);
      if (type === "context" && context) fn(context);
    },
    openUrl: function (url) { send("openUrl", { url: String(url) }); },
    startChat: function (text) { send("startChat", { text: String(text) }); }
  });
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", function () { send("ready"); });
  } else {
    send("ready");
  }
})();
</script>`;

function buildFrameDocument(html) {
  if (/<head[^>]*>/i.test(html)) {
    return html.replace(/<head[^>]*>/i, (match) => match + BOOTSTRAP);
  }
  if (/<html[^>]*>/i.test(html)) {
    return html.replace(/<html[^>]*>/i, (match) => `${match}<head>${BOOTSTRAP}</head>`);
  }
  return `<!doctype html><html><head>${BOOTSTRAP}</head><body>${html}</body></html>`;
}

function sendFrame(res, html, { cacheable }) {
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.setHeader("Content-Security-Policy", CONTENT_SECURITY_POLICY);
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("Cache-Control", cacheable ? "private, max-age=300" : "no-store");
  res.end(buildFrameDocument(html));
}

module.exports = { sendFrame, buildFrameDocument, CONTENT_SECURITY_POLICY };
