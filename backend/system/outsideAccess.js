// ==========================================
// 사무실 밖 접속 — https://회사.haegom.com
//   주인이 "사무실 밖에서도 쓰기" 를 켜면, 이 PC 가 해곰 중계 서버로 먼저 연결을 걸어 둔다.
//   밖에서 그 주소로 들어온 사람은 중계 서버를 거쳐 그 연결을 타고 이 PC 까지 온다.
//   공유기 설정이 필요 없다 (밖에서 안으로 뚫는 것이 아니라 안에서 밖으로 건 연결을 쓴다).
//
//   누가 무엇을 갖나
//     · 이 PC: 터널 열쇠, 인증서와 그 비밀 열쇠. 암호(TLS)는 여기서 풀린다.
//     · 중계 서버: 주소 이름, 이 PC 의 공개 열쇠, 자리 번호. 오가는 내용은 암호문으로만 지나간다.
//
//   어떻게 (실험판 기록: docs/internal 의 relay-spike)
//     1) 등록: 이 PC 가 열쇠를 만들고, 공개 열쇠와 원하는 이름을 등록 서버에 서명해서 보낸다.
//     2) 연결: 중계 서버로 SSH 를 걸고 내 자리(포트 하나)를 연다. 끊기면 다시 건다.
//     3) 인증서: 이 PC 가 직접 받는다 (ACME TLS-ALPN-01 — 발급 기관의 확인도 같은 길로 여기까지 온다).
//     4) 들어온 연결: 방문자 주소(PROXY 머리말)를 읽고 → TLS 를 풀고 → 해곰 앱에 넘긴다.
//
//   지키는 것
//     · 우리가 알려 준 주소(Host)로 온 요청만 받는다.
//     · 방문자가 적어 보낸 전달 머리말은 믿지 않는다. 방문자 주소는 중계가 붙여 준 것만 쓴다.
//     · 밖에서 비밀번호로 들어오려면 2단계 인증이 이미 등록되어 있어야 한다 (auth/routes.js).
//
//   설치 파일로 깐 해곰(HAEGOM_DESKTOP=1)에서만 쓴다.
// ==========================================
const tls = require("tls");
const http = require("http");
const https = require("https");
const crypto = require("crypto");

const DOC = "app.outside";
const RENEW_BEFORE_MS = 30 * 24 * 3600 * 1000; // 끝나기 30일 전부터 새로 받는다
const RENEW_CHECK_MS = 12 * 3600 * 1000;
const CERT_RETRY_MS = 60 * 60 * 1000; // 발급 기관은 실패를 시간당 몇 번만 받아 준다 — 서두르지 않는다

const env = (name, fallback) => (process.env[name] ? process.env[name] : fallback);
const apiBase = () => env("HAEGOM_RELAY_API", "https://api.haegom.com").replace(/\/+$/, "");
const acmeDirectory = () => env("HAEGOM_ACME_DIRECTORY", "https://acme-v02.api.letsencrypt.org/directory");

// ------------------------------------------
// 방문자 주소 — 중계(nginx)가 붙여 준 PROXY v1 머리말 한 줄
// ------------------------------------------
function readProxyHeader(buffer) {
  if (buffer.length < 6) return null; // 더 받아야 안다
  if (buffer.subarray(0, 6).toString("latin1") !== "PROXY ") return { bad: true }; // 중계를 거치면 반드시 있다
  const end = buffer.indexOf("\r\n");
  if (end < 0) return buffer.length > 108 ? { bad: true } : null;
  const parts = buffer.subarray(0, end).toString("latin1").split(" ");
  const ip = parts[2] || "";
  if (!/^[0-9a-fA-F:.]{2,45}$/.test(ip)) return { bad: true };
  return { ip, rest: buffer.subarray(end + 2) };
}

// ------------------------------------------
// TLS 첫 인사(ClientHello) 훑어보기 — 암호를 풀기 전에 이름과 ALPN 만 본다
//   발급 기관의 확인 요청(acme-tls/1)인지 보통 방문자인지 여기서 갈린다
// ------------------------------------------
function peekClientHello(buffer) {
  if (buffer.length < 5) return null;
  if (buffer[0] !== 0x16) return { tls: false };
  const recordLength = buffer.readUInt16BE(3);
  if (recordLength > 16384) return { tls: false };
  if (buffer.length < 5 + recordLength) return null; // 첫 레코드를 다 받을 때까지 기다린다
  try {
    let p = 5;
    if (buffer[p] !== 0x01) return { tls: true, alpn: [], sni: null };
    p += 4; // handshake type + length
    p += 2 + 32; // version + random
    p += 1 + buffer[p]; // session id
    p += 2 + buffer.readUInt16BE(p); // cipher suites
    p += 1 + buffer[p]; // compression
    const end = p + 2 + buffer.readUInt16BE(p);
    p += 2;
    const alpn = [];
    let sni = null;
    while (p + 4 <= end) {
      const type = buffer.readUInt16BE(p);
      const length = buffer.readUInt16BE(p + 2);
      const body = buffer.subarray(p + 4, p + 4 + length);
      if (type === 16) {
        let q = 2;
        while (q < body.length) {
          alpn.push(body.subarray(q + 1, q + 1 + body[q]).toString("latin1"));
          q += 1 + body[q];
        }
      } else if (type === 0 && body.length > 5) {
        sni = body.subarray(5, 5 + body.readUInt16BE(3)).toString("latin1").toLowerCase();
      }
      p += 4 + length;
    }
    return { tls: true, alpn, sni };
  } catch {
    return { tls: true, alpn: [], sni: null };
  }
}

/** 밖에서 들어온 요청을 앱에 넘기기 전에 거른다 */
function guard(app, address) {
  return (req, res) => {
    const host = String(req.headers.host || "").toLowerCase().replace(/:443$/, "");
    if (host !== address()) {
      res.writeHead(421, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store", Connection: "close" });
      return res.end("이 주소로는 해곰을 열 수 없어요.");
    }
    // 이 문 앞의 프록시(중계)는 암호문만 넘긴다 — 방문자가 적어 보낸 전달 머리말은 믿지 않는다
    for (const name of Object.keys(req.headers)) if (name.startsWith("x-forwarded-") || name === "forwarded" || name === "x-real-ip") delete req.headers[name];
    req.haegomOutside = true;
    res.setHeader("Strict-Transport-Security", "max-age=15552000");
    return app(req, res);
  };
}

// ------------------------------------------
// 실행 상태
// ------------------------------------------
const state = {
  app: null,
  documents: null,
  front: null, // 밖에서 온 연결을 앱에 잇는 http 서버 (포트를 열지 않는다)
  conn: null,
  connected: false,
  attempt: 0,
  retryTimer: null,
  renewTimer: null,
  context: null, // 방문자에게 쓰는 인증서
  challenges: new Map(), // 이름 → 발급 기관의 확인 요청에만 보여 주는 인증서
  obtaining: null,
  certRetryAt: 0,
  problem: null, // relay_unreachable | relay_refused | relay_key | certificate_failed
  detail: null,
  sockets: new Set(),
  stopped: true,
  // 구독 상태 (중계 서버가 알려 준 것): { standing, trialEndsAt, paidUntil, cancels, checkedAt }
  billing: null,
  billingTimer: null,
  // 주소 서비스가 알려 준 것: { billing(요금을 받는가), buyUrl, at } — 닿지 못했으면 null
  info: null,
};

const secrets = () => require("../lib/secrets");
function saved() {
  return (state.documents && state.documents.get(DOC, null)) || {};
}
async function save(change, updatedBy = null) {
  // documents.mutate 는 넘겨받은 초안을 "그 자리에서" 고친 것을 저장한다
  return state.documents.mutate(
    DOC,
    (draft) => {
      const next = change({ ...draft });
      for (const key of Object.keys(draft)) delete draft[key];
      Object.assign(draft, next);
    },
    { fallback: {}, updatedBy }
  );
}
const unseal = (value) => (value ? secrets().decryptSecret(value) : "");

function whyUnavailable() {
  if (process.env.HAEGOM_DESKTOP !== "1") return "서버로 설치한 해곰은 세부 설정의 접속 주소와 TLS 로 정해요.";
  if (!state.app) return "해곰이 아직 켜지는 중이에요.";
  // 터널(ssh2)과 인증서(acme-client) 부품이 안 깔려 있으면 "잠시 문제가 생겼어요" 대신 무엇이 없는지 말한다
  //   (저장소를 받아 쓰는 사람이 npm install 을 다시 안 돌렸을 때 — 설치 파일에는 같이 들어 있다)
  const missing = ["ssh2", "acme-client"].filter((name) => {
    try {
      require.resolve(name);
      return false;
    } catch {
      return true;
    }
  });
  if (missing.length) return `사무실 밖 접속에 필요한 부품(${missing.join(", ")})이 설치되어 있지 않아요. 해곰의 backend 폴더에서 npm install 을 한 번 돌리고 해곰을 다시 켜 주세요.`;
  return null;
}

// ------------------------------------------
// 열쇠와 등록 서버
// ------------------------------------------
function tunnelKey(doc = saved()) {
  const { utils } = require("ssh2");
  const parsed = utils.parseKey(unseal(doc.tunnelKey));
  if (parsed instanceof Error) throw new Error("터널 열쇠를 읽지 못했어요.");
  return { parsed, publicLine: `ssh-ed25519 ${parsed.getPublicSSH().toString("base64")}`, privateText: unseal(doc.tunnelKey) };
}

async function ensureKey(updatedBy) {
  if (saved().tunnelKey) return;
  const { utils } = require("ssh2");
  const pair = utils.generateKeyPairSync("ed25519", { comment: "haegom" });
  await save((doc) => ({ ...doc, tunnelKey: secrets().encryptSecret(pair.private) }), updatedBy);
}

const REASONS = {
  too_short: "세 글자 이상으로 정해 주세요.",
  too_long: "서른 글자까지 쓸 수 있어요.",
  bad_characters: "영어 소문자, 숫자, 하이픈(-)만 쓸 수 있어요.",
  bad_hyphen: "하이픈(-)은 가운데에 하나씩만 쓸 수 있어요.",
  only_digits: "숫자만으로는 만들 수 없어요.",
  reserved: "이 이름은 쓸 수 없어요.",
  brand: "다른 회사 이름이 들어 있어서 쓸 수 없어요.",
  taken: "이미 쓰고 있는 이름이에요.",
  held: "얼마 전까지 다른 곳에서 쓰던 이름이라 아직 쓸 수 없어요.",
  already_registered: "이 PC 는 이미 다른 주소로 등록되어 있어요.",
  not_registered: "등록된 주소가 없어요.",
  billing_off: "이 주소 서비스는 결제를 받지 않고 있어요. 그냥 쓰시면 돼요.",
  license_invalid: "맞지 않는 코드예요. 메일로 받은 코드를 그대로 붙여 넣어 주세요.",
  // 우리(해곰 주소 서비스) 쪽 결제 연결이 틀렸다 — 손님의 코드가 틀린 것이 아니다
  billing_setup: "해곰 쪽 결제 확인에 문제가 생겨서 코드를 확인하지 못했어요. 코드가 틀린 것은 아니에요. 잠시 뒤 다시 해 보시고, 계속 안 되면 해곰에 알려 주세요.",
  license_in_use: "이 코드는 이미 다른 곳에서 쓰고 있어요. 코드 하나는 사무실 한 곳에서만 쓸 수 있어요.",
  license_ended: "끝난 구독의 코드예요. 다시 구독하면 같은 코드로 쓸 수 있어요.",
  stopped: "이 주소는 멈춰 있어요. 해곰에 문의해 주세요.",
  wrong_recovery_code: "주소 이름이나 되찾기 코드가 맞지 않아요.",
  full: "지금은 새 주소를 받을 수 없어요. 잠시 뒤에 다시 해 주세요.",
  slow_down: "너무 자주 물었어요. 잠시 뒤에 다시 해 주세요.",
  clock: "이 PC 의 시계가 맞지 않아요. 시계를 맞추고 다시 해 주세요.",
  // 단계 (Pro 10 · 25 · 50)
  upgrade_needed: "지금 단계에는 자리가 없어요. 더 큰 단계로 바꿔야 해요.",
  too_many: "해곰 Pro 는 50명까지예요. 더 많은 인원은 해곰에 문의해 주세요.",
  payment_failed: "결제가 되지 않아서 단계를 바꾸지 못했어요. 구독에 등록한 카드를 확인해 주세요.",
  plan_locked: "구독이 바뀌는 중이에요. 잠시 뒤에 다시 해 주세요.",
  plan_refused: "결제 회사가 단계 바꾸기를 받아 주지 않았어요. 구독 상태를 확인해 주세요.",
  plan_unknown: "이 구독은 여기서 단계를 바꿀 수 없어요. 해곰에 문의해 주세요.",
  plan_too_small: "지금 밖에서 쓰는 사람이 그 단계보다 많아요. 먼저 사람을 줄여 주세요.",
  plan_invalid: "없는 단계예요.",
  plan_currency: "이 구독의 통화로는 그 단계의 값이 정해져 있지 않아요. 해곰에 문의해 주세요.",
  bad_count: "사람 수가 맞지 않아요.",
};

function failure(code, status = 400) {
  const err = new Error(REASONS[code] || "해곰 주소 서비스에 닿지 못했어요. 인터넷 연결을 확인하고 다시 해 주세요.");
  // 화면에 이 말을 그대로 보여 준다 — 5xx 로 올리면 앞단이 "잠시 문제가 생겼어요" 로 바꿔 버린다
  err.status = REASONS[code] && status < 500 ? status : 409;
  err.code = code;
  return err;
}

/** 등록 서버에 묻는다. sign 이면 이 PC 의 열쇠로 서명한다 */
async function api(method, pathName, body = null, { sign = false } = {}) {
  const base = apiBase();
  // 암호 없는 연결은 이 PC 안의 시험 서버에만
  if (!/^https:\/\//.test(base) && !/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(base)) throw failure("bad_api");
  const text = body ? JSON.stringify(body) : "";
  const headers = { Accept: "application/json" };
  if (text) headers["Content-Type"] = "application/json";
  if (sign) {
    const key = tunnelKey();
    const time = Date.now();
    const digest = crypto.createHash("sha256").update(text).digest("hex");
    const signature = key.parsed.sign(Buffer.from(`haegom-relay-v1\n${method}\n${pathName}\n${time}\n${digest}`));
    headers["X-Haegom-Key"] = key.publicLine;
    headers["X-Haegom-Time"] = String(time);
    headers["X-Haegom-Signature"] = Buffer.from(signature).toString("base64");
  }
  let response;
  try {
    response = await fetch(`${base}${pathName}`, { method, headers, body: text || undefined, signal: AbortSignal.timeout(15000), redirect: "error" });
  } catch {
    throw failure("unreachable");
  }
  const data = await response.json().catch(() => ({}));
  // needs: 단계를 올려야 할 때 "어느 단계로 · 얼마" (relay/registry.js 의 setSeats)
  if (!response.ok) throw Object.assign(failure(data.error || "unreachable", response.status), { needs: data.needs || null });
  return data;
}

async function checkName(name) {
  const result = await api("GET", `/v1/names/${encodeURIComponent(String(name || "").trim().toLowerCase())}`);
  return { ...result, message: result.available ? "쓸 수 있어요." : REASONS[result.reason] || "쓸 수 없어요." };
}
const suggestName = () => api("GET", "/v1/suggest");

// ------------------------------------------
// 인증서
// ------------------------------------------
function loadCertificate(doc = saved()) {
  if (!doc.cert || !doc.certKey) return false;
  try {
    state.context = tls.createSecureContext({ cert: doc.cert, key: unseal(doc.certKey) });
    return true;
  } catch {
    state.context = null;
    return false;
  }
}

function certificateInfo(doc = saved()) {
  if (!doc.cert) return null;
  try {
    const x509 = new crypto.X509Certificate(doc.cert);
    return { notAfter: new Date(x509.validTo).getTime(), names: String(x509.subjectAltName || "") };
  } catch {
    return null;
  }
}

function needsCertificate(doc = saved()) {
  const info = certificateInfo(doc);
  if (!info || !state.context) return true;
  if (!info.names.includes(`DNS:${doc.address}`)) return true; // 이름을 바꿨다
  return info.notAfter - Date.now() < RENEW_BEFORE_MS;
}

function obtainCertificate() {
  if (state.obtaining) return state.obtaining;
  if (Date.now() < state.certRetryAt) return Promise.resolve(false);
  state.obtaining = (async () => {
    const acme = require("acme-client");
    const doc = saved();
    const address = doc.address;
    try {
      // 시험용 발급 기관(Pebble)은 자기 서명 인증서를 쓴다
      if (process.env.HAEGOM_ACME_CA) acme.axios.defaults.httpsAgent = new https.Agent({ ca: require("fs").readFileSync(process.env.HAEGOM_ACME_CA) });
      let accountKey = unseal(doc.acmeAccountKey);
      if (!accountKey) {
        accountKey = (await acme.crypto.createPrivateEcdsaKey()).toString();
        await save((d) => ({ ...d, acmeAccountKey: secrets().encryptSecret(accountKey) }));
      }
      // 발급 기관의 계정은 한 번 만들고 그 주소를 적어 둔다 (갱신 · 이름 바꾸기 때 다시 만들지 않는다)
      const client = new acme.Client({ directoryUrl: acmeDirectory(), accountKey, ...(doc.acmeAccountUrl ? { accountUrl: doc.acmeAccountUrl } : {}) });
      const [key, csr] = await acme.crypto.createCsr({ altNames: [address] }, await acme.crypto.createPrivateEcdsaKey());
      const cert = await client.auto({
        csr,
        termsOfServiceAgreed: true,
        challengePriority: ["tls-alpn-01"],
        skipChallengeVerification: true, // 스스로 미리 확인하지 않는다 — 발급 기관이 중계를 거쳐 들어와서 확인한다
        challengeCreateFn: async (authz, challenge, keyAuthorization) => {
          const [challengeKey, challengeCert] = await acme.crypto.createAlpnCertificate(authz, keyAuthorization);
          state.challenges.set(authz.identifier.value, tls.createSecureContext({ key: challengeKey, cert: challengeCert }));
        },
        challengeRemoveFn: async (authz) => void state.challenges.delete(authz.identifier.value),
      });
      let accountUrl = doc.acmeAccountUrl || null;
      try {
        accountUrl = client.getAccountUrl();
      } catch {
        // 못 읽으면 다음에 다시 만든다
      }
      if (accountUrl && accountUrl !== doc.acmeAccountUrl) await save((d) => ({ ...d, acmeAccountUrl: accountUrl }));
      if (saved().address !== address) return false; // 받는 사이에 이름이 바뀌었다
      await save((d) => ({ ...d, cert: String(cert), certKey: secrets().encryptSecret(key.toString()), certAt: new Date().toISOString() }));
      loadCertificate();
      if (state.problem === "certificate_failed") setProblem(null);
      console.log(`[Haegom][outside] ${address} 의 인증서를 받았어요.`);
      return true;
    } catch (err) {
      state.certRetryAt = Date.now() + CERT_RETRY_MS;
      setProblem("certificate_failed", err.message);
      console.warn(`[Haegom][outside] 인증서를 받지 못했어요: ${err.message}`);
      return false;
    } finally {
      state.obtaining = null;
    }
  })();
  return state.obtaining;
}

function setProblem(code, detail = null) {
  state.problem = code;
  state.detail = code ? String(detail || "").slice(0, 200) : null;
}

// ------------------------------------------
// 들어온 연결 하나
// ------------------------------------------
function serve(stream) {
  let buffered = Buffer.alloc(0);
  let visitor;
  const giveUp = setTimeout(() => stream.destroy(), 15000); // 첫 인사를 안 보내고 자리만 차지하는 연결
  giveUp.unref();
  const onData = (chunk) => {
    buffered = Buffer.concat([buffered, chunk]);
    if (buffered.length > 32768) return void stream.destroy();
    if (visitor === undefined) {
      const header = readProxyHeader(buffered);
      if (!header) return;
      if (header.bad) return void stream.destroy();
      visitor = header.ip;
      buffered = header.rest;
    }
    const hello = peekClientHello(buffered);
    if (!hello) return;
    clearTimeout(giveUp);
    stream.removeListener("data", onData);
    stream.pause();
    if (!hello.tls) return void stream.destroy(); // 이 자리로는 TLS 만 받는다
    const address = saved().address;
    if (hello.sni !== address) return void stream.destroy();
    const challenge = hello.alpn.includes("acme-tls/1") ? state.challenges.get(address) : null;
    if (hello.alpn.includes("acme-tls/1") && !challenge) return void stream.destroy();
    const context = challenge || state.context;
    if (!context) return void stream.destroy(); // 아직 인증서가 없다
    stream.unshift(buffered);
    const secure = new tls.TLSSocket(stream, {
      isServer: true,
      secureContext: context,
      ALPNProtocols: challenge ? ["acme-tls/1"] : ["http/1.1"],
      minVersion: "TLSv1.2",
    });
    // 앱이 보는 "들어온 쪽 주소" 는 중계가 알려 준 방문자 주소다 (로그인 시도 제한 · 기록이 이것을 쓴다)
    Object.defineProperty(secure, "remoteAddress", { value: visitor, configurable: true });
    state.sockets.add(secure);
    secure.on("close", () => state.sockets.delete(secure));
    secure.on("error", () => secure.destroy());
    if (challenge) return void secure.on("secure", () => secure.end()); // 확인 요청은 악수만 하고 끝난다
    secure.on("secure", () => state.front.emit("connection", secure));
  };
  stream.on("data", onData);
  stream.on("error", () => stream.destroy());
  stream.on("close", () => clearTimeout(giveUp));
}

// ------------------------------------------
// 중계 서버로 연결 걸기 (끊기면 다시)
// ------------------------------------------
function connect() {
  clearTimeout(state.retryTimer);
  const doc = saved();
  if (state.stopped || !doc.enabled || !doc.address || !doc.relay) return;
  const { Client } = require("ssh2");
  let key;
  try {
    key = tunnelKey(doc);
  } catch (err) {
    return setProblem("relay_key", err.message);
  }
  if (!doc.relay.hostKey) return setProblem("relay_key", "중계 서버의 열쇠를 받지 못했어요.");
  // 시험할 때만: 중계의 실제 위치를 바꿔 건다 (이 PC 안의 시험 중계)
  const override = /^(127\.0\.0\.1|localhost):(\d+)$/.exec(process.env.HAEGOM_RELAY_CONNECT || "");
  const conn = new Client();
  state.conn = conn;
  let ready = false;
  let refused = false;
  conn.on("ready", () => {
    conn.forwardIn("127.0.0.1", doc.slot, (err) => {
      if (err) {
        refused = true;
        setProblem("relay_refused", err.message);
        return conn.end();
      }
      ready = true;
      state.connected = true;
      state.attempt = 0;
      if (state.problem && state.problem !== "certificate_failed") setProblem(null);
      console.log(`[Haegom][outside] 중계에 붙었어요 → https://${doc.address}`);
      if (needsCertificate()) obtainCertificate();
    });
  });
  conn.on("tcp connection", (info, accept) => serve(accept()));
  conn.on("error", (err) => {
    if (/authentication|All configured/i.test(err.message)) {
      refused = true;
      setProblem("relay_refused", err.message);
    } else if (/host.*verif|handshake/i.test(err.message)) setProblem("relay_key", err.message);
    else if (!ready) setProblem("relay_unreachable", err.message);
  });
  conn.on("close", () => {
    if (state.conn !== conn) return;
    state.conn = null;
    state.connected = false;
    if (state.stopped || !saved().enabled) return;
    // 거절당했으면 천천히 (등록이 풀렸거나 멈춘 주소다), 그냥 끊겼으면 빨리
    const wait = refused ? 5 * 60 * 1000 : Math.min(30000, 1000 * 2 ** Math.min(state.attempt++, 5));
    state.retryTimer = setTimeout(connect, wait);
    state.retryTimer.unref();
  });
  conn.connect({
    host: override ? override[1] : doc.relay.host,
    port: override ? Number(override[2]) : doc.relay.port,
    username: doc.relay.user || "tunnel",
    privateKey: key.privateText,
    keepaliveInterval: 15000,
    keepaliveCountMax: 3,
    readyTimeout: 20000,
    // 등록할 때 받아 둔 중계의 열쇠와 다르면 붙지 않는다
    hostVerifier: (hostKey) => Buffer.from(hostKey).toString("base64") === doc.relay.hostKey,
  });
}

function disconnect() {
  clearTimeout(state.retryTimer);
  const conn = state.conn;
  state.conn = null;
  state.connected = false;
  if (conn) conn.end();
  for (const socket of state.sockets) socket.destroy();
  state.sockets.clear();
}

// ------------------------------------------
// 켜기 · 끄기 · 이름 바꾸기 · 되찾기
// ------------------------------------------
function ensureAvailable() {
  const why = whyUnavailable();
  if (why) {
    const err = new Error(why);
    err.status = 409;
    throw err;
  }
}

async function applyRegistration(result, updatedBy) {
  const nameChanged = saved().address && saved().address !== result.office.address;
  await save(
    (doc) => ({
      ...doc,
      enabled: true,
      name: result.office.name,
      address: result.office.address,
      slot: result.office.slot,
      relay: result.relay,
      registeredAt: doc.registeredAt || new Date().toISOString(),
      ...(nameChanged ? { cert: null, certKey: null } : {}),
    }),
    updatedBy
  );
  if (nameChanged) state.context = null;
  state.certRetryAt = 0;
  setProblem(null);
  disconnect();
  loadCertificate();
  state.stopped = false;
  connect();
  await noteBilling(result.office);
}

/** 켠다. 이름이 없으면 임의 이름을 받는다. 되찾기 코드는 처음 등록할 때 한 번만 돌아온다 */
async function enable({ name = "" } = {}, { updatedBy = null } = {}) {
  ensureAvailable();
  await ensureKey(updatedBy);
  const current = saved();
  let wanted = String(name || "").trim().toLowerCase() || current.name;
  if (!wanted) wanted = (await suggestName()).name;
  let result;
  if (current.name && current.name !== wanted) result = await api("POST", "/v1/office/rename", { name: wanted }, { sign: true });
  else result = await api("POST", "/v1/offices", { name: wanted }, { sign: true });
  await applyRegistration(result, updatedBy);
  // 먼저 넣어 둔 Pro 코드가 있으면 지금 이 사무실에 붙인다
  if (saved().proCode) {
    try {
      await applyLicense(unseal(saved().proCode), { updatedBy });
    } catch (err) {
      console.warn("[Haegom][outside] 넣어 둔 Pro 코드를 붙이지 못했어요:", err.message);
    }
  }
  return { ...status(), recoveryCode: result.recoveryCode || null };
}

/** 끈다. 주소는 남겨 둔다 (다시 켜면 같은 주소). release 면 주소까지 돌려준다 */
async function disable({ release = false } = {}, { updatedBy = null } = {}) {
  disconnect();
  if (release && saved().name) {
    await api("DELETE", "/v1/office", null, { sign: true });
    await save((doc) => ({ tunnelKey: doc.tunnelKey, acmeAccountKey: doc.acmeAccountKey, acmeAccountUrl: doc.acmeAccountUrl, enabled: false }), updatedBy);
    state.context = null;
  } else {
    await save((doc) => ({ ...doc, enabled: false }), updatedBy);
  }
  setProblem(null);
  return status();
}

/** PC 를 바꿨을 때 — 쓰던 주소를 되찾기 코드로 이 PC 에 옮긴다 */
async function recover({ name, recoveryCode }, { updatedBy = null } = {}) {
  ensureAvailable();
  await ensureKey(updatedBy);
  const result = await api("POST", "/v1/recover", { name: String(name || "").trim().toLowerCase(), recoveryCode: String(recoveryCode || "").trim() }, { sign: true });
  await applyRegistration(result, updatedBy);
  return { ...status(), recoveryCode: result.recoveryCode || null };
}

// 값은 그 구독의 통화로, 가장 작은 단위다 (원화는 원, 달러는 센트). 중계 서버가 값을 모르면 null
const amountOf = (n) => (Number.isFinite(n) ? n : null);
const tierOf = (t) =>
  t && typeof t.id === "string" && Number.isInteger(t.seats)
    ? { id: t.id, name: String(t.name || t.id), seats: t.seats, price: amountOf(t.price), yearPrice: amountOf(t.yearPrice), currency: /^[a-z]{3}$/.test(String(t.currency || "")) ? t.currency : "krw" }
    : null;
const billingOf = (office = {}) => ({
  standing: office.standing || "free",
  // 단계 (Pro 10 · 25 · 50): 지금 단계 · 밖에서 쓰는 사람 수 · 고를 수 있는 단계 · 다음 결제부터 바뀔 단계 · 월/연
  tier: tierOf(office.tier),
  tiers: Array.isArray(office.tiers) ? office.tiers.map(tierOf).filter(Boolean) : [],
  seatsUsed: Number.isInteger(office.seatsUsed) ? office.seatsUsed : null,
  pendingTier: tierOf(office.pendingTier),
  interval: office.interval === "year" ? "year" : "month",
  currency: /^[a-z]{3}$/.test(String(office.currency || "")) ? office.currency : "krw",
  canChangeTier: office.canChangeTier === true,
  trialEndsAt: office.trialEndsAt || null,
  paidUntil: office.paidUntil || null,
  cancels: Boolean(office.cancels),
  // 해곰 Pro 코드를 넣었는가 · 끝 네 글자 · 구독하는 웹 페이지
  hasCode: Boolean(office.hasCode),
  codeHint: office.codeHint || null,
  buyUrl: /^https:\/\//.test(String(office.buyUrl || "")) ? office.buyUrl : null,
  checkedAt: new Date().toISOString(),
});

/** 중계 서버가 알려 준 구독 상태를 적어 둔다. 사람 수를 세는 구독인지는 저장도 한다 (중계에 못 닿아도 문지기가 알도록) */
async function noteBilling(office) {
  state.billing = billingOf(office);
  const limited = Boolean(state.billing.tier);
  if (Boolean(saved().seatLimited) !== limited) await save((doc) => ({ ...doc, seatLimited: limited }));
  return state.billing;
}

/**
 * 사무실 밖에서 쓰는 사람을 사람마다 켜 줘야 하는가 — 단계가 있는 구독일 때만 (2026-12-15 결정).
 *   요금을 받지 않는 주소 서비스나 단계가 없는 구독에서는 예전처럼 누구나 들어온다.
 */
function seatLimited() {
  const doc = saved();
  if (!doc.enabled || !doc.address) return false;
  return state.billing ? Boolean(state.billing.tier) : Boolean(doc.seatLimited);
}

/**
 * 밖에서 쓰는 사람 수를 중계 서버에 알린다.
 *   지금 단계에 자리가 없으면 code "upgrade_needed" 와 needs(어느 단계로 · 얼마)를 달고 던진다.
 *   주인이 확인했으면 upgradeTo 에 그 단계를 적어 다시 부른다 — 그때 단계가 바뀌고 차액이 결제된다.
 */
async function setSeats(count, { upgradeTo = null } = {}) {
  ensureAvailable();
  const result = await api("PUT", "/v1/office/seats", { count, ...(upgradeTo ? { upgradeTo: String(upgradeTo) } : {}) }, { sign: true });
  return noteBilling(result.office);
}

/** 단계를 고른다. 더 큰 단계는 confirm 이 있어야 바뀐다 (바로 · 차액 결제). 더 작은 단계는 다음 결제부터 */
async function changePlan(planId, { confirm = false } = {}) {
  ensureAvailable();
  const result = await api("POST", "/v1/office/plan", { plan: String(planId || ""), ...(confirm ? { confirm: true } : {}) }, { sign: true });
  return noteBilling(result.office);
}

/**
 * 구독 상태를 중계 서버에 묻는다 (relay/billing.js).
 *   standing: free(결제 없는 서버) · trial(써 보는 중) · active(구독 중) · expired(기간 끝 — 주소가 멈춘다) · stopped
 *   askPolar: 결제하고 막 돌아왔을 때 — 서버가 결제 회사에 지금 다시 물어보게 한다
 */
async function refreshBilling({ askPolar = false } = {}) {
  const doc = saved();
  if (!doc.enabled || !doc.address) return null;
  const was = state.billing && state.billing.standing;
  const result = askPolar ? await api("POST", "/v1/office/refresh", {}, { sign: true }) : await api("GET", "/v1/office", null, { sign: true });
  await noteBilling(result.office);
  // 멈췄던 주소가 다시 살아났다 (결제했다) → 바로 다시 붙는다
  const usable = (s) => s === "free" || s === "trial" || s === "active";
  if (was && !usable(was) && usable(state.billing.standing) && !state.connected) {
    setProblem(null);
    disconnect();
    state.stopped = false;
    connect();
  }
  return state.billing;
}

/** 주소 서비스가 요금을 받는지 · 어디서 구독하는지 묻는다 (조금 전에 물었으면 다시 묻지 않는다) */
async function refreshInfo({ maxAgeMs = 60000 } = {}) {
  if (state.info && Date.now() - state.info.at < maxAgeMs) return state.info;
  try {
    const result = await api("GET", "/v1/info");
    state.info = { billing: result.billing === true, buyUrl: /^https:\/\//.test(String(result.buyUrl || "")) ? result.buyUrl : null, at: Date.now() };
  } catch {
    // 닿지 못했다 — 전에 들은 것이 있으면 그대로 쓴다
    if (state.info) state.info.at = Date.now() - maxAgeMs + 15000;
  }
  return state.info;
}

/**
 * 해곰 Pro 를 샀는가 — Pro 기능(사무실 밖에서도 쓰기)은 산 뒤에만 보여 준다 (2026-12-14 주인의 결정).
 *   요금을 받지 않는 주소 서비스면 누구에게나 열려 있다.
 */
function proView() {
  const doc = saved();
  const b = doc.enabled && doc.address ? state.billing : null;
  const charges = state.info ? state.info.billing : b ? b.standing !== "free" : null; // null = 아직 모른다 (주소 서비스에 닿지 못했다)
  const bought = Boolean(doc.proCode) || Boolean(b && (b.standing === "active" || b.standing === "trial"));
  return {
    charges,
    // 이미 주소를 쓰고 있는 사무실에게는 계속 보여 준다 (구독이 끝났다는 것과 다시 여는 길을 알려야 한다)
    unlocked: charges === false || bought || Boolean(doc.enabled && doc.address),
    bought,
    codeHint: (b && b.codeHint) || doc.proCodeHint || null,
    buyUrl: (state.info && state.info.buyUrl) || (b && b.buyUrl) || null,
  };
}

/**
 * 해곰 Pro 코드를 넣는다 — 중계 서버가 결제 회사에 그 코드가 살아 있는지 묻는다.
 *   주소를 이미 정했으면 그 사무실에 바로 붙인다.
 *   아직 안 정했으면 확인만 하고 이 PC 에 (암호화해서) 넣어 둔다 — 주소를 정하는 순간 붙인다.
 */
async function applyLicense(code, { updatedBy = null } = {}) {
  ensureAvailable();
  const doc = saved();
  const key = String(code || "").trim();
  if (!doc.enabled || !doc.address) {
    await ensureKey(updatedBy);
    await api("POST", "/v1/license/check", { key }, { sign: true });
    await save((d) => ({ ...d, proCode: secrets().encryptSecret(key), proCodeHint: key.slice(-4) }), updatedBy);
    return null;
  }
  const was = state.billing && state.billing.standing;
  const result = await api("POST", "/v1/office/license", { key }, { sign: true });
  await noteBilling(result.office);
  if (doc.proCode) await save((d) => ({ ...d, proCode: null, proCodeHint: key.slice(-4) }), updatedBy);
  // 멈춰 있던 주소면 바로 다시 붙는다
  if (was && was !== "trial" && was !== "active" && was !== "free" && !state.connected) {
    setProblem(null);
    disconnect();
    state.stopped = false;
    connect();
  }
  return state.billing;
}

/** 결제 화면 주소 (결제 회사 Polar 의 화면 — 카드 번호는 해곰도 중계 서버도 보지 못한다) */
async function checkout() {
  ensureAvailable();
  const result = await api("POST", "/v1/office/checkout", {}, { sign: true });
  if (!/^https:\/\//.test(String(result.url || ""))) throw failure("unreachable");
  return { url: result.url };
}

function status() {
  const why = whyUnavailable();
  const doc = saved();
  const enabled = Boolean(doc.enabled && doc.address);
  const info = certificateInfo(doc);
  const hasCert = Boolean(state.context && info && info.names.includes(`DNS:${doc.address}`) && info.notAfter > Date.now());
  let stage = "off";
  if (enabled) stage = state.problem ? "problem" : !state.connected ? "connecting" : !hasCert ? "certificate" : "ready";
  return {
    available: !why,
    reason: why,
    enabled,
    name: doc.name || null,
    address: doc.address || null,
    url: doc.address ? `https://${doc.address}` : null,
    domain: doc.address && doc.name ? doc.address.slice(doc.name.length + 1) : new URL(apiBase()).hostname.replace(/^api\./, ""),
    stage, // off | connecting | certificate | ready | problem
    problem: enabled ? state.problem : null,
    detail: enabled ? state.detail : null,
    certificateUntil: hasCert ? new Date(info.notAfter).toISOString() : null,
    billing: enabled ? state.billing : null,
    pro: proView(),
  };
}

/** 서버가 뜬 뒤 한 번 부른다 */
async function start(app, { documents = require("../db/documents") } = {}) {
  state.app = app;
  state.documents = documents;
  state.stopped = false;
  if (!state.front) {
    state.front = http.createServer(guard(app, () => saved().address));
    state.front.requestTimeout = 15 * 60 * 1000;
    state.front.headersTimeout = 60 * 1000;
  }
  if (whyUnavailable()) return;
  refreshInfo().catch(() => {});
  loadCertificate();
  connect();
  // 구독 상태 — 켤 때 한 번, 그 뒤 6시간마다
  refreshBilling().catch(() => {});
  if (!state.billingTimer) {
    state.billingTimer = setInterval(() => refreshBilling().catch(() => {}), 6 * 3600 * 1000);
    state.billingTimer.unref();
  }
  if (!state.renewTimer) {
    state.renewTimer = setInterval(() => {
      if (state.connected && saved().enabled && needsCertificate()) obtainCertificate();
    }, RENEW_CHECK_MS);
    state.renewTimer.unref();
  }
}

async function stop() {
  state.stopped = true;
  if (state.renewTimer) clearInterval(state.renewTimer);
  state.renewTimer = null;
  disconnect();
}

const isEnabled = () => Boolean(saved().enabled && saved().address);

module.exports = { start, stop, status, enable, disable, recover, checkName, suggestName, isEnabled, checkout, refreshBilling, applyLicense, refreshInfo, seatLimited, setSeats, changePlan, DOC, REASONS, internals: { readProxyHeader, peekClientHello, guard, state, needsCertificate } };
