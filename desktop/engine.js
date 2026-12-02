// ==========================================
// AI 엔진(Ollama) — 찾기 · 받기 · 켜기 · 다시 켜기
//   사용자는 "AI 엔진" 이 무엇인지 몰라도 된다. 런처가 알아서 한다:
//     1) 이미 켜져 있으면 그대로 쓴다
//     2) 설치본에 들어 있거나, 전에 받아 둔 것이 있거나, 이 PC 에 깔려 있으면 그것을 켠다
//     3) 없으면 — 화면에서 "네, 받을게요" 를 눌렀을 때 — 받아서 풀고 켠다
//     4) 켜 둔 엔진이 죽으면 다시 켠다
//   진행 상황은 상태 파일(engine.json)에 적는다. 앱 서버가 그것을 읽어 화면에 보여 준다.
// ==========================================
const fs = require("fs");
const path = require("path");
const http = require("http");
const https = require("https");
const { spawn, spawnSync } = require("child_process");

const RELEASE_BASE = "https://github.com/ollama/ollama/releases/latest/download/";
const ENGINE_URL = "http://127.0.0.1:11434";

/** OS 별 받을 파일 (2026-12 릴리스에서 이름 확인). 지원하지 않는 OS 면 null */
function assetFor(platform = process.platform, arch = process.arch) {
  if (platform === "darwin") return "ollama-darwin.tgz";
  if (platform === "win32") return arch === "arm64" ? "ollama-windows-arm64.zip" : "ollama-windows-amd64.zip";
  if (platform === "linux") return arch === "arm64" ? "ollama-linux-arm64.tar.zst" : "ollama-linux-amd64.tar.zst";
  return null;
}

function downloadUrl(env = process.env, platform = process.platform, arch = process.arch) {
  if (env.HAEGOM_OLLAMA_URL) return env.HAEGOM_OLLAMA_URL; // 사내 미러 · 점검용
  const asset = assetFor(platform, arch);
  return asset ? RELEASE_BASE + asset : null;
}

/** 받아 둘 때 필요한 여유 공간(GB) 어림값 — 윈도우·리눅스 묶음에는 그래픽카드용 라이브러리가 들어 있어 크다 */
function installSizeGb(platform = process.platform) {
  return platform === "darwin" ? 1 : 5;
}

/** 엔진 실행 파일 찾기: 설치본에 든 것 → 받아 둔 것 → 이 PC 에 깔린 것 */
function findBinary({ bundled, engineDir, platform = process.platform, env = process.env, exists = fs.existsSync } = {}) {
  const exe = platform === "win32" ? "ollama.exe" : "ollama";
  const list = [];
  if (bundled) list.push(bundled);
  if (engineDir) list.push(path.join(engineDir, exe), path.join(engineDir, "bin", exe));
  if (platform === "darwin") list.push("/Applications/Ollama.app/Contents/Resources/ollama", "/opt/homebrew/bin/ollama", "/usr/local/bin/ollama");
  else if (platform === "win32") {
    if (env.LOCALAPPDATA) list.push(path.join(env.LOCALAPPDATA, "Programs", "Ollama", "ollama.exe"));
  } else list.push("/usr/local/bin/ollama", "/usr/bin/ollama");
  return list.find((p) => p && exists(p)) || null;
}

function get(url, timeoutMs) {
  return new Promise((resolve, reject) => {
    const req = (url.startsWith("https:") ? https : http).get(url, (res) => resolve(res));
    req.on("error", reject);
    req.setTimeout(timeoutMs, () => req.destroy(new Error("응답이 없어요")));
  });
}

/** 파일 받기 (리디렉션 따라감). 다 받은 뒤에야 제 이름이 된다 — 받다 만 파일을 쓰지 않게 */
async function download(url, dest, onProgress = () => {}) {
  let res = null;
  let current = url;
  for (let hop = 0; hop < 6; hop++) {
    res = await get(current, 60000);
    if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
      res.resume();
      current = new URL(res.headers.location, current).toString();
      continue;
    }
    break;
  }
  if (!res || res.statusCode !== 200) {
    if (res) res.resume();
    throw new Error(`받지 못했어요 (HTTP ${res ? res.statusCode : "?"})`);
  }
  const total = Number(res.headers["content-length"]) || 0;
  const part = `${dest}.part`;
  let received = 0;
  await new Promise((resolve, reject) => {
    const file = fs.createWriteStream(part);
    res.on("data", (chunk) => {
      received += chunk.length;
      onProgress({ received, total });
    });
    res.on("error", reject);
    res.on("aborted", () => reject(new Error("받는 중에 연결이 끊겼어요")));
    file.on("error", reject);
    file.on("finish", resolve);
    res.pipe(file);
  });
  if (total && received !== total) throw new Error("받는 중에 연결이 끊겼어요");
  fs.renameSync(part, dest);
  return { received, total };
}

/** 묶음 풀기 — tar 는 윈도우 10 이후 · 맥 · 리눅스에 모두 들어 있고, 윈도우의 tar 는 zip 도 푼다 */
function extract(archive, dir) {
  fs.mkdirSync(dir, { recursive: true });
  const r = spawnSync("tar", ["-xf", archive, "-C", dir], { windowsHide: true, encoding: "utf8" });
  if (r.error) throw new Error(`풀지 못했어요: ${r.error.message}`);
  if (r.status !== 0) throw new Error(`풀지 못했어요: ${String(r.stderr || "").trim().split(/\r?\n/).pop() || `tar ${r.status}`}`);
}

function createEngine({ bundled = null, dirs, log = () => {}, env = process.env, platform = process.platform, arch = process.arch }) {
  const engineDir = dirs.engine;
  let child = null;
  let busy = null;
  let stopping = false;
  let restarts = 0;
  const status = { state: "unknown", received: 0, total: 0, error: null, installed: false, managed: true, updatedAt: null };

  let lastWrite = 0;
  function set(patch, force = true) {
    Object.assign(status, patch, { updatedAt: new Date().toISOString() });
    const now = Date.now();
    if (!force && now - lastWrite < 500) return;
    lastWrite = now;
    try {
      fs.writeFileSync(`${dirs.engineStatus}.tmp`, JSON.stringify(status));
      fs.renameSync(`${dirs.engineStatus}.tmp`, dirs.engineStatus);
    } catch {
      /* 상태 파일은 안내용 — 못 써도 엔진은 켠다 */
    }
  }

  async function isUp() {
    try {
      const res = await get(`${ENGINE_URL}/api/version`, 1500);
      res.resume();
      return res.statusCode === 200;
    } catch {
      return false;
    }
  }

  function binary() {
    return findBinary({ bundled, engineDir, platform, env });
  }

  async function install() {
    const url = downloadUrl(env, platform, arch);
    if (!url) throw new Error("이 컴퓨터에서는 AI 엔진을 자동으로 받을 수 없어요.");
    fs.mkdirSync(engineDir, { recursive: true });
    const archive = path.join(engineDir, path.basename(new URL(url).pathname) || "engine.tgz");
    log("AI 엔진을 받는 중…", url);
    set({ state: "downloading", received: 0, total: 0, error: null });
    await download(url, archive, ({ received, total }) => set({ received, total }, false));
    set({ state: "extracting" });
    extract(archive, engineDir);
    fs.rmSync(archive, { force: true });
    const bin = binary();
    if (!bin) throw new Error("받은 묶음에서 AI 엔진을 찾지 못했어요.");
    if (platform !== "win32") fs.chmodSync(bin, 0o755);
    log("AI 엔진을 받았어요.");
    return bin;
  }

  function serve(bin) {
    const out = fs.openSync(path.join(dirs.logs, "ollama.log"), "a");
    const proc = spawn(bin, ["serve"], {
      stdio: ["ignore", out, out],
      windowsHide: true,
      env: { ...env, OLLAMA_HOST: "127.0.0.1:11434", OLLAMA_MODELS: path.join(dirs.root, "models") },
    });
    proc.on("error", (err) => log("AI 엔진을 켜지 못했어요:", err.message));
    proc.on("exit", (code) => {
      if (child === proc) child = null;
      if (stopping) return;
      // 켜 둔 엔진이 죽으면 다시 켠다 (계속 죽으면 그만둔다 — 로그를 봐야 하는 문제다)
      restarts += 1;
      if (restarts > 5) {
        log(`AI 엔진이 계속 꺼져요 (코드 ${code}) — 로그: logs/ollama.log`);
        set({ state: "error", error: "AI 엔진이 계속 꺼져요." });
        return;
      }
      log(`AI 엔진이 꺼져서 다시 켜요 (${restarts}/5)`);
      setTimeout(() => ensure({ install: false }).catch(() => {}), 2000);
    });
    return proc;
  }

  async function run({ install: mayInstall }) {
    if (await isUp()) {
      set({ state: "ready", error: null, installed: true });
      return true;
    }
    let bin = binary();
    if (!bin) {
      if (!mayInstall) {
        set({ state: "missing", installed: false, error: null });
        return false;
      }
      bin = await install();
    }
    set({ state: "starting", installed: true, error: null });
    child = serve(bin);
    for (let i = 0; i < 60; i++) {
      await new Promise((r) => setTimeout(r, 500));
      if (await isUp()) {
        log("AI 엔진 켜짐");
        set({ state: "ready" });
        setTimeout(() => (restarts = 0), 60000).unref();
        return true;
      }
      if (!child) break; // 켜자마자 죽었다
    }
    throw new Error("AI 엔진이 응답하지 않아요.");
  }

  /** 켜기. install:true 면 없을 때 받아서 켠다. 이미 하는 중이면 그 일을 기다린다 */
  function ensure({ install: mayInstall = false } = {}) {
    if (busy) return busy;
    busy = run({ install: mayInstall })
      .catch((err) => {
        log("AI 엔진:", err.message);
        set({ state: "error", error: err.message });
        return false;
      })
      .finally(() => {
        busy = null;
      });
    return busy;
  }

  function stop() {
    stopping = true;
    if (child && child.exitCode === null) child.kill();
  }

  return { ensure, stop, status, isUp };
}

module.exports = { assetFor, downloadUrl, installSizeGb, findBinary, download, extract, createEngine, ENGINE_URL };
