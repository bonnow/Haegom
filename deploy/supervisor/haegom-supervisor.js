#!/usr/bin/env node
// =====================================================================
// haegom-supervisor — 앱 서버 대신 "껐다 켜는" 일만 하는 작은 데몬
//
//   왜 따로 두는가: 앱 서버는 일부러 권한이 거의 없다(deploy/systemd/haegom.service 의 샌드박스).
//   서버가 뚫려도 PostgreSQL 을 멈추거나 임의의 명령을 실행하지 못해야 하기 때문이다.
//   그래서 "무엇을 껐다 켤 수 있는지" 를 설정 파일에 미리 적어 두고, 이 데몬은
//   그 목록 안에서만 systemctl 또는 docker 를 부른다. 그 밖의 요청은 전부 거절한다.
//
//   · 외부 의존성 없음 (Node 18+ 표준 모듈만)
//   · 기본은 유닉스 소켓 하나뿐 — 네트워크 포트를 열지 않는다
//   · 설정에 "console" 을 넣으면 구조(rescue) 콘솔을 127.0.0.1 에 띄운다:
//     앱 서버도 DB 도 모두 죽어 있을 때 브라우저로 껐다 켜는 마지막 수단
//   · 쉘을 거치지 않는다 (execFile) — 유닛 이름으로 명령을 끼워 넣을 수 없다
//   · 모든 요청을 stdout 에 남긴다 (systemd 로 돌리면 journald 에 쌓인다)
//
//   실행:  node haegom-supervisor.js /etc/haegom/supervisor.json
// =====================================================================
"use strict";

const fs = require("fs");
const net = require("net");
const path = require("path");
const http = require("http");
const crypto = require("crypto");
const { execFile } = require("child_process");

const CONFIG_PATH = process.argv[2] || process.env.HAEGOM_SUPERVISOR_CONFIG || process.env.HAEGOM_SUPERVISOR_CONFIG || "/etc/haegom/supervisor.json";
const OPS = new Set(["status", "start", "stop", "restart"]);
const EXEC_TIMEOUT = 60000;
const ID_RE = /^[a-z][a-z0-9_-]{0,63}$/;

function log(...parts) {
  process.stdout.write(`[haegom-supervisor] ${new Date().toISOString()} ${parts.join(" ")}\n`);
}

/** 길이도 내용도 흘리지 않는 비교 — 양쪽을 먼저 해시해 길이를 맞춘다 */
function safeEqual(a, b) {
  const x = crypto.createHash("sha256").update(String(a == null ? "" : a)).digest();
  const y = crypto.createHash("sha256").update(String(b == null ? "" : b)).digest();
  return crypto.timingSafeEqual(x, y);
}

// ------------------------------------------
// 설정
// ------------------------------------------
function groupName(value) {
  if (value === undefined || value === null || value === "") return null;
  if (!/^[A-Za-z_][A-Za-z0-9_-]{0,31}$/.test(String(value))) throw new Error(`"socketGroup" is not a valid group name: ${value}`);
  return String(value);
}

function loadConfig() {
  let raw;
  try {
    raw = fs.readFileSync(CONFIG_PATH, "utf8");
  } catch (err) {
    throw new Error(`Could not read ${CONFIG_PATH}: ${err.message}`);
  }
  const config = JSON.parse(raw);
  if (!["systemd", "docker"].includes(config.mode)) throw new Error('"mode" must be "systemd" or "docker".');
  if (!Array.isArray(config.units) || !config.units.length) throw new Error('"units" must list at least one service.');

  const units = new Map();
  for (const unit of config.units) {
    if (!ID_RE.test(String(unit.id || ""))) throw new Error(`Unit id "${unit.id}" may only contain a-z, 0-9, - and _.`);
    if (!/^[A-Za-z0-9][A-Za-z0-9._@-]{0,127}$/.test(String(unit.unit || ""))) {
      throw new Error(`Unit "${unit.id}" has an unusable ${config.mode} name — it must start with a letter or digit.`);
    }
    if (units.has(unit.id)) throw new Error(`Unit id "${unit.id}" appears twice.`);
    units.set(unit.id, {
      id: unit.id,
      label: unit.label || unit.id,
      unit: String(unit.unit),
      // 목록에 적어 둔 것만 허용 — 기본은 세 가지 모두
      allow: Array.isArray(unit.allow) ? unit.allow.filter((op) => OPS.has(op)) : ["start", "stop", "restart"],
    });
  }

  let token = typeof config.token === "string" ? config.token.trim() : "";
  if (!token && config.tokenFile) token = fs.readFileSync(config.tokenFile, "utf8").trim();
  // 토큰이 없으면 소켓에 붙을 수 있는 누구나 root 서비스를 껐다 켤 수 있다.
  // 예전에는 "토큰이 설정돼 있으면" 검사했기 때문에, 빠뜨린 설치가 조용히 무방비였다.
  if (token.length < 16) {
    throw new Error('"token" or "tokenFile" is required and must be at least 16 characters — e.g. openssl rand -hex 32');
  }

  // 구조 콘솔 — 설정에 적었을 때만 뜬다. 기본은 이 기계 안에서만 (127.0.0.1)
  let console_ = null;
  if (config.console) {
    const bind = config.console.bind || "127.0.0.1";
    // 이 화면은 root 서비스를 껐다 켠다. TLS 가 없으므로 망에 열면 토큰이 평문으로 지나간다.
    // 그래서 기본은 이 기계 안에서만이고, 밖으로 열려면 한 줄 더 적게 한다 (실수로는 안 되도록).
    const loopback = bind === "127.0.0.1" || bind === "::1" || bind === "localhost";
    if (!loopback && config.console.allowRemote !== true) {
      throw new Error(
        `"console.bind" is ${bind}. The rescue console has no TLS, so the supervisor key would cross the network in the clear. ` +
          `Use 127.0.0.1 and reach it with an SSH tunnel, or set "console.allowRemote": true if you really mean to publish it.`
      );
    }
    console_ = { bind, port: Number(config.console.port) || 3999, loopback };
  }

  return {
    mode: config.mode,
    socket: config.socket || "/run/haegom/supervisor.sock",
    socketGroup: groupName(config.socketGroup),
    token,
    units,
    console: console_,
  };
}

// ------------------------------------------
// 명령 실행 — 쉘 없이, 인자 배열로만
// ------------------------------------------
function run(file, args) {
  return new Promise((resolve) => {
    execFile(file, args, { timeout: EXEC_TIMEOUT, maxBuffer: 1024 * 256 }, (err, stdout, stderr) => {
      resolve({ ok: !err, code: err ? err.code || 1 : 0, stdout: String(stdout || "").trim(), stderr: String(stderr || "").trim() });
    });
  });
}

async function unitState(config, unit) {
  if (config.mode === "systemd") {
    const out = await run("systemctl", ["show", unit.unit, "--property=ActiveState", "--property=SubState", "--property=ActiveEnterTimestamp"]);
    const props = Object.fromEntries(
      out.stdout
        .split("\n")
        .filter(Boolean)
        .map((line) => {
          const i = line.indexOf("=");
          return [line.slice(0, i), line.slice(i + 1)];
        })
    );
    const active = props.ActiveState || "unknown";
    return {
      state: active === "active" ? "running" : active === "failed" ? "failed" : active === "inactive" ? "stopped" : "unknown",
      detail: `${active}${props.SubState ? ` (${props.SubState})` : ""}`,
      since: props.ActiveEnterTimestamp || null,
    };
  }
  const out = await run("docker", ["inspect", "-f", "{{.State.Status}}|{{.State.StartedAt}}|{{.State.Health.Status}}", unit.unit]);
  if (!out.ok) return { state: "unknown", detail: out.stderr || "docker inspect failed", since: null };
  const [status, startedAt, healthRaw] = out.stdout.split("|");
  const health = healthRaw && healthRaw !== "<no value>" ? healthRaw : "";
  return {
    state: status === "running" ? (health === "unhealthy" ? "failed" : "running") : status === "exited" || status === "created" ? "stopped" : "unknown",
    detail: `${status}${health ? ` (${health})` : ""}`,
    since: startedAt && startedAt.startsWith("0001") ? null : startedAt || null,
  };
}

async function statusAll(config) {
  const units = [];
  for (const unit of config.units.values()) {
    const state = await unitState(config, unit);
    units.push({ id: unit.id, label: unit.label, unit: unit.unit, allow: unit.allow, ...state });
  }
  return units;
}

async function apply(config, unit, op) {
  const result = config.mode === "systemd" ? await run("systemctl", [op, unit.unit]) : await run("docker", [op, unit.unit]);
  if (!result.ok) {
    const why = result.stderr || result.stdout || `exit code ${result.code}`;
    throw new Error(`${op} ${unit.label} failed: ${why.slice(0, 400)}`);
  }
  const state = await unitState(config, unit);
  return { message: `${unit.label}: ${op} done.`, state: state.state, detail: state.detail };
}

// ------------------------------------------
// 요청 처리
// ------------------------------------------
async function handle(config, request) {
  if (!safeEqual(request.token, config.token)) throw new Error("Not allowed.");
  const op = String(request.op || "");
  if (!OPS.has(op)) throw new Error(`"${op}" is not something this supervisor does.`);
  if (op === "status") {
    return {
      ok: true,
      mode: config.mode,
      console: config.console ? { bind: config.console.bind, port: config.console.port } : null,
      units: await statusAll(config),
    };
  }

  const unit = config.units.get(String(request.unit || ""));
  if (!unit) throw new Error("That service is not one this supervisor manages.");
  if (!unit.allow.includes(op)) throw new Error(`"${op}" is not allowed for ${unit.label}.`);
  log(`op=${op} unit=${unit.id} actor=${String(request.actor || "unknown").slice(0, 64)}`);
  return { ok: true, ...(await apply(config, unit, op)) };
}


// =====================================================================
// 구조(rescue) 콘솔 — 앱 서버가 죽어 있을 때 쓰는 마지막 수단
//
//   Haegom 의 System 화면은 앱 서버가 살아 있어야 보인다. 그런데 정작 껐다 켜고 싶을 때는
//   그 앱 서버가 죽어 있다. 그래서 감독자가 직접 HTML 한 장을 내보낸다 —
//   빌드도, 프레임워크도, DB 도 타지 않는다. 감독자만 살아 있으면 뜬다.
//
//   · 기본 바인딩은 127.0.0.1 — 밖에서 보려면 SSH 터널을 쓴다 (문서 참고)
//   · 토큰을 한 번 넣으면 이 부팅 동안만 유효한 세션 쿠키를 준다 (토큰 자체는 브라우저에 두지 않는다)
//   · 상태를 바꾸는 요청에는 같은 출처에서만 붙일 수 있는 헤더를 요구한다 (CSRF)
//   · 토큰을 틀리면 IP 별로 잠시 막는다
// =====================================================================
const SESSIONS = new Map(); // id → 만료 시각
const SESSION_MS = 12 * 60 * 60 * 1000;
const ATTEMPTS = new Map(); // ip → { count, until }
const MAX_ATTEMPTS = 10;
const LOCK_MS = 5 * 60 * 1000;
const COOKIE = "haegom_rescue";

function cookieOf(req) {
  const raw = req.headers.cookie || "";
  for (const part of raw.split(";")) {
    const [name, ...rest] = part.trim().split("=");
    if (name === COOKIE) return rest.join("=");
  }
  return "";
}

function locked(ip) {
  const entry = ATTEMPTS.get(ip);
  if (!entry) return false;
  if (Date.now() > entry.until) {
    ATTEMPTS.delete(ip);
    return false;
  }
  return entry.count >= MAX_ATTEMPTS;
}

function noteFailure(ip) {
  const entry = ATTEMPTS.get(ip) || { count: 0, until: 0 };
  entry.count += 1;
  entry.until = Date.now() + LOCK_MS;
  ATTEMPTS.set(ip, entry);
}

function authorised(req) {
  const session = cookieOf(req);
  if (!session) return false;
  const until = SESSIONS.get(session);
  if (!until) return false;
  if (Date.now() > until) {
    SESSIONS.delete(session);
    return false;
  }
  return true;
}

function send(res, status, type, body, headers = {}) {
  res.writeHead(status, {
    "content-type": type,
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
    "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'",
    ...headers,
  });
  res.end(body);
}

function escapeHtml(text) {
  return String(text).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}

const STYLE = `
 :root{color-scheme:light}
 *{box-sizing:border-box}
 body{font:15px/1.55 system-ui,-apple-system,"Segoe UI",sans-serif;margin:0;background:#f9fafb;color:#111827;padding:24px}
 main{max-width:46rem;margin:0 auto}
 h1{font-size:1.2rem;margin:0 0 4px}
 .sub{color:#6b7280;font-size:.875rem;margin:0 0 20px}
 .card{background:#fff;border:1px solid #e5e7eb;border-radius:10px;padding:18px 20px;margin-bottom:14px}
 .unit{display:flex;align-items:center;gap:12px;padding:12px 0;border-top:1px solid #f3f4f6}
 .unit:first-of-type{border-top:none}
 .unit .name{flex:1;min-width:0}
 .unit strong{display:block}
 .unit small{color:#6b7280}
 .dot{font-size:.7rem}
 .running{color:#16a34a}.stopped{color:#9ca3af}.failed{color:#dc2626}.unknown{color:#d97706}
 button{font:inherit;padding:6px 12px;border-radius:6px;border:1px solid #d1d5db;background:#fff;cursor:pointer}
 button:hover:not(:disabled){background:#f3f4f6}
 button:disabled{opacity:.5;cursor:default}
 input{font:inherit;padding:8px 10px;border-radius:6px;border:1px solid #d1d5db;width:100%}
 .msg{padding:10px 12px;border-radius:6px;margin-bottom:12px;font-size:.9rem}
 .ok{background:#f0fdf4;border:1px solid #bbf7d0;color:#14532d}
 .bad{background:#fef2f2;border:1px solid #fecaca;color:#991b1b}
 .note{color:#6b7280;font-size:.8125rem;margin-top:14px}
 code{background:#f3f4f6;border-radius:4px;padding:1px 5px}
`;

function loginPage(message) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<title>Haegom rescue console</title><meta name="viewport" content="width=device-width,initial-scale=1">
<style>${STYLE}</style></head><body><main>
<h1>Haegom rescue console</h1>
<p class="sub">This is the supervisor, not Haegom. It works even when the app server and the database are down.</p>
${message ? `<div class="msg bad">${escapeHtml(message)}</div>` : ""}
<form class="card" method="POST" action="/sign-in">
  <label for="key"><strong>Supervisor key</strong></label>
  <p class="sub" style="margin:4px 0 10px">The value in the token file the supervisor was started with.</p>
  <input id="key" name="key" type="password" autocomplete="off" autofocus>
  <p><button type="submit" style="margin-top:12px">Open</button></p>
</form>
<p class="note">Reading it on the server: <code>sudo cat /etc/haegom/supervisor.token</code></p>
</main></body></html>`;
}

function consolePage(mode) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<title>Haegom rescue console</title><meta name="viewport" content="width=device-width,initial-scale=1">
<style>${STYLE}</style></head><body><main>
<h1>Haegom rescue console</h1>
<p class="sub">Managed with ${escapeHtml(mode)}. Refreshes every 5 seconds.</p>
<div id="msg"></div>
<div class="card" id="units">Loading…</div>
<p class="note">Once Haegom itself is back, use <strong>Admin &rsaquo; System</strong> — it shows far more than this page does.</p>
<script>
const LABEL = { start: "Start", stop: "Stop", restart: "Restart" };
let busy = false;
function say(text, bad) {
  document.getElementById("msg").innerHTML = text ? '<div class="msg ' + (bad ? "bad" : "ok") + '">' + text.replace(/[&<>]/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;"}[c])) + "</div>" : "";
}
async function call(path, method) {
  const res = await fetch(path, { method: method || "GET", headers: { "X-Haegom-Rescue": "1" } });
  if (res.status === 401) { location.reload(); return null; }
  return res.json();
}
async function draw() {
  if (busy) return;
  const data = await call("/api/status");
  if (!data) return;
  document.getElementById("units").innerHTML = data.units.map(u => {
    const cls = u.state === "running" ? "running" : u.state === "failed" ? "failed" : u.state === "stopped" ? "stopped" : "unknown";
    const buttons = (u.allow || []).filter(op => LABEL[op]).map(op =>
      '<button data-unit="' + encodeURIComponent(u.id) + '" data-op="' + op + '"' + (busy ? " disabled" : "") + ">" + LABEL[op] + "</button>").join(" ");
    const esc = (v) => String(v == null ? "" : v).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
    return '<div class="unit"><span class="dot ' + cls + '">&#9679;</span><span class="name"><strong>' +
      esc(u.label) + "</strong><small>" + esc(u.detail || u.state) + " &middot; " + esc(u.unit) + "</small></span>" + buttons + "</div>";
  }).join("");
}
document.addEventListener("click", async (event) => {
  const button = event.target.closest("button[data-unit]");
  if (!button || busy) return;
  const { unit, op } = button.dataset;
  if (op !== "start" && !confirm(LABEL[op] + " this service? Anything using it will fail while it is down.")) return;
  busy = true;
  say("Working…");
  try {
    const result = await call("/api/units/" + encodeURIComponent(unit) + "/" + encodeURIComponent(op), "POST");
    if (result) say(result.ok ? result.message : result.error, !result.ok);
  } catch (err) {
    say(String(err), true);
  } finally {
    busy = false;
    draw();
  }
});
draw();
setInterval(draw, 5000);
</script>
</main></body></html>`;
}

function readBody(req, limit = 4096) {
  return new Promise((resolve) => {
    let body = "";
    req.on("data", (chunk) => {
      body += chunk;
      if (body.length > limit) req.destroy();
    });
    req.on("end", () => resolve(body));
    req.on("error", () => resolve(""));
  });
}

function startConsole(config) {
  const server = http.createServer(async (req, res) => {
    const ip = req.socket.remoteAddress || "unknown";
    const url = new URL(req.url, "http://localhost");
    const signedIn = authorised(req);

    // ---------- 로그인 ----------
    if (url.pathname === "/sign-in" && req.method === "POST") {
      if (locked(ip)) return send(res, 429, "text/html; charset=utf-8", loginPage("Too many wrong keys. Try again in a few minutes."));
      const body = await readBody(req);
      const key = new URLSearchParams(body).get("key") || "";
      if (!safeEqual(key, config.token)) {
        noteFailure(ip);
        log(`rescue console: wrong key from ${ip}`);
        return send(res, 401, "text/html; charset=utf-8", loginPage("That key does not match."));
      }
      ATTEMPTS.delete(ip);
      const session = crypto.randomBytes(24).toString("base64url");
      for (const [id, until] of SESSIONS) if (Date.now() > until) SESSIONS.delete(id);
      SESSIONS.set(session, Date.now() + SESSION_MS);
      log(`rescue console: signed in from ${ip}`);
      return send(res, 303, "text/plain", "", {
        location: "/",
        "set-cookie": `${COOKIE}=${session}; HttpOnly; SameSite=Strict; Path=/; Max-Age=43200${config.console.loopback ? "" : "; Secure"}`,
      });
    }

    // ---------- 화면 ----------
    if (url.pathname === "/" && req.method === "GET") {
      return send(res, 200, "text/html; charset=utf-8", signedIn ? consolePage(config.mode) : loginPage(""));
    }

    // ---------- API ----------
    if (url.pathname.startsWith("/api/")) {
      if (!signedIn) return send(res, 401, "application/json", JSON.stringify({ ok: false, error: "Sign in again." }));
      // 다른 사이트의 스크립트는 이 헤더를 붙여 보낼 수 없다
      if (req.headers["x-haegom-rescue"] !== "1") return send(res, 403, "application/json", JSON.stringify({ ok: false, error: "Not allowed." }));

      try {
        if (url.pathname === "/api/status" && req.method === "GET") {
          return send(res, 200, "application/json", JSON.stringify({ ok: true, mode: config.mode, units: await statusAll(config) }));
        }
        const match = url.pathname.match(/^\/api\/units\/([^/]+)\/([^/]+)$/);
        if (match && req.method === "POST") {
          const reply = await handle(config, { token: config.token, op: decodeURIComponent(match[2]), unit: decodeURIComponent(match[1]), actor: `rescue-console@${ip}` });
          return send(res, 200, "application/json", JSON.stringify(reply));
        }
      } catch (err) {
        return send(res, 400, "application/json", JSON.stringify({ ok: false, error: err.message }));
      }
      return send(res, 404, "application/json", JSON.stringify({ ok: false, error: "No such thing here." }));
    }

    return send(res, 404, "text/plain; charset=utf-8", "Not found");
  });

  server.listen(config.console.port, config.console.bind, () => {
    log(`rescue console on http://${config.console.bind}:${config.console.port}` +
      (config.console.bind === "127.0.0.1" ? " (this machine only — use an SSH tunnel from elsewhere)" : " — reachable over the network, make sure that is intended"));
  });
  return server;
}

// ------------------------------------------
// 소켓
// ------------------------------------------
function listen(config) {
  fs.mkdirSync(path.dirname(config.socket), { recursive: true });
  try {
    fs.unlinkSync(config.socket);
  } catch {
    /* 없으면 그만 */
  }

  const server = net.createServer((socket) => {
    let buffer = "";
    socket.setTimeout(30000);
    socket.on("timeout", () => socket.destroy());
    socket.on("error", () => socket.destroy());
    socket.on("data", async (chunk) => {
      buffer += chunk.toString("utf8");
      if (buffer.length > 64 * 1024) return socket.destroy();
      const end = buffer.indexOf("\n");
      if (end === -1) return;
      const line = buffer.slice(0, end);
      buffer = "";
      let reply;
      try {
        reply = await handle(config, JSON.parse(line));
      } catch (err) {
        reply = { ok: false, error: err.message };
        log(`refused: ${err.message}`);
      }
      socket.end(JSON.stringify(reply) + "\n");
    });
  });

  server.listen(config.socket, () => {
    // 소켓은 haegom 그룹만 읽고 쓴다 — 서버의 다른 사용자는 건드릴 수 없다
    try {
      fs.chmodSync(config.socket, 0o660);
      if (config.socketGroup) {
        const { execFileSync } = require("child_process");
        execFileSync("chgrp", [config.socketGroup, config.socket]);
      }
    } catch (err) {
      log(`warning: could not set socket permissions (${err.message})`);
    }
    log(`listening on ${config.socket} · mode=${config.mode} · units=${[...config.units.keys()].join(",")}`);
    if (config.console) startConsole(config);
    else log("rescue console is off (add \"console\" to the configuration to turn it on)");
  });

  const bye = () => {
    try {
      fs.unlinkSync(config.socket);
    } catch {
      /* 무시 */
    }
    process.exit(0);
  };
  process.once("SIGINT", bye);
  process.once("SIGTERM", bye);
}

try {
  listen(loadConfig());
} catch (err) {
  process.stderr.write(`[haegom-supervisor] cannot start: ${err.message}\n`);
  process.exit(1);
}
