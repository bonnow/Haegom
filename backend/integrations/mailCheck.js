// ==========================================
// 범용 메일 점검:  npm run mail:check
//   이 PC 에 가짜 IMAP · SMTP 서버를 띄우고 진짜 약속(프로토콜)으로 붙어 본다.
//   (1) 서비스 표 · 주소 검사 (2) 찾기 · 읽기 · 보내기 (3) 내 계정에서 연결 · 끊기 · 남의 것 (4) 틀린 비밀번호
// ==========================================
process.env.HAEGOM_MAIL_ALLOW_PLAIN = "1";
const assert = require("assert");
const express = require("express");

const documents = require("../db/documents");
const mem = new Map();
const clone = (v) => (v === undefined ? v : JSON.parse(JSON.stringify(v)));
documents.get = (key, fallback) => (mem.has(key) ? clone(mem.get(key)) : typeof fallback === "function" ? fallback() : clone(fallback));
documents.has = (key) => mem.has(key);
documents.mutate = async (key, fn, options = {}) => {
  const initial = typeof options.fallback === "function" ? options.fallback() : options.fallback === undefined ? {} : clone(options.fallback);
  const draft = mem.has(key) ? clone(mem.get(key)) : initial;
  const result = await fn(draft);
  mem.set(key, clone(draft));
  return result;
};
documents.set = async (key, value) => {
  mem.set(key, clone(value));
};
const envelope = require("../security/envelope");
envelope.seal = (_c, plain) => `enc:test:${Buffer.from(String(plain)).toString("base64")}`;
envelope.open = (value) => Buffer.from(String(value).replace(/^enc:test:/, ""), "base64").toString();
envelope.isEncrypted = (value) => String(value).startsWith("enc:");
const audit = require("../security/audit");
const events = [];
audit.record = async (entry) => {
  events.push(`${entry.event}:${entry.outcome || "ok"}`);
};

const store = require("./store");
const outboundContext = require("../security/outboundContext");
const mail = require("./connectors/mail");
const account = require("../easy/mail");
const mailSetup = require("../easy/mailSetup");

const IMAP_PORT = 11143;
const SMTP_PORT = 11025;
const sent = [];

function startServers() {
  const hoodiecrow = require("hoodiecrow-imap");
  const { SMTPServer } = require("smtp-server");
  const now = Date.now();
  const p = (n) => String(n).padStart(2, "0");
  const idate = (ago) => {
    const t = new Date(now - ago * 86400000);
    const M = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][t.getUTCMonth()];
    return `${p(t.getUTCDate())}-${M}-${t.getUTCFullYear()} ${p(t.getUTCHours())}:${p(t.getUTCMinutes())}:${p(t.getUTCSeconds())} +0000`;
  };
  const mk = (from, subject, body, ago) =>
    `From: ${from}\r\nTo: testuser@example.com\r\nSubject: =?UTF-8?B?${Buffer.from(subject).toString("base64")}?=\r\nDate: ${new Date(now - ago * 86400000).toUTCString()}\r\nMIME-Version: 1.0\r\nContent-Type: text/plain; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n${Buffer.from(body).toString("base64")}\r\n`;
  const imap = hoodiecrow({
    plugins: ["ID", "UIDPLUS", "LITERALPLUS"],
    storage: {
      INBOX: {
        messages: [
          { raw: mk('"김 과장" <kim@hanbit.co.kr>', "12월 견적서 보내드립니다", "안녕하세요. 견적서 첨부드립니다.", 2), internaldate: idate(2), flags: [] },
          { raw: mk('"박 대리" <park@duri.co.kr>', "회의 일정 변경", "목요일 3시로 옮기면 어떨까요?", 1), internaldate: idate(1), flags: ["\\Seen"] },
          { raw: mk("news@example.com", "Weekly newsletter", "Hello there", 0), internaldate: idate(0), flags: [] },
        ],
      },
    },
  });
  const smtp = new SMTPServer({
    disabledCommands: ["STARTTLS"],
    allowInsecureAuth: true,
    onAuth: (auth, _session, cb) => (auth.username === "testuser" && auth.password === "testpass" ? cb(null, { user: "ok" }) : cb(new Error("535 Invalid credentials"))),
    onData(stream, session, cb) {
      let raw = "";
      stream.on("data", (c) => (raw += c));
      stream.on("end", () => {
        sent.push({ to: session.envelope.rcptTo.map((r) => r.address), raw });
        cb();
      });
    },
  });
  return Promise.all([new Promise((r) => imap.listen(IMAP_PORT, r)), new Promise((r) => smtp.listen(SMTP_PORT, "127.0.0.1", r))]);
}

// 가짜 일정 서버 (CalDAV) — 진짜 서버처럼 세 번 물어야 캘린더가 나오고, 네 번째에 일정을 준다
const CAL_PORT = 11080;
const calSeen = [];
function startCalendar() {
  const http = require("http");
  const multi = (body) => `<?xml version="1.0" encoding="utf-8"?><D:multistatus xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav">${body}</D:multistatus>`;
  const now = new Date();
  const ymd = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Seoul" }).format(now).replace(/-/g, "");
  const ics = (body) => `BEGIN:VCALENDAR\r\nVERSION:2.0\r\n${body}END:VCALENDAR\r\n`;
  const work = ics(
    `BEGIN:VEVENT\r\nUID:a1\r\nSUMMARY:거래처 미팅\\, 2차\r\nDTSTART;TZID=Asia/Seoul:${ymd}T140000\r\nDTEND;TZID=Asia/Seoul:${ymd}T150000\r\nLOCATION:3층 회의실\r\nEND:VEVENT\r\n` +
      `BEGIN:VEVENT\r\nUID:a2\r\nSUMMARY:매일 아침 점검\r\nDTSTART;TZID=Asia/Seoul:20260105T090000\r\nDTEND;TZID=Asia/Seoul:20260105T093000\r\nRRULE:FREQ=DAILY\r\nEND:VEVENT\r\n` +
      `BEGIN:VEVENT\r\nUID:a3\r\nSUMMARY:취소된 약속\r\nSTATUS:CANCELLED\r\nDTSTART;TZID=Asia/Seoul:${ymd}T160000\r\nEND:VEVENT\r\n`
  );
  const personal = ics(`BEGIN:VEVENT\r\nUID:b1\r\nSUMMARY:창립기념일\r\nDTSTART;VALUE=DATE:${ymd}\r\nEND:VEVENT\r\n`);
  const esc = (t) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;");
  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      calSeen.push(`${req.method} ${req.url}`);
      if (req.headers.authorization !== `Basic ${Buffer.from("testuser:testpass").toString("base64")}`) return res.writeHead(401).end();
      const send = (body) => res.writeHead(207, { "Content-Type": "application/xml; charset=utf-8" }).end(multi(body));
      if (req.method === "PROPFIND" && req.url === "/") return send(`<D:response><D:href>/</D:href><D:propstat><D:prop><D:current-user-principal><D:href>/principals/testuser/</D:href></D:current-user-principal></D:prop></D:propstat></D:response>`);
      if (req.method === "PROPFIND" && req.url === "/principals/testuser/") return send(`<D:response><D:href>/principals/testuser/</D:href><D:propstat><D:prop><C:calendar-home-set><D:href>/calendars/testuser/</D:href></C:calendar-home-set></D:prop></D:propstat></D:response>`);
      if (req.method === "PROPFIND" && req.url === "/calendars/testuser/")
        return send(
          `<D:response><D:href>/calendars/testuser/</D:href><D:propstat><D:prop><D:resourcetype><D:collection/></D:resourcetype></D:prop></D:propstat></D:response>` +
            `<D:response><D:href>/calendars/testuser/work/</D:href><D:propstat><D:prop><D:resourcetype><D:collection/><C:calendar/></D:resourcetype><D:displayname>업무</D:displayname><C:supported-calendar-component-set><C:comp name="VEVENT"/></C:supported-calendar-component-set></D:prop></D:propstat></D:response>` +
            `<D:response><D:href>/calendars/testuser/me/</D:href><D:propstat><D:prop><D:resourcetype><D:collection/><C:calendar/></D:resourcetype><D:displayname>내 캘린더</D:displayname></D:prop></D:propstat></D:response>` +
            `<D:response><D:href>/calendars/testuser/todo/</D:href><D:propstat><D:prop><D:resourcetype><D:collection/><C:calendar/></D:resourcetype><D:displayname>할 일</D:displayname><C:supported-calendar-component-set><C:comp name="VTODO"/></C:supported-calendar-component-set></D:prop></D:propstat></D:response>`
        );
      if (req.method === "REPORT" && /time-range/.test(raw)) {
        const data = req.url === "/calendars/testuser/work/" ? work : req.url === "/calendars/testuser/me/" ? personal : null;
        if (data) return send(`<D:response><D:href>${req.url}1.ics</D:href><D:propstat><D:prop><C:calendar-data>${esc(data)}</C:calendar-data></D:prop></D:propstat></D:response>`);
      }
      res.writeHead(404).end();
    });
  });
  return new Promise((r) => server.listen(CAL_PORT, "127.0.0.1", r));
}

let passed = 0;
async function check(name, fn) {
  await fn();
  passed++;
  console.log(`  ✓ ${name}`);
}

async function main() {
  await startServers();
  await startCalendar();
  const servers = { imapHost: "127.0.0.1", imapPort: IMAP_PORT, smtpHost: "127.0.0.1", smtpPort: SMTP_PORT };
  const ctx = (pass = "testpass") => ({ config: { email: "testuser@example.com", loginName: "testuser", ...servers }, secrets: { password: pass } });
  const run = (name, args, c = ctx()) => outboundContext.run({}, () => mail.actions.find((a) => a.name === name).run(c, args));

  console.log("서비스 표와 주소");
  await check("주소로 서비스를 짐작한다", () => {
    const { guessProvider } = mail._internals;
    assert.strictEqual(guessProvider("a@naver.com").id, "naver");
    assert.strictEqual(guessProvider("a@hanmail.net").id, "daum");
    assert.strictEqual(guessProvider("a@gmail.com").id, "gmail");
    assert.strictEqual(guessProvider("a@our-company.co.kr"), null);
  });
  await check("고른 서비스는 표의 주소를 쓰고, 넣은 주소는 무시한다", () => {
    const s = mail._internals.resolveServers({ provider: "naver", imapHost: "evil.example", smtpHost: "evil.example" });
    assert.deepStrictEqual(s, { imapHost: "imap.naver.com", imapPort: 993, smtpHost: "smtp.naver.com", smtpPort: 587 });
  });
  await check("직접 입력: 보안 연결 포트만, 이상한 주소는 거절", () => {
    const { resolveServers } = mail._internals;
    delete process.env.HAEGOM_MAIL_ALLOW_PLAIN;
    assert.deepStrictEqual(resolveServers({ provider: "custom", imapHost: "Mail.Our.co.kr", smtpHost: "mail.our.co.kr", smtpPort: 587 }), { imapHost: "mail.our.co.kr", imapPort: 993, smtpHost: "mail.our.co.kr", smtpPort: 587 });
    assert.throws(() => resolveServers({ provider: "custom", imapHost: "mail.our.co.kr", imapPort: 143, smtpHost: "mail.our.co.kr" }), /993/);
    assert.throws(() => resolveServers({ provider: "custom", imapHost: "mail.our.co.kr", smtpHost: "mail.our.co.kr", smtpPort: 25 }), /465/);
    for (const bad of ["127.0.0.1", "localhost", "http://x.com", "a b.com", "x.com/path", ""]) assert.throws(() => resolveServers({ provider: "custom", imapHost: bad, smtpHost: "mail.our.co.kr" }), /주소/);
    assert.throws(() => resolveServers({ provider: "nope" }), /골라/);
    process.env.HAEGOM_MAIL_ALLOW_PLAIN = "1";
  });
  await check("본인만 쓰는 연결이다", () => {
    const integration = { config: { ownerUsername: "kim" } };
    assert.strictEqual(mail.personal, true);
    assert.strictEqual(mail.allowedFor(integration, mail.actions[0], { username: "kim" }), true);
    assert.strictEqual(mail.allowedFor(integration, mail.actions[0], { username: "boss" }), false);
    assert.strictEqual(mail.allowedFor(integration, mail.actions[0], null), false);
  });

  console.log("찾기 · 읽기 · 보내기");
  await check("연결 확인", async () => assert.match((await outboundContext.run({}, () => mail.test(ctx()))).summary, /testuser@example.com/));
  await check("최근 메일: 새것부터, 안 읽음 표시", async () => {
    const out = await run("search_mail", {});
    assert.deepStrictEqual(out.messages.map((m) => m.subject), ["Weekly newsletter", "회의 일정 변경", "12월 견적서 보내드립니다"]);
    assert.deepStrictEqual(out.messages.map((m) => m.unread), [true, false, true]);
  });
  await check("한글 낱말 · 보낸 사람 · 안 읽은 것으로 찾는다", async () => {
    assert.deepStrictEqual((await run("search_mail", { query: "견적서" })).messages.map((m) => m.from), ["김 과장 <kim@hanbit.co.kr>"]);
    assert.deepStrictEqual((await run("search_mail", { from: "박 대리" })).messages.map((m) => m.subject), ["회의 일정 변경"]);
    assert.strictEqual((await run("search_mail", { unread: true })).count, 2);
    assert.strictEqual((await run("search_mail", { query: "없는말" })).count, 0);
  });
  await check("메일 읽기: 한글 본문", async () => {
    const found = await run("search_mail", { query: "견적서" });
    const out = await run("read_mail", { id: found.messages[0].id });
    assert.strictEqual(out.body, "안녕하세요. 견적서 첨부드립니다.");
    await assert.rejects(run("read_mail", { id: "../etc" }), /메일 ID/);
    await assert.rejects(run("read_mail", { id: "999" }), /찾지 못했/);
  });
  await check("메일 보내기: 참조 포함, 제목에 다른 헤더를 끼워 넣을 수 없다", async () => {
    const out = await run("send_mail", { to: "lee@partner.co.kr", cc: "boss@example.com", subject: "견적 회신\r\nBcc: evil@x.com", body: "안녕하세요.\n견적 잘 받았습니다." });
    assert.strictEqual(out.sent, true);
    assert.deepStrictEqual(sent[0].to, ["lee@partner.co.kr", "boss@example.com"]);
    assert.ok(!/^Bcc:/im.test(sent[0].raw));
    assert.match(sent[0].raw, /^From: testuser@example\.com/m);
    await assert.rejects(run("send_mail", { to: "not-an-address", subject: "a", body: "b" }), /메일 주소가 아니/);
    await assert.rejects(run("send_mail", { to: "a@b.co", subject: "", body: "b" }), /제목/);
  });
  await check("비밀번호가 틀리면 알아듣게 말한다", async () => {
    await assert.rejects(outboundContext.run({}, () => mail.test(ctx("wrong"))), (e) => e.status === 401 && /비밀번호가 맞지 않/.test(e.message));
  });

  console.log("일정 (CalDAV)");
  const calCtx = (pass = "testpass") => ({ config: { ...ctx().config, caldavUrl: `http://127.0.0.1:${CAL_PORT}/` }, secrets: { password: pass } });
  await check("일정을 여는 서비스에만 일정 보기를 내놓는다", () => {
    const listEvents = mail.actions.find((a) => a.name === "list_events");
    const me = { username: "kim" };
    assert.strictEqual(mail.allowedFor({ config: { ownerUsername: "kim", email: "kim@naver.com", imapHost: "imap.naver.com" } }, listEvents, me), true);
    assert.strictEqual(mail.allowedFor({ config: { ownerUsername: "kim", email: "kim@daum.net", imapHost: "imap.daum.net" } }, listEvents, me), false);
    assert.strictEqual(mail.allowedFor({ config: { ownerUsername: "kim", email: "kim@gmail.com", imapHost: "imap.gmail.com" } }, listEvents, me), false, "Google 캘린더는 비밀번호로 안 열린다");
    assert.strictEqual(mail.allowedFor({ config: { ownerUsername: "kim", email: "kim@naver.com", imapHost: "imap.naver.com" } }, listEvents, { username: "boss" }), false);
    // 네이버는 아이디(메일 주소 앞부분)로 들어간다. 로그인 이름을 따로 적었으면 그것으로
    assert.deepStrictEqual(mail.calendarOf({ email: "kim@naver.com", imapHost: "imap.naver.com" }), { url: "https://caldav.calendar.naver.com", user: "kim" });
    assert.strictEqual(mail.calendarOf({ email: "kim@naver.com", loginName: "kim95", imapHost: "imap.naver.com" }).user, "kim95");
  });
  await check("오늘 일정: 여러 캘린더를 모으고, 반복 일정을 펼치고, 취소된 것과 할 일 목록은 뺀다", async () => {
    const out = await run("list_events", {}, calCtx());
    assert.deepStrictEqual(out.events.map((e) => e.title), ["창립기념일", "매일 아침 점검", "거래처 미팅, 2차"]);
    const [day, daily, meeting] = out.events;
    assert.strictEqual(day.allDay, true);
    assert.match(day.start, /^\d{4}-\d{2}-\d{2}$/);
    assert.match(daily.start, /T09:00:00\+09:00$/);
    assert.match(meeting.start, /T14:00:00\+09:00$/);
    assert.match(meeting.end, /T15:00:00\+09:00$/);
    assert.strictEqual(meeting.location, "3층 회의실");
    assert.strictEqual(meeting.calendar, "업무");
    assert.ok(!calSeen.some((l) => /todo/.test(l) && l.startsWith("REPORT")), "할 일 목록에는 묻지 않는다");
  });
  await check("며칠 치: 반복 일정이 날마다 나온다", async () => {
    const out = await run("list_events", { days: 3 }, calCtx());
    assert.strictEqual(out.events.filter((e) => e.title === "매일 아침 점검").length, 3);
  });
  await check("비밀번호가 틀리면 알아듣게 말한다", async () => {
    await assert.rejects(run("list_events", {}, calCtx("wrong")), (e) => e.status === 401 && /앱 비밀번호/.test(e.message));
  });
  await check("일정을 안 여는 연결에서는 안 된다고 말한다", async () => {
    await assert.rejects(run("list_events", {}, ctx()), /일정을 볼 수 없/);
  });

  console.log("내 계정에서 연결");
  let currentUser = { username: "kim", role: "user", kind: "employee" };
  const app = express();
  app.use((req, _res, next) => {
    req.user = currentUser;
    next();
  });
  app.use("/m", express.json(), account.createRouter());
  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}/m`;
  const post = (body) => fetch(base, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const good = { provider: "custom", email: "testuser@example.com", loginName: "testuser", password: "testpass", ...servers };

  await check("처음: 서비스 목록이 나오고 연결은 없다", async () => {
    const body = await (await fetch(base)).json();
    assert.strictEqual(body.connected, null);
    assert.deepStrictEqual(body.providers.map((p) => p.id), ["naver", "gmail", "daum", "kakao", "naverworks", "custom"]);
    assert.strictEqual(body.providers.find((p) => p.id === "custom").needsServers, true);
    assert.ok(body.providers.find((p) => p.id === "naver").steps.length >= 1);
  });
  await check("틀린 비밀번호: 저장하지 않고, 할 일을 같이 알려 준다", async () => {
    const res = await post({ ...good, password: "wrong" });
    assert.strictEqual(res.status, 400);
    const body = await res.json();
    assert.match(body.error, /비밀번호/);
    assert.ok(Array.isArray(body.steps));
    assert.strictEqual(store.listIntegrations().length, 0);
    assert.ok(events.includes("account.mail.connect:error"));
  });
  await check("맞으면 내 연결이 생기고, 비밀번호는 암호화되어 있다", async () => {
    const res = await post(good);
    assert.strictEqual(res.status, 200);
    const body = await res.json();
    assert.strictEqual(body.connected.email, "testuser@example.com");
    assert.ok(!JSON.stringify(body).includes("testpass"));
    const [saved] = store.listIntegrations();
    assert.strictEqual(saved.type, "mail");
    assert.strictEqual(saved.config.ownerUsername, "kim");
    assert.ok(saved.secrets.password.startsWith("enc:"));
    assert.ok(!JSON.stringify(saved).includes("testpass"));
    assert.strictEqual(saved.tools.send_mail.confirm, true, "보내기는 실행 전에 확인");
    assert.strictEqual(saved.tools.search_mail.confirm, false);
  });
  await check("다시 연결해도 늘지 않고, 남에게는 안 보인다", async () => {
    await post(good);
    assert.strictEqual(store.listIntegrations().length, 1);
    currentUser = { username: "boss", role: "admin" };
    assert.strictEqual((await (await fetch(base)).json()).connected, null);
    await fetch(base, { method: "DELETE" });
    assert.strictEqual(store.listIntegrations().length, 1, "남의 연결은 못 끊는다");
    currentUser = { username: "kim", role: "user", kind: "employee" };
  });
  await check("메일 주소 · 비밀번호가 없으면 붙어 보지도 않는다", async () => {
    assert.strictEqual((await post({ ...good, email: "not-mail" })).status, 400);
    assert.strictEqual((await post({ ...good, password: "" })).status, 400);
    assert.strictEqual((await post({ email: "a@our-company.co.kr", password: "x" })).status, 400);
  });
  await check("끊기 · 내보내기", async () => {
    await fetch(base, { method: "DELETE" });
    assert.strictEqual(store.listIntegrations().length, 0);
    await post(good);
    await account.removeOf("kim");
    assert.strictEqual(store.listIntegrations().length, 0);
  });
  console.log("회사의 메일 방식 (세 갈래)");
  await check("고르기 전에는 각자 연결 (예전 그대로)", async () => {
    assert.strictEqual(mailSetup.read().mode, null);
    assert.strictEqual((await (await fetch(base)).json()).setup.mode, "personal");
    assert.strictEqual(mailSetup.googleProblem("a@gmail.com"), null);
  });
  await check("저장할 때 검사한다", () => {
    assert.deepStrictEqual(mailSetup.clean({ mode: "personal" }), { mode: "personal" });
    assert.deepStrictEqual(mailSetup.clean({ mode: "workspace", workspace: { vendor: "google", domain: "@OurCo.co.kr" } }), { mode: "workspace", workspace: { vendor: "google", domain: "ourco.co.kr" } });
    assert.throws(() => mailSetup.clean({ mode: "workspace", workspace: { vendor: "microsoft" } }), /준비 중/);
    assert.throws(() => mailSetup.clean({ mode: "company", company: { service: "custom", imapHost: "mail.ourco.co.kr", smtpHost: "mail.ourco.co.kr" } }), /뒷부분/);
    assert.throws(() => mailSetup.clean({ mode: "company", company: { service: "custom", domain: "ourco.co.kr", imapHost: "bad host", smtpHost: "mail.ourco.co.kr" } }), /주소/);
    assert.deepStrictEqual(mailSetup.clean({ mode: "company", company: { service: "naverworks", domain: "ourco.co.kr", imapHost: "evil.example" } }).company.imapHost, "imap.worksmobile.com");
    assert.throws(() => mailSetup.clean({ mode: "nope" }), /골라/);
    assert.throws(() => mailSetup.clean(null), /골라/);
  });
  await check("B 회사 메일: 직원은 비밀번호만 — 서버는 회사가 정한 것, 회사 주소만 받는다", async () => {
    account._internals.attempts.clear();
    await documents.set(mailSetup.DOC_KEY, { mode: "company", company: { service: "custom", domain: "example.com", ...servers } });
    const view = (await (await fetch(base)).json()).setup;
    assert.deepStrictEqual(view, { mode: "company", domain: "example.com", passwordLabel: "회사 메일 비밀번호", steps: [] });
    // 서비스도 서버도 안 보냈는데 연결된다. 딴 서버를 보내도 무시한다
    const res = await post({ email: "testuser@example.com", loginName: "testuser", password: "testpass", provider: "naver", imapHost: "evil.example", smtpHost: "evil.example" });
    assert.strictEqual(res.status, 200);
    const [saved] = store.listIntegrations();
    assert.strictEqual(saved.config.imapHost, "127.0.0.1");
    assert.strictEqual(saved.config.provider, "custom");
    const other = await post({ email: "someone@naver.com", password: "x" });
    assert.strictEqual(other.status, 400);
    assert.match((await other.json()).error, /@example\.com/);
    assert.strictEqual(mailSetup.googleProblem("a@example.com"), "company_mail");
    await account.removeOf("kim");
  });
  await check("A 워크스페이스: 비밀번호로 연결하는 길은 닫히고, 회사 도메인의 Google 계정만 받는다", async () => {
    account._internals.attempts.clear();
    await documents.set(mailSetup.DOC_KEY, { mode: "workspace", workspace: { vendor: "google", domain: "ourco.co.kr" } });
    const view = (await (await fetch(base)).json()).setup;
    assert.deepStrictEqual(view, { mode: "workspace", vendor: "google", vendorName: "Google Workspace", domain: "ourco.co.kr" });
    const res = await post(good);
    assert.strictEqual(res.status, 400);
    assert.match((await res.json()).error, /Google 로 로그인/);
    assert.strictEqual(store.listIntegrations().length, 0);
    assert.strictEqual(mailSetup.googleProblem("kim@ourco.co.kr"), null);
    assert.strictEqual(mailSetup.googleProblem("kim@gmail.com"), "domain");
    assert.strictEqual(mailSetup.googleProblem("kim@evil-ourco.co.kr"), "domain");
  });
  await check("C 각자 개인 메일: 서비스를 골라 연결한다", async () => {
    account._internals.attempts.clear();
    await documents.set(mailSetup.DOC_KEY, { mode: "personal" });
    assert.strictEqual((await post(good)).status, 200);
    assert.strictEqual(mailSetup.googleProblem("a@gmail.com"), null);
    await account.removeOf("kim");
  });
  await check("관리자 화면: 준비된 것과 준비 중인 것을 구분해서 준다", () => {
    const view = mailSetup.adminView();
    assert.deepStrictEqual(view.workspaces.map((w) => [w.id, w.built]), [["google", true], ["microsoft", false], ["naverworks", false]]);
    assert.deepStrictEqual(view.companyServices.map((s) => [s.id, s.needsServers]), [["naverworks", false], ["custom", true]]);
  });

  await check("너무 여러 번 해 보면 쉬게 한다", async () => {
    account._internals.attempts.clear();
    let last;
    for (let i = 0; i < 9; i++) last = await post({ ...good, password: "wrong" });
    assert.strictEqual(last.status, 429);
  });

  console.log(`\n${passed} checks passed`);
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
