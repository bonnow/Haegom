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
//   결제는 billing.js (Polar 구독). 열쇠가 없으면 결제 없이 누구나 쓴다 (시험용).
//
//   의존하는 패키지 없음 (Node 기본 모듈만).
// ==========================================
const fs = require("fs");
const path = require("path");
const http = require("http");
const crypto = require("crypto");
const { execFile } = require("child_process");
const names = require("./names");
const { createBilling } = require("./billing");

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
  // 사무실마다 바뀌지 않는 번호 — 결제 쪽 고객 번호로 쓴다 (이름은 바꿀 수 있다)
  const newId = () => `ofc_${crypto.randomBytes(12).toString("hex")}`;
  for (const office of Object.values(data.offices)) if (!office.id) office.id = newId();
  const billing = options.billing || createBilling({ now: config.now });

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
  // 쓸 수 있는 사무실인가 — 구독이 있거나, 써 보는 기간 안이거나 (billing.js)
  //   plan: "trial"(기본) · "stopped"(우리가 손으로 멈춤). 돈을 냈는지는 paid 에 따로 둔다
  // ------------------------------------------
  function standing(office) {
    if (office.plan === "stopped") return "stopped";
    if (!billing.enabled) return "free"; // 결제를 켜지 않은 서버
    if (office.paid) return "active";
    return new Date(billing.trialEnds(office)).getTime() > config.now() ? "trial" : "expired";
  }
  function entitled(office) {
    const s = standing(office);
    return s === "free" || s === "active" || s === "trial";
  }

  const officeOfId = (id) => Object.values(data.offices).find((o) => o.id === id) || null;

  /** Polar 에 물어서 이 사무실의 결제 상태를 맞춘다. 바뀌었으면 중계 파일도 다시 쓴다 */
  async function refreshPayment(office) {
    if (!billing.enabled) return false;
    const before = `${Boolean(office.paid)}|${office.paidUntil || ""}|${Boolean(office.cancels)}|${entitled(office)}`;
    if (office.licenseKey) {
      // 코드로 붙은 사무실 — 그 코드가 살아 있는지 묻는다
      const lic = await billing.licenseOf(office.licenseKey);
      office.paid = lic.valid;
      office.paidUntil = lic.until || null;
      office.cancels = false;
      if (lic.customerId) office.customerId = lic.customerId;
    } else if (billing.config.productId) {
      const state = await billing.stateOf(office.id);
      office.paid = state.paid;
      office.paidUntil = state.until || null;
      office.cancels = Boolean(state.cancels);
    } else {
      office.paid = false;
      office.paidUntil = null;
    }
    office.paymentCheckedAt = new Date(config.now()).toISOString();
    const changed = before !== `${Boolean(office.paid)}|${office.paidUntil || ""}|${Boolean(office.cancels)}|${entitled(office)}`;
    if (changed) await commit();
    return changed;
  }

  /**
   * 해곰 Pro 코드를 이 사무실에 붙인다.
   *   코드 하나는 사무실 하나에만 — 다른 사무실이 쓰고 있으면 거절한다 (PC 를 바꿀 때는 되찾기로 사무실째 옮긴다).
   */
  async function applyLicense(keyLine, rawKey) {
    const office = officeOfKey(keyLine);
    if (!office) throw new Refused(404, "not_registered");
    if (!billing.enabled) throw new Refused(409, "billing_off");
    if (office.plan === "stopped") throw new Refused(403, "stopped");
    const key = String(rawKey || "").trim();
    if (key.length < 8 || key.length > 200 || /\s/.test(key)) throw new Refused(400, "license_invalid");
    const other = Object.values(data.offices).find((o) => o !== office && o.licenseKey === key);
    if (other) throw new Refused(409, "license_in_use");
    const lic = await billing.licenseOf(key);
    if (!lic.valid) throw new Refused(400, lic.reason === "revoked" || lic.reason === "expired" ? "license_ended" : "license_invalid");
    office.licenseKey = key;
    office.customerId = lic.customerId || null;
    office.paid = true;
    office.paidUntil = lic.until || null;
    office.cancels = false;
    office.paymentCheckedAt = new Date(config.now()).toISOString();
    await commit();
    return mine(keyLine);
  }

  /**
   * 주소를 정하기 전에 코드부터 확인한다 (해곰은 Pro 를 산 뒤에만 Pro 기능을 보여 준다).
   *   아무것도 붙이지 않는다 — 살아 있는 코드인지, 남이 쓰고 있지 않은지만 말해 준다.
   */
  async function checkLicense(keyLine, rawKey) {
    if (!billing.enabled) throw new Refused(409, "billing_off");
    const key = String(rawKey || "").trim();
    if (key.length < 8 || key.length > 200 || /\s/.test(key)) throw new Refused(400, "license_invalid");
    const mineOffice = officeOfKey(keyLine);
    const other = Object.values(data.offices).find((o) => o !== mineOffice && o.licenseKey === key);
    if (other) throw new Refused(409, "license_in_use");
    const lic = await billing.licenseOf(key);
    if (!lic.valid) throw new Refused(400, lic.reason === "revoked" || lic.reason === "expired" ? "license_ended" : "license_invalid");
    return { ok: true, until: lic.until || null };
  }

  /** 결제 화면 주소 */
  async function checkout(keyLine) {
    const office = officeOfKey(keyLine);
    if (!office) throw new Refused(404, "not_registered");
    if (!billing.enabled || !billing.config.productId) throw new Refused(409, "billing_off");
    if (office.plan === "stopped") throw new Refused(403, "stopped");
    return { url: await billing.checkoutUrl(office, `https://api.${config.domain}/paid`) };
  }

  /** Polar 의 알림 — 서명을 보고, 그 사무실의 상태를 Polar 에 다시 묻는다 */
  async function webhook(headers, rawBody, event) {
    if (!billing.verifyWebhook(headers, rawBody)) throw new Refused(401, "bad_signature");
    const customerId = billing.customerIdIn(event);
    const office = officeOfId(billing.officeIdIn(event)) || (customerId ? Object.values(data.offices).find((o) => o.customerId === customerId) || null : null);
    if (!office) return { ok: true, known: false }; // 우리 사무실 이야기가 아니다 (2xx 로 받아야 Polar 가 다시 보내지 않는다)
    await refreshPayment(office);
    return { ok: true, known: true };
  }

  /** 때가 되어 바뀌는 것을 맞춘다: 써 보는 기간이 끝난 사무실을 중계에서 빼고, 알림을 놓쳤을 때를 대비해 하루에 한 번 다시 묻는다 */
  let lastListed = "";
  async function tick() {
    if (!billing.enabled) return;
    for (const office of Object.values(data.offices)) {
      const checked = office.paymentCheckedAt ? new Date(office.paymentCheckedAt).getTime() : 0;
      if (config.now() - checked > 24 * 3600 * 1000) await refreshPayment(office).catch((err) => console.error("[registry] 결제 확인 실패:", office.name, err.message));
    }
    const listed = Object.values(data.offices).filter(entitled).map((o) => o.name).sort().join(",");
    if (listed !== lastListed) {
      lastListed = listed;
      await commit();
    }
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
    // 결제: free(결제 없는 서버) · trial(써 보는 중) · active(구독 중) · expired(써 보는 기간 끝) · stopped
    standing: standing(office),
    ...(billing.enabled
      ? {
          trialEndsAt: billing.trialEnds(office),
          paidUntil: office.paidUntil || null,
          cancels: Boolean(office.cancels),
          // 코드를 넣었는가 · 어느 코드인지 알아볼 끝 네 글자 · 구독하는 웹 페이지
          hasCode: Boolean(office.licenseKey),
          codeHint: office.licenseKey ? office.licenseKey.slice(-4) : null,
          buyUrl: billing.config.buyUrl || null,
        }
      : {}),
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
    const office = { id: newId(), name, key: keyLine, slot, plan: "trial", createdAt: new Date(config.now()).toISOString(), recovery: hashCode(recoveryCode) };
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
  function readBody(req, max = 8192) {
    return new Promise((resolve, reject) => {
      let size = 0;
      const chunks = [];
      req.on("data", (chunk) => {
        size += chunk.length;
        if (size > max) {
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
      // 결제 알림은 고객 · 상품 내용이 통째로 실려 와서 크다
      const bodyText = req.method === "GET" ? "" : await readBody(req, url === "/v1/polar/webhook" ? 512 * 1024 : 8192);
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
      // 이 주소 서비스가 요금을 받는가 · 어디서 구독하는가 (누구나 물을 수 있다)
      if (req.method === "GET" && url === "/v1/info") {
        limit(ip, "check", 60, 60000);
        return send(200, { domain: config.domain, billing: billing.enabled, buyUrl: billing.enabled ? billing.config.buyUrl || null : null, trialDays: billing.enabled ? billing.config.trialDays : 0 });
      }
      if (req.method === "POST" && url === "/v1/license/check") {
        limit(ip, "license", 20, 3600000);
        return send(200, await checkLicense(verify(req, bodyText), body.key));
      }
      if (req.method === "POST" && url === "/v1/office/license") {
        limit(ip, "license", 20, 3600000); // 코드를 마구 넣어 보는 것을 막는다
        return send(200, await applyLicense(verify(req, bodyText), body.key));
      }
      if (req.method === "POST" && url === "/v1/office/checkout") {
        limit(ip, "checkout", 20, 3600000);
        return send(200, await checkout(verify(req, bodyText)));
      }
      // 결제하고 돌아왔을 때 — 지금 바로 Polar 에 다시 물어본다 (알림이 늦을 수 있다)
      if (req.method === "POST" && url === "/v1/office/refresh") {
        limit(ip, "mine", 120, 60000);
        const keyLine = verify(req, bodyText);
        const office = officeOfKey(keyLine);
        if (!office) throw new Refused(404, "not_registered");
        await refreshPayment(office);
        return send(200, mine(keyLine));
      }
      if (req.method === "POST" && url === "/v1/polar/webhook") {
        limit(ip, "webhook", 600, 60000);
        return send(200, await webhook(req.headers, bodyText, body));
      }
      if (req.method === "GET" && url === "/paid") {
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
        return res.end('<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>해곰</title><body style="font-family:system-ui;max-width:420px;margin:18vh auto;padding:0 24px;text-align:center"><h1 style="font-size:1.5rem">결제가 끝났어요</h1><p style="color:#555;line-height:1.6">이 창은 닫고 해곰으로 돌아가 주세요.<br>주소가 켜지기까지 1분쯤 걸릴 수 있어요.</p></body>');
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
  return { handle, check, suggest, register, mine, rename, release, recover, checkout, applyLicense, checkLicense, webhook, tick, billing, config, internals: { cleanKey, data: () => data, limit, standing, refreshPayment } };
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
  console.log(registry.billing.enabled ? `[registry] 결제 켜짐 (Polar ${registry.billing.config.api} · 써 보는 기간 ${registry.billing.config.trialDays}일)` : "[registry] 결제 꺼짐 — POLAR_ACCESS_TOKEN · POLAR_PRODUCT_ID 가 없어요. 등록한 사무실은 모두 쓸 수 있어요.");
  // 10분마다: 써 보는 기간이 끝난 사무실을 빼고, 하루 지난 결제 상태를 다시 묻는다
  setInterval(() => registry.tick().catch((err) => console.error("[registry] tick:", err.message)), 10 * 60 * 1000).unref();
  registry.tick().catch(() => {});
}

module.exports = { createRegistry, signedText };
