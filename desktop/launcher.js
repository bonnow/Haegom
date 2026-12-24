#!/usr/bin/env node
// ==========================================
// 해곰 런처 — PC 한 대에서 "켜면 다 켜진다"
//   1) 데이터 폴더와 비밀값 준비 (처음 한 번: DB 비밀번호, 암호화 키)
//   2) PostgreSQL 켜기 (같이 설치된 것, 이 PC 안에서만 접속) — 처음이면 만들기
//   3) AI 엔진(Ollama) 켜기 — 이미 켜져 있으면 그대로, 같이 설치된 것이 있으면 그것을
//   4) 앱 서버 켜기 (화면도 앱 서버가 내보낸다) — 죽으면 다시 켠다
//   5) 브라우저 열기 — 계정이 없으면 설정 코드를 실어 "처음 시작하기" 로
//
//   사용:  node launcher.js [--no-open] [--quiet]
//          --app : 해곰 앱(창)이 켰다 — 브라우저를 열지 않고, 열 주소를 HAEGOM_READY 한 줄로 알려 준다
//   끄기:  node launcher.js --stop   (또는 Ctrl+C) → 앱 서버 → DB 순서로 끈다
//
//   큰 회사 설치(자기 PostgreSQL · 이중화 · TLS)는 이 런처를 쓰지 않는다: deploy/ 와 docs/operations.md
// ==========================================
const fs = require("fs");
const net = require("net");
const path = require("path");
const crypto = require("crypto");
const { spawn, execFile } = require("child_process");
const P = require("./paths");
const { createEngine } = require("./engine");

const args = new Set(process.argv.slice(2));
const quiet = args.has("--quiet");
const log = (...a) => {
  const line = `[해곰] ${a.join(" ")}`;
  if (!quiet) console.log(line);
  if (logStream) logStream.write(`${new Date().toISOString()} ${line}\n`);
};
let logStream = null;

// 다른 프로그램(해곰 앱 · 점검)이 읽을 수 있게 한 줄로 남긴다
function announce(url, extra = {}) {
  if (!quiet || args.has("--app")) console.log(`HAEGOM_READY ${JSON.stringify({ url, ...extra })}`);
}

function writeSecret(file, value) {
  fs.writeFileSync(file, value, { mode: 0o600, flag: "wx" });
}

function portFree(port) {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.once("error", () => resolve(false));
    srv.once("listening", () => srv.close(() => resolve(true)));
    srv.listen(port, "127.0.0.1");
  });
}

async function pickPort(preferred) {
  for (let p = preferred; p < preferred + 50; p++) if (await portFree(p)) return p;
  throw new Error(`${preferred} 근처에 빈 포트가 없어요.`);
}

function readConfig(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return {};
  }
}

async function httpJson(url, timeoutMs = 2000) {
  const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

function detectGpu() {
  return new Promise((resolve) => {
    execFile("nvidia-smi", ["--query-gpu=memory.total", "--format=csv,noheader,nounits"], { timeout: 4000, windowsHide: true }, (err, stdout) => {
      resolve(err ? 0 : P.parseNvidiaSmi(stdout));
    });
  });
}

function openBrowser(url) {
  const [cmd, cmdArgs] = process.platform === "win32" ? ["cmd", ["/c", "start", "", url]] : process.platform === "darwin" ? ["open", [url]] : ["xdg-open", [url]];
  try {
    spawn(cmd, cmdArgs, { stdio: "ignore", detached: true, windowsHide: true }).on("error", () => {}).unref();
  } catch {
    /* 브라우저를 못 열어도 서버는 켜져 있다 — 주소는 로그에 남는다 */
  }
}

// ------------------------------------------
// PostgreSQL
// ------------------------------------------
// 해곰이 켜져 있는 동안 이 PC 가 잠들지 않게 한다 (화면은 꺼져도 된다). 못 걸어도 해곰은 그대로 켠다
function keepAwake() {
  const command = P.keepAwakeCommand(process.pid);
  if (!command) return null;
  try {
    const child = spawn(command[0], command[1], { stdio: "ignore", windowsHide: true });
    child.on("error", (err) => log("절전을 막지 못했어요 — 이 PC 가 잠들면 다른 사람이 못 들어와요:", err.message));
    child.unref();
    log("켜져 있는 동안 이 PC 가 잠들지 않게 했어요 (화면은 꺼져도 돼요).");
    return child;
  } catch (err) {
    log("절전을 막지 못했어요:", err.message);
    return null;
  }
}

async function startDatabase(dirs, config) {
  const { default: EmbeddedPostgres } = await import("embedded-postgres");
  const first = !fs.existsSync(path.join(dirs.db, "PG_VERSION"));
  let why = "";
  const pg = new EmbeddedPostgres({
    databaseDir: dirs.db,
    user: "haegom",
    password: fs.readFileSync(dirs.dbPassword, "utf8"),
    port: config.dbPort,
    persistent: true,
    authMethod: "scram-sha-256",
    // 남는 PC 에서 AI 모델과 같이 돈다 — 메모리를 작게 쓰고, 이 PC 밖에서는 접속하지 못하게
    // 유닉스 소켓은 만들지 않는다 — /tmp 를 같이 써서, 비정상으로 꺼진 다른 해곰의 흔적에 막힌다 (2026-12-24)
    postgresFlags: ["-c", "listen_addresses=127.0.0.1", "-c", "unix_socket_directories=", "-c", "shared_buffers=64MB", "-c", "max_connections=40"],
    onLog: (msg) => {
      const fatal = String(msg).match(/(?:FATAL|PANIC):\s*(.+)/);
      if (!fatal) return;
      why = fatal[1].trim();
      if (logStream) logStream.write(`${new Date().toISOString()} [postgres] ${String(msg).trim()}\n`);
    },
    onError: (msg) => logStream && logStream.write(`${new Date().toISOString()} [postgres] ${String(msg).trim()}\n`),
  });
  if (first) {
    log("데이터베이스를 처음 만드는 중…");
    await pg.initialise();
  }
  try {
    await pg.start();
  } catch (err) {
    // 패키지는 까닭 없이(undefined) 실패한다 — PostgreSQL 이 한 말을 붙인다
    if (/postmaster\.pid|already (exists|in use)/.test(why)) throw new Error("앞서 켠 해곰이 제대로 꺼지지 않고 남아 있어요. 컴퓨터를 다시 시작한 뒤 열어 주세요.");
    throw new Error(`데이터베이스를 켜지 못했어요. ${why || (err && err.message) || ""}`.trim());
  }
  if (first) await pg.createDatabase("haegom");
  log(`데이터베이스 켜짐 (이 PC 안에서만, 포트 ${config.dbPort})`);
  return pg;
}

// ------------------------------------------
// 앱 서버
// ------------------------------------------
function startServer(app, env, dirs, onExit) {
  const out = fs.openSync(path.join(dirs.logs, "server.log"), "a");
  const child = spawn(app.node, ["server.js"], { cwd: app.backend, env, stdio: ["ignore", out, out], windowsHide: true });
  child.on("exit", (code, signal) => onExit(code, signal));
  child.on("error", (err) => log("앱 서버를 켜지 못했어요:", err.message));
  return child;
}

async function waitHealthy(port, seconds = 90) {
  for (let i = 0; i < seconds * 2; i++) {
    try {
      await httpJson(`http://127.0.0.1:${port}/healthz`, 1000);
      return true;
    } catch {
      await new Promise((r) => setTimeout(r, 500));
    }
  }
  return false;
}

// ------------------------------------------
// 켜져 있는 런처에게 꺼 달라고 부탁하고, 꺼질 때까지 기다린다 (설치 제거·업데이트 전에 쓴다)
async function requestStop(dirs) {
  const saved = readConfig(dirs.config);
  const up = async () => {
    try {
      await httpJson(`http://127.0.0.1:${saved.appPort}/healthz`, 800);
      return true;
    } catch {
      return false;
    }
  };
  if (!saved.appPort || !(await up())) {
    console.log("[해곰] 켜져 있지 않아요.");
    return;
  }
  fs.writeFileSync(dirs.stop, String(Date.now()));
  for (let i = 0; i < 60; i++) {
    await new Promise((r) => setTimeout(r, 500));
    if (!fs.existsSync(dirs.stop)) {
      console.log("[해곰] 꺼졌어요.");
      return;
    }
  }
  console.log("[해곰] 30초 안에 꺼지지 않았어요.");
  process.exitCode = 1;
}

async function main() {
  const dirs = P.layout(P.dataHome());
  const app = P.appLayout(__dirname);
  if (args.has("--stop")) return requestStop(dirs);
  for (const d of [dirs.root, dirs.secrets, dirs.logs]) fs.mkdirSync(d, { recursive: true, mode: 0o700 });
  logStream = fs.createWriteStream(path.join(dirs.logs, "launcher.log"), { flags: "a" });

  if (!fs.existsSync(path.join(app.backend, "server.js"))) throw new Error(`앱 서버를 찾지 못했어요: ${app.backend}`);
  if (!fs.existsSync(path.join(app.web, "index.html"))) throw new Error(`화면 파일을 찾지 못했어요: ${app.web} (frontend 에서 npm run build)`);

  // 이미 켜져 있으면 브라우저만 연다 (바로가기를 두 번 눌렀을 때)
  const saved = readConfig(dirs.config);
  if (saved.appPort) {
    try {
      await httpJson(`http://127.0.0.1:${saved.appPort}/healthz`, 800);
      log("이미 켜져 있어요.");
      if (args.has("--app")) announce(`http://localhost:${saved.appPort}/`);
      else if (!args.has("--no-open")) openBrowser(`http://localhost:${saved.appPort}/`);
      return;
    } catch {
      /* 꺼져 있다 — 계속 */
    }
  }

  // 지난번에 남은 끄기 요청은 여기서 지운다. 켜는 중에 온 요청은 지우지 않는다 — 다 켜지는 대로 끈다
  fs.rmSync(dirs.stop, { force: true });

  if (!fs.existsSync(dirs.dbPassword)) writeSecret(dirs.dbPassword, crypto.randomBytes(24).toString("base64url"));
  if (!fs.existsSync(dirs.kek)) writeSecret(dirs.kek, crypto.randomBytes(32).toString("base64"));

  // 포트는 한 번 정하면 계속 쓴다 (Google 로그인 등록 주소·즐겨찾기가 바뀌지 않게). 남이 쓰고 있으면 옮긴다
  const config = {
    appPort: saved.appPort && (await portFree(saved.appPort)) ? saved.appPort : await pickPort(Number(process.env.HAEGOM_PORT) || P.DEFAULT_APP_PORT),
    dbPort: saved.dbPort && (await portFree(saved.dbPort)) ? saved.dbPort : await pickPort(P.DEFAULT_DB_PORT),
  };
  fs.writeFileSync(dirs.config, JSON.stringify(config, null, 2));

  const pg = await startDatabase(dirs, config);
  // AI 엔진: 있으면 켠다. 없으면 여기서 받지 않는다 — 화면에서 "네, 받을게요" 를 눌렀을 때 받는다
  const engine = createEngine({ bundled: app.ollama, dirs, log });
  fs.rmSync(dirs.engineRequest, { force: true });
  if (!(await engine.ensure({ install: false }))) log("AI 엔진은 아직 없어요 — 화면에서 받겠다고 하면 받아서 켜요.");
  const setupToken = crypto.randomBytes(12).toString("base64url");
  const env = P.serverEnv({ dirs, app, config, setupToken, gpuVramGb: await detectGpu() });

  const awake = keepAwake();
  let stopping = false;
  let restarts = 0;
  let server = null;
  const boot = () => {
    server = startServer(app, env, dirs, (code) => {
      if (stopping) return;
      restarts += 1;
      if (restarts > 5) {
        log(`앱 서버가 계속 꺼져요 (코드 ${code}) — 로그: ${path.join(dirs.logs, "server.log")}`);
        shutdown(1);
        return;
      }
      log(`앱 서버가 꺼져서 다시 켜요 (${restarts}/5)`);
      setTimeout(boot, 1500);
    });
  };

  async function shutdown(code = 0) {
    if (stopping) return;
    stopping = true;
    log("끄는 중…");
    if (server && server.exitCode === null) {
      server.kill("SIGTERM");
      await new Promise((r) => {
        const t = setTimeout(r, 12000);
        server.once("exit", () => {
          clearTimeout(t);
          r();
        });
      });
    }
    engine.stop();
    if (awake) awake.kill();
    await pg.stop().catch((err) => log("데이터베이스를 끄는 중 오류:", err.message));
    fs.rmSync(dirs.stop, { force: true });
    log("꺼졌어요.");
    process.exit(code);
  }
  process.on("SIGINT", () => shutdown(0));
  process.on("SIGTERM", () => shutdown(0));
  process.on("SIGHUP", () => shutdown(0));

  setInterval(() => {
    if (fs.existsSync(dirs.stop)) return shutdown(0);
    // 앱 서버의 부탁: AI 엔진을 (없으면 받아서) 켜 달라
    if (fs.existsSync(dirs.engineRequest)) {
      fs.rmSync(dirs.engineRequest, { force: true });
      engine.ensure({ install: true });
    }
  }, 1000).unref();

  boot();
  if (!(await waitHealthy(config.appPort))) {
    log(`앱 서버가 켜지지 않았어요 — 로그: ${path.join(dirs.logs, "server.log")}`);
    return shutdown(1);
  }
  // 한 번 제대로 켜졌으면 재시작 횟수를 다시 센다
  setTimeout(() => (restarts = 0), 60000).unref();

  let setupRequired = false;
  try {
    setupRequired = Boolean((await httpJson(`http://127.0.0.1:${config.appPort}/api/auth/providers`)).setupRequired);
  } catch {
    /* 못 물어봤으면 그냥 첫 화면 */
  }
  const url = P.firstUrl(config.appPort, setupRequired, setupToken);
  log(`준비됐어요 → http://localhost:${config.appPort}/`);
  // 앱에게는 설정 코드가 실린 주소를 준다 (앱만 읽는 통로다). 그 밖에는 코드 없이
  announce(args.has("--app") ? url : `http://localhost:${config.appPort}/`, { setupRequired });
  if (args.has("--app")) return;
  if (!args.has("--no-open")) openBrowser(url);
  else if (setupRequired) log(`처음 설정 주소: ${url}`);
}

main().catch((cause) => {
  const err = cause || new Error("까닭을 알 수 없어요.");
  console.error(`[해곰] 켜지 못했어요: ${err.message}`);
  // 앱 창이 까닭을 보여 준다. 바로 끝나므로 기다렸다 쓰지 않는다
  if (args.has("--app")) fs.writeSync(1, `HAEGOM_FAILED ${JSON.stringify({ reason: err.message })}\n`);
  try {
    fs.appendFileSync(path.join(P.layout(P.dataHome()).logs, "launcher.log"), `${new Date().toISOString()} FATAL ${err.stack || err.message}\n`);
  } catch {
    /* 기록 폴더가 아직 없다 */
  }
  process.exit(1);
});
