// ==========================================
// 사무실 밖 접속 점검 — npm run outside:check
//   1부: 등록 서버의 규칙 (이름 · 서명 · 주인 확인 · 되찾기) — 어디서나 돈다
//   2부: 끝에서 끝까지 — 진짜 nginx · sshd · 시험용 발급 기관(Pebble)을 이 PC 에 세우고
//        해곰이 등록 → 중계에 연결 → 인증서 받기 → 밖에서 https 로 들어오기까지.
//        (nginx · sshd · pebble 이 없거나 root 가 아니면 2부는 건너뛴다. PEBBLE_BIN 으로 위치를 알려 준다)
// ==========================================
const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");
const https = require("https");
const dgram = require("dgram");
const crypto = require("crypto");
const assert = require("assert");
const { spawn, spawnSync } = require("child_process");

process.env.HAEGOM_DESKTOP = "1";

// 암호화 저장소 대신 — 점검에서는 DB 의 열쇠가 없다
const secretsPath = require.resolve("../lib/secrets");
require.cache[secretsPath] = {
  id: secretsPath,
  filename: secretsPath,
  loaded: true,
  exports: {
    encryptSecret: (plain) => (plain ? `enc:test:${Buffer.from(String(plain)).toString("base64")}` : ""),
    decryptSecret: (value) => (value && value.startsWith("enc:test:") ? Buffer.from(value.slice(9), "base64").toString() : value || ""),
  },
};

const { createRegistry, signedText } = require("../../relay/registry");
const relayNames = require("../../relay/names");
const { utils } = require("ssh2");

let passed = 0;
let failed = 0;
async function check(name, fn) {
  try {
    const result = await fn();
    if (result !== undefined && result !== true) throw new Error(`기대와 달라요: ${JSON.stringify(result)}`);
    passed += 1;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    failed += 1;
    console.log(`  ✗ ${name} — ${err.message}`);
  }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 20000, step = 150) {
  const end = Date.now() + ms;
  for (;;) {
    const value = await fn();
    if (value) return value;
    if (Date.now() > end) return null;
    await sleep(step);
  }
}

function memoryDocuments() {
  const docs = new Map();
  return {
    get: (key, fallback = null) => (docs.has(key) ? docs.get(key) : fallback),
    mutate: async (key, fn, options = {}) => {
      // 진짜 저장소와 같게: 초안을 넘기고, 그 자리에서 고친 초안을 저장한다 (돌려준 값은 저장하지 않는다)
      const draft = JSON.parse(JSON.stringify(docs.has(key) ? docs.get(key) : options.fallback));
      const result = await fn(draft);
      docs.set(key, draft);
      return result;
    },
    set: async (key, value) => void docs.set(key, value),
  };
}

function newKey() {
  const pair = utils.generateKeyPairSync("ed25519");
  const parsed = utils.parseKey(pair.private);
  return { parsed, privateText: pair.private, line: `ssh-ed25519 ${parsed.getPublicSSH().toString("base64")}` };
}

/** 등록 서버에 서명해서 묻는다 (해곰이 하는 것과 같은 방식으로, 따로 짠 것) */
function call(registry, key, method, url, body, { time = Date.now(), tamper = false } = {}) {
  return new Promise((resolve) => {
    const text = body ? JSON.stringify(body) : "";
    const headers = { "x-real-ip": "198.51.100.7" };
    if (key) {
      headers["x-haegom-key"] = key.line;
      headers["x-haegom-time"] = String(time);
      headers["x-haegom-signature"] = Buffer.from(key.parsed.sign(Buffer.from(signedText(method, url, time, text)))).toString("base64");
    }
    const sent = tamper ? text.replace(/"name":"[^"]*"/, '"name":"stolen-name"') : text;
    const { Readable } = require("stream");
    const req = Readable.from(sent ? [Buffer.from(sent)] : []);
    Object.assign(req, { method, url, headers, socket: { remoteAddress: "127.0.0.1" } });
    const res = {
      writeHead(status) {
        this.status = status;
      },
      end(payload) {
        resolve({ status: this.status, body: JSON.parse(payload) });
      },
    };
    registry.handle(req, res);
  });
}

async function partOne() {
  console.log("1부 — 등록 서버의 규칙");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "haegom-registry-"));
  let clock = Date.now();
  let reloads = 0;
  const registry = createRegistry({ domain: "relay.test", dir, hostKeyFile: path.join(dir, "none.pub"), reload: () => void (reloads += 1), now: () => clock, holdDays: 90 });
  const a = newKey();
  const b = newKey();

  await check("이름 규칙: 짧은 것 · 한글 · 하이픈 · 우리 이름 · 남의 회사 이름을 막는다", () => {
    const why = (n) => relayNames.problemWith(n);
    assert.strictEqual(why("ab"), "too_short");
    assert.strictEqual(why("한빛상사"), "bad_characters");
    assert.strictEqual(why("Hanbit"), "bad_characters");
    assert.strictEqual(why("-hanbit"), "bad_hyphen");
    assert.strictEqual(why("han--bit"), "bad_hyphen");
    assert.strictEqual(why("12345"), "only_digits");
    assert.strictEqual(why("admin"), "reserved");
    assert.strictEqual(why("api"), "reserved");
    assert.strictEqual(why("samsung"), "brand");
    assert.strictEqual(why("naver-support"), "brand");
    assert.strictEqual(why("hanbit"), null);
    assert.strictEqual(why("hanbit-salon2"), null);
    assert.strictEqual(why(relayNames.randomName()), null);
  });

  await check("서명 없이는 등록할 수 없다", async () => (await call(registry, null, "POST", "/v1/offices", { name: "hanbit" })).status === 401 || "받아 줬다");

  let recoveryCode = "";
  await check("등록하면 자리와 되찾기 코드를 주고, 중계가 읽는 두 파일에 반영된다", async () => {
    const r = await call(registry, a, "POST", "/v1/offices", { name: "hanbit" });
    assert.strictEqual(r.status, 201);
    assert.strictEqual(r.body.office.address, "hanbit.relay.test");
    assert.ok(r.body.office.slot >= 20000);
    assert.match(r.body.recoveryCode, /^[A-Z2-9]{5}(-[A-Z2-9]{5}){3}$/);
    recoveryCode = r.body.recoveryCode;
    const keys = fs.readFileSync(path.join(dir, "authorized_keys"), "utf8");
    assert.ok(keys.includes(`restrict,port-forwarding,permitlisten="127.0.0.1:${r.body.office.slot}" ${a.line}`));
    assert.ok(fs.readFileSync(path.join(dir, "tenants.map"), "utf8").includes(`hanbit.relay.test 127.0.0.1:${r.body.office.slot};`));
    assert.strictEqual(reloads, 1);
    assert.ok(!fs.readFileSync(path.join(dir, "offices.json"), "utf8").includes(recoveryCode), "되찾기 코드가 그대로 저장됐다");
  });

  await check("같은 PC 가 같은 이름으로 다시 물으면 그대로 돌려준다 (코드는 다시 안 준다)", async () => {
    const r = await call(registry, a, "POST", "/v1/offices", { name: "hanbit" });
    return (r.status === 201 && r.body.recoveryCode === null) || r;
  });

  await check("남이 쓰는 이름은 못 가진다 · 확인에도 '쓰는 중' 으로 나온다", async () => {
    assert.strictEqual((await call(registry, b, "POST", "/v1/offices", { name: "hanbit" })).body.error, "taken");
    const c = await call(registry, null, "GET", "/v1/names/hanbit");
    assert.deepStrictEqual([c.body.available, c.body.reason], [false, "taken"]);
    assert.strictEqual((await call(registry, null, "GET", "/v1/names/daehan")).body.available, true);
  });

  await check("서명한 뒤 내용을 바꾸면 거절 · 같은 요청을 다시 보내도 거절 · 시계가 크게 다르면 거절", async () => {
    assert.strictEqual((await call(registry, b, "POST", "/v1/offices", { name: "daehan" }, { tamper: true })).body.error, "bad_signature");
    const time = Date.now();
    const first = await call(registry, a, "GET", "/v1/office", null, { time });
    assert.strictEqual(first.status, 200);
    assert.strictEqual((await call(registry, a, "GET", "/v1/office", null, { time })).body.error, "replayed");
    assert.strictEqual((await call(registry, a, "GET", "/v1/office", null, { time: Date.now() - 3600000 })).body.error, "clock");
  });

  await check("열쇠 자리에 다른 글을 끼워 넣을 수 없다 (authorized_keys 를 더럽히지 못한다)", () => {
    const clean = registry.internals.cleanKey;
    assert.strictEqual(clean(`${a.line}\nssh-ed25519 AAAA evil`), null);
    assert.strictEqual(clean(`command="sh" ${a.line}`), null);
    assert.strictEqual(clean("ssh-rsa AAAAB3NzaC1yc2E"), null);
    assert.strictEqual(clean(`${a.line} comment`).line, a.line);
  });

  await check("이름을 바꾸면 예전 이름은 90일 동안 남에게 안 주고, 예전 주인은 되찾을 수 있다", async () => {
    const r = await call(registry, a, "POST", "/v1/office/rename", { name: "hanbit-salon" });
    assert.strictEqual(r.body.office.address, "hanbit-salon.relay.test");
    assert.strictEqual((await call(registry, b, "POST", "/v1/offices", { name: "hanbit" })).body.error, "held");
    assert.ok(!fs.readFileSync(path.join(dir, "tenants.map"), "utf8").includes("hanbit.relay.test"));
    const back = await call(registry, a, "POST", "/v1/office/rename", { name: "hanbit" });
    assert.strictEqual(back.body.office.name, "hanbit");
    clock += 91 * 86400000;
    assert.strictEqual((await call(registry, b, "POST", "/v1/offices", { name: "hanbit-salon" }, { time: clock })).status, 201);
  });

  await check("PC 하나는 주소 하나만", async () => (await call(registry, b, "POST", "/v1/offices", { name: "second-one" }, { time: clock })).body.error === "already_registered" || "둘을 줬다");

  await check("되찾기: 코드가 틀리면 거절, 맞으면 새 PC 의 열쇠로 옮기고 예전 열쇠는 못 쓴다", async () => {
    const fresh = newKey();
    assert.strictEqual((await call(registry, fresh, "POST", "/v1/recover", { name: "hanbit", recoveryCode: "AAAAA-AAAAA-AAAAA-AAAAA" }, { time: clock })).body.error, "wrong_recovery_code");
    const r = await call(registry, fresh, "POST", "/v1/recover", { name: "hanbit", recoveryCode }, { time: clock });
    assert.strictEqual(r.status, 200);
    assert.notStrictEqual(r.body.recoveryCode, recoveryCode);
    const keys = fs.readFileSync(path.join(dir, "authorized_keys"), "utf8");
    assert.ok(keys.includes(fresh.line) && !keys.includes(a.line));
    assert.strictEqual((await call(registry, a, "GET", "/v1/office", null, { time: clock })).body.error, "not_registered");
    assert.strictEqual((await call(registry, fresh, "POST", "/v1/recover", { name: "hanbit", recoveryCode }, { time: clock + 1 })).body.error, "wrong_recovery_code");
  });

  await check("너무 자주 물으면 쉬게 한다 (등록은 한 시간에 10번)", async () => {
    let last;
    for (let i = 0; i < 12; i++) last = await call(registry, null, "POST", "/v1/offices", { name: "x" }, {});
    return last.body.error === "slow_down" || last.body;
  });

  await check("서버를 껐다 켜도 등록이 남아 있다", () => {
    const again = createRegistry({ domain: "relay.test", dir, reload: () => {}, now: () => clock });
    return again.check("hanbit").reason === "taken" || again.check("hanbit");
  });
}

// ------------------------------------------
// 2부 — 진짜 nginx · sshd · Pebble
// ------------------------------------------
function findPebble() {
  const candidates = [process.env.PEBBLE_BIN, "/home/claude/relay-spike/bin/pebble-linux-amd64/linux/amd64/pebble", "/usr/local/bin/pebble"].filter(Boolean);
  return candidates.find((file) => fs.existsSync(file)) || null;
}
const has = (bin) => spawnSync("which", [bin]).status === 0;

/** 모든 이름을 127.0.0.1 로 답하는 작은 DNS — 발급 기관이 시험 주소를 찾아오게 */
function fakeDns(port) {
  const socket = dgram.createSocket("udp4");
  socket.on("message", (msg, from) => {
    let p = 12;
    while (msg[p]) p += msg[p] + 1;
    const qtype = msg.readUInt16BE(p + 1);
    const question = msg.subarray(12, p + 5);
    const header = Buffer.from(msg.subarray(0, 12));
    header.writeUInt16BE(0x8180, 2);
    header.writeUInt16BE(qtype === 1 ? 1 : 0, 6);
    header.writeUInt16BE(0, 8);
    header.writeUInt16BE(0, 10);
    const answer = qtype === 1 ? Buffer.from([0xc0, 0x0c, 0, 1, 0, 1, 0, 0, 0, 5, 0, 4, 127, 0, 0, 1]) : Buffer.alloc(0);
    socket.send(Buffer.concat([header, question, answer]), from.port, from.address);
  });
  return new Promise((resolve) => socket.bind(port, "127.0.0.1", () => resolve(socket)));
}

function visit(port, name, { pathName = "/", host = name, ca = null, headers = {} } = {}) {
  return new Promise((resolve) => {
    const req = https.request({ host: "127.0.0.1", port, servername: name, path: pathName, headers: { Host: host, ...headers }, ca, rejectUnauthorized: Boolean(ca), agent: false, timeout: 8000 }, (res) => {
      let text = "";
      res.on("data", (c) => (text += c));
      res.on("end", () => resolve({ status: res.statusCode, text, headers: res.headers, cert: res.socket.getPeerCertificate() }));
    });
    req.on("timeout", () => req.destroy(new Error("timeout")));
    req.on("error", (err) => resolve({ error: err.code || err.message }));
    req.end();
  });
}

async function partTwo() {
  const pebble = findPebble();
  const root = process.getuid && process.getuid() === 0;
  if (!pebble || !has("nginx") || !has("sshd") || !root || spawnSync("id", ["tunnel"]).status !== 0) {
    console.log("2부 — 건너뜀 (nginx · sshd · pebble · root · tunnel 계정이 모두 있어야 해요)");
    return;
  }
  console.log("2부 — 끝에서 끝까지 (nginx · sshd · Pebble)");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "haegom-relay-"));
  fs.chmodSync(dir, 0o755);
  const P = { front: 18443, sshIn: 12223, sshd: 12222, api: 18787, acme: 14100, acmeAdmin: 15100, dns: 18053 };
  const children = [];
  const run = (command, args, options = {}) => {
    const child = spawn(command, args, { stdio: ["ignore", fs.openSync(path.join(dir, `${path.basename(command)}.log`), "a"), fs.openSync(path.join(dir, `${path.basename(command)}.log`), "a")], ...options });
    children.push(child);
    return child;
  };
  let dns;
  let apiServer;
  const outside = require("./outsideAccess");
  try {
    // 중계 — 저장소의 틀(relay/*.template)을 그대로 쓰고 포트와 경로만 시험용으로 바꾼다
    spawnSync("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-f", path.join(dir, "host_ed25519")]);
    const relayDir = path.join(__dirname, "../../relay");
    let nginxConf = fs.readFileSync(path.join(relayDir, "nginx.conf.template"), "utf8");
    nginxConf = nginxConf.slice(0, nginxConf.indexOf("\nhttp {")); // 등록 서버 앞단(인증서가 필요하다)은 뺀다
    nginxConf = nginxConf
      .replace("load_module modules/ngx_stream_module.so;", fs.existsSync("/usr/lib/nginx/modules/ngx_stream_module.so") ? "load_module /usr/lib/nginx/modules/ngx_stream_module.so;" : "")
      .replace("user www-data;", "")
      .replace("pid /run/nginx.pid;", `pid ${dir}/nginx.pid;\nerror_log ${dir}/nginx-error.log;`)
      .replace("/var/log/nginx/relay.log", `${dir}/relay.log`)
      .replace(/__DIR__/g, dir)
      .replace(/__DOMAIN__/g, "relay.test")
      .replace("listen 443;", `listen ${P.front};`)
      .replace("    listen [::]:443;\n", "")
      .replace(/127\.0\.0\.1:2223/g, `127.0.0.1:${P.sshIn}`)
      .replace("127.0.0.1:2222", `127.0.0.1:${P.sshd}`);
    fs.writeFileSync(path.join(dir, "nginx.conf"), nginxConf);
    const sshdConf = fs
      .readFileSync(path.join(relayDir, "sshd_config.template"), "utf8")
      .replace("Port 2222", `Port ${P.sshd}`)
      .replace("/etc/haegom-relay/host_ed25519", path.join(dir, "host_ed25519"))
      .replace("/run/haegom-relay-sshd.pid", path.join(dir, "sshd.pid"))
      .replace(/__DIR__/g, dir);
    fs.writeFileSync(path.join(dir, "sshd_config"), sshdConf);

    const registry = createRegistry({
      domain: "relay.test",
      dir,
      publicHost: "127.0.0.1",
      publicPort: P.front,
      hostKeyFile: path.join(dir, "host_ed25519.pub"),
      reload: () => void spawnSync("nginx", ["-s", "reload", "-c", path.join(dir, "nginx.conf")]),
    });
    apiServer = http.createServer(registry.handle);
    await new Promise((r) => apiServer.listen(P.api, "127.0.0.1", r));
    fs.mkdirSync("/run/sshd", { recursive: true });
    run("/usr/sbin/sshd", ["-D", "-e", "-f", path.join(dir, "sshd_config")]);
    const nginxTest = spawnSync("nginx", ["-t", "-c", path.join(dir, "nginx.conf")]);
    await check("저장소의 nginx · sshd 틀이 그대로 뜬다", () => nginxTest.status === 0 || String(nginxTest.stderr).slice(-300));
    run("nginx", ["-c", path.join(dir, "nginx.conf"), "-g", "daemon off;"]);

    // 시험용 발급 기관
    dns = await fakeDns(P.dns);
    const spike = path.dirname(path.dirname(path.dirname(path.dirname(path.dirname(pebble)))));
    const pebbleCert = fs.existsSync(path.join(spike, "pebble/cert.pem")) ? path.join(spike, "pebble") : null;
    if (!pebbleCert) throw new Error("Pebble 의 인증서(pebble/cert.pem)를 찾지 못했어요");
    fs.writeFileSync(
      path.join(dir, "pebble.json"),
      JSON.stringify({ pebble: { listenAddress: `127.0.0.1:${P.acme}`, managementListenAddress: `127.0.0.1:${P.acmeAdmin}`, certificate: path.join(pebbleCert, "cert.pem"), privateKey: path.join(pebbleCert, "key.pem"), httpPort: 5002, tlsPort: P.front, ocspResponderURL: "", externalAccountBindingRequired: false } })
    );
    run(pebble, ["-config", path.join(dir, "pebble.json"), "-dnsserver", `127.0.0.1:${P.dns}`], { env: { ...process.env, PEBBLE_VA_NOSLEEP: "1", PEBBLE_WFE_NONCEREJECT: "0" } });
    await until(() => new Promise((r) => https.get({ host: "127.0.0.1", port: P.acme, path: "/dir", rejectUnauthorized: false }, (res) => r(res.statusCode === 200)).on("error", () => r(false))), 10000);
    const rootCa = await new Promise((resolve) => https.get({ host: "127.0.0.1", port: P.acmeAdmin, path: "/roots/0", rejectUnauthorized: false }, (res) => {
      let t = "";
      res.on("data", (c) => (t += c));
      res.on("end", () => resolve(t));
    }));

    process.env.HAEGOM_RELAY_API = `http://127.0.0.1:${P.api}`;
    process.env.HAEGOM_ACME_DIRECTORY = `https://127.0.0.1:${P.acme}/dir`;
    process.env.HAEGOM_ACME_CA = path.join(pebbleCert, "cert.pem"); // 시험용 발급 기관의 자기 서명 인증서

    // 해곰 대신 서 있는 작은 앱 — 무엇을 봤는지 그대로 돌려준다
    const app = (req, res) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ outside: req.haegomOutside === true, ip: req.socket.remoteAddress, forwarded: req.headers["x-forwarded-for"] || null, encrypted: req.socket.encrypted === true }));
    };
    const documents = memoryDocuments();
    await outside.start(app, { documents });

    await check("켜기 전: 꺼져 있고, 이름을 물으면 쓸 수 있는지 알려 준다", async () => {
      assert.strictEqual(outside.status().stage, "off");
      assert.deepStrictEqual((({ available, message }) => [available, message])(await outside.checkName("Hanbit")), [true, "쓸 수 있어요."]);
      assert.strictEqual((await outside.checkName("samsung")).available, false);
    });

    let recoveryCode;
    await check("켜면: 등록 → 중계에 연결 → 인증서까지 받아 '준비됨' 이 된다", async () => {
      const result = await outside.enable({ name: "hanbit" });
      recoveryCode = result.recoveryCode;
      assert.strictEqual(result.address, "hanbit.relay.test");
      assert.ok(recoveryCode);
      const ready = await until(() => outside.status().stage === "ready", 30000);
      return Boolean(ready) || outside.status();
    });

    await check("밖에서 https 로 들어오면 해곰이 답한다 — 믿을 수 있는 인증서, 방문자 주소, 밖에서 왔다는 표시", async () => {
      const r = await visit(P.front, "hanbit.relay.test", { ca: rootCa, headers: { "X-Forwarded-For": "1.2.3.4" } });
      assert.strictEqual(r.status, 200, JSON.stringify(r));
      const seen = JSON.parse(r.text);
      assert.deepStrictEqual(seen, { outside: true, ip: "127.0.0.1", forwarded: null, encrypted: true });
      assert.ok(String(r.cert.subjectaltname).includes("DNS:hanbit.relay.test"));
      assert.ok(r.headers["strict-transport-security"]);
    });

    await check("다른 이름(Host)을 붙여 오면 받지 않는다 · 등록 안 된 주소는 연결이 닫힌다", async () => {
      assert.strictEqual((await visit(P.front, "hanbit.relay.test", { host: "evil.example.com" })).status, 421);
      assert.ok((await visit(P.front, "nobody.relay.test")).error);
    });

    await check("비밀은 암호화해서, 중계 쪽에는 공개 열쇠만", () => {
      const doc = documents.get(outside.DOC);
      assert.ok(doc.tunnelKey.startsWith("enc:") && doc.certKey.startsWith("enc:") && doc.acmeAccountKey.startsWith("enc:"));
      const relayFiles = ["offices.json", "authorized_keys", "tenants.map"].map((f) => fs.readFileSync(path.join(dir, f), "utf8")).join("\n");
      assert.ok(!relayFiles.includes("PRIVATE KEY"));
      assert.ok(!relayFiles.includes(recoveryCode));
    });

    await check("다른 사무실의 열쇠로는 이 사무실의 자리를 열 수 없다", async () => {
      const other = newKey();
      const reg = await call(registry, other, "POST", "/v1/offices", { name: "daehan" });
      assert.strictEqual(reg.status, 201);
      const { Client } = require("ssh2");
      const mine = documents.get(outside.DOC).slot;
      const result = await new Promise((resolve) => {
        const conn = new Client();
        conn.on("ready", () => conn.forwardIn("127.0.0.1", mine, (err) => (conn.end(), resolve(err ? "refused" : "opened"))));
        conn.on("error", (err) => resolve(`error:${err.message}`));
        conn.connect({ host: "127.0.0.1", port: P.front, username: "tunnel", privateKey: other.privateText, readyTimeout: 8000 });
      });
      return result === "refused" || result;
    });

    await check("중계가 끊겼다 다시 켜지면 스스로 다시 붙는다 (인증서는 다시 받지 않는다)", async () => {
      const certBefore = documents.get(outside.DOC).certAt;
      spawnSync("nginx", ["-s", "stop", "-c", path.join(dir, "nginx.conf")]);
      await until(() => !outside.internals.state.connected, 30000);
      assert.notStrictEqual(outside.status().stage, "ready");
      await sleep(500);
      run("nginx", ["-c", path.join(dir, "nginx.conf"), "-g", "daemon off;"]);
      const back = await until(async () => outside.status().stage === "ready" && (await visit(P.front, "hanbit.relay.test", { ca: rootCa })).status === 200, 60000, 500);
      assert.ok(back, JSON.stringify(outside.status()));
      assert.strictEqual(documents.get(outside.DOC).certAt, certBefore);
    });

    await check("이름을 바꾸면 새 주소로 인증서를 다시 받고, 예전 주소는 닫힌다", async () => {
      const result = await outside.enable({ name: "hanbit-salon" });
      assert.strictEqual(result.address, "hanbit-salon.relay.test");
      assert.ok(await until(() => outside.status().stage === "ready", 30000), JSON.stringify(outside.status()));
      assert.strictEqual((await visit(P.front, "hanbit-salon.relay.test", { ca: rootCa })).status, 200);
      assert.ok((await visit(P.front, "hanbit.relay.test")).error);
    });

    await check("끄면 밖에서 안 열리고, 다시 켜면 같은 주소로 열린다 (인증서도 그대로)", async () => {
      await outside.disable();
      assert.strictEqual(outside.status().stage, "off");
      assert.ok(await until(async () => Boolean((await visit(P.front, "hanbit-salon.relay.test")).error), 10000));
      await outside.enable({});
      assert.ok(await until(async () => (await visit(P.front, "hanbit-salon.relay.test", { ca: rootCa })).status === 200, 20000, 300));
    });

    await check("주소까지 돌려주면 등록이 지워지고, 그 이름은 남이 바로 못 가진다", async () => {
      await outside.disable({ release: true });
      assert.strictEqual(outside.status().address, null);
      assert.ok(!fs.readFileSync(path.join(dir, "tenants.map"), "utf8").includes("hanbit-salon"));
      assert.strictEqual(registry.check("hanbit-salon").reason, "held");
    });
  } finally {
    await outside.stop().catch(() => {});
    spawnSync("nginx", ["-s", "stop", "-c", path.join(dir, "nginx.conf")]);
    for (const child of children) child.kill("SIGTERM");
    if (dns) dns.close();
    if (apiServer) apiServer.close();
  }
}

(async () => {
  await partOne();
  await partTwo();
  console.log(`\n사무실 밖 접속 점검: ${passed}/${passed + failed} 통과`);
  process.exit(failed ? 1 : 0);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
