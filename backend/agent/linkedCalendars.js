// ==========================================
// 연결한 캘린더의 일정 — 해곰 캘린더 화면에 같이 보여 준다 (2026-12-22)
//   "일정을 연결했는데 왜 내 캘린더에는 안 나오냐" — 화면은 해곰 안에 저장한 일정만 그리고 있었다.
//   본인이 연결한 모든 캘린더(Google, 메일 서비스의 캘린더 …)에서 읽어 와 한 달력에 같이 놓는다.
//
//   · 읽기만 한다. 고치거나 빼는 것은 그 캘린더에서 한다 (화면에서는 "빼기" 가 없다).
//   · 본인 것만 — 도구 목록을 그 사람 것으로 만들기 때문에 남의 연결은 애초에 잡히지 않는다.
//   · "일정 보기" 동작(list_events)을 가진 연결이면 무엇이든 잡힌다. 새 캘린더 연결이 생겨도 여기는 고칠 것이 없다.
//   · 한 곳이 느리거나 안 되어도 나머지는 보여 준다. 안 된 곳은 이름을 돌려줘서 화면이 말하게 한다.
//   · 달을 넘길 때마다 바깥에 묻지 않게 2분 동안 기억해 둔다.
// ==========================================
const calendar = require("./calendar");

const WINDOW_DAYS = 31; // list_events 가 한 번에 주는 최대 기간
const PER_WINDOW = 50;
const WAIT_MS = 8000;
const CACHE_MS = 2 * 60 * 1000;
const MAX_RANGE_DAYS = 93;
const DAY = 24 * 60 * 60 * 1000;

const deps = { tools: () => require("../integrations/tools") };
const cache = new Map(); // `${username}|${from}|${to}` → { at, value }

const seoul = (date) => {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: calendar._internals.TZ, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false }).formatToParts(date).map((x) => [x.type, x.value]));
  return { ymd: `${p.year}-${p.month}-${p.day}`, hm: `${String(Number(p.hour) % 24).padStart(2, "0")}:${p.minute}` };
};
const localIso = (date) => `${seoul(date).ymd}T${seoul(date).hm}:00+09:00`;
const YMD = /^\d{4}-\d{2}-\d{2}$/;

/** 바깥 캘린더의 일정 하나 → 화면이 그리는 모양 (해곰 일정과 같은 칸에 놓인다) */
function shape(raw, source, index) {
  const startText = String((raw && raw.start) || "");
  const allDay = Boolean(raw && raw.allDay) || YMD.test(startText);
  const startMs = allDay && YMD.test(startText) ? Date.parse(`${startText}T00:00:00+09:00`) : Date.parse(startText);
  if (Number.isNaN(startMs)) return null;
  const endText = String((raw && raw.end) || "");
  let endMs = allDay && YMD.test(endText) ? Date.parse(`${endText}T00:00:00+09:00`) : Date.parse(endText);
  if (Number.isNaN(endMs)) endMs = startMs + (allDay ? DAY : 60 * 60 * 1000);
  const start = allDay ? (YMD.test(startText) ? startText : seoul(new Date(startMs)).ymd) : localIso(new Date(startMs));
  // 하루 종일 일정의 끝은 보통 "다음 날"로 온다 — 하루짜리면 끝을 비운다
  const end = allDay ? (endMs - startMs > DAY ? seoul(new Date(endMs - 1)).ymd : "") : localIso(new Date(endMs));
  return {
    id: `linked:${source.id}:${start}:${index}`,
    where: "linked",
    linked: source.label,
    readOnly: true,
    title: String((raw && (raw.title || raw.summary)) || "(제목 없음)").slice(0, 120),
    start,
    end,
    allDay,
    ...(raw && raw.location ? { location: String(raw.location).slice(0, 120) } : {}),
    startMs,
    endMs,
  };
}

function sourcesFor(user) {
  const toolset = deps.tools().buildToolset(user);
  return Object.values(toolset.byName || {})
    .filter((entry) => entry && entry.integration && entry.action && entry.action.name === "list_events")
    .map((entry) => ({ entry, id: entry.integration.id, label: String((entry.integration.config && entry.integration.config.email) || entry.integration.name || "연결한 캘린더").slice(0, 80) }));
}

async function readOne(source, user, fromMs, toMs) {
  const found = [];
  for (let at = fromMs; at < toMs; at += WINDOW_DAYS * DAY) {
    const days = Math.max(1, Math.min(WINDOW_DAYS, Math.ceil((toMs - at) / DAY)));
    const outcome = await deps.tools().execute(source.entry, { from: new Date(at).toISOString(), days, limit: PER_WINDOW }, { user, source: "calendar" });
    if (!outcome || outcome.ok === false) throw new Error((outcome && outcome.error) || "failed");
    const list = outcome.result && Array.isArray(outcome.result.events) ? outcome.result.events : [];
    list.forEach((raw, i) => {
      const event = shape(raw, source, `${Math.round((at - fromMs) / DAY)}-${i}`);
      if (event && event.startMs < toMs && event.endMs > fromMs) found.push(event);
    });
  }
  return found;
}

/**
 * 본인이 연결한 캘린더들의 일정.
 * @returns {{ events: object[], from: string[], problems: string[] }} from: 읽어 온 캘린더 이름, problems: 못 읽은 캘린더 이름
 */
async function list(user, { from, to } = {}) {
  const empty = { events: [], from: [], problems: [] };
  if (!user || user.kind === "external") return empty;
  const fromMs = from ? new Date(from).getTime() : Date.now() - DAY;
  let toMs = to ? new Date(to).getTime() : fromMs + 42 * DAY;
  if (Number.isNaN(fromMs) || Number.isNaN(toMs) || toMs <= fromMs) return empty;
  toMs = Math.min(toMs, fromMs + MAX_RANGE_DAYS * DAY);

  let sources;
  try {
    sources = sourcesFor(user);
  } catch {
    return empty;
  }
  if (!sources.length) return empty;

  const key = `${user.username}|${fromMs}|${toMs}|${sources.map((s) => s.id).join(",")}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.value;

  const late = (ms) => new Promise((_, reject) => setTimeout(() => reject(new Error("timeout")), ms).unref());
  const settled = await Promise.allSettled(sources.map((source) => Promise.race([readOne(source, user, fromMs, toMs), late(WAIT_MS)])));
  const events = [];
  const seen = new Set();
  const ok = [];
  const problems = [];
  settled.forEach((result, i) => {
    if (result.status !== "fulfilled") {
      problems.push(sources[i].label);
      return;
    }
    ok.push(sources[i].label);
    for (const event of result.value) {
      // 기간을 나눠 읽으면 걸친 일정이 두 번 온다
      const mark = `${sources[i].id}|${event.title}|${event.start}`;
      if (seen.has(mark)) continue;
      seen.add(mark);
      const { startMs, endMs, ...view } = event;
      events.push(view);
    }
  });
  const value = { events, from: ok, problems };
  // 못 읽은 곳이 있으면 기억해 두지 않는다 — 다음에 열 때 다시 물어본다
  if (!problems.length) cache.set(key, { at: Date.now(), value });
  if (cache.size > 500) cache.clear();
  return value;
}

const forget = () => cache.clear();

module.exports = { list, forget, _internals: { shape, deps, cache } };
