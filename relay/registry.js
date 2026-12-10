#!/usr/bin/env node
// ==========================================
// 해곰 주소 등록 서버 — 중계 서버에서 돈다 (사무실 PC 가 아니다)
//   회사.haegom.com 주소를 누가 쓰는지 적어 두고, 중계(nginx · sshd)의 설정 파일을 그에 맞게 만든다.
//
//   갖고 있는 것: 주소 이름, 그 사무실 PC 의 공개 열쇠, 자리 번호, 등록한 날. 그게 전부다.
//   갖고 있지 않은 것: 비밀번호, 인증서, 회사 자료, 대화. 사무실 PC 의 비밀 열쇠는 그 PC 를 떠나지 않는다.
//
//   주인 확인: 요청마다 사무실 PC 가 자기 열쇠로 서명한다. 이름은 그 열쇠에 묶인다.
//   PC 가 망가졌을 때: 등록할 때 한 번 보여 준 되찾기 코드로 새 PC 의 열쇠에 옮긴다.
//
//   결제는 아직 없다 — entitled() 가 그 자리다.
//
//   의존하는 패키지 없음 (Node 기본 모듈만).
// ==========================================
const fs = require("fs");
const path = require("path");
const http = require("http");
const crypto = require("crypto");
const { execFile } = require("child_process");
const names = require("./names");

const env = (name, fallback) => (process.env[name] === undefined || process.env[name] === "" ? fallback : process.env[name]);

function createRegistry(options = {}) {
  const config = {
    domain: options.domain || env("RELAY_DOMAIN", "haegom.com"),
    dir: path.resolve(options.dir || env("RELAY_DIR", "/var/lib/haegom-relay")),
    publicHost: options.publicHost || env("RELAY_PUBLIC_HOST", ""),
    publicPort: Number(options.publicPort || env("RELAY_PUBLIC_PORT", "443")),
    hostKeyFile: options.hostKeyFile || env("RELAY_HOSTKEY_FILE", "/etc/haegom-relay/host_ed25519.pub"),
    slotBase: Number(options.slotBase || env("RELAY_SLOT_BASE", "20000")),
    slotCount: Number(options.slotCount || env("RELAY_SLOT_COUNT", "30000")),
    // 사무실 하나가 중계 서버 메모리를 5MB 쯤 쓴다 — 서버 크기에 맞춰 정한다
    maxOffices: Number(options.maxOffices || env("RELAY_MAX_OFFICES", "150")),
    holdDays: Number(options.holdDays || env("RELAY_HOLD_DAYS", "90")),
    reload: options.reload === undefined ? env("RELAY_RELOAD", "nginx -s reload") : options.reload,
    now: options.now || (() => Date.now()),
  };
  if (!config.publicHost) config.publicHost = `relay.${config.domain}`;
  fs.mkdirSync(config.dir, { recursive: true });
  const storeFile = path.join(config.dir, "offices.json");

  // ------------------------------------------
  // 저장 — 파일 하나. 바꿀 때마다 통째로 새로 쓰고 이름을 바꿔 끼운다
  // ------------------------------------------
  let data = { offices: {}, held: {} };
  if (fs.existsSync(storeFile)) data = { offices: {}, held: {}, ...JSON.parse(fs.readFileSync(storeFile, "utf8")) };

  function writeAtomic(file, text, mode = 0o644) {
    const temp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(temp, text, { mode });
    fs.renameSync(temp, file);
  }

  /** 열쇠 한 줄이 authorized_keys 에 들어가도 안전한 모양인가 (ed25519 만) */
  function cleanKey(raw) {
    const m = /^ssh-ed25519 ([A-Za-z0-9+/]{68})(?: [^\r\n]*)?$/.exec(String(raw || "").trim());
    if (!m) return null;
    const blob = Buffer.from(m[1], "base64");
    // string "ssh-ed25519" + string(32바이트 열쇠)
    if (blob.length !== 51 || blob.readUInt32BE(0) !== 11 || blob.subarray(4, 15).toString() !== "ssh-ed25519" || blob.readUInt32BE(15) !== 32) return null;
    return { line: `ssh-ed25519 ${m[1]}`, raw: blob.subarray(19) };
  }
  const fingerprint = (keyLine) => crypto.createHash("sha256").update(Buffer.from(keyLine.split(" ")[1], "base64")).digest("base64").replace(/=+$/, "");

  /** 중계가 읽는 두 파일을 저장된 내용 그대로 다시 만든다 */
  function writeRelayFiles() {
    const offices = Object.values(data.offices).filter(entitled).sort((a, b) => a.slot - b.slot);
    const keys = offices.map((o) => `restrict,port-forwarding,permitlisten="127.0.0.1:${o.slot}" ${o.key}`);
    const map = offices.map((o) => `${o.name}.${config.domain} 127.0.0.1:${o.slot};`);
    writeAtomic(path.join(config.dir, "authorized_keys"), keys.join("\n") + (keys.length ? "\n" : ""), 0o644);
    writeAtomic(path.join(config.dir, "tenants.map"), map.join("\n") + (map.length ? "\n" : ""), 0o644);
  }

  let reloading = Promise.resolve();
  function reloadRelay() {
    if (!config.reload) return Promise.resolve();
    if (typeof config.reload === "function") return Promise.resolve(config.reload());
    const [command, ...args] = config.reload.split(/\s+/);
    reloading = reloading.then(
      () =>
        new Promise((resolve) => {
          execFile(command, args, { timeout: 15000 }, (err, stdout, stderr) => {
            if (err) console.error(`[registry] 중계 설정을 다시 읽히지 못했어요: ${String(stderr || err.message).trim()}`);
            resolve();
          });
        })
    );
    return reloading;
  }

  async function commit() {
    writeAtomic(storeFile, JSON.stringify(data, null, 1), 0o600);
    writeRelayFiles();
    await reloadRelay();
  }

  // ------------------------------------------
  // 결제가 들어올 자리 — 지금은 등록한 사무실 모두 쓸 수 있다
  // ------------------------------------------
  function entitled(office) {
    return office.plan !== "stopped";
  }

  // ------------------------------------------
  // 이름
  // ------------------------------------------
  function sweepHeld() {
    for (const [name, hold] of Object.entries(data.held)) if (hold.until <= config.now()) delete data.held[name];
  }

  /** 이 이름을 이 열쇠가 가질 수 있나 → null 이면 된다 */
  function whyNot(name, keyLine = null) {
    const problem = names.problemWith(name);
    if (problem) return problem;
    const owner = data.offices[name];
    if (owner) return keyLine && owner.key === keyLine ? null : "taken";
    sweepHeld();
    const hold = data.held[name];
    // 쓰던 주소를 바로 남에게 주지 않는다 — 예전 주인만 되찾을 수 있다
    if (hold && !(keyLine && hold.fingerprint === fingerprint(keyLine))) return "held";
    return null;
  }

  function freeSlot() {
    const used = new Set(Object.values(data.offices).map((o) => o.slot));
    for (let i = 0; i < config.slotCount; i++) {
      const slot = config.slotBase + i;
      if (!used.has(slot)) return slot;
    }
    return null;
  }

  const officeOfKey = (keyLine) => Object.values(data.offices).find((o) => o.key === keyLine) || null;
  const hashCode = (code) => crypto.createHash("sha256").update(`haegom-recovery:${code}`).digest("hex");
  function newRecoveryCode() {
    const letters = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    let code = "";
    for (const b of crypto.randomBytes(20)) code += letters[b % letters.length];
    return code.replace(/(.{5})(?=.)/g, "$1-");
  }

  function relayInfo() {
    let hostKey = "";
    try {
      hostKey = fs.readFileSync(config.hostKeyFile, "utf8").trim().split(/\s+/)[1] || "";
    } catch {
      // 열쇠 파일이 없으면 빈 값 — 사무실 PC 는 열쇠를 모르는 중계에는 붙지 않는다
    }
    return { host: config.publicHost, port: config.publicPort, user: "tunnel", hostKey };
  }
  const view = (office) => ({
    name: office.name,
    address: `${office.name}.${config.domain}`,
    slot: office.slot,
    plan: office.plan,
    active: entitled(office),
    createdAt: office.createdAt,
  });

  class Refused extends Error {
    constructor(status, code) {
      super(code);
      this.status = status;
      this.code = code;
    }
  }

  // ------------------------------------------
  // 하는 일
  // ------------------------------------------
  function check(rawName) {
    const name = names.normalize(rawName);
    const reason = whyNot(name);
    return { name, address: `${name}.${config.domain}`, available: !reason, reason };
  }

  function suggest() {
    for (let i = 0; i < 20; i++) {
      const name = names.randomName();
      if (!whyNot(name)) return { name, address: `${name}.${config.domain}` };
    }
    throw new Refused(503, "try_again");
  }

  async function register(keyLine, rawName) {
    const existing = officeOfKey(keyLine);
    const name = names.normalize(rawName);
    // 같은 PC 가 같은 이름으로 다시 물으면 그대로 돌려준다 (응답을 못 받고 다시 시도한 경우)
    if (existing && existing.name === name) return { office: view(existing), relay: relayInfo(), recoveryCode: null };
    if (existing) throw new Refused(409, "already_registered");
    const reason = whyNot(name, keyLine);
    if (reason) throw new Refused(reason === "taken" || reason === "held" ? 409 : 400, reason);
    if (Object.keys(data.offices).length >= config.maxOffices) throw new Refused(503, "full");
    const slot = freeSlot();
    if (slot === null) throw new Refused(503, "full");
    const recoveryCode = newRecoveryCode();
    const office = { name, key: keyLine, slot, plan: "trial", createdAt: new Date(config.now()).toISOString(), recovery: hashCode(recoveryCode) };
    data.offices[name] = office;
    delete data.held[name];
    await commit();
    return { office: view(office), relay: relayInfo(), recoveryCode };
  }

  function mine(keyLine) {
    const office = officeOfKey(keyLine);
    if (!office) throw new Refused(404, "not_registered");
    return { office: view(office), relay: relayInfo() };
  }

  async function rename(keyLine, rawName) {
    const office = officeOfKey(keyLine);
    if (!office) throw new Refused(404, "not_registered");
    const name = names.normalize(rawName);
    if (name === office.name) return { office: view(office), relay: relayInfo() };
    const reason = whyNot(name, keyLine);
    if (reason) throw new Refused(reason === "taken" || reason === "held" ? 409 : 400, reason);
    const old = office.name;
    delete data.offices[old];
    data.held[old] = { until: config.now() + config.holdDays * 86400000, fingerprint: fingerprint(keyLine) };
    office.name = name;
    office.renamedAt = new Date(config.now()).toISOString();
    data.offices[name] = office;
    delete data.held[name];
    await commit();
    return { office: view(office), relay: relayInfo() };
  }

  async function release(keyLine) {
    const office = officeOfKey(keyLine);
    if (!office) return { released: false };
    delete data.offices[office.name];
    data.held[office.name] = { until: config.now() + config.holdDays * 86400000, fingerprint: fingerprint(keyLine) };
    await commit();
    return { released: true, name: office.name };
  }

  /** PC 가 망가졌을 때 — 되찾기 코드를 아는 새 PC 의 열쇠로 옮긴다 */
  async function recover(newKeyLine, rawName, code) {
    const office = data.offices[names.normalize(rawName)];
    const given = hashCode(String(code || "").trim().toUpperCase());
    const ok = office && office.recovery && crypto.timingSafeEqual(Buffer.from(office.recovery), Buffer.from(given));
    if (!ok) throw new Refused(403, "wrong_recovery_code");
    if (officeOfKey(newKeyLine) && officeOfKey(newKeyLine) !== office) throw new Refused(409, "already_registered");
    const recoveryCode = newRecoveryCode();
    office.key = newKeyLine;
    office.recovery = hashCode(recoveryCode);
    office.recoveredAt = new Date(config.now()).toISOString();
    await commit();
    return { office: view(office), relay: relayInfo(), recoveryCode };
  }

  // ------------------------------------------
  // 서명 확인 — "이 요청은 이 열쇠를 가진 PC 가 지금 보냈다"
  // ------------------------------------------
  const seenSignatures = new Map(); // 같은 요청을 다시 보내는 것(재전송)을 막는다
  function verify(req, bodyText) {
    const key = cleanKey(req.headers["x-haegom-key"]);
    const time = Number(req.headers["x-haegom-time"]);
    const signature = Buffer.from(String(req.headers["x-haegom-signature"] || ""), "base64");
    if (!key || !Number.isFinite(time) || signature.length !== 64) throw new Refused(401, "unsigned");
    if (Math.abs(config.now() - time) > 5 * 60 * 1000) throw new Refused(401, "clock");
    const text = signedText(req.method, req.url.split("?")[0], time, bodyText);
    const publicKey = crypto.createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x: key.raw.toString("base64url") }, format: "jwk" });
    if (!crypto.verify(null, Buffer.from(text), publicKey, signature)) throw new Refused(401, "bad_signature");
    const id = signature.toString("base64");
    for (const [old, at] of seenSignatures) if (config.now() - at > 10 * 60 * 1000) seenSignatures.delete(old);
    if (seenSignatures.has(id)) throw new Refused(401, "replayed");
    seenSignatures.set(id, config.now());
    return key.line;
  }

  // ------------------------------------------
  // 너무 자주 묻는 곳 막기 (주소 하나당)
  // ------------------------------------------
  const hits = new Map();
  function limit(ip, bucket, max, windowMs) {
    const key = `${bucket}:${ip}`;
    const now = config.now();
    const list = (hits.get(key) || []).filter((at) => now - at < windowMs);
    if (list.length >= max) throw new Refused(429, "slow_down");
    list.push(now);
    hits.set(key, list);
    if (hits.size > 50000) hits.clear();
  }

  // ------------------------------------------
  // HTTP
  // ------------------------------------------
  function readBody(req) {
    return new Promise((resolve, reject) => {
      let size = 0;
      const chunks = [];
      req.on("data", (chunk) => {
        size += chunk.length;
        if (size > 8192) {
          reject(new Refused(413, "too_large"));
          req.destroy();
        } else chunks.push(chunk);
      });
      req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
      req.on("error", reject);
    });
  }

  async function handle(req, res) {
    const send = (status, body) => {
      res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
      res.end(JSON.stringify(body));
    };
    try {
      // 앞단 nginx 가 적어 준 방문자 주소 (이 서버는 127.0.0.1 에서만 듣는다)
      const ip = String(req.headers["x-real-ip"] || req.socket.remoteAddress || "");
      const url = req.url.split("?")[0];
      const bodyText = req.method === "GET" ? "" : await readBody(req);
      let body = {};
      if (bodyText) {
        try {
          body = JSON.parse(bodyText);
        } catch {
          throw new Refused(400, "bad_json");
        }
      }

      if (req.method === "GET" && url === "/healthz") return send(200, { ok: true, domain: config.domain, offices: Object.keys(data.offices).length });
      if (req.method === "GET" && url === "/v1/suggest") {
        limit(ip, "check", 60, 60000);
        return send(200, suggest());
      }
      const nameMatch = /^\/v1\/names\/([^/]{1,64})$/.exec(url);
      if (req.method === "GET" && nameMatch) {
        limit(ip, "check", 60, 60000);
        return send(200, check(decodeURIComponent(nameMatch[1])));
      }
      if (req.method === "POST" && url === "/v1/offices") {
        limit(ip, "register", 10, 3600000);
        return send(201, await register(verify(req, bodyText), body.name));
      }
      if (req.method === "GET" && url === "/v1/office") {
        limit(ip, "mine", 120, 60000);
        return send(200, mine(verify(req, bodyText)));
      }
      if (req.method === "POST" && url === "/v1/office/rename") {
        limit(ip, "register", 10, 3600000);
        return send(200, await rename(verify(req, bodyText), body.name));
      }
      if (req.method === "DELETE" && url === "/v1/office") {
        limit(ip, "register", 10, 3600000);
        return send(200, await release(verify(req, bodyText)));
      }
      if (req.method === "POST" && url === "/v1/recover") {
        limit(ip, "recover", 5, 3600000);
        return send(200, await recover(verify(req, bodyText), body.name, body.recoveryCode));
      }
      return send(404, { error: "not_found" });
    } catch (err) {
      if (err instanceof Refused) return send(err.status, { error: err.code });
      console.error("[registry]", err);
      return send(500, { error: "server_error" });
    }
  }

  writeRelayFiles(); // 켤 때 저장된 내용으로 한 번 맞춘다
  return { handle, check, suggest, register, mine, rename, release, recover, config, internals: { cleanKey, data: () => data, limit } };
}

/** 서명하는 글 — 사무실 PC 와 등록 서버가 똑같이 만든다 */
function signedText(method, pathName, time, bodyText) {
  const digest = crypto.createHash("sha256").update(bodyText || "").digest("hex");
  return `haegom-relay-v1\n${String(method).toUpperCase()}\n${pathName}\n${time}\n${digest}`;
}

if (require.main === module) {
  const registry = createRegistry();
  const port = Number(env("REGISTRY_PORT", "8787"));
  const host = env("REGISTRY_HOST", "127.0.0.1");
  http.createServer(registry.handle).listen(port, host, () => {
    console.log(`[registry] ${registry.config.domain} 주소 등록 서버 → http://${host}:${port} (자료: ${registry.config.dir})`);
  });
}

module.exports = { createRegistry, signedText };
