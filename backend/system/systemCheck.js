// ==========================================
// 운영(System) 점검 — 감독자 프로토콜과 동작 허용 목록을 실제로 돌려 본다
//   진짜 데몬을 임시 소켓에 띄우고 클라이언트로 말을 건다. systemctl 이 없는 기계에서도
//   "거절은 제대로 거절하는가" 를 볼 수 있으므로 개발 노트북에서도 그대로 돌아간다.
//   실행: npm run system:check
// ==========================================
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn } = require("child_process");

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), "haegom-sup-"));
const SOCKET = path.join(DIR, "supervisor.sock");
const CONFIG = path.join(DIR, "supervisor.json");
const DAEMON = path.join(__dirname, "..", "..", "deploy", "supervisor", "haegom-supervisor.js");
const TOKEN = "test-token-please-ignore";

// 비어 있는 포트 하나 — 구조 콘솔용
const net = require("net");
function freePort() {
  return new Promise((resolve) => {
    const probe = net.createServer();
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

let CONSOLE_PORT = 0;

function writeConfig(port) {
  fs.writeFileSync(
  CONFIG,
  JSON.stringify({
    mode: "systemd",
    socket: SOCKET,
    token: TOKEN,
    console: port ? { bind: "127.0.0.1", port } : undefined,
    units: [
      { id: "database", label: "PostgreSQL", unit: "postgresql.service", allow: ["restart"] },
      { id: "models", label: "Model server", unit: "ollama.service" },
    ],
  })
  );
}

process.env.HAEGOM_SUPERVISOR_SOCKET = SOCKET;
process.env.HAEGOM_SUPERVISOR_TOKEN = TOKEN;
const supervisor = require("./supervisor");

let failed = 0;
async function check(name, fn) {
  try {
    await fn();
    console.log("  ✅", name);
  } catch (err) {
    failed += 1;
    console.log("  ❌", name, "→", err.message);
  }
}

// 화면 서빙만 떼어서 임시 포트에 띄운다 (DB 도 인증도 없이)
async function startSite() {
  const express = require("express");
  const { setupStaticSite } = require("./staticSite");
  const app = express();
  app.get("/api/ping", (req, res) => res.json({ ok: true }));
  setupStaticSite(app);
  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    async get(p) {
      const res = await fetch(base + p);
      return {
        status: res.status,
        type: res.headers.get("content-type"),
        csp: res.headers.get("content-security-policy"),
        body: (await res.text()).slice(0, 4000),
      };
    },
    close: () => server.close(),
  };
}

/** 잘못된 설정으로 데몬을 띄워 보고, 왜 못 떴는지 받아 온다 */
function startAndCapture(configPath) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [DAEMON, configPath], { stdio: ["ignore", "pipe", "pipe"] });
    let text = "";
    child.stdout.on("data", (d) => (text += d));
    child.stderr.on("data", (d) => (text += d));
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      resolve({ code: 0, text: text + "\n(still running after 2s)" });
    }, 2000);
    child.on("exit", (code) => {
      clearTimeout(timer);
      resolve({ code: code === null ? 0 : code, text });
    });
  });
}

function waitForSocket(ms = 5000) {
  const until = Date.now() + ms;
  return new Promise((resolve, reject) => {
    const tick = () => {
      if (supervisor.socketPresent()) return resolve();
      if (Date.now() > until) return reject(new Error("the supervisor never opened its socket"));
      setTimeout(tick, 50);
    };
    tick();
  });
}

(async function run() {
  console.log("\n운영(System) 점검\n");

  CONSOLE_PORT = await freePort();
  writeConfig(CONSOLE_PORT);

  const daemon = spawn(process.execPath, [DAEMON, CONFIG], { stdio: ["ignore", "pipe", "pipe"] });
  let daemonLog = "";
  daemon.stdout.on("data", (d) => (daemonLog += d));
  daemon.stderr.on("data", (d) => (daemonLog += d));

  try {
    await waitForSocket();

    await check("감독자가 없으면 '없음' 으로만 보고한다 (예외를 던지지 않는다)", async () => {
      const saved = process.env.HAEGOM_SUPERVISOR_SOCKET;
      process.env.HAEGOM_SUPERVISOR_SOCKET = path.join(DIR, "nope.sock");
      delete require.cache[require.resolve("./supervisor")];
      const fresh = require("./supervisor");
      const view = await fresh.describe();
      assert.strictEqual(view.connected, false);
      assert.strictEqual(view.error, null, "없는 것을 오류로 보고했다");
      process.env.HAEGOM_SUPERVISOR_SOCKET = saved;
      delete require.cache[require.resolve("./supervisor")];
    });

    const sup = require("./supervisor");

    await check("status 는 설정에 적은 유닛만 돌려준다", async () => {
      const view = await sup.describe();
      assert.strictEqual(view.connected, true, view.error || "붙지 못했다");
      assert.strictEqual(view.mode, "systemd");
      assert.deepStrictEqual(
        view.units.map((u) => u.id).sort(),
        ["database", "models"]
      );
    });

    await check("목록에 없는 유닛은 거절한다", async () => {
      await assert.rejects(() => sup.act("restart", "sshd", "tester"), /not one this supervisor manages/);
    });

    await check("허용하지 않은 동작은 거절한다 (database 는 restart 만)", async () => {
      await assert.rejects(() => sup.act("stop", "database", "tester"), /not allowed/);
    });

    await check("status 는 act() 로 실행할 수 없다", async () => {
      await assert.rejects(() => sup.act("status", "database", "tester"), /not something the supervisor does/);
    });

    await check("토큰이 틀리면 거절한다", async () => {
      const saved = process.env.HAEGOM_SUPERVISOR_TOKEN;
      process.env.HAEGOM_SUPERVISOR_TOKEN = "wrong";
      delete require.cache[require.resolve("./supervisor")];
      const wrong = require("./supervisor");
      const view = await wrong.describe();
      assert.strictEqual(view.connected, false, "틀린 토큰으로 붙어 버렸다");
      assert.match(String(view.error), /Not allowed/);
      process.env.HAEGOM_SUPERVISOR_TOKEN = saved;
      delete require.cache[require.resolve("./supervisor")];
    });

    await check("허용한 동작은 시도하고, 실패하면 이유를 그대로 전한다", async () => {
      // 이 기계에는 systemctl 이 없을 수 있다 — 그때는 실패 사유가 올라와야지, 조용히 성공하면 안 된다
      const fresh = require("./supervisor");
      try {
        const result = await fresh.act("restart", "database", "tester");
        assert.ok(result.message, "성공했는데 알려줄 말이 없다");
      } catch (err) {
        assert.match(err.message, /restart PostgreSQL failed|ENOENT|not found/i, `뜻밖의 오류: ${err.message}`);
      }
    });

    await check("동작 목록에는 등급과 '왜 못 하는지' 가 들어 있다", async () => {
      const actions = require("./actions");
      const list = actions.catalogue();
      assert.ok(list.length >= 5, "동작이 너무 적다");
      assert.ok(list.every((a) => a.id && a.label && a.description && a.tier), "빠진 항목이 있다");
      const self = list.find((a) => a.tier === "self");
      assert.ok(self, "앱 서버 재시작 항목이 없다");
      if (!self.available) assert.ok(self.why, "못 하는 이유를 적지 않았다");
    });

    await check("구성요소를 못 읽어도 화면은 뜬다 (DB 가 없어도 throw 하지 않는다)", async () => {
      const health = require("./health");
      const view = await health.collect();
      assert.ok(view.checkedAt, "언제 확인했는지가 없다");
      assert.ok(view.components.length >= 6, `구성요소가 ${view.components.length}개뿐이다`);
      for (const c of view.components) {
        assert.ok(c.id && c.label && c.summary, `빠진 항목: ${JSON.stringify(c)}`);
        assert.ok(["ok", "warn", "down", "off", "unknown"].includes(c.state), `모르는 상태: ${c.state}`);
        assert.ok(view.groups.some((g) => g.id === c.group) || c.group === "services", `${c.id} 의 그룹이 없다: ${c.group}`);
      }
      assert.ok(view.supervisor.why || view.supervisor.connected, "감독자가 없는데 이유를 적지 않았다");
    });

    await check("화면에 내려보내는 유닛에는 허용 목록이 붙어 있다", async () => {
      const health = require("./health");
      const view = await health.collect();
      const units = view.components.filter((c) => c.group === "services");
      assert.strictEqual(units.length, 2, `유닛이 ${units.length}개다 (감독자를 못 봤다)`);
      const database = units.find((c) => c.unit === "database");
      // 설정에서 database 는 restart 만 허용했다 — 화면이 Stop 버튼을 그리면 안 된다
      assert.deepStrictEqual(database.allow, ["restart"], `허용 목록이 틀렸다: ${JSON.stringify(database.allow)}`);
      const models = units.find((c) => c.unit === "models");
      assert.deepStrictEqual(models.allow.sort(), ["restart", "start", "stop"]);
    });

    await check("모르는 동작 이름은 404 로 거절한다", async () => {
      const actions = require("./actions");
      await assert.rejects(() => actions.run("rm-rf", { actor: "tester" }), (err) => err.status === 404);
    });

    // ---------- 화면 서빙 ----------
    const site = await startSite();
    try {
      await check("API 경로는 화면 서빙이 가로채지 않는다", async () => {
        const res = await site.get("/api/ping");
        assert.strictEqual(res.status, 200);
        assert.match(res.body, /"ok":true/);
      });

      await check("주소를 직접 쳐도 화면이 열린다 (SPA fallback)", async () => {
        for (const url of ["/", "/admin/system", "/chat/123"]) {
          const res = await site.get(url);
          assert.ok(res.type && res.type.includes("text/html"), `${url} 이 HTML 이 아니다: ${res.type}`);
          assert.ok(res.csp && res.csp.includes("script-src 'self'"), `${url} 에 콘텐츠 정책이 없다`);
        }
      });

      await check("없는 파일은 화면으로 대신 내보내지 않는다", async () => {
        const res = await site.get("/assets/missing-bundle.js");
        assert.strictEqual(res.status, 404, "없는 파일에 index.html 을 돌려줬다");
      });

      await check("빌드가 없으면 빈 화면 대신 무엇을 할지 알려 준다", async () => {
        const staticSite = require("./staticSite");
        if (staticSite.built()) return; // 이미 빌드된 환경이면 이 경우는 확인할 수 없다
        const res = await site.get("/");
        assert.strictEqual(res.status, 503);
        assert.match(res.body, /npm run build/);
      });
    } finally {
      site.close();
    }

    // ---------- 구조(rescue) 콘솔 ----------
    const base = `http://127.0.0.1:${CONSOLE_PORT}`;
    let cookie = "";
    const rescue = async (path, { method = "GET", body, headers = {} } = {}) => {
      const res = await fetch(base + path, {
        method,
        redirect: "manual",
        headers: { ...(cookie ? { cookie } : {}), ...(body ? { "content-type": "application/x-www-form-urlencoded" } : {}), ...headers },
        body,
      });
      return { status: res.status, setCookie: res.headers.get("set-cookie"), text: await res.text() };
    };

    await check("토큰 없는 설정으로는 아예 뜨지 않는다", async () => {
      const bad = path.join(DIR, "no-token.json");
      fs.writeFileSync(bad, JSON.stringify({ mode: "systemd", socket: path.join(DIR, "x.sock"), units: [{ id: "database", label: "PostgreSQL", unit: "postgresql.service" }] }));
      const out = await startAndCapture(bad);
      assert.notStrictEqual(out.code, 0, "토큰 없이 떴다 — 소켓에 붙는 누구나 root 서비스를 껐다 켤 수 있다");
      assert.match(out.text, /token/i, out.text);
    });

    await check("망에 여는 설정은 한 줄 더 적지 않으면 거부한다", async () => {
      const bad = path.join(DIR, "remote.json");
      fs.writeFileSync(bad, JSON.stringify({
        mode: "systemd", socket: path.join(DIR, "y.sock"), token: TOKEN,
        console: { bind: "0.0.0.0", port: 3999 },
        units: [{ id: "database", label: "PostgreSQL", unit: "postgresql.service" }],
      }));
      const out = await startAndCapture(bad);
      assert.notStrictEqual(out.code, 0, "TLS 없이 망에 열렸다");
      assert.match(out.text, /allowRemote|in the clear/i, out.text);
    });

    await check("유닛 이름이 옵션처럼 생기면 거부한다", async () => {
      const bad = path.join(DIR, "dash.json");
      fs.writeFileSync(bad, JSON.stringify({ mode: "systemd", socket: path.join(DIR, "z.sock"), token: TOKEN, units: [{ id: "database", label: "x", unit: "--version" }] }));
      const out = await startAndCapture(bad);
      assert.notStrictEqual(out.code, 0, "--version 이 유닛 이름으로 통과했다");
    });

    await check("콘솔은 열쇠부터 묻는다", async () => {
      const res = await rescue("/");
      assert.strictEqual(res.status, 200);
      assert.match(res.text, /Supervisor key/);
      assert.ok(!/api\/status/.test(res.text), "로그인 전에 조작 화면을 보여 줬다");
    });

    await check("열쇠가 틀리면 들여보내지 않는다", async () => {
      const res = await rescue("/sign-in", { method: "POST", body: "key=nope" });
      assert.strictEqual(res.status, 401);
      assert.ok(!res.setCookie, "틀렸는데 쿠키를 줬다");
    });

    await check("로그인하지 않으면 API 도 막힌다", async () => {
      const res = await rescue("/api/status", { headers: { "X-Haegom-Rescue": "1" } });
      assert.strictEqual(res.status, 401);
    });

    await check("맞는 열쇠는 이 부팅에서만 쓰는 세션을 준다", async () => {
      const res = await rescue("/sign-in", { method: "POST", body: `key=${encodeURIComponent(TOKEN)}` });
      assert.strictEqual(res.status, 303);
      assert.ok(res.setCookie, "세션 쿠키를 주지 않았다");
      assert.match(res.setCookie, /HttpOnly/);
      assert.match(res.setCookie, /SameSite=Strict/);
      assert.ok(!res.setCookie.includes(TOKEN), "토큰 자체를 브라우저에 넘겼다");
      cookie = res.setCookie.split(";")[0];
    });

    await check("로그인하면 상태가 보인다", async () => {
      const page = await rescue("/");
      assert.match(page.text, /rescue console/i);
      const res = await rescue("/api/status", { headers: { "X-Haegom-Rescue": "1" } });
      assert.strictEqual(res.status, 200);
      const data = JSON.parse(res.text);
      assert.deepStrictEqual(data.units.map((u) => u.id).sort(), ["database", "models"]);
    });

    await check("다른 사이트에서 보낸 요청은 거절한다 (헤더 없음)", async () => {
      const res = await rescue("/api/units/models/restart", { method: "POST" });
      assert.strictEqual(res.status, 403, "CSRF 헤더 없이 통과했다");
    });

    await check("콘솔에서도 허용 목록은 그대로다", async () => {
      const res = await rescue("/api/units/database/stop", { method: "POST", headers: { "X-Haegom-Rescue": "1" } });
      const data = JSON.parse(res.text);
      assert.strictEqual(data.ok, false);
      assert.match(data.error, /not allowed/);
    });

    await check("콘솔에서도 목록에 없는 서비스는 거절한다", async () => {
      const res = await rescue("/api/units/sshd/restart", { method: "POST", headers: { "X-Haegom-Rescue": "1" } });
      const data = JSON.parse(res.text);
      assert.strictEqual(data.ok, false);
      assert.match(data.error, /not one this supervisor manages/);
    });
  } finally {
    daemon.kill("SIGTERM");
    fs.rmSync(DIR, { recursive: true, force: true });
  }

  if (failed) console.log("\n감독자 로그:\n" + daemonLog.trim().split("\n").map((l) => "  " + l).join("\n"));
  console.log(failed === 0 ? "\n모두 통과 ✅" : `\n실패 ${failed}건 ❌`);
  process.exit(failed === 0 ? 0 : 1);
})();
