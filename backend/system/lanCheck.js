#!/usr/bin/env node
// 사무실 안 접속 점검:  npm run lan:check   (PostgreSQL 없이 돈다 — 설정 문서는 메모리)
const assert = require("assert");
const http = require("http");
const lan = require("./lanAccess");
const { isPrivateV4, isLocalClient, lanAddresses, localName, allowedHosts, guard } = lan.internals;

let pass = 0;
const fails = [];
async function check(name, fn) {
  try {
    await fn();
    pass += 1;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    fails.push(`${name} — ${err.message}`);
    console.log(`  ✗ ${name} — ${err.message}`);
  }
}

function get(port, { host, path = "/" } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, path, headers: host ? { Host: host, "X-Forwarded-For": "8.8.8.8", "X-Forwarded-Proto": "https" } : {} }, (res) => {
      let body = "";
      res.on("data", (d) => (body += d));
      res.on("end", () => resolve({ status: res.statusCode, body }));
    });
    req.on("error", reject);
    req.end();
  });
}

const OFFICE = {
  lo0: [{ address: "127.0.0.1", family: "IPv4", internal: true }],
  en0: [
    { address: "fe80::1", family: "IPv6", internal: false },
    { address: "192.168.0.12", family: "IPv4", internal: false },
  ],
  en5: [{ address: "10.0.0.7", family: "IPv4", internal: false }],
  utun3: [{ address: "10.8.0.2", family: "IPv4", internal: false }],
  "vEthernet (WSL)": [{ address: "172.20.16.1", family: "IPv4", internal: false }],
  docker0: [{ address: "172.17.0.1", family: "IPv4", internal: false }],
  wan0: [{ address: "203.0.113.9", family: "IPv4", internal: false }],
};

(async () => {
  console.log("사무실 안 접속 — 주소 고르기");
  await check("사설 주소만 사무실 주소로 본다", () => {
    for (const ip of ["192.168.0.12", "10.1.2.3", "172.16.0.1", "172.31.255.254"]) assert.ok(isPrivateV4(ip), ip);
    for (const ip of ["8.8.8.8", "172.32.0.1", "172.15.0.1", "169.254.1.1", "100.64.0.1", "127.0.0.1", "abc", "999.1.1.1"]) assert.ok(!isPrivateV4(ip), ip);
  });
  await check("가상 랜카드 · 공인 주소 · IPv6 는 빼고, 192.168 을 먼저 준다", () => {
    assert.deepStrictEqual(lanAddresses(OFFICE), ["192.168.0.12", "10.0.0.7"]);
    assert.deepStrictEqual(lanAddresses({ lo: OFFICE.lo0 }), []);
  });
  await check("PC 이름 주소는 영문 이름일 때만 만든다", () => {
    assert.strictEqual(localName("MacBook-Pro-2.local"), "macbook-pro-2.local");
    assert.strictEqual(localName("DESKTOP-AB12CD"), "desktop-ab12cd.local");
    assert.strictEqual(localName("office-pc.corp.example"), "office-pc.local");
    assert.strictEqual(localName("사무실PC"), null);
    assert.strictEqual(localName(""), null);
  });
  await check("들어온 쪽이 사무실 안인지 가린다 (IPv4 를 IPv6 로 적은 것도)", () => {
    for (const ip of ["192.168.0.30", "::ffff:192.168.0.30", "10.0.0.2", "127.0.0.1", "::1", "169.254.3.4"]) assert.ok(isLocalClient(ip), ip);
    for (const ip of ["8.8.8.8", "::ffff:203.0.113.5", "2001:db8::1", "", undefined]) assert.ok(!isLocalClient(ip), String(ip));
  });

  console.log("사무실 안 접속 — 문 앞에서 거르기");
  let seen = null;
  const app = (req, res) => {
    seen = { lan: req.haegomLan, forwarded: req.headers["x-forwarded-for"], proto: req.headers["x-forwarded-proto"] };
    res.end("ok");
  };
  let hosts = new Set();
  const server = http.createServer(guard(app, () => hosts));
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  hosts = allowedHosts(["192.168.0.12"], port, "office-pc.local");

  await check("알려 준 주소로 오면 앱으로 넘긴다 (숫자 주소 · 이름 주소)", async () => {
    assert.strictEqual((await get(port, { host: `192.168.0.12:${port}` })).status, 200);
    assert.strictEqual((await get(port, { host: `OFFICE-PC.local:${port}` })).status, 200);
  });
  await check("다른 이름으로 오면 거절한다 (다른 사이트가 이름만 바꿔 붙는 것)", async () => {
    seen = null;
    const r = await get(port, { host: "evil.example.com" });
    assert.strictEqual(r.status, 421);
    assert.strictEqual(seen, null, "앱까지 들어갔다");
    assert.strictEqual((await get(port, { host: "192.168.0.12:9999" })).status, 421, "포트가 달라도 받았다");
  });
  await check("들어온 쪽이 적어 보낸 전달 머리말은 지우고, 랜으로 왔다는 표시를 단다", async () => {
    await get(port, { host: `192.168.0.12:${port}` });
    assert.deepStrictEqual(seen, { lan: true, forwarded: undefined, proto: undefined });
  });
  await check("사무실 밖 주소에서 오면 거절한다", async () => {
    let status = null;
    const handler = guard(app, () => hosts);
    seen = null;
    handler({ socket: { remoteAddress: "203.0.113.5" }, headers: { host: `192.168.0.12:${port}` } }, { writeHead: (s) => (status = s), end: () => {} });
    assert.strictEqual(status, 403);
    assert.strictEqual(seen, null);
  });
  await new Promise((resolve) => server.close(resolve));

  console.log("사무실 안 접속 — 켜고 끄기");
  const store = new Map();
  const documents = { get: (key, fallback) => (store.has(key) ? store.get(key) : fallback), set: async (key, value) => void store.set(key, value) };
  const fakeInterfaces = () => ({ eth0: [{ address: "192.168.250.250", family: "IPv4", internal: false }] });

  await check("설치 파일로 깐 해곰이 아니면 켤 수 없다", async () => {
    delete process.env.HAEGOM_DESKTOP;
    await lan.start(app, 45999, { documents, interfaces: fakeInterfaces });
    assert.strictEqual(lan.status().available, false);
    await assert.rejects(() => lan.setEnabled(true), /세부 설정/);
  });
  await check("기본은 꺼져 있고, 꺼져 있으면 문을 열지 않는다", async () => {
    process.env.HAEGOM_DESKTOP = "1";
    const s = lan.status();
    assert.deepStrictEqual([s.available, s.enabled, s.addresses.length, s.problem], [true, false, 0, null]);
  });
  await check("켰는데 그 주소에 문을 못 열면 '문제' 로 알려 준다 (지어낸 주소를 보여 주지 않는다)", async () => {
    // 192.168.250.250 은 이 기계에 없는 주소라 여는 데 실패한다
    const s = await lan.setEnabled(true, { updatedBy: "check" });
    assert.strictEqual(s.enabled, true);
    assert.strictEqual(s.addresses.length, 0);
    assert.strictEqual(s.problem, "open_failed");
    assert.ok(s.error, "실패 이유가 없다");
  });
  await check("랜에 연결되어 있지 않으면 그렇게 알려 준다", async () => {
    lan.internals.state.interfaces = () => ({});
    await lan.sync();
    assert.strictEqual(lan.status().problem, "no_network");
  });
  await check("끄면 저장되고 문이 닫힌다", async () => {
    const s = await lan.setEnabled(false);
    assert.strictEqual(s.enabled, false);
    assert.strictEqual(store.get(lan.DOC).enabled, false);
    assert.strictEqual(lan.internals.state.servers.size, 0);
  });
  await lan.stop();

  console.log(`\n${pass} checks passed${fails.length ? `, ${fails.length} failed` : ""}`);
  process.exit(fails.length ? 1 : 0);
})();
