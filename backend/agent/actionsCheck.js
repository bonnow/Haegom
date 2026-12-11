// ==========================================
// 저장한 작업 점검:  npm run actions:check
//   (1) 저장 · 고치기 · 지우기 (2) 누가 무엇을 보나 — 내 것, 모두에게 적용, 남의 것 (3) 언제 걸리나 — 내 것이 먼저
//   (4) 빈칸 채우기 (5) 자주 되풀이하는 메일 알아보기 (6) 도구와 확인 카드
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
const sent = [];
const mailbox = new Set(["boss", "kim"]);
stub("../integrations/tools", {
  buildToolset: (user) => ({ byName: mailbox.has(user.username) ? { m: { action: { name: "send_mail" }, owner: user.username } } : {} }),
  execute: async (entry, args, ctx) => {
    sent.push({ from: entry.owner, ...args, confirmed: ctx.confirmed });
    return { ok: true, result: { sent: true } };
  },
});
stub("../auth/store", { readAuthConfig: () => ({}) });
stub("../auth/accounts", { findAccount: (_c, username) => ({ username }) });
stub("../auth/identity", { buildLocalAdminUser: (a) => ({ username: a.username, kind: "employee" }) });

const actions = require("./actions");
const BOSS = { username: "boss", kind: "employee", authType: "local", rank: "owner" };
const KIM = { username: "kim", kind: "employee", authType: "local", rank: "member" };
const LEE = { username: "lee", kind: "employee", authType: "local", rank: "member" };
const booking = (extra = {}) => ({ title: "커트 예약", start: "2026-12-15T06:00:00.000Z", customer: { name: "김영희", email: "kim@customer.co.kr" }, allDay: false, ...extra });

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

(async () => {
  let kimAction;
  await check("저장하면 내 목록에 나오고, 예시로 채운 모습을 같이 준다", async () => {
    kimAction = await actions.save(KIM, { name: "예약 확인", when: "booking_added", subject: "{이름}님 예약 확인", body: "{이름}님, {날짜} {시간}에 뵙겠습니다.\n- 김 디자이너" });
    assert.strictEqual(kimAction.shop, false);
    assert.strictEqual(kimAction.auto, true);
    assert.strictEqual(kimAction.preview.subject, "김영희님 예약 확인");
    assert.match(kimAction.preview.body, /김영희님, .*오후 3:00에 뵙겠습니다/);
    assert.deepStrictEqual(actions.list(KIM).map((a) => a.name), ["예약 확인"]);
  });
  await check("남의 개인 작업은 누구에게도 안 보인다 (주인도) — 고치거나 지울 수도 없다", async () => {
    assert.deepStrictEqual(actions.list(LEE), []);
    assert.deepStrictEqual(actions.list(BOSS), []);
    await assert.rejects(() => actions.update(BOSS, kimAction.id, { enabled: false }), /찾지 못했어요/);
    assert.strictEqual(await actions.remove(BOSS, kimAction.id), false);
  });
  await check("이상한 것은 저장하지 않는다: 빈 글, 모르는 때, 채울 수 없는 빈칸", async () => {
    await assert.rejects(() => actions.save(KIM, { when: "booking_added", subject: "", body: "안녕하세요" }), /제목/);
    await assert.rejects(() => actions.save(KIM, { when: "booking_added", subject: "제목", body: "" }), /글을/);
    await assert.rejects(() => actions.save(KIM, { when: "every_minute", subject: "제목", body: "안녕하세요" }), /언제/);
    await assert.rejects(() => actions.save(KIM, { when: "booking_added", subject: "제목", body: "{가격}원입니다. 감사합니다." }), /\{가격\}.*채울 수 없는/);
  });
  await check("모두에게 적용으로 올리는 것은 주인 · 관리자만", async () => {
    await assert.rejects(() => actions.save(KIM, { when: "booking_added", subject: "제목", body: "안녕하세요 여러분", shop: true }), /주인이나 관리자/);
    await assert.rejects(() => actions.update(KIM, kimAction.id, { shop: true }), /주인이나 관리자/);
    const shop = await actions.save(BOSS, { name: "가게 확인 메일", when: "booking_added", subject: "[해곰미용실] 예약 확인", body: "{이름}님, 해곰미용실입니다. {날짜} {시간}", shop: true });
    assert.strictEqual(shop.shop, true);
    assert.ok(actions.list(LEE).some((a) => a.name === "가게 확인 메일" && a.canEdit === false), "직원도 보이지만 못 고친다");
    await assert.rejects(() => actions.update(LEE, shop.id, { body: "바꿔치기 한 글입니다" }), /주인이나 관리자/);
    await assert.rejects(() => actions.remove(LEE, shop.id), /주인이나 관리자/);
  });
  await check("예약이 들어오면: 내 작업이 있으면 내 것만, 없으면 회사 것 — 같은 메일이 두 번 가지 않는다", async () => {
    sent.length = 0;
    const mine = await actions.fire("booking_added", { booking: booking(), actor: KIM });
    assert.deepStrictEqual(mine.map((o) => [o.action, o.state, o.from]), [["예약 확인", "sent", "kim"]]);
    assert.strictEqual(sent[0].subject, "김영희님 예약 확인");
    assert.strictEqual(sent[0].confirmed, true);
    const theirs = await actions.fire("booking_added", { booking: booking(), actor: LEE });
    assert.deepStrictEqual(theirs.map((o) => [o.action, o.state, o.from]), [["가게 확인 메일", "sent", "boss"]], "lee 는 메일이 없어서 저장한 사람(boss) 메일로");
    assert.strictEqual(sent.length, 2);
    assert.strictEqual(actions.list(KIM).find((a) => a.name === "예약 확인").runs, 1);
  });
  await check("끈 작업은 걸리지 않는다 · 걸리는 것이 없으면 아무것도 안 한다", async () => {
    await actions.update(KIM, kimAction.id, { enabled: false });
    const out = await actions.fire("booking_added", { booking: booking(), actor: KIM });
    assert.strictEqual(out[0].action, "가게 확인 메일", "내 것을 끄면 회사 것이 걸린다");
    await actions.update(KIM, kimAction.id, { enabled: true });
    assert.deepStrictEqual(await actions.fire("booking_canceled", { booking: booking(), actor: KIM }), []);
    assert.deepStrictEqual(await actions.fire("asked", { booking: booking(), actor: KIM }), [], "시킬 때 쓰는 것은 알아서 돌지 않는다");
  });
  await check("빈칸은 코드가 채운다 — 고객 이름에 섞인 줄바꿈 · 빈칸 글자는 그대로 글자다", () => {
    const { fill } = actions._internals;
    assert.strictEqual(fill("{이름}님 {제목} {장소}", booking({ location: "2층" })), "김영희님 커트 예약 2층");
    assert.strictEqual(fill("{이름}", booking({ customer: { name: "{날짜}" } })), "{날짜}", "채운 값을 다시 채우지 않는다");
    assert.strictEqual(fill("{이름}님", booking({ customer: { email: "a@b.co" } })), "고객님");
    assert.match(fill("{날짜} {시간}", booking({ allDay: true })).trim(), /^2026년 12월 15일 \(?화\)?$/, "종일이면 시간은 비운다");
  });
  await check("시킬 때 쓰는 문구는 그 사람(과 모두에게 적용)의 대화에만 들어간다", async () => {
    await actions.save(KIM, { name: "견적 회신", when: "asked", subject: "견적 문의 주셔서 감사합니다", body: "문의 주신 내용 확인했습니다. 견적서를 첨부합니다." });
    assert.match(actions.promptFor(KIM), /"견적 회신"[\s\S]*견적서를 첨부합니다/);
    assert.strictEqual(actions.promptFor(LEE), "");
    assert.strictEqual(actions.promptFor({ username: "c", kind: "external" }), "");
  });
  await check("비슷한 메일을 세 번째 보내면 한 번 권한다 — 네 번째에는 다시 권하지 않는다", async () => {
    const mail = (name, day) => ({ subject: `${name}님 예약 확인`, body: `${name}님, 안녕하세요. 해곰미용실입니다.\n12월 ${day}일 오후 3시 커트 예약이 확인되었습니다.\n변경하시려면 이 메일에 답장해 주세요. 감사합니다.` });
    assert.strictEqual(await actions.noteSent(LEE, mail("김영희", 11)), null);
    assert.strictEqual(await actions.noteSent(LEE, { subject: "견적서 보내드립니다", body: "안녕하세요. 요청하신 견적서를 첨부합니다. 검토 부탁드립니다. 좋은 하루 되세요." }), null, "다른 메일은 세지 않는다");
    assert.strictEqual(await actions.noteSent(LEE, mail("박민수", 12)), null);
    const third = await actions.noteSent(LEE, mail("최지우", 14));
    assert.deepStrictEqual(third, { count: 3, subject: "최지우님 예약 확인" });
    assert.strictEqual(await actions.noteSent(LEE, mail("한소희", 15)), null);
    assert.strictEqual(await actions.noteSent(LEE, { subject: "네", body: "네 알겠습니다" }), null, "한두 줄짜리는 견주지 않는다");
    const kept = JSON.stringify(mem.get("agent.actions").sent.lee);
    assert.ok(!kept.includes("해곰미용실") && !kept.includes("답장"), "본문은 남기지 않는다 (해시만)");
  });

  const tools = actions.buildToolset(KIM).byName;
  await check("도구: 저장은 확인 카드를 거친다 — 카드에 예시로 채운 글과 '바로 보내요' 를 보여 준다", async () => {
    assert.deepStrictEqual(actions.buildToolset({ username: "c", kind: "external" }).tools, []);
    assert.strictEqual(tools.save_action.state.confirm, true);
    const args = { name: "취소 안내", when: "booking_canceled", subject: "예약이 취소되었습니다", body: "{이름}님, {날짜} {시간} 예약이 취소되었습니다." };
    assert.strictEqual(tools.save_action.action.precheck(args, { user: KIM }), null);
    const card = tools.save_action.action.confirmView(args, { mailReady: true });
    assert.strictEqual(card.confirmLabel, "저장하기");
    assert.match(card.fields.find((f) => f.label === "언제").value, /고객 일정이 취소되면 — 묻지 않고 바로 보내요/);
    assert.match(card.fields.find((f) => f.label.startsWith("글")).value, /김영희님, .* 예약이 취소되었습니다/);
    assert.match(tools.save_action.action.confirmView(args, { mailReady: false }).note, /연결된 메일이 없어서/);
    const out = await tools.save_action.action.run({ user: KIM }, args);
    assert.strictEqual(out.saved, true);
    assert.strictEqual(out.action.automatic, true);
  });
  await check("도구: 잘못된 것은 확인 카드 전에 돌려보낸다 (직원이 모두에게 적용로, 모르는 빈칸)", () => {
    assert.match(tools.save_action.action.precheck({ name: "x", when: "booking_added", subject: "제목", body: "안녕하세요 고객님", shop: true }, { user: KIM }), /only the owner or a manager/);
    assert.match(tools.save_action.action.precheck({ name: "x", when: "booking_added", subject: "제목", body: "{전화번호}로 연락 주세요" }, { user: KIM }), /Not saved/);
  });
  await check("도구로 보기 — 내 것과 모두에게 적용한 것", async () => {
    const out = await tools.my_actions.action.run({ user: KIM });
    assert.deepStrictEqual(out.actions.map((a) => a.name).sort(), ["가게 확인 메일", "견적 회신", "예약 확인", "취소 안내"]);
  });
  await check("내보내면 개인 작업과 견주기 기록은 지워지고, 모두에게 적용으로 올린 것은 남는다", async () => {
    await actions.removeAllOf("kim");
    await actions.removeAllOf("lee");
    await actions.removeAllOf("boss");
    const doc = mem.get("agent.actions");
    assert.deepStrictEqual(doc.items.map((i) => i.name), ["가게 확인 메일"]);
    assert.strictEqual(doc.sent.lee, undefined);
  });
  if (!process.exitCode) console.log(`저장한 작업 점검 ${passed}건 통과`);
})();
