// ==========================================
// 커넥터 공통 HTTP 도우미 (Node 내장 fetch)
// - 시간 제한, 오류 메시지 통일 (ServiceNow / Atlassian / Slack / Graph 형식)
// - URL 의 쿼리 문자열(키가 들어갈 수 있음)은 메시지에 남기지 않음
// ==========================================

const outbound = require("../security/outbound");
const outboundContext = require("../security/outboundContext");

const DEFAULT_TIMEOUT_MS = 30 * 1000;

class ConnectorError extends Error {
  constructor(message, { status, retryable = false, detail } = {}) {
    super(message);
    this.status = status;
    this.retryable = retryable;
    this.detail = detail || "";
  }
}

function trimBase(url) {
  return String(url || "").replace(/\/+$/, "");
}

function safeUrl(url) {
  try {
    const u = new URL(url);
    return `${u.origin}${u.pathname}`;
  } catch {
    return String(url).split("?")[0];
  }
}

function withQuery(url, query) {
  if (!query) return url;
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === null || value === "") continue;
    params.append(key, String(value));
  }
  const qs = params.toString();
  if (!qs) return url;
  return url + (url.includes("?") ? "&" : "?") + qs;
}

function basicAuth(user, password) {
  return `Basic ${Buffer.from(`${user}:${password}`).toString("base64")}`;
}

// 제공자별 오류 본문에서 사람이 읽을 메시지 추출
function extractError(data, text) {
  if (data) {
    if (data.error) {
      if (typeof data.error === "string") return data.error_description ? `${data.error}: ${data.error_description}` : data.error;
      if (data.error.message) return data.error.detail ? `${data.error.message} (${data.error.detail})` : data.error.message;
    }
    if (Array.isArray(data.errorMessages) && data.errorMessages.length) return data.errorMessages.join("; ");
    if (data.errors && typeof data.errors === "object") {
      const values = Object.entries(data.errors).map(([k, v]) => `${k}: ${v}`);
      if (values.length) return values.join("; ");
    }
    if (data.message) return data.message;
  }
  return String(text || "").replace(/\s+/g, " ").slice(0, 300);
}

function hintFor(status) {
  if (status === 401) return " — check the credentials";
  if (status === 403) return " — the account is missing a permission or role";
  if (status === 404) return " — not found (check the URL or ID)";
  if (status === 429) return " — rate limit reached, try again shortly";
  return "";
}

/**
 * JSON API 호출
 * @returns {Promise<{status:number, data:any, headers:Headers}>}
 */
async function callJson(url, { method = "GET", headers = {}, query, body, form, timeoutMs, label = "The service", action = "request", okStatuses } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error("timeout")), timeoutMs || DEFAULT_TIMEOUT_MS);
  const finalUrl = withQuery(url, query);
  const finalHeaders = { Accept: "application/json", ...headers };
  let payload;
  if (form) {
    finalHeaders["Content-Type"] = "application/x-www-form-urlencoded";
    payload = new URLSearchParams(form).toString();
  } else if (body !== undefined) {
    finalHeaders["Content-Type"] = "application/json";
    payload = JSON.stringify(body);
  }

  let dispatcher;
  try {
    const ctx = outboundContext.current();
    ({ dispatcher } = await outbound.check(finalUrl, { label, tls: ctx.tls, publicOnly: ctx.publicOnly === true }));
  } catch (err) {
    clearTimeout(timer);
    throw new ConnectorError(err.message, { status: err.status || 403 });
  }

  let res;
  try {
    res = await fetch(finalUrl, { method, headers: finalHeaders, body: payload, signal: controller.signal, redirect: "manual", dispatcher });
  } catch (err) {
    const reason = controller.signal.aborted ? "timed out" : (err.cause && (err.cause.code || err.cause.message)) || err.message;
    throw new ConnectorError(`Could not reach ${label} at ${safeUrl(finalUrl)} (${reason})`, { retryable: true });
  } finally {
    clearTimeout(timer);
  }

  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }

  const ok = okStatuses ? okStatuses.includes(res.status) : res.status >= 200 && res.status < 300;
  if (!ok) {
    if (res.status >= 300 && res.status < 400) {
      throw new ConnectorError(`${label} ${action} was redirected (${res.status}) — check the URL (SSO login pages can't be used for API calls)`, {
        status: res.status,
      });
    }
    const detail = extractError(data, text) || res.statusText;
    throw new ConnectorError(`${label} ${action} failed (${res.status}): ${detail}${hintFor(res.status)}`, {
      status: res.status,
      retryable: res.status >= 500 || res.status === 429,
      detail,
    });
  }
  return { status: res.status, data: data === null ? text : data, headers: res.headers };
}

/**
 * 웹 페이지 본문 가져오기 — JSON 이 아니라 글을 받는다.
 *   같은 나가기 검사(outbound.check)를 거치고, 리다이렉트는 따라가지 않으며,
 *   받는 양에 상한을 둔다 (커다란 파일 하나로 메모리를 밀지 못하게).
 */
async function callText(url, { timeoutMs, label = "The page", maxBytes = 512 * 1024, accept = "text/html,text/plain;q=0.9,*/*;q=0.5", maxRedirects = 3 } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error("timeout")), timeoutMs || DEFAULT_TIMEOUT_MS);
  try {
    let current = url;
    for (let hop = 0; ; hop++) {
      // 리다이렉트를 그냥 따라가면 검사하지 않은 주소로 간다 — 넘어갈 때마다 새 주소를 같은 검사에 다시 넣는다
      let dispatcher;
      try {
        const ctx = outboundContext.current();
        ({ dispatcher } = await outbound.check(current, { label, tls: ctx.tls, publicOnly: ctx.publicOnly === true }));
      } catch (err) {
        throw new ConnectorError(err.message, { status: err.status || 403 });
      }

      let res;
      try {
        res = await fetch(current, { method: "GET", headers: { Accept: accept }, signal: controller.signal, redirect: "manual", dispatcher });
      } catch (err) {
        const reason = controller.signal.aborted ? "timed out" : (err.cause && (err.cause.code || err.cause.message)) || err.message;
        throw new ConnectorError(`Could not reach ${label} at ${safeUrl(current)} (${reason})`, { retryable: true });
      }

      if (res.status >= 300 && res.status < 400) {
        const location = res.headers.get("location");
        let next = null;
        try {
          next = location ? new URL(location, current).toString() : null;
        } catch {
          next = null;
        }
        if (res.body) await res.body.cancel().catch(() => {});
        // https 로 시작한 읽기가 http 로 내려가지 않게 한다
        if (!next || hop >= maxRedirects || (/^https:/i.test(url) && !/^https:/i.test(next))) {
          throw new ConnectorError(`${label} redirected (${res.status}) and could not be followed.`, { status: res.status });
        }
        current = next;
        continue;
      }
      if (res.status < 200 || res.status >= 300) {
        throw new ConnectorError(`${label} could not be read (${res.status}).`, { status: res.status, retryable: res.status >= 500 });
      }
      const type = String(res.headers.get("content-type") || "");
      if (!/text\/|json|xml/i.test(type)) {
        throw new ConnectorError(`${label} is not a readable page (${type.split(";")[0] || "unknown type"}).`);
      }
      const buffer = await res.arrayBuffer();
      const bytes = Buffer.from(buffer);
      return { status: res.status, contentType: type, truncated: bytes.length > maxBytes, text: bytes.subarray(0, maxBytes).toString("utf8"), finalUrl: current };
    }
  } finally {
    clearTimeout(timer);
  }
}

// HTML → 읽을 수 있는 텍스트 (지식 문서 / Confluence 본문)
function htmlToText(html, max = 4000) {
  const text = String(html || "")
    .replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/gi, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|h[1-6]|tr)>/gi, "\n")
    .replace(/<li[^>]*>/gi, "- ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n\s*\n+/g, "\n")
    .trim();
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

function escapeHtml(value) {
  return String(value || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

// 사용자 입력을 도구 결과 문장에 쓰기 위한 정리
function clip(value, max) {
  const s = String(value === undefined || value === null ? "" : value);
  return s.length > max ? `${s.slice(0, max)}…` : s;
}

module.exports = { ConnectorError, callJson,
  callText, trimBase, safeUrl, withQuery, basicAuth, htmlToText, escapeHtml, clip, DEFAULT_TIMEOUT_MS };
