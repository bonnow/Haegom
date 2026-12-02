// ==========================================
// 감독자(supervisor) — OS 수준의 시작·중지·재시작을 대신 해 주는 작은 동반 프로세스
//
//   앱 서버는 일부러 권한이 거의 없다 (deploy/systemd/haegom.service 의 샌드박스 참고).
//   그래서 PostgreSQL·모델 서버·프록시를 직접 껐다 켤 수 없다 — 그래도 되어서도 안 된다.
//   대신 haegom-supervisor 라는 작은 데몬이 유닉스 소켓 하나를 열어 두고,
//   설정 파일에 적힌 목록 안에서만 systemctl 또는 docker 명령을 실행한다.
//   앱 서버는 그 소켓에 "restart database" 같은 요청만 보낸다.
//
//   감독자가 없으면(개발 중·직접 실행) 이 모듈은 조용히 "없음" 상태가 되고,
//   화면에는 버튼 대신 "이 설치에서는 할 수 없다" 는 설명이 뜬다.
// ==========================================
const fs = require("fs");
const net = require("net");

const SOCKET = process.env.HAEGOM_SUPERVISOR_SOCKET || "/run/haegom/supervisor.sock";
const TOKEN_FILE = process.env.HAEGOM_SUPERVISOR_TOKEN_FILE || "";
const TIMEOUT = 20000;
const OPS = ["status", "start", "stop", "restart"];

let cachedToken = null;

function token() {
  if (cachedToken !== null) return cachedToken;
  if (process.env.HAEGOM_SUPERVISOR_TOKEN) cachedToken = process.env.HAEGOM_SUPERVISOR_TOKEN.trim();
  else if (TOKEN_FILE) {
    try {
      cachedToken = fs.readFileSync(TOKEN_FILE, "utf8").trim();
    } catch {
      cachedToken = "";
    }
  } else cachedToken = "";
  return cachedToken;
}

function socketPresent() {
  try {
    return fs.statSync(SOCKET).isSocket();
  } catch {
    return false;
  }
}

/** 한 줄 JSON 을 보내고 한 줄 JSON 을 받는다 */
function send(request) {
  return new Promise((resolve, reject) => {
    if (!socketPresent()) return reject(new Error("The supervisor is not running on this server."));
    let buffer = "";
    let settled = false;
    const socket = net.connect(SOCKET);
    const finish = (err, value) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      err ? reject(err) : resolve(value);
    };
    socket.setTimeout(TIMEOUT);
    socket.once("connect", () => socket.write(JSON.stringify({ ...request, token: token() }) + "\n"));
    socket.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      const line = buffer.indexOf("\n");
      if (line === -1) return;
      try {
        finish(null, JSON.parse(buffer.slice(0, line)));
      } catch {
        finish(new Error("The supervisor sent something this server could not read."));
      }
    });
    socket.once("timeout", () => finish(new Error("The supervisor did not answer in time.")));
    socket.once("error", (err) => finish(new Error(`Could not reach the supervisor: ${err.message}`)));
    socket.once("close", () => finish(new Error("The supervisor closed the connection without answering.")));
  });
}

/**
 * 감독자와 그 아래 유닛들의 상태
 * @returns {Promise<{ connected: boolean, mode: string|null, socket: string, units: Array, error: string|null }>}
 */
async function describe() {
  if (!socketPresent()) {
    return { connected: false, mode: null, console: null, socket: SOCKET, units: [], error: null };
  }
  try {
    const reply = await send({ op: "status" });
    if (!reply.ok) throw new Error(reply.error || "The supervisor refused the request.");
    return { connected: true, mode: reply.mode || null, console: reply.console || null, socket: SOCKET, units: reply.units || [], error: null };
  } catch (err) {
    return { connected: false, mode: null, console: null, socket: SOCKET, units: [], error: err.message };
  }
}

/** 유닛 하나를 시작·중지·재시작한다. actor 는 감독자 로그에 남는다 */
async function act(op, unit, actor) {
  if (!OPS.includes(op) || op === "status") throw new Error(`"${op}" is not something the supervisor does.`);
  const reply = await send({ op, unit, actor: String(actor || "unknown").slice(0, 64) });
  if (!reply.ok) throw new Error(reply.error || "The supervisor refused the request.");
  return reply;
}

// ------------------------------------------
// 이 앱 서버 자신의 재시작
//   스스로를 되살릴 수는 없다 — 종료하면 systemd 나 docker 의 재시작 정책이 다시 띄운다.
//   그 정책이 없으면 그냥 멈춰 버리므로, 관리자가 있을 때만 버튼을 연다.
// ------------------------------------------
function managed() {
  if (process.env.HAEGOM_SELF_RESTART === "1") return "forced";
  if (process.env.HAEGOM_SELF_RESTART === "0") return null;
  if (process.env.INVOCATION_ID) return "systemd"; // systemd 가 띄운 프로세스에만 들어 있다
  try {
    if (fs.existsSync("/.dockerenv")) return "container";
  } catch {
    /* 무시 */
  }
  return null;
}

/** 응답을 먼저 보낸 뒤 종료하도록, 실제 종료는 조금 미룬다 */
function restartSelf(delayMs = 400) {
  const timer = setTimeout(() => process.kill(process.pid, "SIGTERM"), delayMs);
  timer.unref();
}

module.exports = { describe, act, socketPresent, managed, restartSelf, SOCKET, OPS };
