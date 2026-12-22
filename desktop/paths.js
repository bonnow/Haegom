// ==========================================
// 설치된 해곰이 쓰는 폴더와 고정값 (순수 함수 — desktop/launcherCheck.js 에서 점검)
//   프로그램(읽기 전용)과 데이터(DB · 키 · 로그)를 나눈다: 업데이트는 프로그램만 갈아 끼우고 데이터는 그대로 둔다.
// ==========================================
const os = require("os");
const path = require("path");

const DEFAULT_APP_PORT = 4747;
const DEFAULT_DB_PORT = 54747;

/** 데이터 폴더: HAEGOM_HOME > OS 관례 */
function dataHome(env = process.env, platform = process.platform, home = os.homedir()) {
  if (env.HAEGOM_HOME) return path.resolve(env.HAEGOM_HOME);
  if (platform === "win32") return path.join(env.LOCALAPPDATA || path.join(home, "AppData", "Local"), "Haegom");
  if (platform === "darwin") return path.join(home, "Library", "Application Support", "Haegom");
  return path.join(env.XDG_DATA_HOME || path.join(home, ".local", "share"), "haegom");
}

function layout(root) {
  return {
    root,
    db: path.join(root, "db"),
    secrets: path.join(root, "secrets"),
    logs: path.join(root, "logs"),
    config: path.join(root, "config.json"),
    dbPassword: path.join(root, "secrets", "db_password"),
    kek: path.join(root, "secrets", "kek.key"),
    // 끄기 요청: 이 파일이 생기면 런처가 앱 서버 → DB 순서로 끈다 (윈도우에는 부드러운 종료 신호가 없어서 파일로 한다)
    stop: path.join(root, "stop.request"),
    // AI 엔진: 받아 두는 곳, 상태(런처가 쓴다), 켜 달라는 요청(앱 서버가 쓴다)
    engine: path.join(root, "engine"),
    engineStatus: path.join(root, "engine.json"),
    engineRequest: path.join(root, "engine.request"),
  };
}

/**
 * 프로그램 폴더 구조 (설치본과 개발 저장소 둘 다 같은 모양으로 본다)
 *   설치본:  <app>/desktop/launcher.js, <app>/backend, <app>/web, <app>/runtime/node(.exe), <app>/ollama/…
 *   저장소:  <repo>/desktop/launcher.js, <repo>/backend, <repo>/frontend/dist
 */
function appLayout(desktopDir, platform = process.platform, exists = require("fs").existsSync) {
  const app = path.resolve(desktopDir, "..");
  const web = exists(path.join(app, "web", "index.html")) ? path.join(app, "web") : path.join(app, "frontend", "dist");
  const exe = platform === "win32" ? ".exe" : "";
  const bundledNode = path.join(app, "runtime", `node${exe}`);
  const bundledOllama = path.join(app, "ollama", platform === "win32" ? "ollama.exe" : "ollama");
  return {
    app,
    backend: path.join(app, "backend"),
    web,
    node: exists(bundledNode) ? bundledNode : process.execPath,
    ollama: exists(bundledOllama) ? bundledOllama : null,
  };
}

/** 앱 서버에 넘길 환경 변수 */
function serverEnv({ dirs, app, config, setupToken, gpuVramGb, base = process.env }) {
  const env = { ...base };
  // 개발용 .env 가 섞여 들지 않게 연결 관련 값은 여기서 정한 것만 쓴다
  for (const key of ["DATABASE_HOSTS", "DATABASE_SSL", "DATABASE_SSL_CA_FILE", "DATABASE_SSL_CERT_FILE", "DATABASE_SSL_KEY_FILE", "HAEGOM_KEK_COMMAND", "TLS_CERT_FILE", "TLS_KEY_FILE", "NODE_ENV"]) delete env[key];
  Object.assign(env, {
    DATABASE_URL: `postgresql://haegom@127.0.0.1:${config.dbPort}/haegom`,
    DATABASE_PASSWORD_FILE: dirs.dbPassword,
    // DB 는 이 PC 안(127.0.0.1)에서만 듣는다 — 같은 PC 안의 연결이라 TLS 를 쓰지 않는다
    DATABASE_SSLMODE: "disable",
    HAEGOM_KEK_FILE: dirs.kek,
    PORT: String(config.appPort),
    BIND_HOST: "127.0.0.1",
    PUBLIC_BASE_URL: `http://localhost:${config.appPort}`,
    HAEGOM_WEB_ROOT: app.web,
    HAEGOM_DESKTOP: "1",
    HAEGOM_ENGINE_STATUS_FILE: dirs.engineStatus,
    HAEGOM_ENGINE_REQUEST_FILE: dirs.engineRequest,
  });
  if (setupToken) env.HAEGOM_SETUP_TOKEN = setupToken;
  if (gpuVramGb) env.HAEGOM_GPU_VRAM_GB = String(gpuVramGb);
  return env;
}

/** nvidia-smi 출력 → 가장 큰 그래픽카드의 메모리(GB). 없으면 0 */
function parseNvidiaSmi(text) {
  const mib = String(text || "")
    .split(/\r?\n/)
    .map((line) => Number(line.trim().replace(/\s*MiB$/i, "")))
    .filter((n) => Number.isFinite(n) && n > 0);
  return mib.length ? Math.round((Math.max(...mib) / 1024) * 10) / 10 : 0;
}

/** 처음 열 주소: 계정이 아직 없으면 설정 코드를 실어서 바로 "처음 시작하기" 로 */
function firstUrl(appPort, setupRequired, setupToken) {
  const base = `http://localhost:${appPort}`;
  return setupRequired && setupToken ? `${base}/setup?code=${encodeURIComponent(setupToken)}` : `${base}/`;
}

// ------------------------------------------
// 절전 막기 — 해곰이 켜져 있는 동안 이 PC 가 잠들지 않게 한다 (잠들면 다른 사람이 못 들어온다)
//   화면은 막지 않는다 — 화면은 평소대로 꺼져도 해곰은 계속 돈다.
//   런처(pid)가 꺼지면 같이 풀리게 건다. 노트북 덮개를 닫는 것은 막지 못한다.
//   HAEGOM_KEEP_AWAKE=0 이면 하지 않는다.
// ------------------------------------------
function keepAwakeCommand(pid, platform = process.platform, env = process.env) {
  if (env.HAEGOM_KEEP_AWAKE === "0") return null;
  // -i 가만히 있어도 잠들지 않게, -s 전원에 꽂혀 있는 동안 잠들지 않게. -d(화면)는 일부러 뺐다
  if (platform === "darwin") return ["/usr/bin/caffeinate", ["-i", "-s", "-w", String(pid)]];
  if (platform === "win32") {
    // ES_CONTINUOUS | ES_SYSTEM_REQUIRED (0x80000001) — 화면(ES_DISPLAY_REQUIRED)은 요구하지 않는다
    const script = [
      "$t = Add-Type -PassThru -Name Awake -Namespace Haegom -MemberDefinition '[DllImport(\"kernel32.dll\")] public static extern uint SetThreadExecutionState(uint f);'",
      "[void]$t::SetThreadExecutionState([uint32]2147483649)",
      `try { Wait-Process -Id ${Number(pid)} } catch {}`,
    ].join("; ");
    return ["powershell.exe", ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", script]];
  }
  if (platform === "linux") return ["systemd-inhibit", ["--what=idle:sleep", "--who=Haegom", "--why=Haegom is running", "tail", "--pid", String(pid), "-f", "/dev/null"]];
  return null;
}

module.exports = { DEFAULT_APP_PORT, DEFAULT_DB_PORT, dataHome, layout, appLayout, serverEnv, parseNvidiaSmi, firstUrl, keepAwakeCommand };
