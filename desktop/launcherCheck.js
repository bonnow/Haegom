// 런처 판단 규칙 점검 (cd desktop && npm run check) — 아무것도 켜지 않는다
const assert = require("assert");
const path = require("path");
const P = require("./paths");

let passed = 0;
function check(name, fn) {
  fn();
  passed++;
  console.log(`  ✓ ${name}`);
}

check("데이터 폴더: OS 관례를 따르고 HAEGOM_HOME 이 이긴다", () => {
  assert.strictEqual(P.dataHome({ LOCALAPPDATA: "C:\\Users\\a\\AppData\\Local" }, "win32", "C:\\Users\\a"), path.join("C:\\Users\\a\\AppData\\Local", "Haegom"));
  assert.strictEqual(P.dataHome({}, "darwin", "/Users/a"), "/Users/a/Library/Application Support/Haegom");
  assert.strictEqual(P.dataHome({ HAEGOM_HOME: "/tmp/x" }, "darwin", "/Users/a"), path.resolve("/tmp/x"));
});
check("프로그램 폴더: 설치본(web · runtime · ollama)과 저장소(frontend/dist)를 구분한다", () => {
  const has = (set) => (p) => set.some((s) => p.endsWith(s));
  const installed = P.appLayout("/opt/Haegom/desktop", "linux", has(["web/index.html", "runtime/node", "ollama/ollama"]));
  assert.strictEqual(installed.web, "/opt/Haegom/web");
  assert.strictEqual(installed.node, "/opt/Haegom/runtime/node");
  assert.strictEqual(installed.ollama, "/opt/Haegom/ollama/ollama");
  const repo = P.appLayout("/src/haegom/desktop", "linux", () => false);
  assert.strictEqual(repo.web, "/src/haegom/frontend/dist");
  assert.strictEqual(repo.node, process.execPath);
  assert.strictEqual(repo.ollama, null);
});
check("앱 서버 환경: DB 는 이 PC 안에서만, 개발용 설정은 섞이지 않는다", () => {
  const dirs = P.layout("/home/x");
  const env = P.serverEnv({ dirs, app: { web: "/app/web" }, config: { appPort: 4747, dbPort: 54747 }, setupToken: "tok", gpuVramGb: 8, base: { NODE_ENV: "production", DATABASE_HOSTS: "db1:5432", TLS_CERT_FILE: "/x", PATH: "/bin" } });
  assert.strictEqual(env.DATABASE_URL, "postgresql://haegom@127.0.0.1:54747/haegom");
  assert.ok(!env.DATABASE_URL.includes(":haegom@") && env.DATABASE_PASSWORD_FILE.endsWith("db_password"), "비밀번호는 주소가 아니라 파일로");
  assert.strictEqual(env.BIND_HOST, "127.0.0.1");
  assert.strictEqual(env.PUBLIC_BASE_URL, "http://localhost:4747");
  assert.strictEqual(env.HAEGOM_GPU_VRAM_GB, "8");
  assert.strictEqual(env.PATH, "/bin");
  for (const k of ["NODE_ENV", "DATABASE_HOSTS", "TLS_CERT_FILE"]) assert.strictEqual(env[k], undefined, k);
});
check("절전 막기: 본체만 깨워 두고 화면은 막지 않는다", () => {
  const mac = P.keepAwakeCommand(123, "darwin", {});
  assert.deepStrictEqual(mac, ["/usr/bin/caffeinate", ["-i", "-s", "-w", "123"]]);
  assert.ok(!mac[1].includes("-d"), "화면은 꺼져도 된다");
  const win = P.keepAwakeCommand(123, "win32", {});
  assert.ok(win[1].join(" ").includes("2147483649") && win[1].join(" ").includes("Wait-Process -Id 123"));
  assert.ok(P.keepAwakeCommand(123, "linux", {})[1].includes("--what=idle:sleep"));
  assert.strictEqual(P.keepAwakeCommand(123, "darwin", { HAEGOM_KEEP_AWAKE: "0" }), null);
  assert.strictEqual(P.keepAwakeCommand(123, "freebsd", {}), null);
});
check("그래픽카드 메모리 읽기", () => {
  assert.strictEqual(P.parseNvidiaSmi("8192\n12288 MiB\n"), 12);
  assert.strictEqual(P.parseNvidiaSmi(""), 0);
  assert.strictEqual(P.parseNvidiaSmi("N/A"), 0);
});
check("처음 여는 주소", () => {
  assert.strictEqual(P.firstUrl(4747, true, "a/b"), "http://localhost:4747/setup?code=a%2Fb");
  assert.strictEqual(P.firstUrl(4747, false, "x"), "http://localhost:4747/");
});
check("AI 엔진: OS 에 맞는 파일을 고르고, 미러 주소가 이긴다", () => {
  const E = require("./engine");
  assert.strictEqual(E.assetFor("darwin", "arm64"), "ollama-darwin.tgz");
  assert.strictEqual(E.assetFor("win32", "x64"), "ollama-windows-amd64.zip");
  assert.strictEqual(E.assetFor("win32", "arm64"), "ollama-windows-arm64.zip");
  assert.strictEqual(E.assetFor("freebsd", "x64"), null);
  assert.ok(E.downloadUrl({}, "darwin", "arm64").endsWith("/releases/latest/download/ollama-darwin.tgz"));
  assert.strictEqual(E.downloadUrl({ HAEGOM_OLLAMA_URL: "http://mirror/o.tgz" }, "win32", "x64"), "http://mirror/o.tgz");
  assert.strictEqual(E.downloadUrl({}, "freebsd", "x64"), null);
});
check("AI 엔진: 설치본에 든 것 → 받아 둔 것 → 이 PC 에 깔린 것 순서로 찾는다", () => {
  const E = require("./engine");
  const has = (list) => (p) => list.includes(p);
  const dir = path.join("/data", "engine");
  assert.strictEqual(E.findBinary({ bundled: "/app/ollama/ollama", engineDir: dir, platform: "darwin", env: {}, exists: has(["/app/ollama/ollama", path.join(dir, "ollama")]) }), "/app/ollama/ollama");
  assert.strictEqual(E.findBinary({ bundled: null, engineDir: dir, platform: "darwin", env: {}, exists: has([path.join(dir, "ollama"), "/usr/local/bin/ollama"]) }), path.join(dir, "ollama"));
  assert.strictEqual(E.findBinary({ bundled: null, engineDir: dir, platform: "linux", env: {}, exists: has([path.join(dir, "bin", "ollama")]) }), path.join(dir, "bin", "ollama"));
  assert.strictEqual(E.findBinary({ bundled: null, engineDir: dir, platform: "darwin", env: {}, exists: has(["/Applications/Ollama.app/Contents/Resources/ollama"]) }), "/Applications/Ollama.app/Contents/Resources/ollama");
  assert.strictEqual(E.findBinary({ bundled: null, engineDir: dir, platform: "win32", env: {}, exists: () => false }), null);
});

console.log(`\n${passed} checks passed`);
