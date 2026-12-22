// 연결한 캘린더 점검:  node agent/linkedCalendarsCheck.js
//   해곰 캘린더 화면에 Google 등 바깥 캘린더의 일정이 같이 나오는지 — 바깥 호출만 대역으로 바꾼다.
const assert = require("assert");
const path = require("path");
function stub(request, exports) {
  const resolved = require.resolve(request);
  require.cache[resolved] = { id: resolved, filename: resolved, path: path.dirname(resolved), loaded: true, exports, children: [], paths: [] };
}
stub("../db/documents", { get: (key, fallback) => (typeof fallback === "function" ? fallback() : fallback) });
stub("./actions", { list: () => [], fire: async () => {} });
const linked = require("./linkedCalendars");

const entry = (id, email, name = "list_events") => ({ name: `${id}__${name}`, integration: { id, name: `Google (${email})`, config: { email } }, action: { name } });
let toolset = {};
let calls = [];
let behave = () => ({ ok: true, result: { events: [] } });
linked._internals.deps.tools = () => ({
  buildToolset: () => ({ byName: toolset }),
  execute: async (e, args, ctx) => {
    calls.push({ id: e.integration.id, args, source: ctx.source });
    return behave(e, args);
  },
});

let passed = 0;
async function check(name, fn) {
  linked.forget();
  calls = [];
  await fn();
  passed++;
  console.log(`  ✓ ${name}`);
}
const me = { username: "bon@example.com" };
const DEC = { from: "2026-11-29T15:00:00.000Z", to: "2027-01-10T15:00:00.000Z" }; // 달력 한 장 (42일)

(async () => {
  await check("연결한 캘린더가 없으면 아무것도 묻지 않는다", async () => {
    toolset = { a: entry("mail-1", "x@naver.com", "send_mail") };
    const out = await linked.list(me, DEC);
    assert.deepStrictEqual(out, { events: [], from: [], problems: [] });
    assert.strictEqual(calls.length, 0);
  });

  await check("Google 일정이 화면 모양으로 온다: 한국 시간 · 읽기 전용 · 어느 캘린더인지", async () => {
    toolset = { g: entry("google-bon", "bon@gmail.com") };
    behave = (e, args) => ({
      ok: true,
      result: {
        events: args.from.startsWith("2026-11-29")
          ? [
              { title: "치과", start: "2026-12-23T01:00:00Z", end: "2026-12-23T02:00:00Z", location: "강남" },
              { title: "성탄절 휴가", start: "2026-12-25", end: "2026-12-26", allDay: true },
              { title: "가족 여행", start: "2026-12-28", end: "2026-12-31", allDay: true },
              { title: "", start: "2026-12-24T09:30:00+09:00", end: "" },
              { title: "날짜가 이상한 것", start: "모름" },
            ]
          : [],
      },
    });
    const out = await linked.list(me, DEC);
    assert.deepStrictEqual(out.from, ["bon@gmail.com"]);
    assert.strictEqual(out.events.length, 4);
    const dentist = out.events.find((e) => e.title === "치과");
    assert.strictEqual(dentist.start, "2026-12-23T10:00:00+09:00");
    assert.strictEqual(dentist.end, "2026-12-23T11:00:00+09:00");
    assert.strictEqual(dentist.where, "linked");
    assert.strictEqual(dentist.linked, "bon@gmail.com");
    assert.strictEqual(dentist.readOnly, true);
    assert.strictEqual(dentist.location, "강남");
    const xmas = out.events.find((e) => e.title === "성탄절 휴가");
    assert.deepStrictEqual([xmas.start, xmas.end, xmas.allDay], ["2026-12-25", "", true], "하루짜리는 끝을 비운다");
    const trip = out.events.find((e) => e.title === "가족 여행");
    assert.deepStrictEqual([trip.start, trip.end], ["2026-12-28", "2026-12-30"], "여러 날은 마지막 날까지");
    assert.ok(out.events.some((e) => e.title === "(제목 없음)" && e.end === "2026-12-24T10:30:00+09:00"));
    assert.ok(!("startMs" in dentist));
    // 42일은 31일씩 두 번에 나눠 묻는다, 본인 이름으로
    assert.strictEqual(calls.length, 2);
    assert.strictEqual(calls[0].args.days, 31);
    assert.strictEqual(calls[1].args.days, 11);
    assert.strictEqual(calls[0].source, "calendar");
  });

  await check("연결한 계정이 여럿이면 전부 읽고, 한 곳이 안 되어도 나머지는 보여 준다", async () => {
    toolset = { g: entry("google-bon", "bon@gmail.com"), n: entry("mail-bon", "bon@naver.com"), w: entry("work", "bon@work.kr") };
    behave = (e) => {
      if (e.integration.id === "mail-bon") return { ok: false, error: "비밀번호가 바뀌었어요" };
      if (e.integration.id === "work") throw new Error("boom");
      return { ok: true, result: { events: [{ title: "회의", start: "2026-12-22T05:00:00Z", end: "2026-12-22T06:00:00Z" }] } };
    };
    const out = await linked.list(me, DEC);
    assert.deepStrictEqual(out.from, ["bon@gmail.com"]);
    assert.deepStrictEqual(out.problems.sort(), ["bon@naver.com", "bon@work.kr"]);
    assert.strictEqual(out.events.length, 1, "기간을 나눠 읽어서 두 번 온 일정은 한 번만");
    // 못 읽은 곳이 있으면 기억해 두지 않는다
    const before = calls.length;
    await linked.list(me, DEC);
    assert.ok(calls.length > before);
  });

  await check("달을 넘길 때마다 바깥에 묻지 않는다 (2분 기억), 고객 계정에는 주지 않는다", async () => {
    toolset = { g: entry("google-bon", "bon@gmail.com") };
    behave = () => ({ ok: true, result: { events: [] } });
    await linked.list(me, DEC);
    const once = calls.length;
    await linked.list(me, DEC);
    assert.strictEqual(calls.length, once);
    assert.deepStrictEqual(await linked.list({ username: "c@x.com", kind: "external" }, DEC), { events: [], from: [], problems: [] });
  });

  console.log(`\n연결한 캘린더 점검 ${passed}건 통과`);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
