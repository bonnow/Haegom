// ==========================================
// 이 컴퓨터의 AI 엔진(Ollama)을 켜 달라고 런처에게 부탁한다
//   앱 서버는 권한을 거의 갖지 않으므로 프로그램을 받거나 켜지 않는다. 그 일은 런처(desktop/engine.js)가 한다.
//   앱 서버 → 런처:  요청 파일을 만든다 (HAEGOM_ENGINE_REQUEST_FILE)
//   런처 → 앱 서버:  상태 파일에 진행 상황을 적는다 (HAEGOM_ENGINE_STATUS_FILE)
//   런처 없이 띄운 서버(직접 설치한 서버)에서는 managed=false — 관리자가 Ollama 를 직접 관리한다.
// ==========================================
const fs = require("fs");

const STALE_MS = 15000;

function files(env = process.env) {
  return { status: env.HAEGOM_ENGINE_STATUS_FILE || "", request: env.HAEGOM_ENGINE_REQUEST_FILE || "" };
}

function managed(env = process.env) {
  const f = files(env);
  return Boolean(f.status && f.request);
}

/** 런처가 적어 둔 상태. state: unknown | missing | downloading | extracting | starting | ready | error */
function readStatus(env = process.env) {
  if (!managed(env)) return { managed: false, state: "unmanaged", installed: null, received: 0, total: 0, error: null };
  try {
    const s = JSON.parse(fs.readFileSync(files(env).status, "utf8"));
    return { managed: true, state: String(s.state || "unknown"), installed: Boolean(s.installed), received: Number(s.received) || 0, total: Number(s.total) || 0, error: s.error || null, updatedAt: s.updatedAt || null };
  } catch {
    return { managed: true, state: "unknown", installed: false, received: 0, total: 0, error: null, updatedAt: null };
  }
}

function request(env = process.env) {
  if (!managed(env)) return false;
  fs.writeFileSync(files(env).request, String(Date.now()));
  return true;
}

/**
 * 엔진이 켜질 때까지 기다린다 (없으면 런처가 받아서 켠다).
 *   isUp: 엔진이 답하는지 확인하는 함수.  onProgress: { phase: "engine-download" | "engine-start", received, total }
 */
async function waitUntilUp({ isUp, onProgress = () => {}, env = process.env, timeoutMs = 2 * 60 * 60 * 1000, pollMs = 1000 }) {
  if (await isUp()) return;
  if (!request(env)) throw new Error("engine_offline");
  const started = Date.now();
  let lastChange = Date.now();
  let lastSeen = "";
  while (Date.now() - started < timeoutMs) {
    await new Promise((r) => setTimeout(r, pollMs));
    if (await isUp()) return;
    const s = readStatus(env);
    const seen = `${s.state}:${s.received}:${s.updatedAt}`;
    if (seen !== lastSeen) {
      lastSeen = seen;
      lastChange = Date.now();
    }
    // 요청을 낸 뒤의 오류만 본다 (그 전의 오래된 오류는 런처가 곧 덮어쓴다)
    if (s.state === "error" && s.updatedAt && Date.parse(s.updatedAt) >= started) throw new Error(`engine_failed: ${s.error || ""}`);
    if (s.state === "downloading" || s.state === "extracting") onProgress({ phase: "engine-download", received: s.received, total: s.total });
    else onProgress({ phase: "engine-start", received: 0, total: 0 });
    // 런처가 죽었으면 상태가 멈춘다 — 받는 중이 아닌데 한참 조용하면 그만 기다린다
    if (s.state !== "downloading" && s.state !== "extracting" && Date.now() - lastChange > 90000) break;
  }
  throw new Error("engine_timeout");
}

module.exports = { managed, readStatus, request, waitUntilUp, STALE_MS };
