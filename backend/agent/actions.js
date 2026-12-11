// ==========================================
// 저장한 작업 — "고객 일정이 잡히면 이런 메일을 보내 줘" (2026-12-10)
//   해곰은 가게만 쓰는 것이 아니다 (회사 · 사무소 · 병원 · 가게 모두). 화면과 AI 에게 주는 말에서 "가게 · 손님 · 예약표" 로 좁히지 않는다 — 주인의 결정 (2026-12-11)
//   사람마다 자기 방식을 말로 저장해 두면, 그 일이 생길 때 해곰이 그대로 한다.
//   (기능으로 따로 박아 두던 "예약 확인 메일" 설정을 이것으로 바꿨다 — 주인의 결정)
//
//   언제 (when)
//   - booking_added    고객 일정이 잡히면   → 알아서 한다  (고객이 있는 일정: 미팅 · 상담 · 방문 · 예약 …)
//   - booking_canceled 고객 일정이 취소되면 → 알아서 한다
//   - asked            그 일을 시킬 때   → 조건으로 삼을 사건이 없는 방식. 그 사람의 대화에 "이 문구 그대로" 로 넣어 준다
//
//   보내기 (주인의 결정: 문구가 고정이면 바로, AI 가 새로 쓰는 글이면 확인)
//   - 알아서 하는 작업은 저장해 둔 문구만 보낸다. 빈칸({이름} · {날짜} · {시간} · {제목} · {장소})은 코드가 채운다.
//     AI 가 그때그때 쓰는 글은 알아서 나가지 않는다 — 그런 것은 대화에서 평소처럼 확인 카드를 거친다.
//   - 저장할 때 확인 카드로 문구를 한 번 보여 주고 승인받는다. 그 뒤로는 묻지 않는다.
//
//   누구 것 (주인의 결정: 기본은 개인, 주인 · 관리자가 모두에게 적용으로 올릴 수 있다)
//   - 내 작업: 내가 넣은 예약에만 걸린다. 본인만 보고 고친다 (주인 · 관리자도 남의 것은 못 본다). 내보내면 지운다.
//   - 모두에게 적용: 누가 넣은 예약이든 걸린다. 모두가 볼 수 있고, 주인 · 관리자만 고친다.
//   - 내 작업과 모두에게 적용한 작업이 같은 때에 걸리면 내 것을 쓴다 (같은 메일이 두 번 가지 않게).
//
//   자주 되풀이하면 권한다
//   - 비슷한 메일을 30일 안에 세 번 보내면 답 밑에 "저장한 작업으로 만들어 둘까요?" 를 한 번 띄운다.
//   - 견주려고 남기는 것은 제목과, 본문을 두 글자씩 잘라 해시한 값뿐이다 (본문을 되살릴 수 없다).
// ==========================================
const crypto = require("crypto");
const documents = require("../db/documents");
const authStore = require("../auth/store");
const accounts = require("../auth/accounts");
const identity = require("../auth/identity");
const toolsLib = require("../integrations/tools");

const DOC_KEY = "agent.actions";
const TZ = "Asia/Seoul"; // agent/calendar.js 와 같은 사무실 시간대
const MAX_PER_PERSON = 20;
const MAX_SHOP = 20;
const MAX_AUTO_MAILS_PER_DAY = 50;
const REPEAT_COUNT = 3;
const REPEAT_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;
const HOME = { id: "haegom-actions", name: "해곰", type: "haegom" };

const WHEN = {
  booking_added: { label: "고객 일정이 잡히면", auto: true },
  booking_canceled: { label: "고객 일정이 취소되면", auto: true },
  asked: { label: "그 일을 시킬 때", auto: false },
};
const PLACEHOLDERS = ["이름", "날짜", "시간", "제목", "장소"];

class ActionError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

const line = (v, max) => String(v == null ? "" : v).replace(/\s+/g, " ").trim().slice(0, max);
const isManager = (user) => Boolean(user && user.authType === "local" && (user.rank === "owner" || user.rank === "admin"));
const ymd = (date) => new Intl.DateTimeFormat("en-CA", { timeZone: TZ }).format(date);
const dayText = (date) => new Intl.DateTimeFormat("ko-KR", { timeZone: TZ, year: "numeric", month: "long", day: "numeric", weekday: "short" }).format(date);
const timeText = (date) => new Intl.DateTimeFormat("ko-KR", { timeZone: TZ, hour: "numeric", minute: "2-digit", hour12: true }).format(date);

const EMPTY = () => ({ items: [], mailLog: [], sent: {} });
function read() {
  const doc = documents.get(DOC_KEY, EMPTY());
  return { items: Array.isArray(doc.items) ? doc.items : [], mailLog: Array.isArray(doc.mailLog) ? doc.mailLog : [], sent: doc.sent && typeof doc.sent === "object" ? doc.sent : {} };
}
function change(fn) {
  return documents.mutate(
    DOC_KEY,
    (doc) => {
      if (!Array.isArray(doc.items)) doc.items = [];
      if (!Array.isArray(doc.mailLog)) doc.mailLog = [];
      if (!doc.sent || typeof doc.sent !== "object") doc.sent = {};
      return fn(doc);
    },
    { fallback: EMPTY() }
  );
}

/** 문구의 빈칸을 예약 내용으로 채운다 — AI 가 아니라 코드가 */
function fill(template, booking) {
  const start = new Date(booking.start);
  const values = {
    이름: (booking.customer && booking.customer.name) || "고객",
    날짜: dayText(start),
    시간: booking.allDay ? "" : timeText(start),
    제목: booking.title || "",
    장소: booking.location || "",
  };
  return String(template || "").replace(/\{(이름|날짜|시간|제목|장소)\}/g, (_m, key) => values[key]);
}
function preview(item) {
  const sample = { title: "상담", start: new Date(Date.now() + 3 * 24 * 60 * 60 * 1000).toISOString().slice(0, 11) + "06:00:00.000Z", customer: { name: "김영희" }, location: "", allDay: false };
  return { subject: fill(item.subject, sample), body: fill(item.body, sample) };
}

function view(item, user) {
  const mine = item.owner === user.username;
  return {
    id: item.id,
    name: item.name,
    when: item.when,
    whenLabel: WHEN[item.when].label,
    auto: WHEN[item.when].auto,
    subject: item.subject,
    body: item.body,
    enabled: item.enabled !== false,
    shop: item.shop === true,
    mine,
    canEdit: item.shop ? isManager(user) : mine,
    runs: item.runs || 0,
    lastRunAt: item.lastRunAt || null,
    lastState: item.lastState || null,
    createdAt: item.createdAt,
    preview: preview(item),
  };
}

/** 내가 볼 수 있는 것: 내 작업 + 모두에게 적용한 작업 (남의 개인 작업은 누구에게도 안 보인다) */
function list(user) {
  return read()
    .items.filter((item) => item.owner === user.username || item.shop)
    .sort((a, b) => Number(b.shop === true) - Number(a.shop === true) || String(a.createdAt).localeCompare(String(b.createdAt)))
    .map((item) => view(item, user));
}

function normalize(input, existing = {}) {
  const raw = input && typeof input === "object" ? input : {};
  const when = raw.when === undefined ? existing.when : raw.when;
  if (!WHEN[when]) throw new ActionError("언제 하는 작업인지 골라 주세요.");
  const subject = line(raw.subject === undefined ? existing.subject : raw.subject, 150);
  const body = String((raw.body === undefined ? existing.body : raw.body) || "").replace(/\r/g, "").trim().slice(0, 2000);
  if (!subject) throw new ActionError("메일 제목을 적어 주세요.");
  if (body.length < 5) throw new ActionError("메일에 들어갈 글을 적어 주세요.");
  const unknown = [...`${subject}\n${body}`.matchAll(/\{([^{}\n]{1,12})\}/g)].map((m) => m[1]).filter((key) => !PLACEHOLDERS.includes(key));
  if (unknown.length) throw new ActionError(`{${unknown[0]}} 은(는) 채울 수 없는 빈칸이에요. 쓸 수 있는 빈칸: ${PLACEHOLDERS.map((p) => `{${p}}`).join(" ")}`);
  const name = line(raw.name === undefined ? existing.name : raw.name, 40) || subject.slice(0, 40);
  return { name, when, subject, body };
}

async function save(user, input, { origin = "screen" } = {}) {
  const fields = normalize(input);
  const wantsShop = input && input.shop === true;
  if (wantsShop && !isManager(user)) throw new ActionError("모두에게 적용하는 것은 주인이나 관리자만 할 수 있어요.", 403);
  const item = { id: crypto.randomBytes(6).toString("hex"), owner: user.username, shop: wantsShop, ...fields, enabled: true, origin, createdAt: new Date().toISOString(), runs: 0 };
  await change((doc) => {
    if (doc.items.filter((i) => i.owner === user.username && !i.shop).length >= MAX_PER_PERSON && !wantsShop) throw new ActionError(`저장한 작업은 ${MAX_PER_PERSON}개까지예요. 안 쓰는 것을 지워 주세요.`, 409);
    if (wantsShop && doc.items.filter((i) => i.shop).length >= MAX_SHOP) throw new ActionError(`모두에게 적용한 작업은 ${MAX_SHOP}개까지예요.`, 409);
    doc.items.push(item);
  });
  return view(item, user);
}

const canEdit = (item, user) => (item.shop ? isManager(user) : item.owner === user.username);

async function update(user, id, input) {
  const raw = input && typeof input === "object" ? input : {};
  let result = null;
  await change((doc) => {
    const item = doc.items.find((i) => i.id === id && (i.owner === user.username || i.shop));
    if (!item) throw new ActionError("그 작업을 찾지 못했어요.", 404);
    if (!canEdit(item, user)) throw new ActionError("모두에게 적용한 작업은 주인이나 관리자만 고칠 수 있어요.", 403);
    if (raw.shop !== undefined && Boolean(raw.shop) !== Boolean(item.shop)) {
      if (!isManager(user)) throw new ActionError("모두에게 적용하는 것은 주인이나 관리자만 할 수 있어요.", 403);
      // 모두에게 적용으로 올리는 것은 자기 작업만 (남의 개인 작업은 볼 수도 없다). 내리면 올린 사람의 개인 작업으로 돌아간다
      if (raw.shop === true && doc.items.filter((i) => i.shop).length >= MAX_SHOP) throw new ActionError(`모두에게 적용한 작업은 ${MAX_SHOP}개까지예요.`, 409);
      item.shop = raw.shop === true;
    }
    if (raw.name !== undefined || raw.when !== undefined || raw.subject !== undefined || raw.body !== undefined) Object.assign(item, normalize(raw, item));
    if (raw.enabled !== undefined) item.enabled = raw.enabled === true;
    item.updatedAt = new Date().toISOString();
    result = view(item, user);
  });
  return result;
}

async function remove(user, id) {
  let gone = false;
  await change((doc) => {
    const index = doc.items.findIndex((i) => i.id === id && (i.owner === user.username || i.shop));
    if (index < 0) return;
    if (!canEdit(doc.items[index], user)) throw new ActionError("모두에게 적용한 작업은 주인이나 관리자만 지울 수 있어요.", 403);
    doc.items.splice(index, 1);
    gone = true;
  });
  return gone;
}

// 내보낼 때 — 그 사람의 개인 작업과 견주기 기록을 지운다. 모두에게 적용으로 올린 것은 회사 것이라 남긴다
async function removeAllOf(username) {
  await change((doc) => {
    doc.items = doc.items.filter((i) => !(i.owner === username && !i.shop));
    delete doc.sent[username];
  });
}

function userFor(username) {
  const account = accounts.findAccount(authStore.readAuthConfig(), username);
  if (!account || account.disabled) return null;
  return identity.buildLocalAdminUser(account);
}

/** 이 사람에게 이 때 걸리는 작업 — 내 것이 있으면 내 것만, 없으면 모두에게 적용한 것 */
function applicable(when, actor) {
  const live = read().items.filter((i) => i.when === when && i.enabled !== false);
  const own = live.filter((i) => i.owner === actor.username && !i.shop);
  return (own.length ? own : live.filter((i) => i.shop)).slice(0, 2);
}

const sendTool = (user) => (user ? Object.values(toolsLib.buildToolset(user).byName).find((e) => e.action && e.action.name === "send_mail") : null);

/**
 * 예약에 사건이 생겼다 → 걸리는 작업을 한다 (저장해 둔 문구를 고객에게 보낸다).
 * @returns 한 일들: [{ action, state: sent | no_address | no_sender | limit | failed, to?, from?, error? }] — 걸리는 작업이 없으면 []
 */
async function fire(when, { booking, actor }) {
  if (!WHEN[when] || !WHEN[when].auto || !booking || !actor) return [];
  const todo = applicable(when, actor);
  const outcomes = [];
  for (const item of todo) {
    let outcome;
    try {
      outcome = await sendFixed(item, booking, actor);
    } catch (err) {
      outcome = { state: "failed", error: String(err.message || "").slice(0, 160) };
    }
    outcome = { action: item.name, actionId: item.id, ...outcome };
    outcomes.push(outcome);
    await change((doc) => {
      const saved = doc.items.find((i) => i.id === item.id);
      if (!saved) return;
      saved.lastState = outcome.state;
      saved.lastRunAt = new Date().toISOString();
      if (outcome.state === "sent") saved.runs = (saved.runs || 0) + 1;
    });
  }
  return outcomes;
}

async function sendFixed(item, booking, actor) {
  const to = booking.customer && booking.customer.email;
  if (!to) return { state: "no_address" };
  const today = ymd(new Date());
  if (read().mailLog.filter((d) => d === today).length >= MAX_AUTO_MAILS_PER_DAY) return { state: "limit" };
  // 보내는 사람: 예약을 넣은(뺀) 사람의 메일 → 없으면 그 작업을 저장한 사람의 메일 (모두에게 적용한 작업일 때)
  const owner = item.owner !== actor.username ? userFor(item.owner) : null;
  let sender = actor;
  let send = sendTool(actor);
  if (!send && owner) {
    sender = owner;
    send = sendTool(owner);
  }
  if (!send) return { state: "no_sender" };
  const args = { to, subject: fill(item.subject, booking).replace(/[\r\n]+/g, " ").slice(0, 200), body: fill(item.body, booking).slice(0, 4000) };
  // confirmed: 이 문구는 저장할 때 사람이 보고 승인했다
  const sent = await toolsLib.execute(send, args, { user: sender, source: "saved-action", confirmed: true });
  if (!sent.ok) return { state: "failed", error: String(sent.error || "").slice(0, 160) };
  await change((doc) => {
    doc.mailLog = [...doc.mailLog.filter((d) => d === today), today];
  });
  return { state: "sent", to, from: sender.username, at: new Date().toISOString() };
}

/** 이 예약을 빼면 고객에게 무엇이 가는지 — 확인 카드에 미리 말해 준다 */
function willSendOn(when, { booking, actor }) {
  if (!booking || !booking.customer || !booking.customer.email) return null;
  const item = applicable(when, actor)[0];
  return item ? { name: item.name, to: booking.customer.email } : null;
}

// ------------------------------------------
// 시킬 때 쓰는 방식(asked) — 그 사람의 대화에 넣어 준다
// ------------------------------------------
function promptFor(user) {
  if (!user || user.kind === "external") return "";
  let items = [];
  try {
    items = read().items.filter((i) => i.when === "asked" && i.enabled !== false && (i.owner === user.username || i.shop)).slice(0, 8);
  } catch {
    return ""; // 저장소를 못 읽어도 답은 나가야 한다
  }
  if (!items.length) return "";
  return [
    "## Saved ways of doing things (저장한 작업)",
    "This person saved the wording below. When they ask for that kind of mail, use the saved subject and body as they are — change only the names, dates and details that differ this time. Sending still goes through the normal confirmation.",
    ...items.map((i) => `- "${i.name}" — subject: ${i.subject}\n  body:\n${i.body.split("\n").map((l) => `  | ${l}`).join("\n")}`),
  ].join("\n");
}

// ------------------------------------------
// 자주 되풀이하는 메일 알아보기
// ------------------------------------------
function grams(text) {
  const clean = String(text || "").toLowerCase().replace(/[\d\s.,!?:;()[\]{}'"~\-_/]+/g, "");
  const set = new Set();
  for (let i = 0; i < clean.length - 1 && set.size < 400; i++) set.add(crypto.createHash("sha256").update(clean.slice(i, i + 2)).digest("base64").slice(0, 6));
  return [...set];
}
function similarity(a, b) {
  if (!a.length || !b.length) return 0;
  const other = new Set(b);
  const shared = a.filter((g) => other.has(g)).length;
  return shared / (a.length + b.length - shared);
}

/**
 * 대화에서 메일을 하나 보냈다 → 비슷한 것을 세 번째 보낸 것이면 권할 거리를 돌려준다 (한 묶음에 한 번만).
 * @returns null | { count, subject }
 */
async function noteSent(user, { subject, body }) {
  if (!user || user.kind === "external") return null;
  const mine = grams(`${subject}\n${body}`);
  if (mine.length < 20) return null; // 한두 줄짜리는 견주지 않는다
  let suggestion = null;
  await change((doc) => {
    const now = Date.now();
    const log = (doc.sent[user.username] || []).filter((s) => now - s.at < REPEAT_WINDOW_MS).slice(-40);
    const alike = log.filter((s) => similarity(mine, s.grams) >= 0.6);
    const already = alike.some((s) => s.suggested);
    const reached = alike.length + 1 >= REPEAT_COUNT && !already;
    log.push({ at: now, subject: line(subject, 80), grams: mine, ...(reached || already ? { suggested: true } : {}) });
    doc.sent[user.username] = log;
    if (reached) suggestion = { count: alike.length + 1, subject: line(subject, 80) };
  });
  return suggestion;
}

// ------------------------------------------
// 도구 — 답하는 AI 가 부른다
// ------------------------------------------
const STATE_TEXT = {
  sent: (o) => `The customer was emailed at ${o.to} with the saved wording of "${o.action}".`,
  no_address: (o) => `Nothing was sent for "${o.action}": the customer's email address is not known.`,
  no_sender: (o) => `Nothing was sent for "${o.action}": no mailbox is connected to send from (내 계정 › 내 메일 · 일정).`,
  limit: (o) => `Nothing was sent for "${o.action}": today's limit for automatic mails was reached.`,
  failed: (o) => `The mail for "${o.action}" could NOT be sent (${o.error || "unknown error"}). Tell the person so they can contact the customer themselves.`,
};
const describe = (outcomes) => outcomes.map((o) => (STATE_TEXT[o.state] || STATE_TEXT.failed)(o));

const SAVE_TOOL = "save_action";
const ACTIONS = [
  {
    name: SAVE_TOOL,
    label: "작업으로 저장하기",
    risk: "write",
    confirm: true,
    description:
      "Save how this person wants a recurring piece of work done, so Haegom does it that way from now on (저장한 작업). " +
      "Use it when they say things like '고객 미팅이 잡히면 이런 확인 메일을 보내 줘', '예약이 들어오면 이렇게 안내해 줘', '일정이 취소되면 이렇게 알려 줘', '이 메일 문구 저장해 둬', or when they accept a suggestion to save a mail they keep sending. " +
      "The office may be any kind of business (a company, an agency, a clinic, a shop): a 'customer appointment' is any calendar item with a customer or client on it — a meeting, consultation, visit, reservation or booking. " +
      "This only SAVES the wording; nothing is sent now. " +
      "when: booking_added = every time a customer appointment (with the customer's email) is put in the calendar, the saved mail goes out automatically; booking_canceled = every time such an appointment is removed; asked = no automatic trigger, the wording is reused when they ask for that mail. " +
      "Write subject and body as the fixed text the customer will read, in the person's own words where they gave them. Use ONLY these blanks, which Haegom fills in: {이름} customer name, {날짜} date, {시간} time, {제목} what the appointment is, {장소} place. " +
      "Do not put a specific customer's name or date in the text. Do not invent prices, policies, phone numbers or a company name the person did not give — ask for them, or leave them out. " +
      "Set shop=true ONLY if the person is the owner or a manager and says it should apply to everyone in the office.",
    parameters: {
      type: "object",
      properties: {
        name: { type: "string", description: "Short name for the list, e.g. '미팅 확인 메일', '예약 확인 메일'" },
        when: { type: "string", enum: Object.keys(WHEN) },
        subject: { type: "string", description: "Mail subject (may use the blanks)" },
        body: { type: "string", description: "Mail body (may use the blanks). Plain text, line breaks allowed" },
        shop: { type: "boolean", description: "Apply to appointments added by anyone in the office (owner/manager only). Default false" },
      },
      required: ["name", "when", "subject", "body"],
    },
    precheck(args, { user }) {
      try {
        normalize(args);
      } catch (err) {
        return `Not saved: ${err.message}`;
      }
      if (args.shop === true && !isManager(user)) return "Not saved: only the owner or a manager can apply an action to the whole office. Save it for this person only (shop=false), and say so.";
      return null;
    },
    summarize: (args) => `작업으로 저장: ${String(args.name || "").slice(0, 40)}`,
    confirmView(args, { mailReady }) {
      const fields = normalize(args);
      const sample = preview(fields);
      return {
        title: "이렇게 저장해 둘까요?",
        fields: [
          { label: "이름", value: fields.name },
          { label: "언제", value: `${WHEN[fields.when].label}${WHEN[fields.when].auto ? " — 묻지 않고 바로 보내요" : " — 보내기 전에 확인받아요"}` },
          { label: "누구 것", value: args.shop === true ? "모두에게 적용 (누가 넣은 일정이든)" : "내 작업 (내가 넣은 일정만)" },
          { label: "제목", value: sample.subject },
          { label: "글 (예시로 채운 모습)", value: sample.body },
        ],
        confirmLabel: "저장하기",
        note: mailReady === false ? "지금은 연결된 메일이 없어서 저장해도 보내지 못해요. 내 계정에서 메일을 먼저 연결해 주세요." : "내 계정 › 저장한 작업에서 언제든 고치고 끌 수 있어요.",
      };
    },
    async run({ user }, args) {
      const saved = await save(user, args, { origin: "chat" });
      return { saved: true, action: { id: saved.id, name: saved.name, when: saved.whenLabel, automatic: saved.auto, scope: saved.shop ? "whole office" : "this person only" }, where_to_see: "내 계정 › 저장한 작업" };
    },
  },
  {
    name: "my_actions",
    label: "저장한 작업 보기",
    risk: "read",
    confirm: false,
    description: "List the saved actions (저장한 작업) this person can see: their own and the ones applied to the whole office. Use it for '내가 저장한 작업 뭐 있어', '확인 메일 어떻게 나가게 돼 있지'.",
    parameters: { type: "object", properties: {} },
    async run({ user }) {
      const items = list(user).map((i) => ({ name: i.name, when: i.whenLabel, automatic: i.auto, on: i.enabled, scope: i.shop ? "whole office" : "mine", subject: i.subject, times_done: i.runs }));
      return { count: items.length, actions: items, where_to_edit: "내 계정 › 저장한 작업" };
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

/** 예전 "예약 확인 메일" 설정(agent.calendar 의 confirm)을 모두에게 적용한 작업 하나로 옮긴다 — 한 번만 */
async function adoptOldBookingMail(confirm) {
  if (!confirm || confirm.enabled !== true || !confirm.senderUsername) return false;
  if (read().items.some((i) => i.origin === "booking-mail-setting")) return false;
  const shopName = line(confirm.shopName, 40) || "저희";
  const swap = (text) => String(text || "").replace(/\{가게\}/g, shopName);
  await change((doc) => {
    doc.items.push({ id: crypto.randomBytes(6).toString("hex"), owner: confirm.senderUsername, shop: true, name: "일정 확인 메일", when: "booking_added", subject: line(swap(confirm.subject), 150), body: swap(confirm.body).slice(0, 2000), enabled: true, origin: "booking-mail-setting", createdAt: new Date().toISOString(), runs: 0 });
  });
  return true;
}

module.exports = { list, save, update, remove, removeAllOf, fire, willSendOn, promptFor, noteSent, describe, buildToolset, adoptOldBookingMail, ActionError, SAVE_TOOL, WHEN, PLACEHOLDERS, _internals: { fill, normalize, applicable, similarity, grams, preview } };
