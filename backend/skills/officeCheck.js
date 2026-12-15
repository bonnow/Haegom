// ==========================================
// 일반 업무 flow 점검 (skills/builtinOffice.js)
//   메일을 어떻게 연결했든(주소+비밀번호 · Google) 같은 flow 가 도는지, 사람마다 자기 계정 쪽으로 가는지,
//   연결이 없으면 사람 말로 알려 주는지. DB · 모델 · 진짜 메일 없이 돈다.
//   실행: npm run office:check
// ==========================================
const path = require("path");

function stub(request, exports) {
  const resolved = require.resolve(request);
  require.cache[resolved] = { id: resolved, filename: resolved, path: path.dirname(resolved), loaded: true, exports, children: [], paths: [] };
}

stub("../db", { query: async () => ({ rows: [] }), tx: async (fn) => fn({ query: async () => ({ rows: [] }) }), withAdvisoryLock: async (k, fn) => fn() });
stub("../security/fieldCrypto", {
  sealText: (c, v) => v, openText: (c, v) => v, sealJson: (c, v) => v, openJson: (c, v) => v,
  openTextSafe: (c, v) => v, userKey: (u) => (u ? `k:${u.username}` : null), legacyUsernameKey: (u) => `l:${u}`,
});
let DRAFT = "";
const AI_ASKED = [];
stub("../llm/gateway", {
  generate: async (req) => {
    AI_ASKED.push(req.prompt);
    return { text: DRAFT };
  },
  chat: async () => ({ text: "" }),
  embedText: async () => null,
});
const RUNS = new Map();
let runSeq = 0;
stub("./runs", {
  newId: () => `run_${++runSeq}`,
  create: async (row) => RUNS.set(row.id, { ...row, skillId: row.skill ? row.skill.id : row.skillId, userId: row.user ? `k:${row.user.username}` : null, status: "running", state: {} }),
  save: async (id, patch) => Object.assign(RUNS.get(id) || {}, patch),
  load: async (id) => RUNS.get(id) || null,
  recent: async () => [],
  purgeOlderThan: async () => 0,
});

// 진짜 커넥터의 동작 정의를 쓴다 (이름 · 입력 모양이 flow 와 맞는지 보려는 것) — 실행만 가로챈다
const realMail = require("../integrations/connectors/mail");
const realGoogle = require("../integrations/connectors/google");
const ACTIONS = { mail: realMail.actions, google: realGoogle.actions };
let INTEGRATIONS = [];
let LINKED = {}; // 연결 id → 자기 계정을 연결해 둔 사람들
stub("../integrations/store", { listIntegrations: () => INTEGRATIONS, getIntegration: (id) => INTEGRATIONS.find((i) => i.id === id) || null });
stub("../integrations/identity", {
  resolve: (integration, user) => ({ ok: Boolean(user && (LINKED[integration.id] || []).includes(user.username)) }),
  usable: () => true,
  forCall: () => ({ identity: null }),
});
stub("../integrations/connectors", {
  getConnector: (type) => ({ type, label: type, icon: "" }),
  actionsOf: (integration) => ACTIONS[integration.type] || [],
  describe: () => ({}),
  listConnectors: () => [],
});

const toolsLib = require("../integrations/tools");
const CALLS = [];
let MAILBOX = [];
let EVENTS = [];
toolsLib.execute = async (entry, args, opts) => {
  CALLS.push({ integration: entry.integration.id, action: entry.action.name, args, user: opts.user ? opts.user.username : null });
  if (entry.action.name === "search_mail") return { ok: true, result: { count: MAILBOX.length, messages: MAILBOX }, latencyMs: 1 };
  if (entry.action.name === "list_events") return { ok: true, result: { events: EVENTS }, latencyMs: 1 };
  if (entry.action.name === "read_mail") return { ok: true, result: MAILBOX.find((m) => m.id === args.id) || {}, latencyMs: 1 };
  // 진짜 커넥터처럼: 받는 사람이 메일 주소가 아니면 보내지 않는다
  if (entry.action.name === "send_mail") {
    if (!/^[^\s@,]+@[^\s@,]+(,\s*[^\s@,]+@[^\s@,]+)*$/.test(String(args.to || ""))) return { ok: false, error: "받는 사람 주소를 알려 주세요.", latencyMs: 1 };
    SENT.push(args);
    return { ok: true, result: { sent: true, to: args.to, subject: args.subject }, latencyMs: 1 };
  }
  return { ok: true, result: {}, latencyMs: 1 };
};
const SENT = [];

// 해곰 캘린더 — 진짜 동작 정의(이름 · 입력)를 쓰고 실행만 가로챈다
const calendar = require("../agent/calendar");
const ADDED = [];
let SAVED_MAIL = null; // 저장해 둔 확인 메일이 나갔을 때 캘린더가 돌려주는 말
for (const action of calendar.ACTIONS) {
  if (action.name === "calendar_add") action.run = async ({ user }, args) => (ADDED.push({ ...args, by: user.username }), { saved: true, event: { id: "e1", title: args.title }, ...(SAVED_MAIL ? { customer_mail: SAVED_MAIL } : {}) });
  if (action.name === "calendar_view") action.run = async () => ({ count: 1, events: [{ title: "한빛상사 미팅", start: "2026-12-17T05:00:00Z" }] });
}

const store = require("./store");
const { validate } = require("./schema");
const office = require("./builtinOffice");
// 설치될 때와 같이 다듬은 모양으로 돌린다 (조건 · 기본값이 채워진다)
const { normalizeDefinition } = require("./schema");
const byId = new Map(office.map((s) => [s.id, { ...s, status: "published", allowedGroups: [], source: "builtin", definition: normalizeDefinition({ trigger: { mode: "chat" }, ...s.definition }) }]));
store.get = (id) => byId.get(id) || null;
const executor = require("./executor");

const MINJI = { username: "minji", displayName: "민지", email: "minji@office", groups: [] };
const JUNHO = { username: "junho", displayName: "준호", email: "junho@office", groups: [] };
const run = (id, args, user) => executor.start(id, args, { user, source: "portal", conversationId: "c1" });
const approve = (out, user, answer = { approve: true }) => executor.resume(out.runId, answer, { user, source: "portal" });
const shown = (out, label) => ((out.confirm && out.confirm.fields) || []).find((f) => f.label === label) || {};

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
  console.log("일반 업무 flow");

  await check("flow 여덟 개 모두 틀이 맞다 — 진짜 메일 · Google 커넥터와 해곰 캘린더에 그 동작이 있고, 넘기는 값의 이름도 있다", () => {
    const problems = [];
    for (const type of ["mail", "google"]) {
      const integration = { id: `${type}_1`, name: type, type, enabled: true };
      const catalog = {
        integrations: {
          [integration.id]: { name: type, actions: Object.fromEntries(ACTIONS[type].map((a) => [a.name, a])) },
          haegom: { name: "해곰 캘린더", actions: Object.fromEntries(calendar.ACTIONS.map((a) => [a.name, a])) },
        },
        byType: { [type]: true },
        resolve: (ref) => (String(ref) === "kind:mail" ? integration : String(ref) === "haegom" ? { id: "haegom", type: "haegom", enabled: true } : null),
      };
      for (const skill of office) {
        const result = validate({ ...skill, definition: { trigger: { mode: "chat" }, ...skill.definition } }, catalog);
        if (result.errors && result.errors.length) problems.push(`${type}/${skill.id}: ${result.errors.join("; ")}`);
        for (const step of skill.definition.steps) {
          if (step.type !== "tool") continue;
          const action = (step.integration === "haegom" ? calendar.ACTIONS : ACTIONS[type]).find((a) => a.name === step.action);
          if (!action) problems.push(`${type}/${skill.id}: '${step.action}' 동작이 없다`);
          const known = Object.keys((action && action.parameters && action.parameters.properties) || {});
          for (const key of Object.keys(step.arguments || {})) if (!known.includes(key)) problems.push(`${type}/${skill.id}: ${step.action} 에 '${key}' 가 없다`);
        }
      }
    }
    return problems.length === 0 || problems;
  });

  await check("메일이 연결되어 있지 않으면 사람 말로 알려 준다", async () => {
    INTEGRATIONS = [];
    const out = await run("office_unread_mail", {}, MINJI);
    return (out.status === "error" && /메일이 연결되어 있지 않아요/.test(out.error || "")) || out;
  });

  await check("주소+비밀번호로 연결한 메일: 안 읽은 메일을 가져와 정리하게 한다", async () => {
    INTEGRATIONS = [{ id: "mail_1", name: "메일", type: "mail", enabled: true, allowedGroups: [], tools: {} }];
    LINKED = { mail_1: ["minji"] };
    MAILBOX = [{ id: "7", from: "김 과장 <kim@corp.kr>", subject: "견적서 보냅니다", date: "2026-12-14T01:00:00Z", unread: true }];
    CALLS.length = 0;
    const out = await run("office_unread_mail", { days: 5 }, MINJI);
    const call = CALLS[0] || {};
    return (out.status === "done" && /안 읽은 메일 1통/.test(out.message) && /견적서 보냅니다/.test(out.message) && call.action === "search_mail" && call.args.unread === true && call.args.days === 5 && call.user === "minji") || { out, call };
  });

  await check("안 읽은 메일이 없으면 없다고 한다 (지어내게 두지 않는다)", async () => {
    MAILBOX = [];
    const out = await run("office_unread_mail", {}, MINJI);
    return (out.status === "done" && out.message === "최근 3일 동안 안 읽은 메일이 없어요.") || out;
  });

  await check("연결이 둘이면 그 사람이 자기 계정을 연결해 둔 쪽으로 간다", async () => {
    INTEGRATIONS = [
      { id: "mail_1", name: "메일", type: "mail", enabled: true, allowedGroups: [], tools: {} },
      { id: "google_1", name: "Google", type: "google", enabled: true, allowedGroups: [], tools: {} },
    ];
    LINKED = { mail_1: ["minji"], google_1: ["junho"] };
    EVENTS = [{ title: "주간 회의", start: "2026-12-14T01:00:00Z" }];
    CALLS.length = 0;
    await run("office_schedule", { days: 7 }, MINJI);
    await run("office_schedule", {}, JUNHO);
    return (CALLS.length === 2 && CALLS[0].integration === "mail_1" && CALLS[0].args.days === 7 && CALLS[1].integration === "google_1" && CALLS[1].args.days === 1) || CALLS;
  });

  await check("오늘 브리핑: 일정과 안 읽은 메일을 둘 다 가져와 한 번에 넘긴다", async () => {
    MAILBOX = [{ id: "9", from: "세무사 <tax@firm.kr>", subject: "부가세 자료 요청", unread: true }];
    CALLS.length = 0;
    const out = await run("office_briefing", {}, MINJI);
    return (out.status === "done" && CALLS.map((c) => c.action).join() === "list_events,search_mail" && /주간 회의/.test(out.message) && /부가세 자료 요청/.test(out.message)) || { out, CALLS };
  });

  await check("메일 찾기: 찾을 말과 보낸 사람을 넘기고, 없으면 못 찾았다고 한다", async () => {
    MAILBOX = [];
    CALLS.length = 0;
    const out = await run("office_find_mail", { query: "견적서", from: "김 과장" }, MINJI);
    return (out.status === "done" && /찾지 못했어요/.test(out.message) && CALLS[0].args.query === "견적서" && CALLS[0].args.from === "김 과장" && CALLS[0].args.days === 30) || { out, CALLS };
  });

  await check("끈 동작은 flow 로도 실행되지 않는다", async () => {
    INTEGRATIONS = [{ id: "mail_1", name: "메일", type: "mail", enabled: true, allowedGroups: [], tools: { search_mail: { enabled: false } } }];
    const out = await run("office_unread_mail", {}, MINJI);
    return (out.status === "error" && /switched off|꺼/.test(out.error || "")) || out;
  });

  // ---------- 보내거나 일정을 넣는 일 ----------
  console.log("보내기 · 일정 넣기 (확인이 먼저)");
  const MAIL_ON = () => {
    INTEGRATIONS = [{ id: "mail_1", name: "메일", type: "mail", enabled: true, allowedGroups: [], tools: {} }];
    LINKED = { mail_1: ["minji"] };
    SENT.length = 0;
    ADDED.length = 0;
    CALLS.length = 0;
    AI_ASKED.length = 0;
  };

  await check("답장: 메일을 찾아 읽고 초안을 써서 보여 준다 — 승인 전에는 아무것도 보내지 않는다", async () => {
    MAIL_ON();
    MAILBOX = [{ id: "7", from: "김 과장 <Kim@Corp.kr>", subject: "견적서 보냅니다", body: "견적서 확인 부탁드립니다." }];
    DRAFT = "안녕하세요. 견적서 잘 받았습니다. 다음 주 화요일까지 답을 드리겠습니다.";
    const card = await run("office_reply_mail", { query: "견적서", message: "다음 주 화요일까지 답 준다고" }, MINJI);
    const ok =
      card.status === "confirm" && shown(card, "받는 사람").value === "kim@corp.kr" && shown(card, "제목").value === "Re: 견적서 보냅니다" && shown(card, "내용").value === DRAFT &&
      SENT.length === 0 && /다음 주 화요일까지 답 준다고/.test(AI_ASKED[0] || "") && /견적서 확인 부탁드립니다/.test(AI_ASKED[0] || "");
    if (!ok) return { card, SENT, AI_ASKED };
    const done = await approve(card, MINJI);
    return (done.status === "done" && SENT.length === 1 && SENT[0].to === "kim@corp.kr" && SENT[0].subject === "Re: 견적서 보냅니다" && SENT[0].body === DRAFT && /kim@corp.kr/.test(done.message)) || { done, SENT };
  });

  await check("답장: 취소하면 보내지 않는다", async () => {
    MAIL_ON();
    const card = await run("office_reply_mail", { query: "견적서", message: "확인했다고" }, MINJI);
    const out = await approve(card, MINJI, { approve: false });
    return (card.status === "confirm" && out.status === "declined" && SENT.length === 0) || { out, SENT };
  });

  await check("답장: 보낸 사람에 메일 주소가 없으면 보내지 않는다 (엉뚱한 곳으로 나가지 않는다)", async () => {
    MAIL_ON();
    MAILBOX = [{ id: "8", from: "알 수 없음", subject: "문의", body: "문의드립니다." }];
    const card = await run("office_reply_mail", { query: "문의", message: "확인했다고" }, MINJI);
    const out = card.status === "confirm" ? await approve(card, MINJI) : card;
    return (out.status === "error" && SENT.length === 0) || { card, out, SENT };
  });

  await check("답장: 그런 메일이 없으면 초안도 쓰지 않고 되묻는다", async () => {
    MAIL_ON();
    MAILBOX = [];
    const out = await run("office_reply_mail", { query: "없는메일", message: "확인했다고" }, MINJI);
    return (out.status === "done" && /찾지 못했어요/.test(out.message) && AI_ASKED.length === 0 && SENT.length === 0) || out;
  });

  await check("회의: 한 번 승인하면 해곰 캘린더에 넣고 참석자에게 안내 메일을 보낸다 (주소만 꺼내서)", async () => {
    MAIL_ON();
    const card = await run("office_meeting", { title: "주간 회의", start: "2026-12-16T15:00", location: "회의실", attendees: "민지 <minji@office.kr>, junho@office.kr", note: "지난주 매출 자료 지참" }, MINJI);
    const before = ADDED.length === 0 && SENT.length === 0 && shown(card, "언제").value === "12월 16일 (수) 15:00" && shown(card, "안내 메일 받는 사람").value === "minji@office.kr, junho@office.kr";
    const done = await approve(card, MINJI);
    const mail = SENT[0] || {};
    return (
      (before && done.status === "done" && ADDED.length === 1 && ADDED[0].title === "주간 회의" && ADDED[0].start === "2026-12-16T15:00" && ADDED[0].by === "minji" &&
        SENT.length === 1 && mail.to === "minji@office.kr, junho@office.kr" && /주간 회의/.test(mail.subject) && /12월 16일 \(수\) 15:00/.test(mail.body) && /회의실/.test(mail.body) && /지난주 매출 자료 지참/.test(mail.body)) ||
      { done: { s: done.status, e: done.error, m: done.message }, ADDED, SENT }
    );
  });

  await check("회의: 참석자 주소가 없으면 캘린더에만 넣고 메일은 보내지 않는다", async () => {
    MAIL_ON();
    const card = await run("office_meeting", { title: "한빛상사 미팅", start: "2026-12-18T10:30", attendees: "민지, 준호" }, MINJI);
    const done = await approve(card, MINJI);
    return (shown(card, "안내 메일 받는 사람").value === "없음 — 캘린더에만 넣어요" && done.status === "done" && ADDED.length === 1 && SENT.length === 0 && /보내지 않았어요/.test(done.message)) || { card: card.confirm, done, ADDED, SENT };
  });

  await check("회의: 취소하면 캘린더에도 넣지 않는다", async () => {
    MAIL_ON();
    const card = await run("office_meeting", { title: "주간 회의", start: "2026-12-16T15:00", attendees: "junho@office.kr" }, MINJI);
    const out = await approve(card, MINJI, { approve: false });
    return (out.status === "declined" && ADDED.length === 0 && SENT.length === 0) || { out, ADDED, SENT };
  });

  await check("고객 일정: 공용 일정에 넣고, 저장해 둔 확인 메일이 나갔으면 그대로 알려 준다 (flow 가 따로 메일을 지어 보내지 않는다)", async () => {
    MAIL_ON();
    SAVED_MAIL = "kim@naver.com 에게 저장해 둔 확인 메일을 보냈어요";
    const card = await run("office_customer_booking", { customer_name: "김영희", start: "2026-12-17T14:00", what: "상담", customer_email: "kim@naver.com" }, MINJI);
    const done = await approve(card, MINJI);
    const e = ADDED[0] || {};
    const first = done.status === "done" && e.title === "김영희 님 상담" && e.where === "shared" && e.customer_name === "김영희" && e.customer_email === "kim@naver.com" && /저장해 둔 확인 메일을 보냈어요/.test(done.message) && SENT.length === 0;
    SAVED_MAIL = null;
    ADDED.length = 0;
    const second = await approve(await run("office_customer_booking", { customer_name: "박철수", start: "2026-12-18T11:00" }, MINJI), MINJI);
    return (first && second.status === "done" && ADDED[0].title === "박철수 님 일정" && /문구를 저장해 두면/.test(second.message)) || { done, e, second, ADDED };
  });

  await check("주간 정리: 해곰 캘린더와 지난 7일의 메일을 같이 넘긴다", async () => {
    MAIL_ON();
    MAILBOX = [{ id: "9", from: "세무사 <tax@firm.kr>", subject: "부가세 자료 요청" }];
    const out = await run("office_weekly", {}, MINJI);
    return (out.status === "done" && /한빛상사 미팅/.test(out.message) && /부가세 자료 요청/.test(out.message) && CALLS[0].action === "search_mail" && CALLS[0].args.days === 7) || { out, CALLS };
  });

  console.log(`\n일반 업무 flow 점검: ${passed}/${passed + failed} 통과`);
  process.exit(failed ? 1 : 0);
})();
