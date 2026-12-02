// ==========================================
// 사무실 안 접속
//   해곰은 기본으로 이 PC 자신(127.0.0.1)에서만 열린다. 주인이 "사무실 다른 기기에서도 쓰기" 를 켜면
//   같은 와이파이 · 랜에 있는 다른 PC 와 휴대폰에서 http://<이 PC 주소>:<포트> 로 열린다.
//
//   어떻게
//     · 0.0.0.0 으로 열지 않는다. 이 PC 가 가진 "사설 주소"(192.168.x.x · 10.x.x.x · 172.16~31.x.x)마다
//       듣는 문을 하나씩 더 연다. 공인 주소가 붙은 랜카드에는 열지 않는다.
//     · 들어온 쪽 주소가 사설 주소가 아니면 거절한다 — 공유기에서 포트를 열어도 밖에서는 못 들어온다.
//     · Host 머리말이 우리가 알려 준 주소가 아니면 거절한다 — 다른 사이트가 이름만 바꿔 붙는 것(DNS rebinding)을 막는다.
//     · 공유기가 주소를 바꾸면 30초 안에 새 주소로 다시 연다.
//
//   한계 (화면에서도 그대로 말한다)
//     · HTTPS 가 아니다. 같은 와이파이를 쓰는 사람이 주고받는 내용을 엿볼 수 있다.
//     · 사무실 밖에서는 안 된다 (그건 해곰 주소 서비스가 할 일이다).
//
//   설치 파일로 깐 해곰(HAEGOM_DESKTOP=1)에서만 쓴다. 서버로 설치한 해곰은 TLS · 리버스 프록시로 접속 주소를 정한다.
// ==========================================
const os = require("os");
const http = require("http");

const DOC = "app.lan";
const RESCAN_MS = 30 * 1000;

// 가상 랜카드 — 다른 기기가 닿을 수 없는 주소라 알려 주면 헷갈리기만 한다
const VIRTUAL_NAME = /^(lo|docker|br-|veth|virbr|vmnet|vboxnet|utun|llw|awdl|bridge|tailscale|zt|wg|tun|tap|anpi|ap\d)/i;
const VIRTUAL_WORD = /vEthernet|VirtualBox|VMware|Hyper-V|WSL|Loopback|Bluetooth|TAP-|ZeroTier|Tailscale/i;

function octets(ip) {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(String(ip || ""));
  if (!m) return null;
  const parts = m.slice(1).map(Number);
  return parts.every((n) => n <= 255) ? parts : null;
}

/** 사무실 공유기가 나눠 주는 사설 주소인가 (RFC 1918) */
function isPrivateV4(ip) {
  const o = octets(ip);
  if (!o) return false;
  return o[0] === 10 || (o[0] === 172 && o[1] >= 16 && o[1] <= 31) || (o[0] === 192 && o[1] === 168);
}

/** 들어온 쪽이 사무실 안인가 — 이 PC 자신, 사설 주소, 공유기 없이 직접 물린 주소(169.254) */
function isLocalClient(address) {
  const ip = String(address || "").replace(/^::ffff:/i, "");
  if (ip === "::1") return true;
  const o = octets(ip);
  if (!o) return false; // 그 밖의 IPv6 는 열어 둔 문이 없으므로 올 일이 없다
  return o[0] === 127 || isPrivateV4(ip) || (o[0] === 169 && o[1] === 254);
}

/** 이 PC 의 랜 주소 — 192.168 을 먼저 (보통의 사무실 공유기) */
function lanAddresses(interfaces = os.networkInterfaces()) {
  const found = [];
  for (const [name, list] of Object.entries(interfaces || {})) {
    if (VIRTUAL_NAME.test(name) || VIRTUAL_WORD.test(name)) continue;
    for (const item of list || []) {
      const v4 = item.family === "IPv4" || item.family === 4;
      if (!v4 || item.internal || !isPrivateV4(item.address)) continue;
      if (!found.includes(item.address)) found.push(item.address);
    }
  }
  const rank = (ip) => (ip.startsWith("192.168.") ? 0 : ip.startsWith("10.") ? 1 : 2);
  return found.sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
}

/** <PC 이름>.local — 영문 이름일 때만 (한글 PC 이름은 주소로 쓸 수 없다) */
function localName(hostname = os.hostname()) {
  const label = String(hostname || "").toLowerCase().replace(/\.local\.?$/, "").split(".")[0];
  return /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(label) ? `${label}.local` : null;
}

function allowedHosts(addresses, port, name = localName()) {
  const hosts = new Set(addresses.map((ip) => `${ip}:${port}`));
  if (name) hosts.add(`${name}:${port}`);
  return hosts;
}

/**
 * 랜 쪽 문으로 들어온 요청을 앱에 넘기기 전에 거르는 처리기
 * @param {(req, res) => void} app
 * @param {() => Set<string>} hosts 지금 알려 준 주소들 (host:port)
 */
function guard(app, hosts) {
  return (req, res) => {
    const deny = (status, text) => {
      res.writeHead(status, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store", Connection: "close" });
      res.end(text);
    };
    if (!isLocalClient(req.socket && req.socket.remoteAddress)) return deny(403, "해곰은 사무실 안에서만 열 수 있어요.");
    const host = String(req.headers.host || "").toLowerCase();
    if (!hosts().has(host)) return deny(421, "이 주소로는 해곰을 열 수 없어요. 해곰이 알려 준 주소로 다시 열어 주세요.");
    // 이 문 앞에는 프록시가 없다 — 들어온 쪽이 적어 보낸 전달 머리말은 믿지 않는다
    for (const name of Object.keys(req.headers)) if (name.startsWith("x-forwarded-") || name === "forwarded") delete req.headers[name];
    req.haegomLan = true;
    return app(req, res);
  };
}

// ------------------------------------------
// 실행 상태
// ------------------------------------------
const state = { app: null, port: 0, servers: new Map(), timer: null, error: null, documents: null, interfaces: null };

function whyUnavailable() {
  if (process.env.HAEGOM_DESKTOP !== "1") return "서버로 설치한 해곰은 세부 설정의 접속 주소와 TLS 로 정해요.";
  if (!state.app || !state.port) return "해곰이 아직 켜지는 중이에요.";
  return null;
}

function isEnabled() {
  const saved = state.documents ? state.documents.get(DOC, null) : null;
  return Boolean(saved && saved.enabled === true);
}

function open(ip) {
  return new Promise((resolve) => {
    const server = http.createServer(guard(state.app, () => allowedHosts([...state.servers.keys()], state.port)));
    server.requestTimeout = 15 * 60 * 1000;
    server.headersTimeout = 60 * 1000;
    server.once("error", (err) => {
      state.error = `${ip}: ${err.code || err.message}`;
      resolve(null);
    });
    server.listen(state.port, ip, () => resolve(server));
  });
}

function close(ip) {
  const server = state.servers.get(ip);
  state.servers.delete(ip);
  if (!server) return Promise.resolve();
  return new Promise((resolve) => {
    server.close(() => resolve());
    if (typeof server.closeAllConnections === "function") server.closeAllConnections();
  });
}

let syncing = Promise.resolve();
/** 설정과 지금 랜 주소에 맞게 문을 열고 닫는다 (겹쳐 돌지 않게 줄 세운다) */
function sync() {
  syncing = syncing.then(async () => {
    const wanted = !whyUnavailable() && isEnabled() ? lanAddresses(state.interfaces ? state.interfaces() : undefined) : [];
    for (const ip of [...state.servers.keys()]) if (!wanted.includes(ip)) await close(ip);
    if (wanted.length) state.error = null;
    for (const ip of wanted) {
      if (state.servers.has(ip)) continue;
      const server = await open(ip);
      if (server) state.servers.set(ip, server);
    }
  });
  return syncing;
}

/** 서버가 뜬 뒤 한 번 부른다 */
async function start(app, port, { documents = require("../db/documents"), interfaces = null } = {}) {
  state.app = app;
  state.port = Number(port);
  state.documents = documents;
  state.interfaces = interfaces;
  await sync();
  if (!state.timer) {
    state.timer = setInterval(() => sync().catch(() => {}), RESCAN_MS);
    state.timer.unref();
  }
  if (state.servers.size) console.log(`[Haegom][lan] 사무실 안 접속이 켜져 있어요 → ${[...state.servers.keys()].map((ip) => `http://${ip}:${state.port}`).join(" · ")}`);
}

async function setEnabled(enabled, { updatedBy = null } = {}) {
  const why = whyUnavailable();
  if (why && enabled) {
    const err = new Error(why);
    err.status = 409;
    throw err;
  }
  await state.documents.set(DOC, { enabled: Boolean(enabled), updatedAt: new Date().toISOString() }, { updatedBy });
  await sync();
  return status();
}

function status() {
  const why = whyUnavailable();
  const enabled = isEnabled();
  const listening = [...state.servers.keys()];
  const name = listening.length ? localName() : null;
  return {
    available: !why,
    reason: why,
    enabled,
    port: state.port,
    platform: process.platform,
    // 휴대폰에 알려 줄 주소 — 숫자 주소가 가장 확실하다. 이름 주소는 기기에 따라 안 열릴 수 있다
    addresses: listening.map((ip) => ({ url: `http://${ip}:${state.port}`, host: ip })),
    nameUrl: name ? `http://${name}:${state.port}` : null,
    // 켜져 있는데 열린 문이 없으면: 랜에 연결되지 않았거나, 문을 여는 데 실패했다
    problem: !why && enabled && !listening.length ? (lanAddresses(state.interfaces ? state.interfaces() : undefined).length ? "open_failed" : "no_network") : null,
    error: state.error,
  };
}

async function stop() {
  if (state.timer) clearInterval(state.timer);
  state.timer = null;
  await syncing.catch(() => {});
  for (const ip of [...state.servers.keys()]) await close(ip);
}

module.exports = { start, stop, sync, setEnabled, status, DOC, internals: { isPrivateV4, isLocalClient, lanAddresses, localName, allowedHosts, guard, state } };
