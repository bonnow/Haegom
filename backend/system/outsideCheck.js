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
    // 이름 → 문지기(127.0.0.2) → 자리(127.0.0.1). 단계가 없는 서버에서는 기본 한도
    assert.ok(fs.readFileSync(path.join(dir, "tenants.map"), "utf8").includes(`hanbit.relay.test 127.0.0.2:${r.body.office.slot};`));
    assert.ok(fs.readFileSync(path.join(dir, "limits.conf"), "utf8").includes(`server { listen 127.0.0.2:${r.body.office.slot}; limit_conn peroffice 400; proxy_connect_timeout 5s; proxy_timeout 1h; proxy_pass 127.0.0.1:${r.body.office.slot}; }`));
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

  // ---------- 결제 (Polar) — 가짜 Polar 로 ----------
  console.log("1부 — 결제 (Polar)");
  const crypto = require("crypto");
  const { createBilling } = require("../../relay/billing");
  const payDir = fs.mkdtempSync(path.join(os.tmpdir(), "haegom-pay-"));
  let now = Date.parse("2027-01-10T00:00:00Z");
  const polar = { asked: [], subs: {}, keys: {}, down: false, customers: {}, failPayment: false }; // customers[고객 번호] = [구독] (단계 점검) // subs[officeId] = [{product_id, current_period_end, cancel_at_period_end}]
  const fakeFetch = async (url, init) => {
    const body = init.body ? JSON.parse(init.body) : null;
    polar.asked.push({ method: init.method, url, body, auth: init.headers.Authorization });
    const reply = (status, json) => ({ status, text: async () => JSON.stringify(json) });
    if (init.method === "POST" && url.endsWith("/checkouts/")) return reply(201, { id: "co_1", url: `https://polar.test/checkout/${body.external_customer_id}` });
    if (init.method === "POST" && url.endsWith("/license-keys/validate")) {
      if (polar.down) return reply(503, {});
      // 토큰의 권한이 모자랄 때 Polar 가 하는 답 (2026-12-17 진짜 서버에서 본 그대로)
      if (polar.noScope) return reply(403, { error: "insufficient_scope", error_description: "The request requires higher privileges than provided by the access token. Any of these scopes grants access: license_keys:write." });
      const k = polar.keys[body.key];
      // 혜택 번호를 같이 물으면 그 혜택에서 나온 코드만 맞다고 한다 (benefit 을 적어 두지 않은 코드는 해곰 Pro 의 것으로 친다)
      if (k && body.benefit_id && (k.benefit || "ben_pro") !== body.benefit_id) return reply(404, { error: "ResourceNotFound" });
      return k && body.organization_id === "org_1" ? reply(200, { id: "lk_1", key: body.key, ...k }) : reply(404, { error: "ResourceNotFound" });
    }
    const m = /\/customers\/external\/([^/]+)\/state$/.exec(url);
    if (m) return polar.subs[m[1]] ? reply(200, { external_id: m[1], active_subscriptions: polar.subs[m[1]] }) : reply(404, { error: "ResourceNotFound" });
    // 단계: 상품의 값 (통화마다) — 원화는 원, 달러는 센트. Pro 50 의 연 상품에는 달러 값을 빠뜨렸다
    const prodM = /\/products\/([^/]+)$/.exec(url);
    if (init.method === "GET" && prodM) {
      const table = { p10m: [9900, 990], p25m: [19900, 1990], p50m: [29900, 2990], p10y: [99000, 9900], p25y: [199000, 19900], p50y: [299000, null] }[prodM[1]];
      if (!table || polar.productsDown) return reply(table ? 503 : 404, {});
      const prices = [{ amount_type: "fixed", price_currency: "krw", price_amount: table[0], is_archived: false }, { amount_type: "fixed", price_currency: "usd", price_amount: 1, is_archived: true }];
      if (table[1] !== null) prices.push({ amount_type: "fixed", price_currency: "usd", price_amount: table[1], is_archived: false });
      return reply(200, { id: prodM[1], prices });
    }
    // 단계: 고객의 구독 묻기 · 구독의 상품 바꾸기
    const cm = /\/customers\/([^/]+)\/state$/.exec(url);
    if (init.method === "GET" && cm) return polar.customers[cm[1]] ? reply(200, { id: cm[1], active_subscriptions: polar.customers[cm[1]] }) : reply(404, { error: "ResourceNotFound" });
    const pm = /\/subscriptions\/([^/]+)$/.exec(url);
    if (init.method === "PATCH" && pm) {
      const sub = Object.values(polar.customers).flat().find((one) => one.id === pm[1]);
      if (!sub) return reply(404, { error: "ResourceNotFound" });
      if ("pending_update" in body) sub.pending = null;
      else if (body.proration_behavior === "next_period") sub.pending = body.product_id;
      else if (polar.failPayment) return reply(402, { error: "PaymentFailed" });
      else sub.product_id = body.product_id;
      return reply(200, sub);
    }
    return reply(500, {});
  };
  const SECRET = `whsec_${Buffer.from("해곰-시험-열쇠-0123456789").toString("base64")}`;
  const billing = createBilling({ token: "polar_oat_test", productId: "prod_1", orgId: "org_1", buyUrl: "https://guudgood.com/haegom", webhookSecret: SECRET, api: "https://polar.test/v1", fetch: fakeFetch, now: () => now, trialDays: 14 });
  const paid = createRegistry({ domain: "relay.test", dir: payDir, reload: () => {}, now: () => now, billing });
  const office = newKey();
  const sign = (event, { key = Buffer.from(SECRET.slice(6), "base64"), time = Math.floor(now / 1000), id = `evt_${Math.random()}` } = {}) => {
    const raw = JSON.stringify(event);
    return { raw, headers: { "webhook-id": id, "webhook-timestamp": String(time), "webhook-signature": `v1,${crypto.createHmac("sha256", key).update(`${id}.${time}.${raw}`).digest("base64")}` } };
  };
  const hook = async (event, options) => {
    const { raw, headers } = sign(event, options);
    try {
      return await paid.webhook(headers, raw, event);
    } catch (err) {
      return { error: err.message };
    }
  };
  const inMap = () => fs.readFileSync(path.join(payDir, "tenants.map"), "utf8").includes("saebit.relay.test");
  let officeId = "";

  await check("결제를 켜지 않은 서버에서는 예전처럼 누구나 쓴다", () => {
    const all = Object.values(registry.internals.data().offices);
    return (all.length > 0 && all.every((o) => registry.internals.standing(o) === "free")) || all.map((o) => registry.internals.standing(o));
  });

  await check("등록하면 14일 동안 써 볼 수 있다 (카드 없이)", async () => {
    const res = await call(paid, office, "POST", "/v1/offices", { name: "saebit" }, { time: now });
    const o = res.body.office;
    officeId = Object.values(paid.internals.data().offices)[0].id;
    return (res.status === 201 && o.standing === "trial" && o.active === true && o.trialEndsAt === "2027-01-24T00:00:00.000Z" && /^ofc_[0-9a-f]{24}$/.test(officeId) && inMap()) || res.body;
  });

  await check("결제 화면 주소를 준다 — Polar 에는 상품과 사무실 번호만 보낸다 (이름이 아니라 바뀌지 않는 번호)", async () => {
    const res = await call(paid, office, "POST", "/v1/office/checkout", {}, { time: now });
    const sent = polar.asked.find((q) => q.url.endsWith("/checkouts/"));
    return (
      (res.status === 200 && res.body.url === `https://polar.test/checkout/${officeId}` && sent.auth === "Bearer polar_oat_test" && sent.body.products.join() === "prod_1" && sent.body.external_customer_id === officeId && sent.body.success_url === "https://api.relay.test/paid") ||
      { res: res.body, sent }
    );
  });

  await check("서명이 틀리거나 오래된 알림은 받지 않는다", async () => {
    polar.subs[officeId] = [{ product_id: "prod_1", current_period_end: "2027-02-10T00:00:00Z", cancel_at_period_end: false }];
    const event = { type: "subscription.active", data: { customer: { external_id: officeId } } };
    const wrong = await hook(event, { key: Buffer.from("남의 열쇠") });
    const old = await hook(event, { time: Math.floor(now / 1000) - 3600 });
    const viaHttp = await call(paid, null, "POST", "/v1/polar/webhook", event);
    return (wrong.error === "bad_signature" && old.error === "bad_signature" && viaHttp.status === 401 && paid.internals.standing(paid.internals.data().offices.saebit) === "trial") || { wrong, old, viaHttp };
  });

  await check("진짜 알림이 오면 Polar 에 직접 물어서 '구독 중' 으로 바꾼다", async () => {
    const res = await hook({ type: "customer.state_changed", data: { external_id: officeId } });
    const o = (await call(paid, office, "GET", "/v1/office", null, { time: now })).body.office;
    return (res.known === true && o.standing === "active" && o.paidUntil === "2027-02-10T00:00:00Z") || { res, o };
  });

  await check("예전 방식의 열쇠(글자 그대로)로 서명한 알림도 받는다 · 모르는 사무실 이야기는 그냥 넘긴다", async () => {
    const legacy = await hook({ type: "subscription.updated", data: { metadata: { office_id: officeId } } }, { key: Buffer.from(SECRET, "utf8") });
    const stranger = await hook({ type: "subscription.active", data: { customer: { external_id: "ofc_someone_else" } } });
    return (legacy.known === true && stranger.ok === true && stranger.known === false) || { legacy, stranger };
  });

  await check("이름을 바꿔도 구독은 따라간다 (번호가 같다)", async () => {
    await call(paid, office, "POST", "/v1/office/rename", { name: "saebit-new" }, { time: now });
    const o = paid.internals.data().offices["saebit-new"];
    const back = await call(paid, office, "POST", "/v1/office/rename", { name: "saebit" }, { time: now + 1 });
    return (o && o.id === officeId && o.paid === true && back.status === 200) || { o, back: back.body };
  });

  await check("구독이 끝나고 써 보는 기간도 지났으면 중계에서 뺀다 — 다시 내면 돌아온다", async () => {
    now = Date.parse("2027-03-01T00:00:00Z");
    delete polar.subs[officeId]; // Polar 에 살아 있는 구독이 없다
    await hook({ type: "subscription.revoked", data: { customer: { external_id: officeId } } });
    const gone = paid.internals.standing(paid.internals.data().offices.saebit) === "expired" && !inMap();
    const refused = (await call(paid, office, "GET", "/v1/office", null, { time: now })).body.office.active === false;
    polar.subs[officeId] = [{ product_id: "prod_1", current_period_end: "2027-04-01T00:00:00Z" }];
    const res = await call(paid, office, "POST", "/v1/office/refresh", {}, { time: now });
    return (gone && refused && res.body.office.standing === "active" && inMap()) || { gone, refused, res: res.body };
  });

  await check("알림을 못 받았어도: 써 보는 기간이 끝나면 스스로 빼고, 하루에 한 번 Polar 에 다시 묻는다", async () => {
    const other = newKey();
    now = Date.parse("2027-03-02T00:00:00Z");
    await call(paid, other, "POST", "/v1/offices", { name: "dalbit" }, { time: now });
    const id2 = paid.internals.data().offices.dalbit.id;
    const mapHas = () => fs.readFileSync(path.join(payDir, "tenants.map"), "utf8").includes("dalbit.relay.test");
    const during = mapHas();
    now += 15 * 86400000;
    await paid.tick();
    const after = mapHas();
    polar.subs[id2] = [{ product_id: "prod_1", current_period_end: "2027-04-20T00:00:00Z" }]; // 결제했는데 알림이 안 왔다
    now += 25 * 3600000;
    await paid.tick();
    return (during === true && after === false && mapHas() === true) || { during, after, now: mapHas() };
  });

  await check("다른 상품의 구독으로는 못 쓴다 · Polar 가 죽어 있으면 상태를 바꾸지 않는다", async () => {
    const other = newKey();
    await call(paid, other, "POST", "/v1/offices", { name: "byeolbit" }, { time: now });
    const o = paid.internals.data().offices.byeolbit;
    polar.subs[o.id] = [{ product_id: "prod_other", current_period_end: "2027-09-01T00:00:00Z" }];
    await paid.internals.refreshPayment(o);
    const wrongProduct = o.paid === false;
    const down = createBilling({ token: "t", productId: "prod_1", webhookSecret: SECRET, api: "https://polar.test/v1", now: () => now, fetch: async () => ({ status: 503, text: async () => "down" }) });
    let threw = false;
    try {
      await down.stateOf(officeId);
    } catch {
      threw = true;
    }
    return (wrongProduct && threw) || { wrongProduct, threw };
  });

  // ---------- 해곰 Pro 코드 ----------
  console.log("1부 — 해곰 Pro 코드");
  const pro = newKey();
  const CODE = "HAEGOM-1C285B2D-6CE6-4BC7-B8BE-ADB6A7E3AB12";
  const proOffice = () => paid.internals.data().offices.haneul;
  const mapHasPro = () => fs.readFileSync(path.join(payDir, "tenants.map"), "utf8").includes("haneul.relay.test");
  await call(paid, pro, "POST", "/v1/offices", { name: "haneul" }, { time: now });

  await check("토큰의 권한이 모자라면 '틀린 코드' 가 아니라 결제 설정 문제라고 말한다 · 점검(/healthz)이 알아챈다", async () => {
    const ask = () => call(paid, null, "GET", "/healthz?fresh=1", null);
    const before = await ask();
    polar.noScope = true;
    const res = await call(paid, pro, "POST", "/v1/office/license", { key: "HAEGOM-0000-NOPE" }, { time: now - 3000 });
    const chk = await call(paid, pro, "POST", "/v1/license/check", { key: "HAEGOM-0000-NOPE" }, { time: now - 2000 });
    const during = await ask();
    polar.noScope = false;
    const after = await ask();
    return (res.status === 503 && res.body.error === "billing_setup" && chk.body.error === "billing_setup" && before.body.billing === "ok" && during.body.billing === "token" && after.body.billing === "ok") || { res, chk: chk.body, before, during, after };
  });

  await check("틀린 코드는 받지 않는다 · 구독하는 곳의 주소를 알려 준다", async () => {
    const res = await call(paid, pro, "POST", "/v1/office/license", { key: "HAEGOM-0000-NOPE" }, { time: now });
    const mine = (await call(paid, pro, "GET", "/v1/office", null, { time: now })).body.office;
    return (res.status === 400 && res.body.error === "license_invalid" && mine.hasCode === false && mine.buyUrl === "https://guudgood.com/haegom") || { res: res.body, mine };
  });

  await check("맞는 코드를 넣으면 Pro 가 켜진다 (코드는 끝 네 글자만 돌려준다)", async () => {
    polar.keys[CODE] = { status: "granted", expires_at: null, customer_id: "cus_77" };
    const res = await call(paid, pro, "POST", "/v1/office/license", { key: `  ${CODE} ` }, { time: now });
    const o = res.body.office || {};
    return (res.status === 200 && o.standing === "active" && o.hasCode === true && o.codeHint === "AB12" && !JSON.stringify(res.body).includes(CODE)) || res.body;
  });

  await check("코드 하나는 사무실 하나에만 붙는다", async () => {
    const thief = newKey();
    await call(paid, thief, "POST", "/v1/offices", { name: "badak" }, { time: now });
    const res = await call(paid, thief, "POST", "/v1/office/license", { key: CODE }, { time: now });
    return (res.status === 409 && res.body.error === "license_in_use") || res.body;
  });

  await check("구독을 끊으면(코드가 거둬지면) 알림을 받고 Pro 가 꺼진다 — 써 보는 기간이 지났으면 주소도 멈춘다", async () => {
    now += 20 * 86400000;
    polar.keys[CODE].status = "revoked";
    const res = await hook({ type: "benefit_grant.revoked", data: { customer_id: "cus_77" } });
    const o = (await call(paid, pro, "GET", "/v1/office", null, { time: now })).body.office;
    return (res.known === true && o.standing === "expired" && o.active === false && o.hasCode === true && !mapHasPro()) || { res, o };
  });

  await check("끝난 코드를 다시 넣으면 '끝난 코드' 라고 알려 준다 · 다시 구독하면 같은 코드로 돌아온다", async () => {
    const ended = await call(paid, pro, "POST", "/v1/office/license", { key: CODE }, { time: now });
    polar.keys[CODE].status = "granted";
    const back = await call(paid, pro, "POST", "/v1/office/refresh", {}, { time: now });
    return (ended.body.error === "license_ended" && back.body.office.standing === "active" && mapHasPro()) || { ended: ended.body, back: back.body };
  });

  await check("주소를 정하기 전에도 코드를 확인할 수 있다 (붙이지는 않는다) · 요금을 받는 서버인지 누구나 물을 수 있다", async () => {
    const fresh = newKey();
    polar.keys["HAEGOM-NEW-CODE-0001"] = { status: "granted", expires_at: null, customer_id: "cus_88" };
    const ok = await call(paid, fresh, "POST", "/v1/license/check", { key: "HAEGOM-NEW-CODE-0001" }, { time: now });
    const bad = await call(paid, fresh, "POST", "/v1/license/check", { key: "HAEGOM-NOPE-0000" }, { time: now + 1 });
    const taken = await call(paid, fresh, "POST", "/v1/license/check", { key: CODE }, { time: now + 2 });
    const unsigned = await call(paid, null, "POST", "/v1/license/check", { key: "HAEGOM-NEW-CODE-0001" });
    const info = await call(paid, null, "GET", "/v1/info");
    const freeInfo = await call(registry, null, "GET", "/v1/info");
    const bound = Object.values(paid.internals.data().offices).some((o) => o.licenseKey === "HAEGOM-NEW-CODE-0001");
    return (
      (ok.status === 200 && ok.body.ok === true && bad.body.error === "license_invalid" && taken.body.error === "license_in_use" && unsigned.status === 401 && !bound && info.body.billing === true && info.body.buyUrl === "https://guudgood.com/haegom" && freeInfo.body.billing === false && freeInfo.body.buyUrl === null) ||
      { ok: ok.body, bad: bad.body, taken: taken.body, unsigned: unsigned.status, info: info.body, freeInfo: freeInfo.body }
    );
  });

  await check("써 보는 기간을 주지 않는 서버(기본)에서는 코드 없는 사무실이 열리지 않는다", async () => {
    const strictDir = fs.mkdtempSync(path.join(os.tmpdir(), "haegom-strict-"));
    const strict = createRegistry({ domain: "relay.test", dir: strictDir, reload: () => {}, now: () => now, billing: createBilling({ token: "t", orgId: "org_1", webhookSecret: SECRET, api: "https://polar.test/v1", fetch: fakeFetch, now: () => now }) });
    const k = newKey();
    const reg = await call(strict, k, "POST", "/v1/offices", { name: "gureum" }, { time: now });
    const before = reg.body.office.active === false && reg.body.office.standing === "expired" && !fs.readFileSync(path.join(strictDir, "tenants.map"), "utf8").includes("gureum");
    const lic = await call(strict, k, "POST", "/v1/office/license", { key: "HAEGOM-NEW-CODE-0001" }, { time: now });
    return (before && lic.body.office.standing === "active" && fs.readFileSync(path.join(strictDir, "tenants.map"), "utf8").includes("gureum")) || { reg: reg.body, lic: lic.body };
  });

  await check("결제 회사가 잠깐 죽어 있어도 돈 낸 사무실을 끊지 않는다", async () => {
    polar.down = true;
    proOffice().paymentCheckedAt = null;
    await paid.tick();
    const still = paid.internals.standing(proOffice()) === "active" && mapHasPro();
    polar.down = false;
    return still || "끊겼다";
  });

  // ---------- 단계 (Pro 10 · 25 · 50) — 사무실 밖에서 쓰는 사람 수 ----------
  console.log("1부 — 해곰 Pro 단계");
  const { PLAN_TABLE } = require("../../relay/billing");
  const PRODUCTS = { pro10: ["p10m", "p10y"], pro25: ["p25m", "p25y"], pro50: ["p50m", "p50y"] };
  const plans = PLAN_TABLE.map((plan) => ({ ...plan, month: PRODUCTS[plan.id][0], year: PRODUCTS[plan.id][1] }));
  const tierDir = fs.mkdtempSync(path.join(os.tmpdir(), "haegom-tier-"));
  const tierBilling = createBilling({ token: "t", orgId: "org_1", benefitId: "ben_pro", webhookSecret: SECRET, api: "https://polar.test/v1", fetch: fakeFetch, now: () => now, plans });
  const tiers = createRegistry({ domain: "relay.test", dir: tierDir, reload: () => {}, now: () => now, billing: tierBilling });
  const dal = newKey();
  const TCODE = "HAEGOM-TIER-CODE-0010";
  const day = 86400000;
  const iso = (ms) => new Date(ms).toISOString();
  let tick = 0;
  const ask = (key, method, url, body) => call(tiers, key, method, url, body, { time: now + ++tick });
  const patches = () => polar.asked.filter((q) => q.method === "PATCH");
  const dalOffice = () => tiers.internals.data().offices.dalbit;
  await ask(dal, "POST", "/v1/offices", { name: "dalbit" });
  polar.keys[TCODE] = { status: "granted", expires_at: null, customer_id: "cus_t1" };
  // 30일짜리 결제 기간의 열흘째 — 남은 기간은 2/3
  polar.customers.cus_t1 = [{ id: "sub_t1", product_id: "p10m", current_period_start: iso(now - 10 * day), current_period_end: iso(now + 20 * day), cancel_at_period_end: false }];

  await check("코드를 넣으면 어느 단계의 구독인지 안다 (Pro 10 · 10명)", async () => {
    const res = await ask(dal, "POST", "/v1/office/license", { key: TCODE });
    const o = res.body.office;
    return (res.status === 200 && o.tier.id === "pro10" && o.tier.seats === 10 && o.tiers.map((t) => t.id).join() === "pro10,pro25,pro50" && o.interval === "month" && o.canChangeTier === true && o.pendingTier === null) || res.body;
  });

  await check("자리가 있으면 사람 수를 그대로 적는다 — 결제 회사를 부르지 않는다", async () => {
    const res = await ask(dal, "PUT", "/v1/office/seats", { count: 10 });
    return (res.status === 200 && res.body.office.seatsUsed === 10 && res.body.office.tier.id === "pro10" && patches().length === 0) || res.body;
  });

  await check("11번째 사람: 확인 없이는 바꾸지 않고, 어느 단계로 · 얼마인지 알려 준다", async () => {
    const res = await ask(dal, "PUT", "/v1/office/seats", { count: 11 });
    const n = res.body.needs || {};
    const wrong = await ask(dal, "PUT", "/v1/office/seats", { count: 11, upgradeTo: "pro50" }); // 다른 단계를 확인했다고 해도 안 된다
    return (
      (res.status === 409 && res.body.error === "upgrade_needed" && n.kind === "upgrade" && n.plan.id === "pro25" && n.from.id === "pro10" && n.price === 19900 && n.chargeNow === 6670 && wrong.body.error === "upgrade_needed" && patches().length === 0 && dalOffice().seats === 10 && dalOffice().planId === "pro10") ||
      { res: res.body, wrong: wrong.body, patches: patches().length }
    );
  });

  await check("주인이 확인하면 바로 Pro 25 로 바꾸고 차액을 지금 청구한다", async () => {
    const res = await ask(dal, "PUT", "/v1/office/seats", { count: 11, upgradeTo: "pro25" });
    const sent = patches()[0];
    return (
      (res.status === 200 && res.body.office.tier.id === "pro25" && res.body.office.seatsUsed === 11 && patches().length === 1 && sent.url.endsWith("/subscriptions/sub_t1") && sent.body.product_id === "p25m" && sent.body.proration_behavior === "invoice") ||
      { res: res.body, sent }
    );
  });

  await check("결제가 안 되면 단계도 사람 수도 그대로다", async () => {
    polar.failPayment = true;
    const res = await ask(dal, "PUT", "/v1/office/seats", { count: 26, upgradeTo: "pro50" });
    polar.failPayment = false;
    const mine = (await ask(dal, "GET", "/v1/office")).body.office;
    return (res.status === 402 && res.body.error === "payment_failed" && mine.tier.id === "pro25" && mine.seatsUsed === 11) || { res: res.body, mine };
  });

  await check("50명을 넘으면 문의로 보낸다 · 사람 수가 이상하면 받지 않는다", async () => {
    const many = await ask(dal, "PUT", "/v1/office/seats", { count: 51, upgradeTo: "pro50" });
    const bad = await ask(dal, "PUT", "/v1/office/seats", { count: -1 });
    const unsigned = await call(tiers, null, "PUT", "/v1/office/seats", { count: 1 });
    return (many.status === 409 && many.body.error === "too_many" && many.body.max === 50 && bad.body.error === "bad_count" && unsigned.status === 401) || { many: many.body, bad: bad.body };
  });

  await check("내리기는 다음 결제부터 — 지금 쓰는 사람이 들어가는 단계로만", async () => {
    const small = await ask(dal, "POST", "/v1/office/plan", { plan: "pro10" }); // 11명이 쓰고 있다
    await ask(dal, "PUT", "/v1/office/seats", { count: 8 });
    const before = patches().length;
    const res = await ask(dal, "POST", "/v1/office/plan", { plan: "pro10" });
    const sent = patches()[patches().length - 1];
    const o = res.body.office || {};
    return (
      (small.status === 409 && small.body.error === "plan_too_small" && res.status === 200 && o.tier.id === "pro25" && o.pendingTier.id === "pro10" && patches().length === before + 1 && sent.body.product_id === "p10m" && sent.body.proration_behavior === "next_period") ||
      { small: small.body, res: res.body, sent }
    );
  });

  await check("내리기로 해 두고 사람이 다시 늘면: 확인받고 내리기를 그만둔다 (더 내는 돈은 없다)", async () => {
    const res = await ask(dal, "PUT", "/v1/office/seats", { count: 11 });
    const n = res.body.needs || {};
    const kept = await ask(dal, "PUT", "/v1/office/seats", { count: 11, upgradeTo: "pro25" });
    const sent = patches()[patches().length - 1];
    return (
      (res.body.error === "upgrade_needed" && n.kind === "keep" && n.plan.id === "pro25" && n.chargeNow === 0 && kept.status === 200 && kept.body.office.pendingTier === null && kept.body.office.seatsUsed === 11 && sent.body.pending_update === null && polar.customers.cus_t1[0].pending === null) ||
      { res: res.body, kept: kept.body, sent }
    );
  });

  await check("내리기로 한 날이 오면 (알림을 받고 다시 물어서) 그 단계가 된다", async () => {
    await ask(dal, "PUT", "/v1/office/seats", { count: 7 });
    await ask(dal, "POST", "/v1/office/plan", { plan: "pro10" });
    polar.customers.cus_t1[0].product_id = "p10m"; // 결제일에 Polar 가 바꿨다
    polar.customers.cus_t1[0].pending = null;
    const { raw, headers } = sign({ type: "subscription.updated", data: { id: "sub_t1", customer_id: "cus_t1" } });
    await tiers.webhook(headers, raw, JSON.parse(raw));
    const mine = (await ask(dal, "GET", "/v1/office")).body.office;
    return (mine.tier.id === "pro10" && mine.pendingTier === null && mine.seatsUsed === 7) || mine;
  });

  await check("설정에서 더 큰 단계를 고를 때도 확인이 있어야 바뀐다", async () => {
    const asked = await ask(dal, "POST", "/v1/office/plan", { plan: "pro50" });
    const before = patches().length;
    const done = await ask(dal, "POST", "/v1/office/plan", { plan: "pro50", confirm: true });
    const none = await ask(dal, "POST", "/v1/office/plan", { plan: "pro99", confirm: true });
    return (asked.status === 409 && asked.body.needs.plan.id === "pro50" && done.body.office.tier.id === "pro50" && patches().length === before + 1 && none.body.error === "plan_invalid") || { asked: asked.body, done: done.body, none: none.body };
  });

  await check("한 고객이 사무실 두 곳을 구독하면 구독도 따로 붙는다", async () => {
    const second = newKey();
    await ask(second, "POST", "/v1/offices", { name: "byeolbit" });
    polar.keys["HAEGOM-TIER-CODE-0025"] = { status: "granted", expires_at: null, customer_id: "cus_t1" };
    polar.customers.cus_t1.push({ id: "sub_t2", product_id: "p25y", current_period_start: iso(now - day), current_period_end: iso(now + 364 * day) });
    const res = await ask(second, "POST", "/v1/office/license", { key: "HAEGOM-TIER-CODE-0025" });
    const offices = tiers.internals.data().offices;
    return (res.body.office.tier.id === "pro25" && res.body.office.interval === "year" && offices.byeolbit.subscriptionId === "sub_t2" && offices.dalbit.subscriptionId === "sub_t1") || { res: res.body, a: offices.dalbit.subscriptionId, b: offices.byeolbit.subscriptionId };
  });

  await check("사무실이 동시에 열 수 있는 연결 수는 단계를 따른다 — 사람 수를 속여도 길은 낸 만큼만 열린다", async () => {
    const capOf = (office) => Number((new RegExp(`listen 127\\.0\\.0\\.2:${office.slot}; limit_conn peroffice (\\d+);`).exec(fs.readFileSync(path.join(tierDir, "limits.conf"), "utf8")) || [])[1]);
    const o = tiers.internals.data().offices;
    const now50 = capOf(o.dalbit); // 앞에서 Pro 50 으로 올렸다
    const yearly25 = capOf(o.byeolbit);
    // 고친 해곰이 사람 수를 1명이라고 알려도 한도는 그대로다 (단계가 정한다)
    await ask(dal, "PUT", "/v1/office/seats", { count: 1 });
    const lied = capOf(o.dalbit);
    await ask(dal, "POST", "/v1/office/plan", { plan: "pro10" });
    polar.customers.cus_t1[0].product_id = "p10m";
    const { raw, headers } = sign({ type: "subscription.updated", data: { id: "sub_t1", customer_id: "cus_t1" } });
    await tiers.webhook(headers, raw, JSON.parse(raw));
    const down = capOf(o.dalbit);
    const view = (await ask(dal, "GET", "/v1/office")).body.office;
    return (now50 === 400 && yearly25 === 200 && lied === 400 && down === 80 && view.maxConnections === 80) || { now50, yearly25, lied, down, view: view.maxConnections };
  });

  await check("달러로 구독한 사무실에는 달러 값으로 보여 주고 달러로 어림한다 (값은 Polar 의 상품에서 읽는다)", async () => {
    const usd = newKey();
    await ask(usd, "POST", "/v1/offices", { name: "haetsal" });
    polar.keys["HAEGOM-TIER-CODE-USD1"] = { status: "granted", expires_at: null, customer_id: "cus_us" };
    polar.customers.cus_us = [{ id: "sub_us", product_id: "p10m", currency: "usd", amount: 990, current_period_start: iso(now - 10 * day), current_period_end: iso(now + 20 * day) }];
    const lic = (await ask(usd, "POST", "/v1/office/license", { key: "HAEGOM-TIER-CODE-USD1" })).body.office;
    const res = await ask(usd, "PUT", "/v1/office/seats", { count: 11 });
    const n = res.body.needs || {};
    const won = (await ask(dal, "GET", "/v1/office")).body.office; // 원화로 구독한 사무실은 그대로 원화
    return (
      (lic.currency === "usd" && lic.tier.price === 990 && lic.tier.currency === "usd" && lic.tiers[2].price === 2990 && lic.tiers[2].yearPrice === null &&
        n.currency === "usd" && n.price === 1990 && n.chargeNow === 667 && n.plan.price === 1990 && won.currency === "krw" && won.tier.price === 9900 && won.tiers[1].yearPrice === 199000) ||
      { lic, needs: n, won: won.tier }
    );
  });

  await check("그 통화의 값이 없는 단계로는 바꾸지 않는다 — 확인받기 전에 알려 준다", async () => {
    const yearlyUsd = newKey();
    await ask(yearlyUsd, "POST", "/v1/offices", { name: "norang" });
    polar.keys["HAEGOM-TIER-CODE-USD2"] = { status: "granted", expires_at: null, customer_id: "cus_us2" };
    polar.customers.cus_us2 = [{ id: "sub_us2", product_id: "p25y", currency: "usd", current_period_start: iso(now - day), current_period_end: iso(now + 364 * day) }];
    await ask(yearlyUsd, "POST", "/v1/office/license", { key: "HAEGOM-TIER-CODE-USD2" });
    const before = patches().length;
    const res = await ask(yearlyUsd, "POST", "/v1/office/plan", { plan: "pro50", confirm: true }); // Pro 50 연 상품에는 달러 값이 없다
    return (res.status === 409 && res.body.error === "plan_currency" && patches().length === before) || res.body;
  });

  await check("값을 못 읽어도 원화 구독은 표의 값으로 계속된다", async () => {
    const fresh = createBilling({ token: "t", orgId: "org_1", benefitId: "ben_pro", api: "https://polar.test/v1", fetch: fakeFetch, now: () => now, plans });
    polar.productsDown = true;
    const price = await fresh.priceIn(fresh.planOf("pro25"), "month", "krw");
    let usd = "";
    try {
      await fresh.priceIn(fresh.planOf("pro25"), "month", "usd");
    } catch (err) {
      usd = err.code;
    }
    polar.productsDown = false;
    return (price === 19900 && usd === "plan_refused" && fresh.planView(fresh.planOf("pro25")).price === 19900) || { price, usd };
  });

  await check("단계를 켠 서버는 해곰 Pro 의 혜택에서 나온 코드만 받는다 (같은 조직의 다른 상품 코드로는 안 열린다)", async () => {
    const other = newKey();
    await ask(other, "POST", "/v1/offices", { name: "dareun" });
    polar.keys["OTHERAPP-CODE-0001"] = { status: "granted", expires_at: null, customer_id: "cus_other", benefit: "ben_other_product" };
    const res = await ask(other, "POST", "/v1/office/license", { key: "OTHERAPP-CODE-0001" });
    const sent = polar.asked.filter((q) => q.url.endsWith("/license-keys/validate")).pop();
    // 혜택 번호를 빠뜨린 서버: 코드를 확인하지 않는다 (아무 코드나 받느니 멈춘다)
    const loose = createBilling({ token: "t", orgId: "org_1", api: "https://polar.test/v1", fetch: fakeFetch, now: () => now, plans });
    let refused = "";
    try {
      await loose.licenseOf("OTHERAPP-CODE-0001");
    } catch (err) {
      refused = err.message;
    }
    return (res.status === 400 && res.body.error === "license_invalid" && sent.body.benefit_id === "ben_pro" && /POLAR_BENEFIT_ID/.test(refused)) || { res: res.body, sent: sent.body, refused };
  });

  await check("단계 상품을 알려 주지 않은 서버에서는 예전처럼 사람 수를 세지 않는다", async () => {
    const res = await call(paid, pro, "PUT", "/v1/office/seats", { count: 500 }, { time: now + 7001 });
    return (res.status === 200 && res.body.office.tier === undefined && res.body.office.standing === "active") || res.body;
  });

  // ---------- 해곰 쪽: 사람 수를 알리고, 자리가 없으면 "어느 단계로 · 얼마" 를 받아 온다 ----------
  await check("해곰: 단계가 있는 구독이면 사람마다 켜야 하고, 자리가 없을 때는 확인한 뒤에만 단계가 오른다", async () => {
    const http = require("http");
    const liveDir = fs.mkdtempSync(path.join(os.tmpdir(), "haegom-live-tier-"));
    const live = createRegistry({ domain: "relay.test", dir: liveDir, reload: () => {}, billing: createBilling({ token: "t", orgId: "org_1", benefitId: "ben_pro", webhookSecret: SECRET, api: "https://polar.test/v1", fetch: fakeFetch, plans }) });
    const server = http.createServer(live.handle);
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    const before = process.env.HAEGOM_RELAY_API;
    process.env.HAEGOM_RELAY_API = `http://127.0.0.1:${server.address().port}`;
    const outside = require("./outsideAccess");
    const st = outside.internals.state;
    const documents = memoryDocuments();
    Object.assign(st, { app: () => {}, documents, info: null, billing: null, stopped: true });
    try {
      polar.keys["HAEGOM-APP-TIER-0001"] = { status: "granted", expires_at: null, customer_id: "cus_t9" };
      polar.customers.cus_t9 = [{ id: "sub_t9", product_id: "p10m", current_period_start: iso(Date.now() - 15 * day), current_period_end: iso(Date.now() + 15 * day) }];
      const open = outside.seatLimited(); // 아직 주소가 없다
      await outside.applyLicense("HAEGOM-APP-TIER-0001");
      await outside.enable({ name: "saebyeok" });
      const limited = outside.seatLimited();
      const ten = await outside.setSeats(10);
      let refused = null;
      try {
        await outside.setSeats(11);
      } catch (err) {
        refused = err;
      }
      const stillTen = live.internals.data().offices.saebyeok.seats;
      const up = await outside.setSeats(11, { upgradeTo: "pro25" });
      let asked = null;
      try {
        await outside.changePlan("pro50");
      } catch (err) {
        asked = err;
      }
      const remembered = documents.get(outside.DOC, {}).seatLimited;
      st.billing = null; // 중계에 닿지 못한 채 켜진 것처럼
      const offline = outside.seatLimited();
      return (
        (open === false && limited === true && ten.tier.id === "pro10" && ten.seatsUsed === 10 && refused && refused.code === "upgrade_needed" && refused.status === 409 && refused.needs.plan.id === "pro25" && refused.needs.chargeNow > 0 && stillTen === 10 &&
          up.tier.id === "pro25" && up.seatsUsed === 11 && asked && asked.code === "upgrade_needed" && asked.needs.plan.id === "pro50" && remembered === true && offline === true) ||
        { open, limited, ten, refused: refused && { code: refused.code, needs: refused.needs }, stillTen, up, asked: asked && asked.code, remembered, offline }
      );
    } finally {
      await outside.stop().catch(() => {});
      Object.assign(st, { info: null, billing: null });
      if (before === undefined) delete process.env.HAEGOM_RELAY_API;
      else process.env.HAEGOM_RELAY_API = before;
      server.close();
    }
  });

  // ---------- 해곰 쪽: 코드를 먼저 넣고, 그다음 주소를 정한다 ----------
  await check("해곰: Pro 를 사기 전에는 Pro 기능이 잠겨 있고, 코드를 넣으면 열린다 — 주소를 정하는 순간 그 코드가 사무실에 붙는다", async () => {
    const http = require("http");
    // 해곰은 진짜 시계로 서명한다 → 진짜 시계로 도는 등록 서버를 따로 세운다
    const liveDir = fs.mkdtempSync(path.join(os.tmpdir(), "haegom-live-"));
    const live = createRegistry({ domain: "relay.test", dir: liveDir, reload: () => {}, billing: createBilling({ token: "t", orgId: "org_1", webhookSecret: SECRET, buyUrl: "https://guudgood.com/haegom", api: "https://polar.test/v1", fetch: fakeFetch }) });
    const server = http.createServer(live.handle);
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    const before = process.env.HAEGOM_RELAY_API;
    process.env.HAEGOM_RELAY_API = `http://127.0.0.1:${server.address().port}`;
    const outside = require("./outsideAccess");
    const st = outside.internals.state;
    const documents = memoryDocuments();
    Object.assign(st, { app: () => {}, documents, info: null, billing: null, stopped: true });
    try {
      await outside.refreshInfo({ maxAgeMs: 0 });
      const locked = outside.status().pro;
      let wrong = "";
      try {
        await outside.applyLicense("HAEGOM-NOPE-0000");
      } catch (err) {
        wrong = err.code;
      }
      polar.keys["HAEGOM-APP-CODE-7777"] = { status: "granted", expires_at: null, customer_id: "cus_99" };
      await outside.applyLicense("HAEGOM-APP-CODE-7777");
      const unlocked = outside.status().pro;
      const stored = JSON.stringify(documents.get(outside.DOC, {}));
      const result = await outside.enable({ name: "noeul" });
      const office = live.internals.data().offices.noeul;
      const after = documents.get(outside.DOC, {});
      return (
        (locked.charges === true && locked.unlocked === false && wrong === "license_invalid" && unlocked.unlocked === true && unlocked.bought === true && unlocked.codeHint === "7777" && !stored.includes("HAEGOM-APP-CODE-7777") &&
          office && office.licenseKey === "HAEGOM-APP-CODE-7777" && result.billing.standing === "active" && !after.proCode) ||
        { locked, wrong, unlocked, office: office && { key: office.licenseKey, paid: office.paid }, billing: result.billing, left: Boolean(after.proCode) }
      );
    } finally {
      await outside.stop().catch(() => {});
      Object.assign(st, { info: null, billing: null });
      if (before === undefined) delete process.env.HAEGOM_RELAY_API;
      else process.env.HAEGOM_RELAY_API = before;
      server.close();
    }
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
