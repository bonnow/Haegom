// ==========================================
// 제공자 어댑터 공통 HTTP 도우미 (Node 내장 fetch)
// ==========================================

const outbound = require("../../security/outbound");

const DEFAULT_TIMEOUT_MS = 120 * 1000;

class ProviderError extends Error {
  constructor(message, { status, retryable = false, cause, detail } = {}) {
    super(message);
    this.status = status;
    this.retryable = retryable;
    this.detail = detail || "";
    if (cause) this.cause = cause;
  }
}

function trimBase(url) {
  return String(url || "").replace(/\/+$/, "");
}

// URL 에 들어갈 수 있는 비밀값(예: ?key=) 이 로그/메시지에 남지 않게
function safeUrl(url) {
  try {
    const u = new URL(url);
    return `${u.origin}${u.pathname}`;
  } catch {
    return String(url).split("?")[0];
  }
}

async function request(url, { method = "GET", headers = {}, body, timeoutMs, signal, label = "the provider", tls } = {}) {
  // 전송 암호화(https) · 접속 대상 정책 · 연결별 사내 CA/mTLS
  let dispatcher;
  try {
    ({ dispatcher } = await outbound.check(url, { label, tls }));
  } catch (err) {
    throw new ProviderError(err.message, { status: err.status || 403, retryable: false });
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error("timeout")), timeoutMs || DEFAULT_TIMEOUT_MS);
  if (signal) signal.addEventListener("abort", () => controller.abort(signal.reason), { once: true });
  // 사람이 "멈추기" 를 눌렀으면 이 호출도 바로 끊는다 (lib/stop.js)
  const stopSignal = require("../../lib/stop").current();
  if (stopSignal) {
    if (stopSignal.aborted) controller.abort(new Error("stopped"));
    else stopSignal.addEventListener("abort", () => controller.abort(new Error("stopped")), { once: true });
  }

  const finalHeaders = { Accept: "application/json", ...headers };
  if (body !== undefined) finalHeaders["Content-Type"] = "application/json";

  try {
    return await fetch(url, {
      method,
      headers: finalHeaders,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: controller.signal,
      // 리다이렉트로 http:// 나 차단된 주소로 빠지지 않게
      redirect: "manual",
      dispatcher,
    });
  } catch (err) {
    const reason = controller.signal.aborted
      ? "timed out"
      : (err.cause && (err.cause.code || err.cause.message)) || err.message;
    throw new ProviderError(`${label} (${safeUrl(url)}) 에 연결하지 못했어요 (${reason})`, { retryable: true, cause: err });
  } finally {
    clearTimeout(timer);
  }
}

// 제공자별 오류 형식: {error:{message}} (OpenAI/Azure/Anthropic/Gemini), {error:"..."} (Ollama), 기타 텍스트
function extractErrorMessage(data, text) {
  if (data && data.error) {
    if (typeof data.error === "string") return data.error;
    if (data.error.message) return data.error.message;
  }
  if (data && data.message) return data.message;
  return (text || "").slice(0, 300);
}

async function readJson(res, action, label) {
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  if (!res.ok) {
    const detail = extractErrorMessage(data, text) || res.statusText;
    let hint = "";
    if (res.status === 401 || res.status === 403) hint = " — check the API key";
    if (res.status === 429) hint = " — rate limit or quota reached";
    throw new ProviderError(`${label} ${action} 실패 (${res.status}): ${detail}${hint}`, {
      status: res.status,
      retryable: res.status >= 500 || res.status === 429,
      detail,
    });
  }
  return data || {};
}

module.exports = { ProviderError, request, readJson, trimBase, safeUrl, DEFAULT_TIMEOUT_MS };
