#!/usr/bin/env node
// ==========================================
// 설치 파일에 들어갈 폴더 만들기 — 빌드하는 그 OS 용으로 (윈도우에서 돌리면 윈도우용, 맥에서 돌리면 맥용)
//   node desktop/build/assemble.js [--out <폴더>] [--ollama <ollama 실행 파일이 든 폴더>] [--skip-web-build]
//
//   결과 (<out>/Haegom):
//     runtime/node(.exe)   Node.js 실행 파일 (사용자 PC 에 Node 를 따로 깔지 않는다)
//     backend/             앱 서버 + 운영용 패키지만
//     web/                 빌드된 화면
//     desktop/             런처 + 같이 설치되는 PostgreSQL
//     ollama/              AI 엔진 (--ollama 를 줬을 때)
//     VERSION
//
//   넣지 않는 것: backend/.env, backend/data, backend/secrets, backend/config.json(개발용 연결 정보), 점검 스크립트
// ==========================================
const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");

const repo = path.resolve(__dirname, "..", "..");
const argv = process.argv.slice(2);
const opt = (name) => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : null;
};
const out = path.resolve(opt("--out") || path.join(repo, "desktop", "out"));
const target = path.join(out, "Haegom");
const npm = process.platform === "win32" ? "npm.cmd" : "npm";
const run = (cmd, args, cwd) => execFileSync(cmd, args, { cwd, stdio: "inherit", shell: process.platform === "win32" });

// 개발·점검용 파일과 비밀값은 설치본에 넣지 않는다
const BACKEND_SKIP = new Set(["node_modules", "mapping.json", "data", "secrets", ".env", ".scratch", "config.json", "docker-compose.db.yml", "nodemon.json", ".DS_Store"]);
function skipBackend(name) {
  return BACKEND_SKIP.has(name) || name.startsWith(".env.") || name.startsWith(".fuse_hidden") || /Check\.js$|check\.js$|selftest\.js$|FlowTest\.js$|^\.case-test\.js$/.test(name);
}

function copyTree(from, to, skip) {
  fs.mkdirSync(to, { recursive: true });
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    if (skip && skip(entry.name)) continue;
    const a = path.join(from, entry.name);
    const b = path.join(to, entry.name);
    if (entry.isDirectory()) copyTree(a, b, skip);
    else if (entry.isFile()) fs.copyFileSync(a, b);
  }
}

console.log(`▶ ${process.platform}-${process.arch} 용으로 ${target} 에 모으는 중`);
fs.rmSync(target, { recursive: true, force: true });
fs.mkdirSync(target, { recursive: true });

console.log("1/5 화면 빌드");
if (!argv.includes("--skip-web-build")) {
  run(npm, ["ci", "--no-audit", "--no-fund"], path.join(repo, "frontend"));
  run(npm, ["run", "build"], path.join(repo, "frontend"));
}
copyTree(path.join(repo, "frontend", "dist"), path.join(target, "web"));

console.log("2/5 앱 서버");
copyTree(path.join(repo, "backend"), path.join(target, "backend"), skipBackend);
run(npm, ["ci", "--omit=dev", "--no-audit", "--no-fund"], path.join(target, "backend"));

console.log("3/5 런처 + PostgreSQL");
fs.mkdirSync(path.join(target, "desktop"), { recursive: true });
// engine.js 가 빠져 있었다 — 런처가 첫 줄에서 부르는 파일이라, 없으면 설치본이 켜지지 않는다 (2026-12-22)
for (const f of ["launcher.js", "paths.js", "engine.js", "package.json", "package-lock.json"]) {
  const src = path.join(repo, "desktop", f);
  if (fs.existsSync(src)) fs.copyFileSync(src, path.join(target, "desktop", f));
}
run(npm, [fs.existsSync(path.join(target, "desktop", "package-lock.json")) ? "ci" : "install", "--omit=dev", "--no-audit", "--no-fund"], path.join(target, "desktop"));

console.log("4/5 Node.js 실행 파일");
fs.mkdirSync(path.join(target, "runtime"), { recursive: true });
const nodeName = process.platform === "win32" ? "node.exe" : "node";
fs.copyFileSync(process.execPath, path.join(target, "runtime", nodeName));
if (process.platform !== "win32") fs.chmodSync(path.join(target, "runtime", nodeName), 0o755);
// Homebrew 의 Node 는 옆의 라이브러리(libnode)가 있어야 돌아서, 한 파일만 옮기면 켜지지 않는다 (2026-12-24)
try {
  execFileSync(path.join(target, "runtime", nodeName), ["--version"], { stdio: "pipe" });
} catch {
  console.error(`✗ 이 Node(${process.execPath})는 설치본에 넣을 수 없어요 — nodejs.org 에서 받은 Node 로 다시 실행하세요`);
  process.exit(1);
}

console.log("5/5 AI 엔진 (Ollama)");
const ollamaDir = opt("--ollama");
if (ollamaDir) copyTree(path.resolve(ollamaDir), path.join(target, "ollama"));
else console.log("   --ollama 가 없어서 넣지 않았어요 (설치본은 AI 엔진 없이 뜨고, 구독 AI 연결로 쓸 수 있어요)");

// 버전은 한 곳에서만 정한다 — backend/version.json (설정 › 이 PC › 버전 · 업데이트 가 읽는 그 숫자)
const version = JSON.parse(fs.readFileSync(path.join(repo, "backend", "version.json"), "utf8")).version;
// 런처가 꼭 필요로 하는 파일이 다 들어갔는지 — 빠지면 설치한 PC 에서야 알게 된다
for (const f of ["desktop/launcher.js", "desktop/paths.js", "desktop/engine.js", "backend/server.js", "backend/version.json", "web/index.html"]) {
  if (!fs.existsSync(path.join(target, f))) {
    console.error(`✗ 설치본에 ${f} 가 없어요`);
    process.exit(1);
  }
}
// Google 로 로그인 — 앱 정보(backend/oauth.local.json)가 있으면 같이 들어간다. 없으면 설치본에서 Google 단추가 보이지 않는다
console.log(fs.existsSync(path.join(target, "backend", "oauth.local.json")) ? "   Google 로그인 정보가 들어갔어요" : "   Google 로그인 정보(backend/oauth.local.json)가 없어요 — 설치본에서는 Google 연결 단추가 보이지 않아요");
fs.writeFileSync(path.join(target, "VERSION"), `${version}\n${process.platform}-${process.arch}\nnode ${process.version}\n`);

// 들어가면 안 되는 것이 섞였는지 마지막으로 확인
const leaked = [".env", "config.json", "data", "secrets"].filter((n) => fs.existsSync(path.join(target, "backend", n)));
if (leaked.length) {
  console.error(`✗ 설치본에 들어가면 안 되는 것이 있어요: backend/${leaked.join(", backend/")}`);
  process.exit(1);
}
console.log(`✔ 끝: ${target}`);
