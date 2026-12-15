// ==========================================
// 해곰이 먼저 말 걸기 점검 (agent/proactive.js) — DB · AI · 진짜 메일 없이
//   실행: npm run proactive:check
// ==========================================
const path = require("path");
function stub(request, exports) {
  const resolved = require.resolve(request);
  require.cache[resolved] = { id: resolved, filename: resolved, path: path.dirname(resolved), loaded: true, exports, children: [], paths: [] };
}
const DOCS = {};
stub("../db/documents", {
  get: (key, fallback) => (DOCS[key] === undefined ? JSON.parse(JSON.stringify(fallback)) : JSON.parse(JSON.stringify(DOCS[key]))),
  mutate: async (key, fn, { fallback } = {}) => {
    const draft = DOCS[key] === undefined ? JSON.parse(JSON.stringify(fallback || {})) : JSON.parse(JSON.stringify(DOCS[key]));
    await fn(draft);
    DOCS[key] = JSON.parse(JSON.stringify(draft));
    return draft;
  },
});
stub("./actions", { fire: async () => null, willSendOn: () => null, promptFor: () => "", adoptOldBookingMail: async () => {} });

const calendar = require("./calendar");
const proactive = require("./proactive");

const KIM = { username: "kim", displayName: "김사장", role: "owner" };
const LEE = { username: "lee", displayName: "이대리", role: "staff" };
const MON = new Date("2026-12-14T00:30:00Z"); // 한국 시간 월요일 09:30
const SAT = new Date("2026-12-12T00:30:00Z"); // 토요일
const none = async () => ({ events: null, unread: null });
const card = (user, extra = {}) => (proactive.forget(), proactive.morning(user, { now: MON, outside: none, ...extra }));

let failed = 0;
let passed = 0;
async function check(name, fn) {
  try {
    const result = await fn();
    if (result !== true && result !== undefined) throw new Error(`기대와 달라요: ${JSON.stringify(result).slice(0, 700)}`);
    passed += 1;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    failed += 1;
    console.log(`  ✗ ${name} — ${err.message}`);
  }
}

(async () => {
  console.log("해곰이 먼저 말 걸기 — 아침 인사");

  await check("일정이 없는 출근 날: 없다고 말하고, 물어볼 것도 없다", async () => {
    const c = await card(KIM);
    return (c && c.hello === "좋은 아침이에요, 김사장." && c.lines[0] === "오늘은 잡힌 일정이 없어요." && c.asks.length === 0) || c;
  });

  await check("쉬는 날에는 말을 걸지 않는다", async () => (proactive.forget(), (await proactive.morning(KIM, { now: SAT, outside: none })) === null));

  const holidays = require("./holidays");
  const XMAS = new Date("2026-12-25T00:30:00Z"); // 금요일 · 성탄절
  const EVE = new Date("2026-12-24T00:30:00Z"); // 목요일
  const at = (now) => (proactive.forget(), proactive.morning(KIM, { now, outside: none }));
  await check("공휴일에는 말을 걸지 않고, 전날에는 내일이 쉬는 날이라고 알려 준다", async () => {
    const eve = await at(EVE);
    return ((await at(XMAS)) === null && eve && eve.lines.includes("내일은 성탄절, 쉬는 날이에요.")) || eve;
  });
  await check("공휴일에도 일하는 사무실로 정하면 그날도 말을 건다 · 달력에는 이름이 그대로 보인다", async () => {
    await holidays.setWork(true);
    const c = await at(XMAS);
    const eve = await at(EVE);
    const day = holidays.between("2026-12-20", "2026-12-31");
    await holidays.setWork(false);
    return (c && eve.lines.length === 1 && day.length === 1 && day[0].name === "성탄절" && day[0].off === false) || { c, eve, day };
  });
  await check("회사가 따로 쉬는 날을 넣으면 그날은 말을 걸지 않고, 빼면 다시 건다", async () => {
    await holidays.addExtra({ date: "2026-12-14", name: "창립기념일" });
    const off = await at(MON);
    const seen = holidays.of("2026-12-14");
    await holidays.removeExtra("2026-12-14");
    const bad = await holidays.addExtra({ date: "2026-02-30" }).catch((err) => err.message);
    return (off === null && seen.kind === "office" && seen.name === "창립기념일" && (await at(MON)) !== null && bad === "날짜를 다시 골라 주세요") || { off, seen, bad };
  });
  await check("공휴일 표: 2027년 24일 · 2028년 18일, 표가 끝난 뒤는 모르는 날 (일하는 날로 본다)", async () => {
    const n = (y) => holidays.between(`${y}-01-01`, `${y}-12-31`).length;
    const subs = holidays.between("2027-01-01", "2027-12-31").filter((d) => d.name.startsWith("대체공휴일")).length;
    return (n(2027) === 24 && n(2028) === 18 && subs === 7 && n(2029) === 0 && holidays.of("2027-02-07").name === "설날" && holidays.of("2028-10-05").off === true) || [n(2027), n(2028), subs];
  });

  let weekly;
  await check("오늘 일정을 시간 순서로 보여 주고, 장소가 없는 일정은 정할지 묻는다 (단추는 입력 칸을 채운다)", async () => {
    weekly = await calendar.add(KIM, { title: "주간 회의", start: "2026-12-14T15:00", where: "shared" });
    await calendar.add(KIM, { title: "한빛상사 미팅", start: "2026-12-14T10:00", location: "한빛상사 본사" });
    await calendar.add(KIM, { title: "내일 일정", start: "2026-12-15T10:00" });
    const c = await card(KIM);
    const ask = c.asks[0] || {};
    return (
      (c.lines[0] === "오늘 일정은 2개예요." && c.events.map((e) => `${e.time} ${e.title}`).join("|") === "10:00 한빛상사 미팅|15:00 주간 회의" && c.asks.length === 1 &&
        ask.text === "15:00 '주간 회의' 에 장소가 없어요. 정할까요?" && ask.button === "장소 정하기" && ask.fill === true && ask.prompt === "오늘 15:00 '주간 회의' 일정 장소를 ") ||
      c
    );
  });

  await check("장소를 정하면 (캘린더 고치기) 다음에는 묻지 않는다", async () => {
    const changed = await calendar.update(KIM, weekly.id, { location: "3층 회의실" });
    const c = await card(KIM);
    return (changed.location === "3층 회의실" && c.asks.length === 0 && c.events[1].location === "3층 회의실") || { changed, c };
  });

  await check("남의 개인 일정은 보이지 않고, 남의 일정은 고칠 수 없다 · 공용 일정은 같이 보인다", async () => {
    const secret = await calendar.add(KIM, { title: "병원", start: "2026-12-14T13:00", where: "mine" });
    const c = await card(LEE);
    const tried = await calendar.update(LEE, secret.id, { location: "어디" });
    return (c.events.map((e) => e.title).join("|") === "주간 회의" && tried === null) || { c, tried };
  });

  await check("시간이 겹치면 알려 준다", async () => {
    await calendar.add(KIM, { title: "세무사 통화", start: "2026-12-14T15:30", location: "전화" });
    const c = await card(KIM);
    return c.asks.some((a) => a.text === "'주간 회의' (15:00) 와(과) '세무사 통화' (15:30) 시간이 겹쳐요." && a.button === "시간 옮기기") || c.asks;
  });

  await check("연결한 캘린더의 일정과 안 읽은 메일 수를 같이 본다 — 남의 캘린더 일정은 고칠 수 없으니 단추가 없다", async () => {
    const outside = async () => ({ events: [{ title: "구글 캘린더 일정", start: "2026-12-14T08:00:00+09:00", end: "2026-12-14T08:30:00+09:00" }, { title: "어제 일정", start: "2026-12-13T08:00:00+09:00", end: "2026-12-13T09:00:00+09:00" }], unread: 4 });
    const c = await card(LEE, { outside });
    const mail = c.asks.find((a) => /안 읽은 메일/.test(a.text)) || {};
    const place = c.asks.find((a) => /구글 캘린더 일정/.test(a.text)) || {};
    return (c.events[0].title === "구글 캘린더 일정" && c.events[0].time === "08:00" && !c.events.some((e) => e.title === "어제 일정") && mail.text === "안 읽은 메일이 4통 있어요. 정리해 드릴까요?" && mail.prompt === "안 읽은 메일 정리해 줘" && !mail.fill && place.text && !place.button) || c;
  });

  await check("연결한 곳이 느리거나 죽어 있어도 해곰 캘린더만으로 말한다", async () => {
    const c = await card(LEE, { outside: (user) => proactive._internals.fromOutside(user, { run: async () => { throw new Error("down"); } }) });
    return (c && c.events.length === 1 && !c.asks.some((a) => /메일/.test(a.text))) || c;
  });

  await check("닫으면 그날은 다시 나오지 않고, 다음 날에는 다시 나온다", async () => {
    await proactive.dismiss("kim", MON);
    proactive.forget();
    const same = await proactive.morning(KIM, { now: MON, outside: none });
    const next = await proactive.morning(KIM, { now: new Date(MON.getTime() + 24 * 3600 * 1000), outside: none });
    return (same === null && next !== null && next.day === "2026-12-15") || { same, next };
  });

  await check("처음부터 켜져 있고, 끄면 나오지 않는다 (본인만)", async () => {
    const before = proactive.isOn("lee");
    await proactive.setOn("lee", false);
    const off = await card(LEE);
    const other = await proactive.morning(KIM, { now: new Date(MON.getTime() + 24 * 3600 * 1000), outside: none });
    await proactive.setOn("lee", true);
    return (before === true && off === null && other !== null && (await card(LEE)) !== null) || { before, off };
  });

  await check("늦게 열면 인사가 달라지고, 정한 호칭으로 부른다", async () => {
    DOCS["agent.profile"] = undefined;
    const c = await (proactive.forget(), proactive.morning(LEE, { now: new Date("2026-12-14T06:00:00Z"), outside: none }));
    return c.hello === "안녕하세요, 이대리." || c.hello;
  });

  console.log(`\n먼저 말 걸기 점검: ${passed}/${passed + failed} 통과`);
  process.exit(failed ? 1 : 0);
})();
