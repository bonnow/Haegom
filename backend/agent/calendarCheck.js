// ==========================================
// 해곰 캘린더 점검:  npm run calendar:check
//   (1) 넣기 · 보기 · 빼기 (2) 공용과 내 일정의 보이는 범위 (3) 고객에게 가는 메일: 저장한 작업(agent/actions.js)이 있을 때만, 그 문구로 (4) 도구
// ==========================================
const assert = require("assert");
const path = require("path");

function stub(request, exports) {
  const resolved = require.resolve(request);
  require.cache[resolved] = { id: resolved, filename: resolved, path: path.dirname(resolved), loaded: true, exports, children: [], paths: [] };
}
const mem = new Map();
stub("../db/documents", {
  get: (key, fallback) => (mem.has(key) ? structuredClone(mem.get(key)) : fallback),
  async mutate(key, fn, options) {
    const draft = mem.has(key) ? structuredClone(mem.get(key)) : structuredClone(options.fallback || {});
    const value = await fn(draft);
    mem.set(key, structuredClone(draft));
    return value;
  },
});
// 메일이 연결된 사람: boss 만. 보낸 메일을 여기에 모은다
const sent = [];
let mailFails = false;
const mailbox = new Set(["boss"]);
stub("../integrations/tools", {
  buildToolset: (user) => ({ byName: mailbox.has(user.username) ? { m: { action: { name: "send_mail" }, owner: user.username } } : {} }),
  execute: async (entry, args, ctx) => {
    if (mailFails) return { ok: false, error: "SMTP 서버가 거절했어요" };
    sent.push({ from: entry.owner, ...args, confirmed: ctx.confirmed, source: ctx.source });
    return { ok: true, result: { sent: true } };
  },
});
stub("../auth/store", { readAuthConfig: () => ({}) });
stub("../auth/accounts", { findAccount: (_c, username) => (["boss", "kim", "lee"].includes(username) ? { username } : null) });
stub("../auth/identity", { buildLocalAdminUser: (a) => ({ username: a.username, kind: "employee" }) });

const calendar = require("./calendar");
const actions = require("./actions");
const BOSS = { username: "boss", role: "admin", kind: "employee", authType: "local", rank: "owner" };
const KIM = { username: "kim", kind: "employee" };
const LEE = { username: "lee", kind: "employee" };

let passed = 0;
async function check(name, fn) {
  try {
    await fn();
    passed += 1;
  } catch (err) {
    console.error(`✗ ${name}\n  ${err.message}`);
    process.exitCode = 1;
  }
}
const day = (n) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Seoul" }).format(new Date(Date.now() + n * 86400000));

(async () => {
  await check("고객이 있으면 공용 일정에, 없으면 내 일정에 들어간다", async () => {
    const booking = await calendar.add(KIM, { title: "김영희 커트", start: `${day(1)}T15:00`, customerName: "김영희" });
    assert.strictEqual(booking.where, "shared");
    assert.strictEqual(booking.start, `${day(1)}T15:00:00+09:00`);
    assert.strictEqual(booking.end, `${day(1)}T16:00:00+09:00`, "끝을 안 정하면 한 시간");
    const own = await calendar.add(KIM, { title: "치과", start: `${day(2)}T10:30`, end: `${day(2)}T11:00` });
    assert.strictEqual(own.where, "mine");
    const allDay = await calendar.add(KIM, { title: "정기 휴무", start: day(3), where: "shared" });
    assert.strictEqual(allDay.allDay, true);
    assert.strictEqual(allDay.start, day(3));
  });
  await check("공용은 모두가 보고, 내 일정은 본인만 본다 (주인도 못 본다)", () => {
    const titles = (u) => calendar.list(u, { from: new Date(), to: new Date(Date.now() + 10 * 86400000) }).map((e) => e.title);
    assert.deepStrictEqual(titles(KIM), ["김영희 커트", "치과", "정기 휴무"]);
    assert.deepStrictEqual(titles(LEE), ["김영희 커트", "정기 휴무"]);
    assert.deepStrictEqual(titles(BOSS), ["김영희 커트", "정기 휴무"]);
  });
  await check("이상한 값은 받지 않는다", async () => {
    await assert.rejects(() => calendar.add(KIM, { title: "", start: `${day(1)}T10:00` }), /제목/);
    await assert.rejects(() => calendar.add(KIM, { title: "x", start: "내일 3시" }), /언제/);
    await assert.rejects(() => calendar.add(KIM, { title: "x", start: `${day(1)}T10:00`, end: `${day(1)}T09:00` }), /뒤여야/);
    await assert.rejects(() => calendar.add(KIM, { title: "x", start: `${day(1)}T10:00`, customerEmail: "not-mail" }), /메일 주소가 아니/);
  });
  await check("빼기: 남의 내 일정은 못 뺀다, 공용은 누구나", async () => {
    const mineId = calendar.list(KIM, {}).find((e) => e.title === "치과").id;
    assert.strictEqual(await calendar.cancel(LEE, mineId), null);
    assert.ok(await calendar.cancel(KIM, mineId));
    const sharedId = calendar.list(LEE, {}).find((e) => e.title === "정기 휴무").id;
    assert.ok(await calendar.cancel(LEE, sharedId));
  });

  await check("저장한 작업이 없으면 고객에게 아무것도 안 보내고 그렇다고 적는다", async () => {
    const e = await calendar.add(KIM, { title: "이철수 상담", start: `${day(1)}T11:00`, customerName: "이철수", customerEmail: "lee@customer.co.kr" });
    assert.strictEqual(e.confirmation.state, "off");
    assert.strictEqual(sent.length, 0);
  });
  await check("'고객 일정이 잡히면' 으로 저장한 작업이 있으면 묻지 않고 그 문구가 나간다 (모두에게 적용한 작업 → 넣은 사람에게 메일이 없으면 저장한 사람 메일로)", async () => {
    await actions.save(BOSS, { name: "예약 확인 메일", when: "booking_added", subject: "[해곰미용실] 예약이 확인되었습니다", body: "{이름}님, 안녕하세요.\n일시: {날짜} {시간}\n내용: {제목}", shop: true });
    const e = await calendar.add(KIM, { title: "박민수 펌 예약", start: `${day(2)}T14:30`, customerName: "박민수\n\nBcc: evil@x.com", customerEmail: "park@customer.co.kr" });
    assert.strictEqual(e.confirmation.state, "sent");
    assert.strictEqual(e.confirmation.action, "예약 확인 메일");
    assert.strictEqual(e.confirmation.from, "boss", "kim 은 메일이 없어서 작업을 저장한 boss 의 메일로");
    const [mail] = sent;
    assert.strictEqual(mail.to, "park@customer.co.kr");
    assert.match(mail.body, /박민수 Bcc: evil@x\.com님, 안녕하세요/, "이름의 줄바꿈은 한 줄로 눌린다");
    assert.match(mail.body, /일시: .*오후 2:30/);
    assert.strictEqual(mail.confirmed, true);
    assert.strictEqual(mail.source, "saved-action");
  });
  await check("고객 주소가 없거나, 보낼 메일이 없거나, 실패하면 그대로 알린다 (예약은 남는다)", async () => {
    assert.strictEqual((await calendar.add(KIM, { title: "전화 예약", start: `${day(3)}T10:00`, customerName: "정하나", customerPhone: "010-1234-5678" })).confirmation.state, "no_address");
    mailbox.clear();
    assert.strictEqual((await calendar.add(KIM, { title: "a", start: `${day(3)}T11:00`, customerName: "가", customerEmail: "a@b.co" })).confirmation.state, "no_sender");
    mailbox.add("boss");
    mailFails = true;
    const failed = await calendar.add(KIM, { title: "b", start: `${day(3)}T12:00`, customerName: "나", customerEmail: "a@b.co" });
    assert.strictEqual(failed.confirmation.state, "failed");
    assert.ok(calendar.list(KIM, {}).some((e) => e.id === failed.id));
    mailFails = false;
  });
  await check("고객이 없는 일정에는 메일을 보내지 않는다", async () => {
    const before = sent.length;
    const e = await calendar.add(KIM, { title: "재고 정리", start: `${day(4)}T09:00`, where: "shared" });
    assert.strictEqual(e.confirmation, undefined);
    assert.strictEqual(sent.length, before);
  });
  await check("예전 '예약 확인 메일' 설정이 남아 있으면 모두에게 적용한 작업으로 한 번만 옮긴다", async () => {
    mem.set("agent.actions", { items: [], mailLog: [], sent: {} });
    mem.set("agent.calendar", { ...mem.get("agent.calendar"), confirm: { enabled: true, shopName: "해곰미용실", subject: "[{가게}] 예약 확인", body: "{이름}님, {가게}입니다. {날짜} {시간}", senderUsername: "boss" } });
    const before = sent.length;
    const e = await calendar.add(KIM, { title: "옮김 확인", start: `${day(5)}T12:00`, customerName: "다", customerEmail: "a@b.co" });
    assert.strictEqual(e.confirmation.state, "sent");
    assert.strictEqual(sent[before].subject, "[해곰미용실] 예약 확인");
    await calendar.add(KIM, { title: "옮김 확인 2", start: `${day(5)}T13:00`, customerName: "라", customerEmail: "a@b.co" });
    assert.strictEqual(mem.get("agent.actions").items.length, 1, "두 번 옮기지 않는다");
    assert.strictEqual(mem.get("agent.actions").items[0].shop, true);
  });

  const tools = calendar.buildToolset(KIM).byName;
  await check("도구: 고객 계정에는 주지 않는다. 넣기는 바로, 빼기는 확인 후", () => {
    assert.deepStrictEqual(calendar.buildToolset({ username: "c", kind: "external" }).tools, []);
    assert.strictEqual(tools.calendar_add.state.confirm, false);
    assert.strictEqual(tools.calendar_cancel.state.confirm, true);
    assert.strictEqual(tools.calendar_view.state.confirm, false);
  });
  await check("도구로 넣으면 확인 메일이 나갔는지를 AI 에게 그대로 알려 준다", async () => {
    const out = await tools.calendar_add.action.run({ user: KIM }, { title: "한소희 염색", start: `${day(1)}T17:00`, customer_name: "한소희", customer_email: "han@customer.co.kr" });
    assert.strictEqual(out.saved, true);
    assert.match(out.customer_mail, /emailed at han@customer\.co\.kr with the saved wording of "일정 확인 메일"/);
    assert.match(out.calendar, /everyone sees/);
    const none = await tools.calendar_add.action.run({ user: KIM }, { title: "노주소 예약", start: `${day(1)}T18:00`, customer_name: "노주소" });
    assert.match(none.customer_mail, /Nothing was sent .* email address is not known/);
  });
  await check("도구로 보기 · 빼기", async () => {
    const out = await tools.calendar_view.action.run({ user: KIM }, { days: 2 });
    assert.ok(out.events.some((e) => e.title === "한소희 염색"));
    const id = out.events.find((e) => e.title === "한소희 염색").id;
    assert.strictEqual(tools.calendar_cancel.action.precheck({ id: "nope" }, { user: KIM }).startsWith("Not removed"), true);
    assert.strictEqual(tools.calendar_cancel.action.precheck({ id }, { user: KIM }), null);
    assert.strictEqual(tools.calendar_cancel.action.confirmView({ id }, { user: KIM }).fields[0].value, "한소희 염색");
    assert.match(tools.calendar_cancel.action.confirmView({ id }, { user: KIM }).note, /알리지 않아요/);
    const gone = await tools.calendar_cancel.action.run({ user: KIM }, { id });
    assert.strictEqual(gone.removed, true);
    assert.match(gone.customer_mail, /NOT notified/);
  });
  await check("'고객 일정이 취소되면' 으로 저장한 작업이 있으면: 확인 카드가 미리 말해 주고, 빼는 순간 취소 안내가 나간다", async () => {
    await actions.save(BOSS, { name: "취소 안내", when: "booking_canceled", subject: "예약이 취소되었습니다", body: "{이름}님, {날짜} {시간} 예약이 취소되었습니다.", shop: true });
    const e = await calendar.add(KIM, { title: "취소될 예약", start: `${day(2)}T10:00`, customerName: "오취소", customerEmail: "oh@customer.co.kr" });
    assert.match(tools.calendar_cancel.action.confirmView({ id: e.id }, { user: KIM }).note, /'취소 안내' 대로 oh@customer\.co\.kr 에 메일이 가요/);
    const before = sent.length;
    const out = await tools.calendar_cancel.action.run({ user: KIM }, { id: e.id });
    assert.match(out.customer_mail, /emailed at oh@customer\.co\.kr/);
    assert.strictEqual(sent[before].subject, "예약이 취소되었습니다");
    assert.match(sent[before].body, /오취소님, .* 오전 10:00 예약이 취소되었습니다/);
  });
  await check("내보내면 내 일정만 지워지고 공용 예약은 남는다", async () => {
    await calendar.add(KIM, { title: "김씨 개인 일정", start: `${day(6)}T10:00` });
    await calendar.removeAllOf("kim");
    assert.ok(!mem.get("agent.calendar").events.some((e) => e.where === "mine" && e.owner === "kim"));
    assert.ok(mem.get("agent.calendar").events.some((e) => e.title === "김영희 커트"));
  });
  if (!process.exitCode) console.log(`해곰 캘린더 점검 ${passed}건 통과`);
})();
