// ==========================================
// 반복 · 예약 작업 — "매주 월요일마다 경제 뉴스 요약해서 메일로 보내 줘", "오늘 오후 2시에 정리해서 보내 줘" (한 번만)
//
//   직원이 말로 등록하고, 해곰이 정해진 때마다 그 사람의 권한으로 혼자 한다.
//     1. 등록: 대화에서 create_routine 도구 → 확인 카드(언제 · 무엇을 · 누구에게) → 한 번 승인
//     2. 실행: 때가 되면 그 사람의 새 대화를 열어 일을 시키고(결과만 쓰게 한다), 결과를 해곰이 전달한다
//     3. 전달: 그 대화가 그 사람의 대화 목록에 남고, 메일이 연결되어 있으면 등록할 때 정한 사람에게 메일도 보낸다
//
//   받는 사람 규칙 (2026-12-04 주인님 결정)
//     · 누구에게 보내라는 말이 없으면 → 요청한 본인
//     · "사장님도 참조 넣어 줘" → 사장님(주인 계정)을 참조에. 이름을 말하면 직원 목록에서 찾는다
//     · 받는 사람은 등록할 때 정한 사람으로 고정이다. 실행 중에 AI 가 읽은 글이 받는 사람을 늘리거나 바꿀 수 없다 —
//       그래서 메일은 AI 가 보내지 않고 이 파일의 코드가 저장해 둔 주소로 보낸다
//
//   혼자 도는 동안에는 물어볼 사람이 없다 → 확인이 필요한 동작(보내기 · 올리기 · 만들기)은 실행하지 않는다 (agent/runner.js 의 unattended)
//   관리자는 남의 반복 작업 내용을 볼 수 없다 — 본인 것만 보고, 멈추고, 지운다
// ==========================================
const crypto = require("crypto");
const documents = require("../db/documents");
const authStore = require("../auth/store");
const accounts = require("../auth/accounts");
const identity = require("../auth/identity");

const DOC_KEY = "agent.routines";
const MAX_PER_PERSON = 10;
const TICK_MS = 30 * 1000;
// PC 가 꺼져 있거나 잠들어 있어 제시간을 놓쳤으면, 이만큼 안에 켜졌을 때 뒤늦게라도 한다
const CATCH_UP_MS = 6 * 60 * 60 * 1000;
const TIME_ZONE = process.env.HAEGOM_TIMEZONE || Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";

// once = 한 번만 ("오늘 오후 2시에 …", "내일 아침에 …"). 나머지는 되풀이
const EVERY = ["once", "day", "weekday", "week", "month"];
const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const WEEKDAY_KO = ["일요일", "월요일", "화요일", "수요일", "목요일", "금요일", "토요일"];

class RoutineError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

// ------------------------------------------
// 저장
// ------------------------------------------
function readAll() {
  const doc = documents.get(DOC_KEY, { routines: [] });
  return Array.isArray(doc && doc.routines) ? doc.routines : [];
}

function update(fn) {
  return documents.mutate(
    DOC_KEY,
    async (draft) => {
      if (!Array.isArray(draft.routines)) draft.routines = [];
      return fn(draft.routines, draft);
    },
    { fallback: () => ({ routines: [] }) }
  );
}

const sameUser = (a, b) => String(a || "").toLowerCase() === String(b || "").toLowerCase();

function mine(username) {
  return readAll().filter((r) => sameUser(r.owner, username));
}

// ------------------------------------------
// 언제
// ------------------------------------------
function clampInt(value, min, max, fallback) {
  const n = Number(value);
  return Number.isInteger(n) && n >= min && n <= max ? n : fallback;
}

function normalizeSchedule(input = {}, now = new Date(), timeZone = TIME_ZONE) {
  const every = EVERY.includes(input.every) ? input.every : "week";
  const weekdayIndex = WEEKDAYS.indexOf(String(input.weekday || "").toLowerCase());
  if (every === "once") {
    // 날짜를 말하지 않았으면 오늘
    const date = /^\d{4}-\d{2}-\d{2}$/.test(String(input.date || "")) && !Number.isNaN(Date.parse(`${input.date}T00:00:00Z`)) ? input.date : localParts(now, timeZone).date;
    return { every, date, weekday: null, day: null, hour: clampInt(input.hour, 0, 23, 9), minute: clampInt(input.minute, 0, 59, 0) };
  }
  return {
    every,
    weekday: every === "week" ? (weekdayIndex >= 0 ? weekdayIndex : 1) : null,
    // 29~31일은 없는 달이 있어서 28일까지만 받는다
    day: every === "month" ? clampInt(input.day_of_month ?? input.day, 1, 28, 1) : null,
    hour: clampInt(input.hour, 0, 23, 9),
    minute: clampInt(input.minute, 0, 59, 0),
  };
}

function describeSchedule(s) {
  const at = `${s.hour < 12 ? "오전" : "오후"} ${s.hour % 12 === 0 ? 12 : s.hour % 12}시${s.minute ? ` ${s.minute}분` : ""}`;
  if (s.every === "once") {
    const [, m, d] = s.date.split("-").map(Number);
    const today = localParts(new Date()).date;
    return `${s.date === today ? "오늘" : `${m}월 ${d}일`} ${at} (한 번만)`;
  }
  if (s.every === "day") return `매일 ${at}`;
  if (s.every === "weekday") return `평일(월~금)마다 ${at}`;
  if (s.every === "month") return `매달 ${s.day}일 ${at}`;
  return `매주 ${WEEKDAY_KO[s.weekday]} ${at}`;
}

/** 한 번만 하는 일이 때를 놓쳤는가 (그날 PC 가 내내 꺼져 있었다) */
function missedOnce(routine, now = new Date(), timeZone = TIME_ZONE) {
  const s = routine.schedule;
  return Boolean(routine.enabled && s.every === "once" && !routine.lastSlot && localParts(now, timeZone).date > s.date);
}

/** 한 번만 하는 일의 시각이 이미 지났는가 (등록할 때 본다) */
function alreadyPast(schedule, now = new Date(), timeZone = TIME_ZONE) {
  if (schedule.every !== "once") return false;
  const t = localParts(now, timeZone);
  return schedule.date < t.date || (schedule.date === t.date && schedule.hour * 60 + schedule.minute <= t.minutes);
}

/** 지금 시각을 사무실 시간대의 달력 값으로 */
function localParts(now = new Date(), timeZone = TIME_ZONE) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", weekday: "short", hourCycle: "h23" })
      .formatToParts(now)
      .map((p) => [p.type, p.value])
  );
  return {
    date: `${parts.year}-${parts.month}-${parts.day}`,
    day: Number(parts.day),
    weekday: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(parts.weekday),
    minutes: Number(parts.hour) * 60 + Number(parts.minute),
  };
}

/**
 * 지금 해야 하는가. 하루에 한 번만 (slot = 그날 날짜). 제시간을 놓쳤으면 CATCH_UP_MS 안에서 뒤늦게 한다.
 * @returns {string|null} 해야 하면 slot 키
 */
function dueSlot(routine, now = new Date(), timeZone = TIME_ZONE) {
  if (!routine.enabled) return null;
  const s = routine.schedule;
  const t = localParts(now, timeZone);
  if (s.every === "once") {
    // 그날, 그 시각이 지난 뒤 한 번 (PC 가 늦게 켜졌어도 그날 안이면 한다)
    if (routine.lastSlot || t.date !== s.date) return null;
    return t.minutes >= s.hour * 60 + s.minute ? t.date : null;
  }
  if (s.every === "weekday" && (t.weekday === 0 || t.weekday === 6)) return null;
  if (s.every === "week" && t.weekday !== s.weekday) return null;
  if (s.every === "month" && t.day !== s.day) return null;
  const late = t.minutes - (s.hour * 60 + s.minute);
  if (late < 0 || late * 60 * 1000 > CATCH_UP_MS) return null;
  if (routine.lastSlot === t.date) return null;
  // 등록한 그날, 등록한 시각보다 이른 시각의 일은 하지 않는다 (오후 3시에 "매일 오전 9시" 를 등록했는데 바로 도는 일)
  if (routine.createdAt && localParts(new Date(routine.createdAt), timeZone).date === t.date && localParts(new Date(routine.createdAt), timeZone).minutes > s.hour * 60 + s.minute) return null;
  return t.date;
}

// ------------------------------------------
// 누구에게
// ------------------------------------------
const EMAIL = /^[^@\s,;<>]+@[^@\s,;<>]+\.[^@\s,;<>]+$/;
const SELF_WORDS = /^(나|저|본인|me|myself|self|내\s?메일|나한테|저한테)$/i;
const OWNER_WORDS = /^(사장|사장님|대표|대표님|주인|주인님|원장|원장님|boss|owner|ceo)$/i;

function emailOf(account) {
  if (!account) return "";
  if (account.email && EMAIL.test(account.email)) return account.email;
  return EMAIL.test(account.username) ? account.username : "";
}

function people() {
  const config = authStore.readAuthConfig();
  return (config.localAdmins || []).filter((a) => !a.disabled);
}

/**
 * 사람이 말한 받는 사람("사장님, 김과장, a@b.kr")을 주소로 바꾼다. 추측하지 않는다 — 못 찾거나 여럿이면 그렇게 말한다.
 * @returns {{ list: {name, email}[], problems: string[] }}
 */
function resolvePeople(text, user) {
  const list = [];
  const problems = [];
  const tokens = String(text || "")
    .split(/[,;\n]|\s+(?:and|그리고|랑|하고)\s+/)
    .map((t) => t.trim())
    .filter(Boolean);
  const all = people();
  const add = (name, email) => {
    if (!list.some((p) => p.email.toLowerCase() === email.toLowerCase())) list.push({ name, email });
  };
  for (const token of tokens) {
    if (EMAIL.test(token)) {
      const known = all.find((a) => emailOf(a).toLowerCase() === token.toLowerCase());
      add(known ? known.displayName || known.username : token, token);
      continue;
    }
    if (SELF_WORDS.test(token)) {
      if (user.email) add(user.displayName || user.username, user.email);
      else problems.push("본인의 메일 주소가 계정에 없어요");
      continue;
    }
    let hits;
    if (OWNER_WORDS.test(token)) hits = all.filter((a) => a.rank === "owner");
    else {
      // "김과장님" → "김과장" → 이름에 들어 있는 사람
      const bare = token.replace(/(님|씨|께|에게|한테)$/g, "").toLowerCase();
      hits = all.filter((a) => [a.displayName, a.username].some((n) => n && (String(n).toLowerCase() === bare || String(n).toLowerCase().includes(bare) || bare.includes(String(n).toLowerCase()))));
    }
    if (!hits.length) problems.push(`'${token}' 이(가) 누구인지 직원 목록에서 찾지 못했어요 — 메일 주소를 알려 주세요`);
    else if (hits.length > 1) problems.push(`'${token}' 에 해당하는 사람이 여럿이에요 (${hits.map((h) => h.displayName || h.username).join(", ")}) — 누구인지 알려 주세요`);
    else if (!emailOf(hits[0])) problems.push(`${hits[0].displayName || hits[0].username} 님의 메일 주소가 계정에 없어요 — 주소를 알려 주세요`);
    else add(hits[0].displayName || hits[0].username, emailOf(hits[0]));
  }
  return { list, problems };
}

/**
 * 등록할 내용을 다듬는다. 문제가 있으면 problems 에 담는다 (확인 카드를 띄우기 전에 모델에게 돌려준다).
 */
function prepare(args, user) {
  const title = String(args.title || "").replace(/\s+/g, " ").trim().slice(0, 80);
  const instruction = String(args.instruction || "").trim().slice(0, 2000);
  const problems = [];
  if (!title) problems.push("title 이 비어 있어요");
  if (instruction.length < 5) problems.push("instruction 에 매번 무엇을 할지 적어 주세요");
  const schedule = normalizeSchedule(args);
  if (alreadyPast(schedule)) problems.push("그 시각은 이미 지났어요 — 언제 할지 다시 알려 주세요 (지금 바로 해 달라는 뜻이면 등록하지 말고 그냥 하세요)");
  const named = resolvePeople(args.to, user);
  const copied = resolvePeople(args.cc, user);
  problems.push(...named.problems, ...copied.problems);
  // 누구에게 보내라는 말이 없으면 본인
  const to = named.list.length ? named.list : user.email ? [{ name: user.displayName || user.username, email: user.email }] : [];
  const cc = copied.list.filter((c) => !to.some((t) => t.email.toLowerCase() === c.email.toLowerCase()));
  const others = [...to, ...cc].some((p) => !user.email || p.email.toLowerCase() !== user.email.toLowerCase());
  return { title, instruction, schedule, to, cc, others, problems };
}

// ------------------------------------------
// 등록 · 조회 · 바꾸기 · 지우기
// ------------------------------------------
function view(r) {
  return {
    id: r.id,
    title: r.title,
    instruction: r.instruction,
    when: describeSchedule(r.schedule),
    schedule: r.schedule,
    to: r.to,
    cc: r.cc,
    enabled: r.enabled,
    once: r.schedule.every === "once",
    done: Boolean(r.done),
    createdAt: r.createdAt,
    lastRunAt: r.lastRunAt || null,
    lastOk: r.lastOk ?? null,
    lastError: r.lastError || null,
    lastDelivery: r.lastDelivery || null,
    lastConversationId: r.lastConversationId || null,
    runs: r.runs || 0,
  };
}

async function create(user, args) {
  const prepared = prepare(args, user);
  if (prepared.problems.length) throw new RoutineError(prepared.problems.join(" / "));
  return update((routines) => {
    // 끝난 "한 번만" 은 세지 않고, 오래된 것은 치운다 (목록이 쌓이지 않게 가장 최근 5개만 남긴다)
    const finished = routines.filter((r) => sameUser(r.owner, user.username) && r.done).sort((a, b) => String(b.lastRunAt).localeCompare(String(a.lastRunAt)));
    for (const old of finished.slice(5)) routines.splice(routines.indexOf(old), 1);
    if (routines.filter((r) => sameUser(r.owner, user.username) && !r.done).length >= MAX_PER_PERSON) {
      throw new RoutineError(`반복 작업은 한 사람에 ${MAX_PER_PERSON}개까지 둘 수 있어요. 안 쓰는 것을 지우고 다시 해 주세요.`);
    }
    const routine = {
      id: `rt_${crypto.randomBytes(6).toString("hex")}`,
      owner: user.username,
      title: prepared.title,
      instruction: prepared.instruction,
      schedule: prepared.schedule,
      to: prepared.to,
      cc: prepared.cc,
      enabled: true,
      createdAt: new Date().toISOString(),
      lastSlot: null,
      runs: 0,
    };
    routines.push(routine);
    return view(routine);
  });
}

function findMine(routines, username, id) {
  const routine = routines.find((r) => r.id === id && sameUser(r.owner, username));
  if (!routine) throw new RoutineError("그 반복 작업을 찾지 못했어요", 404);
  return routine;
}

function setEnabled(username, id, enabled) {
  return update((routines) => {
    const routine = findMine(routines, username, id);
    routine.enabled = Boolean(enabled);
    return view(routine);
  });
}

function remove(username, id) {
  return update((routines, draft) => {
    const routine = findMine(routines, username, id);
    draft.routines = routines.filter((r) => r !== routine);
    return view(routine);
  });
}

/** 퇴사(내보내기) — 그 사람의 반복 작업을 모두 지운다 */
function removeAllOf(username) {
  return update((routines, draft) => {
    const before = routines.length;
    if (Array.isArray(draft.inbox)) draft.inbox = draft.inbox.filter((n) => !sameUser(n.owner, username));
    draft.routines = routines.filter((r) => !sameUser(r.owner, username));
    return before - draft.routines.length;
  });
}

// ------------------------------------------
// 대화에서 쓰는 도구 (agent/runner.js 가 연동 도구 옆에 붙인다)
// ------------------------------------------
const HOME = { id: "haegom-routines", name: "해곰", type: "haegom" };
const peopleLine = (list) => list.map((p) => (p.name && p.name !== p.email ? `${p.name} <${p.email}>` : p.email)).join(", ");

const ACTIONS = [
  {
    name: "create_routine",
    label: "반복 작업 등록",
    risk: "write",
    confirm: true,
    description:
      "Schedule a task that Haegom will then do BY ITSELF at the given time and deliver to the person — either repeatedly or ONCE at a later time. " +
      "Use this — and do NOT do the task now — whenever the person asks for something to happen repeatedly ('매주 월요일마다 …', '매일 아침 …', '매달 1일에 …', 'every Monday …') " +
      "or once later ('오늘 오후 2시에 … 보내 줘', '내일 아침에 …', '금요일 3시에 …' → every = once, with date and hour). You CAN schedule one-time tasks; never tell the person you cannot. " +
      "instruction: what to do each time, written so it can be done later with no further questions (keep the person's own words and language; include the topic, the form of the result, the length). " +
      "to / cc: leave BOTH empty unless the person named someone — with no recipient the result goes to the person themself. " +
      "If they said e.g. '사장님도 참조 넣어 줘', put 사장님 in cc. Use the names or email addresses exactly as the person said them; never invent an address. " +
      "hour: 24-hour clock in the office's local time; if the person gave no time use 9.",
    parameters: {
      type: "object",
      properties: {
        title: { type: "string", description: "Short name for the task in the person's language, e.g. '경제 뉴스 요약'" },
        instruction: { type: "string", description: "What to do each time" },
        every: { type: "string", enum: EVERY, description: "once = one time only at date + hour, day = every day, weekday = Monday to Friday, week = once a week, month = once a month" },
        date: { type: "string", description: "The day to do it, YYYY-MM-DD in the office's local time, when every = once (default: today)" },
        weekday: { type: "string", enum: WEEKDAYS, description: "Which day, when every = week" },
        day_of_month: { type: "integer", description: "Which day (1-28), when every = month" },
        hour: { type: "integer", description: "Hour, 0-23 (default 9)" },
        minute: { type: "integer", description: "Minute, 0-59 (default 0)" },
        to: { type: "string", description: "Recipients the person named, comma separated (names or email addresses). Empty = the person themself" },
        cc: { type: "string", description: "People the person asked to copy (참조), comma separated. Empty unless they asked" },
      },
      required: ["title", "instruction", "every"],
    },
    precheck(args, { user }) {
      const prepared = prepare(args, user);
      if (prepared.problems.length) return `Not registered: ${prepared.problems.join(" / ")}. Ask the person for what is missing, then call this again.`;
      if (mine(user.username).filter((r) => !r.done).length >= MAX_PER_PERSON) return `Not registered: this person already has ${MAX_PER_PERSON} repeating tasks. Tell them to remove one first (My account › 반복 작업).`;
      return null;
    },
    summarize(args) {
      return `${args.every === "once" ? "예약" : "반복 작업"} 등록: ${String(args.title || "").slice(0, 60)}`;
    },
    confirmView(args, { user, mailReady }) {
      const p = prepare(args, user);
      const fields = [
        { label: "언제", value: describeSchedule(p.schedule) },
        { label: "할 일", value: p.instruction },
        { label: "받는 사람", value: p.to.length ? peopleLine(p.to) : "나 (해곰 대화로 받아요)" },
      ];
      if (p.cc.length) fields.push({ label: "참조", value: peopleLine(p.cc) });
      fields.push({
        label: "전달 방법",
        value: mailReady && p.to.length ? "메일 + 내 해곰 대화 목록" : "내 해곰 대화 목록",
        ...(mailReady ? {} : { note: p.others ? "메일이 연결되어 있지 않아서 다른 사람에게는 가지 않아요. 메일을 연결하면 그때부터 메일로도 보내요." : "메일을 연결하면 메일로도 받아요." }),
      });
      return {
        fields,
        note:
          p.schedule.every === "once"
            ? "등록하면 그때 해곰이 묻지 않고 알아서 해요. 받는 사람은 여기 적힌 대로만 보내요. 그 전에는 내 계정 › 반복 작업에서 취소할 수 있어요."
            : "등록하면 다음부터는 묻지 않고 해곰이 알아서 해요. 받는 사람은 여기 적힌 대로만 보내요. 내 계정 › 반복 작업에서 멈추거나 지울 수 있어요.",
        confirmLabel: "등록하기",
      };
    },
    async run({ user, mailReady }, args) {
      const saved = await create(user, args);
      const byMail = Boolean(mailReady && saved.to.length);
      return {
        registered: true,
        id: saved.id,
        title: saved.title,
        when: saved.when,
        to: saved.to.map((p) => p.name),
        cc: saved.cc.map((p) => p.name),
        // 어떻게 전달되는지 사실대로 — 메일이 연결되어 있지 않은데 "메일로 보낼게요" 라고 답하지 않게 (2026-12-04 주인님 Mac 에서 그렇게 답했다)
        delivery: byMail ? "email" : "haegom_conversation_list",
        tell_the_person: byMail
          ? "Scheduled. The result will be emailed to the recipients above and also kept in their Haegom conversation list."
          : "Scheduled, but NO EMAIL WILL BE SENT: mail is not connected to Haegom on this computer. The result will appear in the person's Haegom conversation list (대화 기록) as '[반복 작업] …'. Say this plainly — do not say it will be emailed or tell them to check their inbox. To get it by email, an administrator has to connect mail first (설정 › 업무 도구); after that this same task will also be emailed.",
        manage: "내 계정 › 반복 작업",
      };
    },
  },
  {
    name: "list_routines",
    label: "반복 작업 보기",
    risk: "read",
    confirm: false,
    description: "List the repeating tasks this person has registered with Haegom (what, when, who receives it, whether it is paused, how the last run went).",
    parameters: { type: "object", properties: {} },
    async run({ user }) {
      const list = mine(user.username).map(view);
      return { count: list.length, routines: list.map((r) => ({ id: r.id, title: r.title, when: r.when, to: r.to.map((p) => p.name), cc: r.cc.map((p) => p.name), paused: !r.enabled, lastRunAt: r.lastRunAt, lastOk: r.lastOk, lastError: r.lastError })) };
    },
  },
  {
    name: "delete_routine",
    label: "반복 작업 지우기",
    risk: "write",
    confirm: true,
    description: "Remove one of this person's repeating tasks so Haegom stops doing it. Call list_routines first to get the id.",
    parameters: { type: "object", properties: { id: { type: "string", description: "The id from list_routines" } }, required: ["id"] },
    precheck(args, { user }) {
      return mine(user.username).some((r) => r.id === args.id) ? null : "No repeating task with that id. Call list_routines and use an id from it.";
    },
    summarize(args, _i, { user } = {}) {
      const hit = user ? mine(user.username).find((r) => r.id === args.id) : null;
      return `반복 작업 지우기${hit ? `: ${hit.title}` : ""}`;
    },
    confirmView(args, { user }) {
      const hit = mine(user.username).find((r) => r.id === args.id);
      return { fields: hit ? [{ label: "지울 것", value: hit.title }, { label: "언제", value: describeSchedule(hit.schedule) }] : [], confirmLabel: "지우기" };
    },
    async run({ user }, args) {
      const gone = await remove(user.username, args.id);
      return { removed: true, title: gone.title };
    },
  },
];

/**
 * 이 사람에게 줄 반복 작업 도구. 혼자 도는 실행(unattended)과 외부(고객사) 사용자에게는 주지 않는다.
 * @returns {{ tools, byName }}
 */
function buildToolset(user) {
  if (!user || user.kind === "external") return { tools: [], byName: {} };
  const tools = [];
  const byName = {};
  for (const action of ACTIONS) {
    tools.push({ name: action.name, description: `[해곰] ${action.description}`, parameters: action.parameters });
    byName[action.name] = { name: action.name, builtin: true, integration: HOME, connector: null, action, state: { enabled: true, confirm: action.confirm } };
  }
  return { tools, byName };
}

/** "매주 … 마다" 나 "오후 2시에 … 보내 줘" 같은 말인가 — 반장이 없을 때도 등록 도구가 목록에서 빠지지 않게 (agent/runner.js) */
function looksRecurring(text) {
  const q = String(text || "");
  if (/(매일|매주|매달|매월|마다|주마다|평일마다|every (day|week|month|morning|monday|tuesday|wednesday|thursday|friday)|weekly|daily|monthly)/i.test(q)) return true;
  // 나중의 어느 때에 해 달라는 말: "오늘 오후 2시에 …", "내일 아침에 …", "3시에 … 보내 줘"
  return /((오전|오후|아침|저녁|밤)?\s?\d{1,2}\s?시(\s?\d{1,2}\s?분|\s?반)?\s?(에|쯤|까지)|(내일|모레|이따|이따가|나중에|다음\s?주)[^.?!]{0,20}(에|쯤)\s)[^.?!]*(보내|알려|정리해|요약해|해\s?줘|해\s?주|예약)/.test(q) || /\b(at \d{1,2}(:\d{2})?\s?(am|pm)|tomorrow (morning|at)|later today)\b/i.test(q);
}

// ------------------------------------------
// 실행
// ------------------------------------------
function userFor(username) {
  const config = authStore.readAuthConfig();
  const account = accounts.findAccount(config, username);
  if (!account || account.disabled) return null;
  return identity.buildLocalAdminUser(account);
}

function mailBody(routine, reply, sources) {
  const lines = [String(reply || "").trim()];
  const links = ((sources && sources.items) || []).filter((s) => s && s.url).slice(0, 10);
  if (links.length && !/https?:\/\//.test(reply || "")) {
    lines.push("", "출처");
    links.forEach((s, i) => lines.push(`[${i + 1}] ${s.title || s.url} — ${s.url}`));
  }
  lines.push("", "—", `해곰이 반복 작업 "${routine.title}" (${describeSchedule(routine.schedule)}) 으로 보낸 메일이에요.`);
  return lines.join("\n");
}

/**
 * 반복 작업 하나를 지금 한다.
 * @param deps 점검에서 바꿔 끼우는 것들 — { runner, conversations, toolsLib }
 * @returns {{ ok, delivery: "mail"|"inbox", conversationId?, error? }}
 */
async function runOne(routine, deps = {}) {
  const runner = deps.runner || require("./runner");
  const conversations = deps.conversations || require("./conversations");
  const toolsLib = deps.toolsLib || require("../integrations/tools");
  const now = deps.now || new Date();

  const user = userFor(routine.owner);
  if (!user) return { ok: false, error: "계정이 없거나 잠겨 있어요", disable: true };

  const today = new Intl.DateTimeFormat("ko-KR", { dateStyle: "long", timeZone: TIME_ZONE }).format(now);
  const text = `[반복 작업] ${routine.title} — ${today}\n\n${routine.instruction}`;
  let conversation;
  let result;
  try {
    conversation = await conversations.create(user, "portal");
    result = await runner.sendMessage({ conversation, text, user, source: "portal", unattended: true });
  } catch (err) {
    return { ok: false, error: err.message || "실행하지 못했어요", conversationId: conversation && conversation.id };
  }
  const reply = String((result && result.reply) || "").trim();
  if (!reply) return { ok: false, error: "답을 만들지 못했어요", conversationId: conversation.id };

  // 메일: 연결되어 있을 때만, 등록할 때 정한 주소로만
  let delivery = "inbox";
  let mailError = null;
  if (routine.to.length) {
    const send = Object.values(toolsLib.buildToolset(user).byName).find((e) => e.action && e.action.name === "send_mail");
    if (send) {
      const args = {
        to: routine.to.map((p) => p.email).join(", "),
        ...(routine.cc.length ? { cc: routine.cc.map((p) => p.email).join(", ") } : {}),
        subject: `[해곰] ${routine.title} (${today})`,
        body: mailBody(routine, reply, result.sources),
      };
      // confirmed: 등록할 때 본인이 이 받는 사람으로 승인했다
      const sent = await toolsLib.execute(send, args, { user, source: "routine", confirmed: true, conversationId: conversation.id });
      if (sent.ok) delivery = "mail";
      else mailError = sent.error || "메일을 보내지 못했어요";
    }
  }
  return { ok: !mailError, delivery, conversationId: conversation.id, ...(mailError ? { error: `결과는 대화 목록에 있어요. 메일은 보내지 못했어요: ${mailError}` } : {}) };
}

// ------------------------------------------
// 해곰이 해 둔 일 — 혼자 한 일이 끝나면 본인에게 알릴 것을 쌓아 둔다 (홈 화면 · 지난 대화의 "새 결과")
//   결과 자체는 대화에 있고, 여기에는 "무엇을 언제 했고 어디서 보는지" 만 둔다
// ------------------------------------------
const INBOX_PER_PERSON = 30;

function pushInbox(draft, routine, outcome) {
  if (!Array.isArray(draft.inbox)) draft.inbox = [];
  draft.inbox.push({
    id: `nb_${crypto.randomBytes(6).toString("hex")}`,
    owner: routine.owner,
    routineId: routine.id,
    title: routine.title,
    at: new Date().toISOString(),
    ok: Boolean(outcome.ok),
    error: outcome.ok ? null : String(outcome.error || "").slice(0, 300),
    delivery: outcome.delivery || null,
    conversationId: outcome.conversationId || null,
    seen: false,
  });
  // 한 사람 것이 너무 쌓이지 않게 — 오래된 것부터 버린다
  const own = draft.inbox.filter((n) => sameUser(n.owner, routine.owner));
  for (const old of own.slice(0, Math.max(0, own.length - INBOX_PER_PERSON))) draft.inbox.splice(draft.inbox.indexOf(old), 1);
}

/** 아직 안 본 것 (최근 것부터) */
function inbox(username) {
  const doc = documents.get(DOC_KEY, { routines: [], inbox: [] });
  const items = (Array.isArray(doc.inbox) ? doc.inbox : [])
    .filter((n) => sameUser(n.owner, username) && !n.seen)
    .sort((a, b) => String(b.at).localeCompare(String(a.at)))
    .map(({ owner, seen, ...rest }) => rest);
  return { items, count: items.length };
}

/** 봤다고 적는다 — 고른 것(ids), 그 대화를 연 것(conversationId), 또는 전부(all). 본인 것만 */
async function markSeen(username, { ids = null, conversationId = null, all = false } = {}) {
  await update((_routines, draft) => {
    for (const n of Array.isArray(draft.inbox) ? draft.inbox : []) {
      if (!sameUser(n.owner, username) || n.seen) continue;
      if (all || (Array.isArray(ids) && ids.includes(n.id)) || (conversationId && n.conversationId === conversationId)) n.seen = true;
    }
  });
  return inbox(username);
}

async function record(id, outcome, slot, { notify = true } = {}) {
  await update((routines, draft) => {
    const routine = routines.find((r) => r.id === id);
    if (!routine) return;
    // 본인이 지켜보며 돌린 것("지금 한 번 해 보기")은 알리지 않는다
    if (notify) pushInbox(draft, routine, outcome);
    routine.lastRunAt = new Date().toISOString();
    routine.lastOk = Boolean(outcome.ok);
    routine.lastError = outcome.ok ? null : String(outcome.error || "").slice(0, 300);
    routine.lastDelivery = outcome.delivery || null;
    routine.lastConversationId = outcome.conversationId || null;
    routine.runs = (routine.runs || 0) + 1;
    if (slot) routine.lastSlot = slot;
    if (outcome.disable) routine.enabled = false;
    // 한 번만 하는 일은 하고 나면 끝이다 (잘 안 됐어도 다시 하지 않는다 — 본인이 "지금 한 번 해 보기" 로 다시 할 수 있다)
    if (routine.schedule.every === "once" && slot) {
      routine.enabled = false;
      routine.done = true;
    }
  });
}

/** 본인이 "지금 한 번 해 보기" 를 눌렀을 때 */
async function runNow(username, id, deps) {
  const routine = findMine(readAll(), username, id);
  const outcome = await runOne(routine, deps);
  await record(id, outcome, null, { notify: false });
  return { ...outcome, routine: view(findMine(readAll(), username, id)) };
}

let timer = null;
let busy = false;

/** 때가 된 것을 하나씩 한다 (이 PC 의 AI 는 한 번에 하나만 잘 돈다) */
async function tick(deps = {}) {
  if (busy) return 0;
  busy = true;
  let ran = 0;
  try {
    const now = deps.now || new Date();
    for (const routine of readAll()) {
      if (missedOnce(routine, now)) {
        // 그날 PC 가 내내 꺼져 있었다 — 뒤늦게 하지 않고 그렇게 적어 둔다
        await update((routines, draft) => {
          const r = routines.find((x) => x.id === routine.id);
          if (!r) return;
          Object.assign(r, { enabled: false, done: true, lastSlot: r.schedule.date, lastRunAt: new Date().toISOString(), lastOk: false, lastError: "그 시각에 이 PC 가 꺼져 있어서 하지 못했어요" });
          pushInbox(draft, r, { ok: false, error: r.lastError });
        });
        continue;
      }
      const slot = dueSlot(routine, now);
      if (!slot) continue;
      // 먼저 "오늘 것은 맡았다" 고 적는다 — 도는 중에 다시 집히지 않게
      await update((routines) => {
        const r = routines.find((x) => x.id === routine.id);
        if (r) r.lastSlot = slot;
      });
      console.log(`[Haegom][routines] ${routine.owner} 의 "${routine.title}" 을(를) 해요 (${describeSchedule(routine.schedule)})`);
      let outcome;
      try {
        outcome = await runOne(routine, deps);
      } catch (err) {
        outcome = { ok: false, error: err.message };
      }
      if (!outcome.ok) console.warn(`[Haegom][routines] "${routine.title}" 실패: ${outcome.error}`);
      await record(routine.id, outcome, slot);
      ran += 1;
    }
  } finally {
    busy = false;
  }
  return ran;
}

function start() {
  if (timer) return;
  timer = setInterval(() => tick().catch((err) => console.error("[Haegom][routines] 확인 중 오류:", err.message)), TICK_MS);
  if (timer.unref) timer.unref();
}

function stop() {
  if (timer) clearInterval(timer);
  timer = null;
}

module.exports = {
  buildToolset,
  looksRecurring,
  mine: (username) => mine(username).map(view),
  setEnabled,
  remove,
  removeAllOf,
  inbox,
  markSeen,
  runNow,
  runOne,
  tick,
  start,
  stop,
  // 점검용
  prepare,
  resolvePeople,
  normalizeSchedule,
  describeSchedule,
  dueSlot,
  missedOnce,
  alreadyPast,
  localParts,
  create,
  RoutineError,
  MAX_PER_PERSON,
};
