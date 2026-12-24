// ==========================================
// 챙김 장부 점검 (agent/ledger.js · ledgerRules.js · taxCalendar.js) — DB · AI · 진짜 메일 없이
//   실행: npm run ledger:check
//   (1) 세금 달력 (2) 메일에서 찾는 규칙 (3) 장부 채우기 · 스스로 닫기 · 치우기 · 알림 메일 (4) 가짜 IMAP 서버에서 훑어보기
// ==========================================
process.env.HAEGOM_MAIL_ALLOW_PLAIN = "1";
const path = require("path");
function stub(request, exports) {
  const resolved = require.resolve(request);
  require.cache[resolved] = { id: resolved, filename: resolved, path: path.dirname(resolved), loaded: true, exports, children: [], paths: [] };
}
const DOCS = {};
const copy = (v) => JSON.parse(JSON.stringify(v));
stub("../db/documents", {
  get: (key, fallback) => (DOCS[key] === undefined ? copy(fallback) : copy(DOCS[key])),
  mutate: async (key, fn, { fallback } = {}) => {
    const draft = DOCS[key] === undefined ? copy(fallback || {}) : copy(DOCS[key]);
    const result = await fn(draft);
    DOCS[key] = copy(draft);
    return result;
  },
});

const rules = require("./ledgerRules");
const tax = require("./taxCalendar");
const ledger = require("./ledger");

const ME = "boss@ourshop.kr";
const NOW = new Date("2027-01-07T01:00:00Z"); // 한국 시간 목요일 10:00
const ago = (days, hours = 0) => new Date(NOW.getTime() - days * 86400000 - hours * 3600000).toISOString();
let n = 0;
const mail = (o) => ({ id: String((n += 1)), messageId: `<m${n}@x>`, inReplyTo: "", references: [], from: { name: "", address: "" }, to: [ME], cc: [], toNames: [], subject: "", date: ago(2), bulk: false, attachments: 0, text: "", ...o });
const inMail = (name, address, subject, text, days, extra = {}) => mail({ from: { name, address }, subject, text, date: ago(days), ...extra });
const outMail = (toName, to, subject, text, days, extra = {}) => mail({ from: { name: "사장", address: ME }, to: [to], toNames: [toName], subject, text, date: ago(days), ...extra });

let failed = 0;
let passed = 0;
async function check(name, fn) {
  try {
    const result = await fn();
    if (result !== true && result !== undefined) throw new Error(`기대와 달라요: ${JSON.stringify(result).slice(0, 900)}`);
    passed += 1;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    failed += 1;
    console.log(`  ✗ ${name} — ${err.message}`);
  }
}

(async () => {
  console.log("세금 달력");
  const dates = (b, id) => tax.upcoming(b, { from: "2027-01-01", days: 364 }).filter((t) => t.id === id).map((t) => t.due.slice(5));
  const SOLE = { type: "sole", staff: true, vat: "general" };
  await check("원천세는 다음 달 10일, 쉬는 날이면 다음 평일 (2027: 1/11 · 4/12 · 7/12 · 10/12)", () => {
    const d = dates(SOLE, "withholding");
    return (d.length === 12 && d[0] === "01-11" && d[3] === "04-12" && d[6] === "07-12" && d[9] === "10-12" && d[1] === "02-10") || d;
  });
  await check("개인 일반과세: 부가세 1/25 · 7/26, 예정고지 4/26 · 10/25, 종소세 5/31, 중간예납 11/30", () => {
    const got = [dates(SOLE, "vat-final"), dates(SOLE, "vat-pre-sole"), dates(SOLE, "income"), dates(SOLE, "income-mid")].map((x) => x.join(","));
    return got.join(" | ") === "01-25,07-26 | 04-26,10-25 | 05-31 | 11-30" || got;
  });
  await check("법인: 부가세 네 번, 법인세 3/31 · 중간예납 8/31, 종소세는 없다. 직원이 없으면 원천세 · 4대보험도 없다", () => {
    const all = tax.upcoming({ type: "corp", staff: false }, { from: "2027-01-01", days: 364 }).map((t) => `${t.id} ${t.due.slice(5)}`);
    return all.join(", ") === "vat-final 01-25, corp 03-31, vat-pre-corp 04-26, vat-final 07-26, corp-mid 08-31, vat-pre-corp 10-25" || all;
  });
  await check("간이과세: 부가세는 1/25 한 번", () => dates({ type: "sole", staff: false, vat: "simple" }, "vat-simple").join() === "01-25" && dates({ type: "sole", staff: false, vat: "simple" }, "vat-final").length === 0);
  await check("질문에 다 답하지 않았으면 아무것도 말하지 않는다", () => tax.upcoming({ type: "sole", staff: true }, { from: "2027-01-01", days: 364 }).length === 0 && tax.upcoming({}, { from: "2027-01-01" }).length === 0);

  console.log("메일에서 찾는 규칙");
  const ask = inMail("김 과장", "kim@hanbit.co.kr", "견적 문의", "안녕하세요. 100개 기준 견적 부탁드립니다.", 3);
  await check("부탁하는 메일에 답이 없으면 잡는다 — 보낸 사람 · 제목 · 며칠 전인지, 단추의 말까지", () => {
    const got = rules.unanswered({ inbox: [ask], sent: [], me: ME, now: NOW });
    return (got.length === 1 && got[0].title === "김 과장 님 메일에 아직 답장하지 않았어요" && /3일 전/.test(got[0].detail) && /kim@hanbit.co.kr/.test(got[0].prompt) && got[0].button === "답장 초안 쓰기") || got;
  });
  await check("그 뒤에 그 사람에게 보낸 메일이 있으면 잡지 않는다", () => rules.unanswered({ inbox: [ask], sent: [outMail("김 과장", "kim@hanbit.co.kr", "RE: 견적 문의", "견적서 첨부합니다.", 2)], me: ME, now: NOW }).length === 0);
  await check("그 전에 보낸 메일은 답장이 아니다", () => rules.unanswered({ inbox: [ask], sent: [outMail("김 과장", "kim@hanbit.co.kr", "안부", "잘 지내시죠", 5)], me: ME, now: NOW }).length === 1);
  await check("보낸편지함을 못 읽었으면 (sent 없음) 답장했는지 모른다 — 아무 말도 하지 않는다", () => rules.unanswered({ inbox: [ask], sent: null, me: ME, now: NOW }).length === 0);
  await check("단체 메일 · (광고) · 참조로만 받은 것 · 묻지 않는 메일 · 방금 온 메일 · 오래된 메일은 잡지 않는다", () => {
    const inbox = [
      inMail("뉴스", "news@shop.com", "이번 주 소식, 확인 부탁드립니다", "확인 부탁드립니다", 3, { bulk: true }),
      inMail("상점", "ad@shop.com", "(광고) 견적 받아 보세요?", "견적 문의?", 3),
      inMail("박 대리", "park@duri.co.kr", "회의록 공유", "확인 부탁드립니다.", 3, { to: ["other@ourshop.kr"], cc: [ME] }),
      inMail("이 실장", "lee@abc.kr", "감사합니다", "잘 받았습니다. 감사합니다.", 3),
      inMail("최 팀장", "choi@abc.kr", "급한 문의", "내일 가능할까요?", 0, { date: ago(0, 3) }),
      inMail("정 사장", "jung@abc.kr", "문의", "가격 알려 주세요", 20),
    ];
    const got = rules.unanswered({ inbox, sent: [], me: ME, now: NOW });
    return got.length === 0 || got.map((g) => g.title);
  });
  await check("같은 사람이 같은 제목으로 두 번 보냈으면 한 번만 잡는다", () => rules.unanswered({ inbox: [ask, inMail("김 과장", "kim@hanbit.co.kr", "RE: 견적 문의", "혹시 확인하셨을까요?", 1, { date: ago(1, 2) })], sent: [], me: ME, now: NOW }).length === 1);
  await check("아래에 붙은 예전 메일(인용)의 물음표는 보지 않는다", () => rules.unanswered({ inbox: [inMail("이 실장", "lee@abc.kr", "RE: 일정", "네 알겠습니다.\n\n> 화요일에 가능할까요?", 3)], sent: [], me: ME, now: NOW }).length === 0);

  const promised = outMail("박 대리", "park@duri.co.kr", "RE: 제안서 요청", "안녕하세요. 제안서는 내일까지 보내드리겠습니다.\n감사합니다.", 3);
  await check("\"보내드리겠습니다\" 하고 그 뒤에 보낸 것이 없으면 잡는다 — 약속한 날(내일)이 기한", () => {
    const got = rules.promises({ sent: [promised], me: ME, now: NOW });
    return (got.length === 1 && got[0].due === "2027-01-05" && /박 대리 님께/.test(got[0].title) && /보내드리겠습니다/.test(got[0].detail) && got[0].fill === true) || got;
  });
  await check("그 뒤에 첨부가 있는 메일을 보냈으면 지킨 것 — 첨부 없는 인사 메일은 아니다", () => {
    const thanks = outMail("박 대리", "park@duri.co.kr", "RE: 제안서 요청", "네 감사합니다.", 2);
    const file = outMail("박 대리", "park@duri.co.kr", "제안서 송부", "제안서 첨부합니다.", 1, { attachments: 1 });
    return rules.promises({ sent: [promised, thanks], me: ME, now: NOW }).length === 1 && rules.promises({ sent: [promised, thanks, file], me: ME, now: NOW }).length === 0;
  });
  await check("\"연락드리겠습니다\" 는 그 뒤에 메일을 보냈으면 지킨 것", () => {
    const call = outMail("최 팀장", "choi@abc.kr", "일정", "확인 후 다시 연락드리겠습니다.", 4);
    return rules.promises({ sent: [call], me: ME, now: NOW }).length === 1 && rules.promises({ sent: [call, outMail("최 팀장", "choi@abc.kr", "일정 확정", "화요일로 하시죠.", 1)], me: ME, now: NOW }).length === 0;
  });
  await check("약속한 날이 아직 안 왔으면 말하지 않는다 · 이미 첨부해 보낸 메일은 약속이 아니다 · 인용 속의 약속은 내 약속이 아니다", () => {
    const later = outMail("정 사장", "jung@abc.kr", "자료", "다음 주 금요일까지 보내드리겠습니다.", 1);
    const attached = outMail("정 사장", "jung@abc.kr", "자료", "요청하신 자료 첨부해 드리겠습니다.", 3, { attachments: 1 });
    const quoted = outMail("정 사장", "jung@abc.kr", "RE: 자료", "네 확인했습니다.\n\n> 자료는 내일 보내드리겠습니다.", 3);
    const got = rules.promises({ sent: [later, attached, quoted], me: ME, now: NOW });
    return got.length === 0 || got.map((g) => g.detail);
  });
  await check("약속한 때 읽기: 내일 · 금요일까지 · 다음 주 화요일 · 12월 30일 · 말이 없으면 평일 이틀 뒤", () => {
    const got = ["내일 보내드리겠습니다", "금요일까지 보내드리겠습니다", "다음 주 화요일에 보내드리겠습니다", "1월 20일까지 보내드리겠습니다", "곧 보내드리겠습니다"].map((s) => rules.promiseDue(s, "2027-01-07"));
    return got.join() === "2027-01-08,2027-01-08,2027-01-12,2027-01-20,2027-01-11" || got;
  });

  await check("만기: 갱신 안내의 날짜를 뽑는다 (자동 알림 메일이어도) — 해가 없는 날짜는 다가오는 그날", () => {
    const inbox = [
      inMail("가비아", "noreply@gabia.com", "[가비아] ourshop.kr 도메인 만료 예정 안내", "도메인 ourshop.kr 의 사용 기간 만료일은 2027년 1월 20일입니다. 기간 내 연장해 주세요.", 5, { bulk: true }),
      inMail("한빛보험", "info@hanbit-ins.co.kr", "자동차보험 갱신 안내", "고객님의 보험이 2월 3일 만기됩니다.", 4),
    ];
    const got = rules.dues({ inbox, me: ME, now: NOW });
    return (got.length === 2 && got[0].due === "2027-01-20" && got[1].due === "2027-02-03" && /1월 20일까지/.test(got[0].detail)) || got;
  });
  await check("만기가 아닌 것: 쿠폰 · 포인트 소멸, (광고), 날짜가 없는 메일, 지난 지 오래된 것", () => {
    const inbox = [
      inMail("쇼핑", "shop@mall.com", "쿠폰 만료 예정 안내", "쿠폰이 2027년 1월 15일 만료됩니다.", 2),
      inMail("쇼핑", "shop@mall.com", "(광고) 멤버십 갱신하세요", "2027년 1월 15일 만료", 2),
      inMail("호스팅", "a@host.kr", "서버 갱신 안내", "곧 만료됩니다. 갱신해 주세요.", 2),
      inMail("호스팅", "a@host.kr", "인증서 만료 안내", "만료일: 2026-12-20", 19),
    ];
    const got = rules.dues({ inbox, me: ME, now: NOW });
    return got.length === 0 || got.map((g) => g.title);
  });
  await check("같은 안내가 여러 번 와도 한 줄 · 날짜와 상관없는 낱말 근처의 날짜는 만기가 아니다", () => {
    const again = (d) => inMail("가비아", "noreply@gabia.com", "도메인 만료 예정 안내", "만료일은 2027-01-20 입니다.", d, { bulk: true });
    const far = inMail("거래처", "a@b.kr", "회의 안내", "회의는 2027년 1월 15일입니다. " + "가".repeat(200) + " 계약 갱신 건도 이야기해요.", 2);
    const got = rules.dues({ inbox: [again(6), again(2), far], me: ME, now: NOW });
    return got.length === 1 || got;
  });

  console.log("장부 채우기");
  const KIM = { username: "kim", displayName: "김사장", role: "admin" };
  const LEE = { username: "lee", displayName: "이대리", role: "user" };
  let box = { address: ME, inbox: [ask], sent: [promised] };
  let scanOk = true;
  const sentMail = [];
  const entry = (name) => ({ name, integration: { id: "mail1", config: { email: ME } }, action: { name } });
  ledger._internals.deps.tools = () => ({
    buildToolset: (user) => ({ byName: user.username === "kim" ? { a: entry("scan_mail"), b: entry("send_mail") } : {} }),
    execute: async (e, args) => {
      if (e.action.name === "scan_mail") return scanOk ? { ok: true, result: copy(box) } : { ok: false, error: "메일 서버에 닿지 못했어요" };
      sentMail.push(args);
      return { ok: true, result: { sent: true } };
    },
  });
  ledger._internals.deps.isWorkday = () => true;

  await check("메일을 훑어보면 장부가 채워진다 — 사장님은 아무것도 적지 않았다", async () => {
    const out = await ledger.sync(KIM, { now: NOW });
    const items = ledger.openItems(KIM, NOW);
    return (out.added === 2 && items.length === 2 && items[0].kind === "promise" && items[0].tone === "late" && items[1].kind === "reply") || { out, items };
  });
  await check("다시 훑어봐도 같은 것이 두 번 오르지 않는다", async () => (await ledger.sync(KIM, { now: NOW })).added === 0 && ledger.openItems(KIM, NOW).length === 2);
  await check("답장을 보냈으면 다음에 훑어볼 때 스스로 내려간다", async () => {
    box = { ...box, sent: [promised, outMail("김 과장", "kim@hanbit.co.kr", "RE: 견적 문의", "견적서 첨부합니다.", 0, { date: ago(0, 1), attachments: 1 })] };
    const out = await ledger.sync(KIM, { now: NOW });
    return (out.closed === 1 && ledger.openItems(KIM, NOW).map((i) => i.kind).join() === "promise") || out;
  });
  await check("메일 서버에 닿지 못한 날에는 아무것도 닫지 않는다", async () => {
    scanOk = false;
    const out = await ledger.sync(KIM, { now: NOW });
    scanOk = true;
    return (out.closed === 0 && ledger.openItems(KIM, NOW).length === 1 && ledger.view(KIM, NOW).mail.failed === true) || out;
  });
  await check("\"챙기지 않을래요\" 로 치운 것은 다시 올라오지 않는다 · 되돌릴 수 있다", async () => {
    const id = ledger.openItems(KIM, NOW)[0].id;
    await ledger.act("kim", id, "dismiss");
    await ledger.sync(KIM, { now: NOW });
    const gone = ledger.openItems(KIM, NOW).length === 0;
    await ledger.act("kim", id, "reopen");
    return gone && ledger.openItems(KIM, NOW).length === 1;
  });
  await check("사업자 질문 세 개에 답하면 다가오는 세금 기한이 관리자 장부에 오른다 (원천세 · 4대보험 1/11, 부가세 1/25)", async () => {
    await ledger.setBusiness({ type: "sole", staff: true, vat: "general" }, { updatedBy: "kim" });
    await ledger.sync(KIM, { now: NOW });
    const taxes = ledger.openItems(KIM, NOW).filter((i) => i.kind === "tax");
    return (taxes.length === 3 && taxes.every((t) => /세무사/.test(t.detail)) && taxes.filter((t) => t.due === "2027-01-11").length === 2 && /10일이 쉬는 날이라 밀렸어요/.test(taxes[0].detail) && taxes[2].due === "2027-01-25") || taxes;
  });
  await check("직원에게는 세금이 보이지 않고, 남의 장부도 보이지 않는다", async () => {
    await ledger.sync(LEE, { now: NOW });
    return ledger.openItems(LEE, NOW).length === 0 && ledger.view(LEE, NOW).business === null;
  });
  await check("질문을 덜 답하면 받지 않는다 · 법인은 일반과세로 본다", async () => {
    const bad = await ledger.setBusiness({ type: "sole", staff: true }).then(() => false, (e) => e.status === 400);
    const corp = await ledger.setBusiness({ type: "corp", staff: false });
    await ledger.setBusiness({ type: "sole", staff: true, vat: "general" });
    return bad && corp.vat === "general" && corp.answered === true;
  });
  await check("직접 적은 것(카톡 · 전화 약속)은 훑어봐도 닫히지 않고, \"했어요\" 로 내린다", async () => {
    const note = await ledger.addNote(KIM, { title: "한빛상사 김 사장님께 카톡으로 약속한 샘플 보내기", due: "2027-01-08" }, { now: NOW });
    await ledger.sync(KIM, { now: NOW });
    const there = ledger.openItems(KIM, NOW).find((i) => i.id === note.id);
    await ledger.act("kim", note.id, "done");
    return Boolean(there && there.when === "내일까지" && !ledger.openItems(KIM, NOW).some((i) => i.id === note.id));
  });

  console.log("미리 알림 메일");
  await check("출근 날 아침에 본인 주소로 한 번 — 챙길 일을 갈래별로 적는다", async () => {
    const first = await ledger.digest(KIM, { now: NOW });
    const m = sentMail[0] || {};
    return (first === "sent" && sentMail.length === 1 && m.to === ME && /오늘 챙길 일 4가지/.test(m.subject) && /■ 약속 뒤처리/.test(m.body) && /■ 세금/.test(m.body)) || { first, m };
  });
  await check("같은 날 또 보내지 않는다 · 기한 사흘 전(1/8)에 다시 알린다 · 그다음 날은 새로 알릴 것이 없어 보내지 않는다", async () => {
    const again = await ledger.digest(KIM, { now: NOW });
    const d3 = await ledger.digest(KIM, { now: new Date("2027-01-08T01:00:00Z") }); // 원천세 · 4대보험 1/11 의 사흘 전
    const quiet = await ledger.digest(KIM, { now: new Date("2027-01-09T01:00:00Z") });
    return (again === "not-yet" && d3 === "sent" && quiet === "nothing" && sentMail.length === 2) || { again, d3, quiet };
  });
  await check("끄면 보내지 않는다 · 아침 8시 전에는 보내지 않는다 · 쉬는 날에는 보내지 않는다", async () => {
    await ledger.setRemindByMail("kim", false);
    const off = await ledger.digest(KIM, { now: new Date("2027-01-11T01:00:00Z") });
    await ledger.setRemindByMail("kim", true);
    const early = await ledger.digest(KIM, { now: new Date("2027-01-10T21:00:00Z") }); // 한국 시간 1/11 06:00
    ledger._internals.deps.isWorkday = () => false;
    const rest = await ledger.digest(KIM, { now: new Date("2027-01-11T01:00:00Z") });
    ledger._internals.deps.isWorkday = () => true;
    return (off === "off" && early === "not-yet" && rest === "not-yet" && sentMail.length === 2) || { off, early, rest };
  });
  await check("내보낸 사람의 장부는 지워진다", async () => {
    await ledger.removeOf("kim");
    return ledger.openItems(KIM, NOW).length === 0;
  });
  await check("대화 도구: 보기 · 적기 · 내리기 — 고객 계정에는 주지 않는다", async () => {
    const set = ledger.buildToolset(KIM);
    const added = await set.byName.add_ledger_note.action.run({ user: KIM }, { title: "임대료 내기", due: "2027-01-12" });
    const listed = await set.byName.list_ledger.action.run({ user: KIM });
    await set.byName.close_ledger_item.action.run({ user: KIM }, { id: added.id });
    return (set.tools.length === 3 && listed.items.some((i) => i.id === added.id) && ledger.openItems(KIM).every((i) => i.id !== added.id) && ledger.buildToolset({ username: "c", kind: "external" }).tools.length === 0) || listed;
  });

  console.log("가짜 메일 서버에서 훑어보기 (IMAP)");
  const hoodiecrow = require("hoodiecrow-imap");
  const mailConnector = require("../integrations/connectors/mail");
  const p2 = (x) => String(x).padStart(2, "0");
  const idate = (days) => {
    const t = new Date(Date.now() - days * 86400000);
    return `${p2(t.getUTCDate())}-${["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][t.getUTCMonth()]}-${t.getUTCFullYear()} ${p2(t.getUTCHours())}:${p2(t.getUTCMinutes())}:${p2(t.getUTCSeconds())} +0000`;
  };
  const raw = ({ from, to, subject, body, days, id, extra = "" }) =>
    `From: ${from}\r\nTo: ${to}\r\nSubject: =?UTF-8?B?${Buffer.from(subject).toString("base64")}?=\r\nDate: ${new Date(Date.now() - days * 86400000).toUTCString()}\r\nMessage-ID: <${id}@test>\r\n${extra}MIME-Version: 1.0\r\nContent-Type: text/plain; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n${Buffer.from(body).toString("base64")}\r\n`;
  const msg = (o) => ({ raw: raw(o), internaldate: idate(o.days), flags: ["\\Seen"] });
  const server = hoodiecrow({
    plugins: ["ID", "UIDPLUS", "LITERALPLUS", "SPECIAL-USE"],
    storage: {
      INBOX: {
        messages: [
          msg({ from: '"김 과장" <kim@hanbit.co.kr>', to: "testuser@example.com", subject: "견적 문의", body: "100개 기준 견적 부탁드립니다.", days: 3, id: "q1" }),
          msg({ from: "news@shop.com", to: "testuser@example.com", subject: "주간 소식", body: "확인 부탁드립니다", days: 2, id: "n1", extra: "List-Unsubscribe: <mailto:x@shop.com>\r\n" }),
          msg({ from: "noreply@gabia.com", to: "testuser@example.com", subject: "도메인 만료 예정 안내", body: `만료일은 ${new Date(Date.now() + 10 * 86400000).toISOString().slice(0, 10)} 입니다.`, days: 1, id: "d1" }),
        ],
      },
      "": { folders: { "Sent Messages": { messages: [msg({ from: "testuser@example.com", to: '"박 대리" <park@duri.co.kr>', subject: "제안서", body: "제안서는 내일까지 보내드리겠습니다.", days: 4, id: "s1" })] } } },
    },
  });
  await new Promise((r) => server.listen(11243, r));
  const ctx = { config: { email: "testuser@example.com", loginName: "testuser", imapHost: "127.0.0.1", imapPort: 11243, smtpHost: "127.0.0.1", smtpPort: 11225 }, secrets: { password: "testpass" } };
  const scan = mailConnector.actions.find((a) => a.name === "scan_mail");
  let scanned = null;
  await check("받은편지함과 보낸편지함을 한 번에 읽는다 — 머리글 · 단체 메일 표시 · 본문", async () => {
    scanned = await scan.run(ctx, {});
    const news = scanned.inbox.find((m) => m.subject === "주간 소식");
    return (scanned.inbox.length === 3 && scanned.sent && scanned.sent.length === 1 && scanned.inbox[0].messageId === "<q1@test>" && news.bulk === true && scanned.inbox[0].bulk === false && /견적 부탁/.test(scanned.inbox[0].text) && scanned.sent[0].to[0] === "park@duri.co.kr") || scanned;
  });
  await check("읽은 그대로 규칙에 넣으면 세 가지가 다 나온다 (답장 · 약속 · 만기)", async () => {
    const got = rules.fromMail(scanned, new Date()).map((c) => c.kind).sort();
    return got.join() === "due,promise,reply" || got;
  });
  await check("답하는 AI 의 도구 목록에는 훑어보기가 없다 (internal)", () => scan.internal === true && scan.risk === "read");
  await new Promise((r) => server.close(r));

  console.log(`\n챙김 장부 점검: ${passed}/${passed + failed} 통과`);
  process.exit(failed ? 1 : 0);
})();
