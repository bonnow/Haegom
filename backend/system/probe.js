// ==========================================
// 도달 확인 — "그 서비스가 지금 듣고 있는가" 만 본다
//   인증 없이 TCP 연결만 열어 본다. 깊은 점검(모델 호출·API 호출)은 AI Models / Integrations 의
//   Test 버튼이 이미 한다. System 페이지는 "켜져 있나 꺼져 있나" 를 빠르게 보여 주는 것이 일이다.
//   주소는 관리자가 저장한 연결 설정에서만 오고, 나가기 전에 네트워크 정책(outbound)을 거친다.
// ==========================================
const net = require("net");
const outbound = require("../security/outbound");

const DEFAULT_TIMEOUT = 1500;

function friendly(err) {
  switch (err && err.code) {
    case "ECONNREFUSED":
      return "Nothing is listening on that port.";
    case "ENOTFOUND":
    case "EAI_AGAIN":
      return "That host name does not resolve.";
    case "EHOSTUNREACH":
    case "ENETUNREACH":
      return "No route to that host.";
    case "ECONNRESET":
      return "The connection was reset.";
    default:
      return (err && err.message) || "Could not connect.";
  }
}

/** @returns {Promise<{ ok: boolean, reason?: string, blocked?: boolean, latencyMs: number, target: string }>} */
async function reachable(rawUrl, { timeoutMs = DEFAULT_TIMEOUT, label = "The service" } = {}) {
  let url;
  try {
    url = new URL(String(rawUrl));
  } catch {
    return { ok: false, reason: "The saved address is not a valid URL.", latencyMs: 0, target: "" };
  }
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const port = Number(url.port) || (url.protocol === "https:" ? 443 : 80);
  const target = `${host}:${port}`;

  // 이름이 비어 있으면 (data:·file: 등) net.connect 가 localhost 로 붙어 버린다 — 정책을 거치지도 않는다
  if (!host) return { ok: false, reason: "That address has no host to connect to.", latencyMs: 0, target };

  // 네트워크 정책에서 막은 주소는 두드려 보지도 않는다
  let checked;
  try {
    checked = await outbound.check(url.toString(), { label });
  } catch (err) {
    return { ok: false, reason: err.message, blocked: true, latencyMs: 0, target };
  }
  // 정책이 확인한 바로 그 주소로 붙는다 (이름을 다시 조회하면 그 사이에 답이 바뀔 수 있다)
  const connectHost = (checked && checked.ips && checked.ips[0]) || host;

  const started = Date.now();
  return new Promise((resolve) => {
    let settled = false;
    const socket = net.connect({ host: connectHost, port });
    const done = (result) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve({ ...result, latencyMs: Date.now() - started, target });
    };
    socket.setTimeout(timeoutMs);
    socket.once("connect", () => done({ ok: true }));
    socket.once("timeout", () => done({ ok: false, reason: `No answer within ${timeoutMs} ms.` }));
    socket.once("error", (err) => done({ ok: false, reason: friendly(err) }));
  });
}

module.exports = { reachable, DEFAULT_TIMEOUT };
