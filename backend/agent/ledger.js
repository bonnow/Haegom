// ==========================================
// 챙김 장부 — 사장님이 하나씩 적지 않아도 해곰이 알아서 채우는 "챙길 일" 목록
//
//   사장님이 하는 것은 처음 한 번뿐이다: 메일을 연결하고, 사업자 질문 세 개에 답한다.
//   그 뒤로는 해곰이 정해진 때마다 메일을 훑어보고 장부를 채운다. 사장님은 확인하고 단추만 누른다.
//
//   장부에 오르는 것 (2026-12-24 주인 결정 — 홈택스 · 계좌 · 카드 없이 되는 네 가지부터)
//     reply    고객 응대   — 답장 빠뜨린 메일          (agent/ledgerRules.js)
//     promise  약속 뒤처리 — "보내드릴게요" 하고 안 보낸 것 (agent/ledgerRules.js)
//     due      만기       — 갱신 · 결제 안내 메일의 날짜  (agent/ledgerRules.js)
//     tax      세금       — 우리 회사에 해당하는 신고 기한 (agent/taxCalendar.js). 관리자에게만 보인다
//     note     직접 적은 것 — 카톡 · 전화로 한 약속처럼 해곰이 볼 수 없는 것. 말로 알려 주면 적는다
//
//   지키는 것
//     · AI 를 부르지 않는다 — 메일은 코드가 규칙으로만 본다. 답장 초안은 사장님이 단추를 눌렀을 때 보통의 대화에서 쓴다 (보내기 전 확인을 거친다).
//     · 해곰은 알리기만 한다. 장부가 메일을 보내거나 무엇을 바꾸는 일은 없다 — 하나만 빼고: 본인에게 보내는 "오늘 챙길 일" 메일.
//       해곰을 열지 않은 날에도 알 수 있게 하려는 것이고, 받는 사람은 늘 연결한 본인 주소 하나다. 장부 카드에서 끌 수 있다.
//     · 본인 것만 본다. 남의 장부를 보는 길은 없다 (관리자도).
//     · 스스로 닫힌다 — 답장을 보냈거나 약속한 것을 보냈으면 다음에 훑어볼 때 장부에서 내려간다.
//     · "챙기지 않을래요" 로 치운 것은 다시 올라오지 않는다.
// ==========================================
const crypto = require("crypto");
const rules = require("./ledgerRules");
const taxCalendar = require("./taxCalendar");

const DOC_KEY = "agent.ledger";
const BUSINESS_KEY = "app.business";
const TICK_MS = 10 * 60 * 1000;
const SCAN_EVERY_MS = 3 * 60 * 60 * 1000;
const SCAN_DAYS = 21;
const SCAN_LIMIT = 80;
const WORK_HOURS = [7, 21]; // 이 시간 사이에만 혼자 훑어본다 (밤에는 PC 를 쉬게 둔다)
const DIGEST_HOUR = 8; // 이 시각이 지나면 그날의 메일을 보낸다
const TAX_AHEAD_DAYS = 21; // 한 해에 한두 번인 신고는 3주 전부터 (자료를 모을 시간이 든다)
const TAX_MONTHLY_AHEAD_DAYS = 7; // 달마다 오는 것(원천세 · 4대보험)은 한 주 전부터
const KEEP_CLOSED_DAYS = 45;
const MAX_ITEMS = 300;
const MAX_NOTES = 50;
const KINDS = { reply: "고객 응대", promise: "약속 뒤처리", due: "만기", tax: "세금", note: "직접 적은 것" };

const { ymdOf, addDays, daysBetween, monthDay, TZ } = rules._internals;

class LedgerError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

const deps = {
  docs: () => require("../db/documents"),
  tools: () => require("../integrations/tools"),
  people: () => (require("../auth/store").readAuthConfig().localAdmins || []).filter((a) => !a.disabled),
  userOf: (account) => require("../auth/identity").buildLocalAdminUser(account),
  isWorkday: (date) => require("./proactive")._internals.isWorkday(date),
};

const same = (a, b) => String(a || "").toLowerCase() === String(b || "").toLowerCase();
const isBoss = (user) => Boolean(user && user.role === "admin");
const hourOf = (date) => Number(new Intl.DateTimeFormat("en-GB", { timeZone: TZ, hour: "2-digit", hourCycle: "h23" }).format(date));

// ------------------------------------------
// 저장
// ------------------------------------------
function stateOf(username) {
  const doc = deps.docs().get(DOC_KEY, { users: {} }) || {};
  const mine = (doc.users || {})[String(username).toLowerCase()] || {};
  return { ...mine, items: Array.isArray(mine.items) ? mine.items : [] };
}

function update(username, fn) {
  return deps.docs().mutate(
    DOC_KEY,
    async (draft) => {
      draft.users = draft.users || {};
      const key = String(username).toLowerCase();
      const mine = draft.users[key] || {};
      if (!Array.isArray(mine.items)) mine.items = [];
      draft.users[key] = mine;
      return fn(mine);
    },
    { fallback: { users: {} }, updatedBy: username }
  );
}

async function removeOf(username) {
  await deps.docs().mutate(DOC_KEY, (draft) => void (draft.users && delete draft.users[String(username).toLowerCase()]), { fallback: { users: {} } });
}

// ------------------------------------------
// 사업자 질문 세 개 — 사무실에 하나 (app.business). 관리자만 답한다
// ------------------------------------------
function business() {
  const b = deps.docs().get(BUSINESS_KEY, {}) || {};
  return { type: b.type || null, staff: typeof b.staff === "boolean" ? b.staff : null, vat: b.vat || null, answered: taxCalendar.answered(b) };
}

async function setBusiness(input, { updatedBy } = {}) {
  const type = input && input.type;
  if (!["sole", "corp"].includes(type)) throw new LedgerError("개인사업자인지 법인인지 골라 주세요");
  if (typeof input.staff !== "boolean") throw new LedgerError("직원이 있는지 골라 주세요");
  const vat = type === "corp" ? "general" : input.vat;
  if (!["general", "simple"].includes(vat)) throw new LedgerError("일반과세인지 간이과세인지 골라 주세요");
  await deps.docs().mutate(BUSINESS_KEY, (draft) => void Object.assign(draft, { type, staff: input.staff, vat, answeredAt: new Date().toISOString() }), { fallback: {}, updatedBy });
  return business();
}

// ------------------------------------------
// 훑어보기 → 장부 채우기
// ------------------------------------------
/** 이 사람이 연결한 메일들 (훑어볼 수 있는 것) */
function mailSources(user) {
  let toolset;
  try {
    toolset = deps.tools().buildToolset(user);
  } catch {
    return [];
  }
  const all = Object.values(toolset.byName || {});
  return all
    .filter((e) => e && e.action && e.action.name === "scan_mail")
    .map((scan) => ({ scan, send: all.find((e) => e.action && e.action.name === "send_mail" && e.integration.id === scan.integration.id) || null, address: String((scan.integration.config && scan.integration.config.email) || "").toLowerCase() }));
}

async function readMail(user, now) {
  const sources = mailSources(user);
  const found = [];
  let failed = 0;
  let noSentBox = 0;
  for (const source of sources) {
    const outcome = await deps.tools().execute(source.scan, { days: SCAN_DAYS, limit: SCAN_LIMIT }, { user, source: "ledger" });
    if (!outcome || outcome.ok === false || !outcome.result) {
      failed += 1;
      continue;
    }
    if (!Array.isArray(outcome.result.sent)) noSentBox += 1;
    found.push(...rules.fromMail({ ...outcome.result, address: outcome.result.address || source.address }, now));
  }
  return { connected: sources.length, failed, noSentBox, found };
}

function taxItems(user, today) {
  if (!isBoss(user)) return [];
  const soon = (t) => !t.monthly || daysBetween(today, t.due) <= TAX_MONTHLY_AHEAD_DAYS;
  return taxCalendar.upcoming(deps.docs().get(BUSINESS_KEY, {}) || {}, { from: addDays(today, -3), days: TAX_AHEAD_DAYS + 3 }).filter(soon).map((t) => ({
    kind: "tax",
    key: t.key,
    title: t.name,
    detail: `${monthDay(t.due)}까지${t.due !== t.lawDate ? ` (${Number(t.lawDate.slice(8))}일이 쉬는 날이라 밀렸어요)` : ""}. ${t.note ? `${t.note} ` : ""}금액과 우리 회사에 해당하는지는 세무사에게 확인하세요.`,
    due: t.due,
    at: `${t.lawDate}T00:00:00.000Z`,
  }));
}

/**
 * 장부를 새로 채운다. 메일을 읽고, 세금 기한을 고르고, 장부와 맞춘다.
 * @returns {{ added: number, closed: number, mail: { connected, failed, noSentBox } }}
 */
async function sync(user, { now = new Date() } = {}) {
  if (!user || user.kind === "external") return { added: 0, closed: 0, mail: { connected: 0, failed: 0, noSentBox: 0 } };
  const today = ymdOf(now);
  const mail = await readMail(user, now);
  const taxes = taxItems(user, today);
  const mailOk = mail.connected > 0 && mail.failed === 0;
  const found = [...mail.found, ...taxes];
  const keys = new Set(found.map((c) => c.key));
  let added = 0;
  let closed = 0;
  await update(user.username, (mine) => {
    for (const c of found) {
      const before = mine.items.find((i) => i.key === c.key);
      if (before) {
        Object.assign(before, { title: c.title, detail: c.detail, due: c.due || null, button: c.button || null, prompt: c.prompt || null, fill: c.fill === true });
        continue;
      }
      mine.items.push({ id: `lg_${crypto.randomBytes(6).toString("hex")}`, key: c.key, kind: c.kind, title: c.title, detail: c.detail, due: c.due || null, at: c.at, button: c.button || null, prompt: c.prompt || null, fill: c.fill === true, status: "open", foundAt: now.toISOString() });
      added += 1;
    }
    const cutoff = now.getTime() - KEEP_CLOSED_DAYS * 24 * 60 * 60 * 1000;
    mine.items = mine.items.filter((item) => {
      // 이번에도 잡힌 것은 그대로 둔다 (치운 것을 지우면 다음에 새것처럼 다시 올라온다)
      if (keys.has(item.key)) return true;
      if (item.kind === "note") return item.status === "open" || Date.parse(item.closedAt || item.foundAt) > cutoff;
      // 세금: 기한 창에서 벗어났거나 사업자 답이 바뀌었다
      if (item.kind === "tax") return false;
      if (item.status !== "open") return Date.parse(item.closedAt || item.foundAt) > cutoff;
      // 메일에서 온 것인데 이번에는 안 잡혔다 — 메일을 제대로 읽었을 때만 "챙긴 것" 으로 닫는다
      if (!mailOk) return true;
      if (item.kind === "due") return !(item.due && daysBetween(item.due, today) > 3);
      Object.assign(item, { status: "done", auto: true, closedAt: now.toISOString() });
      closed += 1;
      return true;
    });
    if (mine.items.length > MAX_ITEMS) mine.items = mine.items.slice(-MAX_ITEMS);
    mine.scannedAt = now.toISOString();
    mine.mail = { connected: mail.connected, failed: mail.failed, noSentBox: mail.noSentBox };
  });
  return { added, closed, mail: { connected: mail.connected, failed: mail.failed, noSentBox: mail.noSentBox } };
}

// ------------------------------------------
// 보기
// ------------------------------------------
function whenOf(item, today) {
  if (!item.due) return { when: "", tone: "none", left: null };
  const left = daysBetween(today, item.due);
  if (left < 0) return { when: `${-left}일 지났어요`, tone: "late", left };
  if (left === 0) return { when: "오늘까지", tone: "soon", left };
  if (left === 1) return { when: "내일까지", tone: "soon", left };
  return { when: `${monthDay(item.due)} · ${left}일 남았어요`, tone: left <= 3 ? "soon" : "later", left };
}

function openItems(user, now = new Date()) {
  const today = ymdOf(now);
  return stateOf(user.username)
    .items.filter((i) => i.status === "open" && (i.kind !== "tax" || isBoss(user)))
    .map((i) => ({ id: i.id, kind: i.kind, kindName: KINDS[i.kind] || "", title: i.title, detail: i.detail || "", due: i.due || null, ...whenOf(i, today), button: i.button || null, prompt: i.prompt || null, fill: i.fill === true }))
    .sort((a, b) => {
      // 날짜가 있는 것은 가까운 순, 없는 것(답장)은 지난 것과 오늘 것 다음에
      const rank = (x) => (x.left === null ? 1.5 : x.left);
      return rank(a) - rank(b) || a.kind.localeCompare(b.kind);
    });
}

/** 화면에 주는 한 벌 */
function view(user, now = new Date()) {
  const state = stateOf(user.username);
  const sources = mailSources(user);
  const biz = business();
  return {
    items: openItems(user, now),
    scannedAt: state.scannedAt || null,
    mail: { connected: sources.length > 0, failed: Boolean(state.mail && state.mail.failed), noSentBox: Boolean(state.mail && state.mail.noSentBox), canSend: sources.some((s) => s.send) },
    // 관리자에게만 사업자 질문을 묻는다 — 직원에게는 세금이 보이지 않는다
    business: isBoss(user) ? biz : null,
    taxKnownUntil: taxCalendar.KNOWN_UNTIL,
    remindByMail: state.mailOff !== true,
    kinds: KINDS,
  };
}

function act(username, id, action) {
  if (!["done", "dismiss", "reopen"].includes(action)) throw new LedgerError("할 수 없는 동작이에요");
  return update(username, (mine) => {
    const item = mine.items.find((i) => i.id === id);
    if (!item) throw new LedgerError("그 항목을 찾지 못했어요", 404);
    if (action === "reopen") Object.assign(item, { status: "open", closedAt: null, auto: false });
    else Object.assign(item, { status: action === "done" ? "done" : "dismissed", closedAt: new Date().toISOString(), auto: false });
    return { id: item.id, title: item.title, status: item.status };
  });
}

/** 직접 적기 — 카톡 · 전화로 한 약속처럼 해곰이 볼 수 없는 것 */
function addNote(user, { title, due } = {}, { now = new Date() } = {}) {
  const text = String(title || "").replace(/\s+/g, " ").trim().slice(0, 120);
  if (text.length < 2) throw new LedgerError("무엇을 챙길지 알려 주세요");
  const day = /^\d{4}-\d{2}-\d{2}$/.test(String(due || "")) && !Number.isNaN(Date.parse(`${due}T00:00:00Z`)) ? due : null;
  return update(user.username, (mine) => {
    if (mine.items.filter((i) => i.kind === "note" && i.status === "open").length >= MAX_NOTES) throw new LedgerError(`직접 적은 것은 ${MAX_NOTES}개까지 둘 수 있어요. 끝난 것을 치워 주세요`);
    const item = { id: `lg_${crypto.randomBytes(6).toString("hex")}`, key: `note:${crypto.randomBytes(6).toString("hex")}`, kind: "note", title: text, detail: "직접 알려 주신 것", due: day, at: now.toISOString(), button: null, prompt: null, fill: false, status: "open", foundAt: now.toISOString() };
    mine.items.push(item);
    return { id: item.id, title: item.title, due: item.due };
  });
}

async function setRemindByMail(username, on) {
  await update(username, (mine) => void (mine.mailOff = on ? undefined : true));
}

// ------------------------------------------
// 미리 알림 메일 — 해곰을 열지 않은 날에도. 받는 사람은 연결한 본인 주소 하나뿐이다
// ------------------------------------------
/** 오늘 이 항목을 메일로 알릴 까닭 (없으면 null). 같은 까닭으로 두 번 알리지 않는다 */
function reasonToday(item, today) {
  if (!item.due) return "new";
  const left = daysBetween(today, item.due);
  if (left < 0) return "late";
  if ([0, 1, 3, 7].includes(left)) return `d${left}`;
  return "new";
}

function digestBody(items, today) {
  const lines = [`${monthDay(today)}, 해곰이 챙겨 둔 일이에요.`, ""];
  for (const kind of Object.keys(KINDS)) {
    const group = items.filter((i) => i.kind === kind);
    if (!group.length) continue;
    lines.push(`■ ${KINDS[kind]}`);
    for (const i of group) lines.push(`  · ${i.title}${i.when ? ` — ${i.when}` : ""}`, ...(i.detail ? [`    ${i.detail}`] : []));
    lines.push("");
  }
  lines.push("해곰을 열면 항목마다 단추가 있어요 (답장 초안 쓰기, 했어요, 챙기지 않을래요).", "—", "해곰의 챙김 장부가 본인에게만 보내는 메일이에요. 해곰 첫 화면의 챙김 장부에서 끌 수 있어요.");
  return lines.join("\n");
}

/** 그날의 알림 메일을 (필요하면) 보낸다. @returns {"sent"|"nothing"|"off"|"not-yet"|"no-mail"|"failed"} */
async function digest(user, { now = new Date() } = {}) {
  const today = ymdOf(now);
  const state = stateOf(user.username);
  if (state.mailOff === true) return "off";
  if (state.digestDay === today || hourOf(now) < DIGEST_HOUR || !deps.isWorkday(now)) return "not-yet";
  const source = mailSources(user).find((s) => s.send && s.address);
  if (!source) return "no-mail";
  const open = openItems(user, now);
  const raw = new Map(state.items.map((i) => [i.id, i]));
  const fresh = open.filter((i) => !((raw.get(i.id) || {}).mailed || []).includes(reasonToday(i, today)));
  if (!fresh.length) {
    await update(user.username, (mine) => void (mine.digestDay = today));
    return "nothing";
  }
  const sent = await deps.tools().execute(source.send, { to: source.address, subject: `[해곰] 오늘 챙길 일 ${open.length}가지 (${monthDay(today)})`, body: digestBody(open, today) }, { user, source: "ledger", confirmed: true });
  await update(user.username, (mine) => {
    mine.digestDay = today;
    if (!sent || !sent.ok) return;
    for (const item of mine.items) {
      const shown = open.find((i) => i.id === item.id);
      if (shown) item.mailed = [...new Set([...(item.mailed || []), reasonToday(shown, today)])].slice(-8);
    }
  });
  return sent && sent.ok ? "sent" : "failed";
}

// ------------------------------------------
// 혼자 도는 시계
// ------------------------------------------
let timer = null;
let busy = false;

async function tick({ now = new Date() } = {}) {
  if (busy) return 0;
  busy = true;
  let ran = 0;
  try {
    const hour = hourOf(now);
    if (hour < WORK_HOURS[0] || hour >= WORK_HOURS[1]) return 0;
    for (const account of deps.people()) {
      const user = deps.userOf(account);
      if (!user || user.kind === "external") continue;
      try {
        const state = stateOf(user.username);
        // 메일도 없고 세금 볼 사람도 아니면 할 일이 없다
        if (!mailSources(user).length && !(isBoss(user) && business().answered)) continue;
        if (!state.scannedAt || now.getTime() - Date.parse(state.scannedAt) >= SCAN_EVERY_MS) {
          await sync(user, { now });
          ran += 1;
        }
        await digest(user, { now });
      } catch (err) {
        console.warn(`[Haegom][ledger] ${user.username} 의 챙김 장부를 채우지 못했어요: ${err.message}`);
      }
    }
  } finally {
    busy = false;
  }
  return ran;
}

function start() {
  if (timer) return;
  timer = setInterval(() => tick().catch((err) => console.error("[Haegom][ledger] 확인 중 오류:", err.message)), TICK_MS);
  if (timer.unref) timer.unref();
  // 켜자마자 한 번 — 아침에 PC 를 켰을 때 십 분을 기다리지 않게
  setTimeout(() => tick().catch(() => {}), 20 * 1000).unref();
}

function stop() {
  if (timer) clearInterval(timer);
  timer = null;
}

// ------------------------------------------
// 대화에서 쓰는 도구 — "챙길 일 뭐 있어?", "김 사장님한테 카톡으로 견적서 금요일까지 보내기로 했어"
// ------------------------------------------
const HOME = { id: "haegom-ledger", name: "해곰", type: "haegom" };
const ACTIONS = [
  {
    name: "list_ledger",
    label: "챙김 장부 보기",
    risk: "read",
    confirm: false,
    description:
      "Show this person's 챙김 장부 — the list of things Haegom is keeping track of for them: mails they have not answered, things they promised to send and have not, renewal / payment due dates found in their mail, tax filing dates, and notes they asked to keep. " +
      "Use it for '챙길 일 뭐 있어?', '오늘 할 일', '놓친 거 있어?', '답장 안 한 메일 있어?', '이번 달 세금 기한'.",
    parameters: { type: "object", properties: {} },
    async run({ user }) {
      const items = openItems(user);
      return { count: items.length, items: items.map((i) => ({ id: i.id, kind: i.kindName, what: i.title, detail: i.detail, due: i.due, when: i.when })), note: items.length ? undefined : "Nothing open right now." };
    },
  },
  {
    name: "add_ledger_note",
    label: "챙김 장부에 적기",
    risk: "read", // 본인의 목록에 한 줄 적는 것 — 바깥으로 나가지 않는다. 확인 카드를 띄우지 않는다
    confirm: false,
    description:
      "Write one thing into this person's 챙김 장부 so Haegom reminds them. Use it when the person tells you about something they must do or promised that Haegom cannot see by itself — a promise made by phone or KakaoTalk, an errand, a deadline they heard about " +
      "('김 사장님한테 카톡으로 견적서 금요일까지 보내기로 했어', '다음 주 화요일까지 임대료 내야 해 — 챙겨 줘'). Do NOT use it for calendar events with a time (use the calendar) or for things to repeat (use create_routine). " +
      "title: what to do, one short line in the person's language, including who it is for. due: the day it must be done by, YYYY-MM-DD in the office's local time, only if the person said when.",
    parameters: { type: "object", properties: { title: { type: "string", description: "What to do, one short line" }, due: { type: "string", description: "YYYY-MM-DD, only if the person said when" } }, required: ["title"] },
    async run({ user }, args) {
      const saved = await addNote(user, args || {});
      return { saved: true, id: saved.id, what: saved.title, due: saved.due, tell_the_person: "Say it was written into the 챙김 장부 and that it shows on the first screen" + (saved.due ? ", with a reminder as the day gets close." : ".") };
    },
  },
  {
    name: "close_ledger_item",
    label: "챙김 장부에서 내리기",
    risk: "read",
    confirm: false,
    description: "Take one item off this person's 챙김 장부 because they said it is done or they do not want to track it. Call list_ledger first to get the id. done = they did it; dismiss = they do not want to be reminded.",
    parameters: { type: "object", properties: { id: { type: "string", description: "The id from list_ledger" }, how: { type: "string", enum: ["done", "dismiss"], description: "done (default) or dismiss" } }, required: ["id"] },
    async run({ user }, args) {
      const out = await act(user.username, String(args.id || ""), args.how === "dismiss" ? "dismiss" : "done");
      return { closed: true, what: out.title };
    },
  },
];

function buildToolset(user) {
  if (!user || user.kind === "external") return { tools: [], byName: {} };
  const tools = [];
  const byName = {};
  for (const action of ACTIONS) {
    tools.push({ name: action.name, description: `[해곰] ${action.description}`, parameters: action.parameters });
    byName[action.name] = { name: action.name, builtin: true, integration: HOME, connector: null, action, state: { enabled: true, confirm: false } };
  }
  return { tools, byName };
}

module.exports = { sync, view, openItems, act, addNote, business, setBusiness, setRemindByMail, digest, tick, start, stop, removeOf, buildToolset, LedgerError, KINDS, _internals: { deps, stateOf, reasonToday, digestBody, mailSources } };
