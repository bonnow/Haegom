// ==========================================
// 해곰 캘린더 — 가게 공용 예약표 하나 + 사람마다 자기 일정 (2026-12-10)
//   작은 가게 · 사무실이 "누가 언제 예약했는지" 를 한곳에 두고, 예약이 잡히면 손님에게 확인 메일을 보낸다.
//   바깥 캘린더(네이버 · Google)는 읽어 오기만 한다 — 여기는 해곰 안에 저장하는 캘린더다.
//
//   보이는 범위
//   - shared (가게 공용): 직원 모두가 보고 넣고 취소한다. 예약은 여기에 들어간다.
//   - mine  (내 일정):   본인만 본다. 주인 · 관리자도 남의 것은 못 본다. 내보내면 지운다.
//
//   확인 메일 (주인이 "정해 둔 문구로 자동 발송" 을 골랐다)
//   - 관리자가 켜 두고 문구를 정해 두면, 손님 메일 주소가 있는 예약이 들어올 때 묻지 않고 보낸다.
//   - 문구의 빈칸({이름} · {날짜} · {시간} …)은 코드가 채운다. AI 가 메일 글을 쓰지 않는다 — 엉뚱한 말이 손님에게 나갈 길이 없다.
//   - 보내는 사람: 예약을 넣은 사람의 연결된 메일, 없으면 문구를 정한 관리자의 메일. 둘 다 없으면 보내지 않고 그렇다고 말한다.
//   - 하루에 보내는 수에 한도를 둔다 (잘못 걸려서 쏟아지지 않게).
// ==========================================
const crypto = require("crypto");
const documents = require("../db/documents");
const authStore = require("../auth/store");
const accounts = require("../auth/accounts");
const identity = require("../auth/identity");
const toolsLib = require("../integrations/tools");

const DOC_KEY = "agent.calendar";
const TZ = "Asia/Seoul"; // 사무실 시간대 — 지금은 한국으로 고정 (설정으로 빼는 것은 나중에)
const OFFSET = "+09:00";
const MAX_EVENTS = 5000;
const MAX_AUTO_MAILS_PER_DAY = 50;
const EMAIL_RE = /^[^\s@<>,;"]+@[^\s@<>,;"]+\.[^\s@<>,;"]+$/;
const HOME = { id: "haegom-calendar", name: "해곰", type: "haegom" };

const DEFAULT_CONFIRM = {
  enabled: false,
  shopName: "",
  subject: "[{가게}] 예약이 확인되었습니다",
  body: "{이름}님, 안녕하세요. {가게}입니다.\n\n아래와 같이 예약이 확인되었습니다.\n\n일시: {날짜} {시간}\n내용: {제목}\n\n변경하거나 취소하시려면 이 메일에 답장해 주세요.\n감사합니다.",
  senderUsername: "",
};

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
  const doc = documents.get(DOC_KEY, { events: [], confirm: DEFAULT_CONFIRM, mailLog: [] });
  return { events: Array.isArray(doc.events) ? doc.events : [], confirm: { ...DEFAULT_CONFIRM, ...(doc.confirm || {}) }, mailLog: Array.isArray(doc.mailLog) ? doc.mailLog : [] };
}
function change(fn) {
  return documents.mutate(
    DOC_KEY,
    (doc) => {
      if (!Array.isArray(doc.events)) doc.events = [];
      if (!doc.confirm) doc.confirm = { ...DEFAULT_CONFIRM };
      if (!Array.isArray(doc.mailLog)) doc.mailLog = [];
      return fn(doc);
    },
    { fallback: { events: [], confirm: { ...DEFAULT_CONFIRM }, mailLog: [] } }
  );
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
  // 손님이 있으면 예약이다 — 따로 말이 없으면 모두가 보는 공용 예약표에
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

function userFor(username) {
  const account = accounts.findAccount(authStore.readAuthConfig(), username);
  if (!account || account.disabled) return null;
  return identity.buildLocalAdminUser(account);
}

function fill(template, event, confirm) {
  const start = new Date(event.start);
  const values = { 이름: (event.customer && event.customer.name) || "고객", 가게: confirm.shopName || "저희", 날짜: dayText(start), 시간: event.allDay ? "" : timeText(start), 제목: event.title, 장소: event.location || "" };
  return String(template || "").replace(/\{(이름|가게|날짜|시간|제목|장소)\}/g, (_m, key) => values[key]);
}

/** 예약 확인 메일을 보낸다 (정해 둔 문구로). 결과를 예약에 적어 둔다: sent | off | no_address | no_sender | limit | failed */
async function sendConfirmation(event, actor) {
  const { confirm, mailLog } = read();
  if (!confirm.enabled) return { state: "off" };
  if (!event.customer || !event.customer.email) return { state: "no_address" };
  const today = parts(new Date()).ymd;
  if (mailLog.filter((d) => d === today).length >= MAX_AUTO_MAILS_PER_DAY) return { state: "limit" };
  // 보내는 사람: 넣은 사람의 메일 → 없으면 문구를 정한 관리자의 메일
  const senders = [actor, confirm.senderUsername && confirm.senderUsername !== (actor && actor.username) ? userFor(confirm.senderUsername) : null].filter(Boolean);
  let send = null;
  let sender = null;
  for (const u of senders) {
    send = Object.values(toolsLib.buildToolset(u).byName).find((e) => e.action && e.action.name === "send_mail");
    if (send) {
      sender = u;
      break;
    }
  }
  if (!send) return { state: "no_sender" };
  const args = { to: event.customer.email, subject: fill(confirm.subject, event, confirm).replace(/[\r\n]+/g, " ").slice(0, 200), body: fill(confirm.body, event, confirm).slice(0, 4000) };
  // confirmed: 관리자가 "예약이 잡히면 이 문구로 자동 발송" 을 켜 두었다
  const sent = await toolsLib.execute(send, args, { user: sender, source: "calendar", confirmed: true });
  if (!sent.ok) return { state: "failed", error: String(sent.error || "").slice(0, 160) };
  await change((doc) => {
    doc.mailLog = [...doc.mailLog.filter((d) => d === today), today];
  });
  return { state: "sent", to: event.customer.email, from: sender.username, at: new Date().toISOString() };
}

/**
 * 일정을 넣는다. 손님 메일 주소가 있고 확인 메일이 켜져 있으면 바로 보낸다.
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
    let confirmation;
    try {
      confirmation = await sendConfirmation(event, user);
    } catch (err) {
      confirmation = { state: "failed", error: String(err.message || "").slice(0, 160) };
    }
    event.confirmation = confirmation;
    await change((doc) => {
      const saved = doc.events.find((e) => e.id === event.id);
      if (saved) saved.confirmation = confirmation;
    });
  }
  return view(event);
}

async function cancel(user, id) {
  return change((doc) => {
    const index = doc.events.findIndex((e) => e.id === id && canSee(e, user));
    if (index < 0) return null;
    const [gone] = doc.events.splice(index, 1);
    return view(gone);
  });
}

// 내보낼 때 — 그 사람의 "내 일정" 을 지운다 (공용 예약표에 넣은 것은 가게 것이라 남긴다)
async function removeAllOf(username) {
  await change((doc) => {
    doc.events = doc.events.filter((e) => !(e.where === "mine" && e.owner === username));
  });
}

// ---------- 확인 메일 설정 (관리자) ----------
function confirmSettings() {
  return read().confirm;
}
async function saveConfirmSettings(input, actor) {
  const raw = input && typeof input === "object" ? input : {};
  const next = {
    enabled: raw.enabled === true,
    shopName: line(raw.shopName, 40),
    subject: line(raw.subject, 150) || DEFAULT_CONFIRM.subject,
    body: String(raw.body == null ? "" : raw.body).replace(/\r/g, "").trim().slice(0, 2000) || DEFAULT_CONFIRM.body,
    // 켠 사람의 메일이 "가게 메일" 이 된다 (넣은 사람에게 연결된 메일이 없을 때 쓴다)
    senderUsername: actor.username,
  };
  if (next.enabled && !next.shopName) throw new CalendarError("가게(회사) 이름을 적어 주세요. 메일에 들어가요.");
  await change((doc) => {
    doc.confirm = next;
  });
  return next;
}
function preview(confirm) {
  const sample = { title: "커트 예약", start: new Date(Date.now() + 3 * 24 * 60 * 60 * 1000).toISOString().slice(0, 11) + "06:00:00.000Z", customer: { name: "김영희" }, allDay: false };
  const c = { ...DEFAULT_CONFIRM, ...(confirm || {}) };
  return { subject: fill(c.subject, sample, c), body: fill(c.body, sample, c) };
}

// ---------- 도구 — 답하는 AI 가 부른다 ----------
const CONFIRM_TEXT = {
  sent: (c) => `A confirmation mail was sent to ${c.to} with the shop's fixed wording.`,
  off: () => "No confirmation mail was sent: the office has not turned on automatic confirmation mails.",
  no_address: () => "No confirmation mail was sent: the customer's email address is not known.",
  no_sender: () => "No confirmation mail was sent: no mailbox is connected to send from (My account › 내 메일 · 일정).",
  limit: () => "No confirmation mail was sent: today's limit for automatic mails was reached.",
  failed: (c) => `The confirmation mail could NOT be sent (${c.error || "unknown error"}). Tell the person so they can contact the customer themselves.`,
};

const ACTIONS = [
  {
    name: "calendar_add",
    label: "해곰 캘린더에 넣기",
    risk: "write",
    confirm: false, // 해곰 안에 적는 것이고 바로 취소할 수 있다. 확인 메일은 관리자가 켜 둔 문구 그대로만 나간다
    description:
      "Put an event or a customer booking into the Haegom calendar (the office's own calendar, stored in Haegom). " +
      "Use it when the person says a customer booked / reserved (예약), or asks to add something to the calendar. " +
      "A booking with a customer goes to the shared booking sheet everyone in the office sees; a personal item (no customer) goes to the person's own calendar unless they say otherwise. " +
      "start: local office time like 2026-12-15T15:00 (or 2026-12-15 for all day). Work out the date from what they said and today's date; if the day or time is unclear, ASK instead of guessing. " +
      "If the office has automatic confirmation mails on and you pass customer_email, the customer gets the office's fixed confirmation mail right away — say so plainly, using the result.",
    parameters: {
      type: "object",
      properties: {
        title: { type: "string", description: "What it is, short. e.g. '김영희 커트 예약', '거래처 미팅'" },
        start: { type: "string", description: "Start, office local time: YYYY-MM-DDTHH:MM, or YYYY-MM-DD for all day" },
        end: { type: "string", description: "End (same format). Leave out for one hour" },
        where: { type: "string", enum: ["shared", "mine"], description: "shared = office booking sheet, mine = only this person. Leave out to let Haegom decide" },
        customer_name: { type: "string", description: "Customer's name, for a booking" },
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
      return { saved: true, event: saved, calendar: saved.where === "shared" ? "office booking sheet (everyone sees it)" : "this person's own calendar", ...(c ? { confirmation_mail: (CONFIRM_TEXT[c.state] || CONFIRM_TEXT.failed)(c) } : {}) };
    },
  },
  {
    name: "calendar_view",
    label: "해곰 캘린더 보기",
    risk: "read",
    confirm: false,
    description: "Show what is in the Haegom calendar: the shared office booking sheet plus this person's own items. Default: today and the next 7 days. Use it for '오늘 예약 뭐 있어', '이번 주 예약', '내일 일정'.",
    parameters: { type: "object", properties: { from: { type: "string", description: "Start day, YYYY-MM-DD (office local). Default today" }, days: { type: "integer", description: "How many days (default 7, max 62)" } } },
    async run({ user }, args) {
      const start = parseWhen(/^\d{4}-\d{2}-\d{2}$/.test(String(args.from || "")) ? args.from : parts(new Date()).ymd).date;
      const days = Math.min(62, Math.max(1, Number(args.days) || 7));
      const events = list(user, { from: start, to: new Date(start.getTime() + days * 24 * 60 * 60 * 1000) });
      return { from: parts(start).ymd, days, count: events.length, events: events.slice(0, 60) };
    },
  },
  {
    name: "calendar_cancel",
    label: "해곰 캘린더에서 빼기",
    risk: "write",
    confirm: true,
    description: "Remove one event or booking from the Haegom calendar. Call calendar_view first to get its id. This does not email the customer.",
    parameters: { type: "object", properties: { id: { type: "string", description: "The event id from calendar_view" } }, required: ["id"] },
    precheck(args, { user }) {
      return read().events.some((e) => e.id === args.id && canSee(e, user)) ? null : "Not removed: no such event. Call calendar_view to get the right id.";
    },
    summarize: () => "캘린더에서 빼기",
    confirmView(args, { user }) {
      const e = read().events.find((x) => x.id === args.id && canSee(x, user));
      const v = e ? view(e) : null;
      return { title: "이 일정을 캘린더에서 뺄까요?", fields: v ? [{ label: "일정", value: v.title }, { label: "언제", value: `${dayText(new Date(e.start))}${e.allDay ? "" : ` ${timeText(new Date(e.start))}`}` }] : [], confirmLabel: "빼기", note: "손님에게는 알리지 않아요." };
    },
    async run({ user }, args) {
      const gone = await cancel(user, args.id);
      return gone ? { removed: true, event: gone } : { removed: false, error: "No such event." };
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

module.exports = { list, add, cancel, removeAllOf, confirmSettings, saveConfirmSettings, preview, buildToolset, CalendarError, DEFAULT_CONFIRM, _internals: { parseWhen, fill, normalize, sendConfirmation, TZ } };
