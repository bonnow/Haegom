// ==========================================
// 해곰 캘린더 — 공용 일정 하나 + 사람마다 자기 일정 (2026-12-10)
//   작은 회사 · 가게 · 사무실이 "누가 언제 예약했는지" 를 한곳에 두고, 예약이 잡히면 고객에게 확인 메일을 보낸다.
//   바깥 캘린더(네이버 · Google)는 읽어 오기만 한다 — 여기는 해곰 안에 저장하는 캘린더다.
//
//   보이는 범위
//   - shared (공용): 직원 모두가 보고 넣고 취소한다. 예약은 여기에 들어간다.
//   - mine  (내 일정):   본인만 본다. 주인 · 관리자도 남의 것은 못 본다. 내보내면 지운다.
//
//   고객에게 가는 메일 (확인 · 취소 안내)
//   - 여기에 박아 둔 기능이 아니다. 사람이 "예약이 들어오면 이런 메일을 보내 줘" 라고 저장해 둔 작업(agent/actions.js)이 한다.
//   - 예약을 넣거나 빼면 그 사건을 알려 주고(actions.fire), 걸리는 작업이 있으면 저장해 둔 문구가 그대로 나간다.
// ==========================================
const crypto = require("crypto");
const documents = require("../db/documents");
const actions = require("./actions");

const DOC_KEY = "agent.calendar";
const TZ = "Asia/Seoul"; // 사무실 시간대 — 지금은 한국으로 고정 (설정으로 빼는 것은 나중에)
const OFFSET = "+09:00";
const MAX_EVENTS = 5000;
const EMAIL_RE = /^[^\s@<>,;"]+@[^\s@<>,;"]+\.[^\s@<>,;"]+$/;
const HOME = { id: "haegom-calendar", name: "해곰", type: "haegom" };

class CalendarError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

const line = (v, max) => String(v == null ? "" : v).replace(/\s+/g, " ").trim().slice(0, max);

// "2026-12-15T15:00" 처럼 시간대가 없으면 사무실 시간으로 읽는다. 날짜만 오면 종일
function parseWhen(value) {
  const v = String(value || "").trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(v)) return { date: new Date(`${v}T00:00:00${OFFSET}`), allDay: true };
  const m = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})(:\d{2})?(Z|[+-]\d{2}:?\d{2})?$/.exec(v);
  if (!m) return null;
  const date = new Date(`${m[1]}T${m[2]}${m[3] || ":00"}${m[4] || OFFSET}`);
  return Number.isNaN(date.getTime()) ? null : { date, allDay: false };
}

function parts(date) {
  const p = new Intl.DateTimeFormat("en-CA", { timeZone: TZ, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", weekday: "short" }).formatToParts(date);
  const get = (t) => p.find((x) => x.type === t).value;
  return { ymd: `${get("year")}-${get("month")}-${get("day")}`, hm: `${get("hour")}:${get("minute")}` };
}
const localIso = (date) => `${parts(date).ymd}T${parts(date).hm}:00${OFFSET}`;
const dayText = (date) => new Intl.DateTimeFormat("ko-KR", { timeZone: TZ, year: "numeric", month: "long", day: "numeric", weekday: "short" }).format(date);
const timeText = (date) => new Intl.DateTimeFormat("ko-KR", { timeZone: TZ, hour: "numeric", minute: "2-digit", hour12: true }).format(date);

function read() {
  const doc = documents.get(DOC_KEY, { events: [] });
  // confirm: 예전 "예약 확인 메일" 설정 — 남아 있으면 저장한 작업으로 한 번 옮긴다 (actions.adoptOldBookingMail)
  return { events: Array.isArray(doc.events) ? doc.events : [], oldConfirm: doc.confirm || null };
}
async function change(fn) {
  const result = await documents.mutate(
    DOC_KEY,
    (doc) => {
      if (!Array.isArray(doc.events)) doc.events = [];
      return fn(doc);
    },
    { fallback: { events: [] } }
  );
  // 일정이 바뀌었다 → 아침 인사를 다음에 열 때 새로 만든다 (서로 부르는 사이라 쓸 때 불러온다)
  try {
    require("./proactive").forget();
  } catch {
    // 아직 안 올라왔다
  }
  return result;
}

const canSee = (event, user) => event.where === "shared" || event.owner === user.username;

function view(event) {
  const start = new Date(event.start);
  const end = event.end ? new Date(event.end) : null;
  return {
    id: event.id,
    where: event.where,
    title: event.title,
    start: event.allDay ? parts(start).ymd : localIso(start),
    end: end ? (event.allDay ? parts(end).ymd : localIso(end)) : "",
    allDay: Boolean(event.allDay),
    ...(event.location ? { location: event.location } : {}),
    ...(event.customer ? { customer: event.customer } : {}),
    ...(event.note ? { note: event.note } : {}),
    ...(event.confirmation ? { confirmation: event.confirmation } : {}),
    source: event.source,
    createdBy: event.createdBy,
  };
}

/** 내가 볼 수 있는 일정 (공용 + 내 것), 시간순 */
function list(user, { from, to } = {}) {
  const a = from ? new Date(from).getTime() : Date.now() - 24 * 60 * 60 * 1000;
  const b = to ? new Date(to).getTime() : a + 60 * 24 * 60 * 60 * 1000;
  return read()
    .events.filter((e) => canSee(e, user))
    .filter((e) => {
      const s = new Date(e.start).getTime();
      const en = e.end ? new Date(e.end).getTime() : s + (e.allDay ? 24 * 60 * 60 * 1000 : 0);
      return s < b && Math.max(en, s + 1) > a;
    })
    .sort((x, y) => new Date(x.start) - new Date(y.start))
    .map(view);
}

function normalize(input, user) {
  const raw = input && typeof input === "object" ? input : {};
  const title = line(raw.title, 120);
  if (!title) throw new CalendarError("일정 제목을 알려 주세요.");
  const start = parseWhen(raw.start);
  if (!start) throw new CalendarError("언제인지 알려 주세요. 예: 2026-12-15T15:00");
  let end = raw.end ? parseWhen(raw.end) : null;
  if (raw.end && !end) throw new CalendarError("끝나는 때를 다시 알려 주세요.");
  if (!end && !start.allDay) end = { date: new Date(start.date.getTime() + 60 * 60 * 1000), allDay: false }; // 끝을 안 정하면 한 시간
  if (end && end.date <= start.date) throw new CalendarError("끝나는 때가 시작보다 뒤여야 해요.");
  const name = line(raw.customerName, 40);
  const email = line(raw.customerEmail, 200);
  const phone = line(raw.customerPhone, 30);
  if (email && !EMAIL_RE.test(email)) throw new CalendarError(`'${email.slice(0, 60)}' 은(는) 메일 주소가 아니에요.`);
  const customer = name || email || phone ? { ...(name ? { name } : {}), ...(email ? { email } : {}), ...(phone ? { phone } : {}) } : null;
  // 고객이 있으면 예약이다 — 따로 말이 없으면 모두가 보는 공용 일정에
  const where = raw.where === "mine" ? "mine" : raw.where === "shared" ? "shared" : customer ? "shared" : "mine";
  return {
    title,
    where,
    ...(where === "mine" ? { owner: user.username } : {}),
    start: start.date.toISOString(),
    ...(end ? { end: end.date.toISOString() } : {}),
    allDay: start.allDay,
    ...(line(raw.location, 120) ? { location: line(raw.location, 120) } : {}),
    ...(customer ? { customer } : {}),
    ...(line(raw.note, 300) ? { note: line(raw.note, 300) } : {}),
  };
}

/** 예약에 생긴 일을 저장한 작업에 알린다 → 고객에게 간 것(또는 못 간 이유) 하나를 돌려준다 */
async function tell(when, event, user) {
  try {
    await actions.adoptOldBookingMail(read().oldConfirm);
    const outcomes = await actions.fire(when, { booking: event, actor: user });
    return outcomes[0] || { state: "off" }; // off: 이때 걸리는 저장한 작업이 없다
  } catch (err) {
    return { state: "failed", error: String(err.message || "").slice(0, 160) };
  }
}

/**
 * 일정을 넣는다. 고객이 있는 예약이면 "고객 일정이 잡히면" 으로 저장해 둔 작업이 바로 돈다.
 * @param source "chat" | "screen" | "mail"
 */
async function add(user, input, { source = "chat", notify = true } = {}) {
  const fields = normalize(input, user);
  const event = { id: crypto.randomBytes(6).toString("hex"), ...fields, source, createdBy: user.username, createdAt: new Date().toISOString() };
  await change((doc) => {
    if (doc.events.length >= MAX_EVENTS) throw new CalendarError("캘린더가 가득 찼어요. 지난 일정을 정리해 주세요.", 409);
    doc.events.push(event);
  });
  if (notify && event.customer) {
    const confirmation = await tell("booking_added", event, user);
    event.confirmation = confirmation;
    await change((doc) => {
      const saved = doc.events.find((e) => e.id === event.id);
      if (saved) saved.confirmation = confirmation;
    });
  }
  return view(event);
}

/**
 * 일정을 고친다 — 장소 · 제목 · 메모 · 시간. 볼 수 있는 일정만 (공용은 누구나, 내 일정은 나만).
 *   고객에게는 아무것도 보내지 않는다 (시간이 바뀐 것을 알리는 일은 사람이 정한다).
 */
async function update(user, id, patch) {
  const raw = patch && typeof patch === "object" ? patch : {};
  let saved = null;
  await change((doc) => {
    const event = doc.events.find((e) => e.id === id && canSee(e, user));
    if (!event) return;
    if (raw.title !== undefined && line(raw.title, 120)) event.title = line(raw.title, 120);
    if (raw.location !== undefined) {
      const location = line(raw.location, 120);
      if (location) event.location = location;
      else delete event.location;
    }
    if (raw.note !== undefined) {
      const note = line(raw.note, 300);
      if (note) event.note = note;
      else delete event.note;
    }
    if (raw.start) {
      const start = parseWhen(raw.start);
      if (!start) throw new CalendarError("언제인지 다시 알려 주세요. 예: 2026-12-15T15:00");
      const length = event.end ? new Date(event.end).getTime() - new Date(event.start).getTime() : 0;
      event.start = start.date.toISOString();
      event.allDay = start.allDay;
      if (event.end) event.end = new Date(start.date.getTime() + Math.max(length, 0)).toISOString(); // 길이는 그대로 옮긴다
    }
    if (raw.end) {
      const end = parseWhen(raw.end);
      if (!end || end.date <= new Date(event.start)) throw new CalendarError("끝나는 때가 시작보다 뒤여야 해요.");
      event.end = end.date.toISOString();
    }
    event.updatedBy = user.username;
    event.updatedAt = new Date().toISOString();
    saved = { ...event };
  });
  return saved ? view(saved) : null;
}

/** 일정을 뺀다. 고객이 있는 예약이면 "고객 일정이 취소되면" 으로 저장해 둔 작업이 돈다 (없으면 고객에게 아무것도 안 간다) */
async function cancel(user, id, { notify = true } = {}) {
  let gone = null;
  await change((doc) => {
    const index = doc.events.findIndex((e) => e.id === id && canSee(e, user));
    if (index >= 0) [gone] = doc.events.splice(index, 1);
  });
  if (!gone) return null;
  const result = view(gone);
  if (notify && gone.customer) result.cancellation = await tell("booking_canceled", gone, user);
  return result;
}

// 내보낼 때 — 그 사람의 "내 일정" 을 지운다 (공용 일정에 넣은 것은 회사 것이라 남긴다)
async function removeAllOf(username) {
  await change((doc) => {
    doc.events = doc.events.filter((e) => !(e.where === "mine" && e.owner === username));
  });
}

// ---------- 도구 — 답하는 AI 가 부른다 ----------
// 고객에게 무엇이 갔는지 AI 에게 그대로 알려 준다 (지어내지 않게)
function mailNote(outcome, kind) {
  if (!outcome) return null;
  if (outcome.state === "off") return kind === "added" ? "No mail was sent to the customer: this person has no saved action for new customer appointments. If they want one, they can say e.g. '고객 일정이 잡히면 이런 확인 메일을 보내 줘'." : "The customer was NOT notified: there is no saved action for canceled customer appointments.";
  return actions.describe([outcome])[0];
}

const ACTIONS = [
  {
    name: "calendar_add",
    label: "해곰 캘린더에 넣기",
    risk: "write",
    confirm: false, // 해곰 안에 적는 것이고 바로 취소할 수 있다. 고객에게는 사람이 저장해 둔 문구 그대로만 나간다 (agent/actions.js)
    description:
      "Put an event or a customer appointment into the Haegom calendar (the office's own calendar, stored in Haegom). " +
      "Use it when the person says a meeting, consultation, visit or reservation with a customer or client was set (미팅 · 상담 · 방문 · 예약), or asks to add something to the calendar. " +
      "An item with a customer goes to the shared calendar everyone in the office sees; a personal item (no customer) goes to the person's own calendar unless they say otherwise. " +
      "start: local office time like 2026-12-15T15:00 (or 2026-12-15 for all day). Work out the date from what they said and today's date; if the day or time is unclear, ASK instead of guessing. " +
      "If this person (or the office) saved an action for new customer appointments and you pass customer_email, the customer gets that saved mail right away — the result says what was sent or why not; repeat it plainly and never claim a mail went out unless the result says so.",
    parameters: {
      type: "object",
      properties: {
        title: { type: "string", description: "What it is, short. e.g. '한빛상사 미팅', '김영희 님 상담', '김영희 커트 예약'" },
        start: { type: "string", description: "Start, office local time: YYYY-MM-DDTHH:MM, or YYYY-MM-DD for all day" },
        end: { type: "string", description: "End (same format). Leave out for one hour" },
        where: { type: "string", enum: ["shared", "mine"], description: "shared = the office's shared calendar, mine = only this person. Leave out to let Haegom decide" },
        customer_name: { type: "string", description: "Customer's or client's name, when the item is with one" },
        customer_email: { type: "string", description: "Customer's email, only if the person gave it" },
        customer_phone: { type: "string", description: "Customer's phone, only if the person gave it" },
        location: { type: "string" },
        note: { type: "string", description: "Anything else worth keeping (what service, how many people …)" },
      },
      required: ["title", "start"],
    },
    summarize: (args) => `캘린더에 넣기: ${String(args.title || "").slice(0, 60)}`,
    async run({ user }, args) {
      const saved = await add(user, { title: args.title, start: args.start, end: args.end, where: args.where, customerName: args.customer_name, customerEmail: args.customer_email, customerPhone: args.customer_phone, location: args.location, note: args.note }, { source: "chat" });
      const c = saved.confirmation;
      return { saved: true, event: saved, calendar: saved.where === "shared" ? "shared calendar (everyone sees it)" : "this person's own calendar", ...(c ? { customer_mail: mailNote(c, "added") } : {}) };
    },
  },
  {
    name: "calendar_view",
    label: "해곰 캘린더 보기",
    risk: "read",
    confirm: false,
    description: "Show what is in the Haegom calendar: the office's shared calendar plus this person's own items. Default: today and the next 7 days. Use it for '오늘 일정 뭐 있어', '이번 주 미팅', '내일 예약'.",
    parameters: { type: "object", properties: { from: { type: "string", description: "Start day, YYYY-MM-DD (office local). Default today" }, days: { type: "integer", description: "How many days (default 7, max 62)" } } },
    async run({ user }, args) {
      const start = parseWhen(/^\d{4}-\d{2}-\d{2}$/.test(String(args.from || "")) ? args.from : parts(new Date()).ymd).date;
      const days = Math.min(62, Math.max(1, Number(args.days) || 7));
      const events = list(user, { from: start, to: new Date(start.getTime() + days * 24 * 60 * 60 * 1000) });
      return { from: parts(start).ymd, days, count: events.length, events: events.slice(0, 60) };
    },
  },
  {
    name: "calendar_update",
    label: "해곰 캘린더 일정 고치기",
    risk: "write",
    confirm: false, // 해곰 안의 기록을 고치는 것이고 다시 고칠 수 있다. 고객에게는 아무것도 나가지 않는다
    description:
      "Change one event in the Haegom calendar: its place, title, note or time. Call calendar_view first to get its id. Pass only what changes. " +
      "Use it for '주간 회의 장소를 3층 회의실로 정해 줘', '그 미팅 4시로 옮겨 줘'. The customer is NOT told about a change — say so if the event has a customer.",
    parameters: {
      type: "object",
      properties: {
        id: { type: "string", description: "The event id from calendar_view" },
        location: { type: "string", description: "The new place" },
        title: { type: "string" },
        note: { type: "string" },
        start: { type: "string", description: "New start, office local time: YYYY-MM-DDTHH:MM. The length stays the same" },
        end: { type: "string", description: "New end (same format)" },
      },
      required: ["id"],
    },
    precheck(args, { user }) {
      return read().events.some((e) => e.id === args.id && canSee(e, user)) ? null : "Not changed: no such event. Call calendar_view to get the right id.";
    },
    summarize: () => "캘린더 일정 고치기",
    async run({ user }, args) {
      const event = await update(user, args.id, { location: args.location, title: args.title, note: args.note, start: args.start, end: args.end });
      return event ? { changed: true, event, ...(event.customer ? { note: "The customer was not told about this change." } : {}) } : { changed: false, error: "No such event." };
    },
  },
  {
    name: "calendar_cancel",
    label: "해곰 캘린더에서 빼기",
    risk: "write",
    confirm: true,
    description: "Remove one event or customer appointment from the Haegom calendar. Call calendar_view first to get its id. The customer is emailed only if a saved action for canceled customer appointments exists — the result says what happened.",
    parameters: { type: "object", properties: { id: { type: "string", description: "The event id from calendar_view" } }, required: ["id"] },
    precheck(args, { user }) {
      return read().events.some((e) => e.id === args.id && canSee(e, user)) ? null : "Not removed: no such event. Call calendar_view to get the right id.";
    },
    summarize: () => "캘린더에서 빼기",
    confirmView(args, { user }) {
      const e = read().events.find((x) => x.id === args.id && canSee(x, user));
      const v = e ? view(e) : null;
      return { title: "이 일정을 캘린더에서 뺄까요?", fields: v ? [{ label: "일정", value: v.title }, { label: "언제", value: `${dayText(new Date(e.start))}${e.allDay ? "" : ` ${timeText(new Date(e.start))}`}` }] : [], confirmLabel: "빼기", note: (() => { const will = e ? actions.willSendOn("booking_canceled", { booking: e, actor: user }) : null; return will ? `빼면 저장한 작업 '${will.name}' 대로 ${will.to} 에 메일이 가요.` : "고객에게는 알리지 않아요."; })() };
    },
    async run({ user }, args) {
      const gone = await cancel(user, args.id);
      if (!gone) return { removed: false, error: "No such event." };
      const { cancellation, ...event } = gone;
      return { removed: true, event, ...(cancellation ? { customer_mail: mailNote(cancellation, "removed") } : {}) };
    },
  },
];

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

module.exports = { list, add, update, cancel, removeAllOf, buildToolset, ACTIONS, CalendarError, _internals: { parseWhen, normalize, TZ } };
