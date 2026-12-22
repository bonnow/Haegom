// ==========================================
// 해곰이 먼저 말 걸기 — 아침 인사
//
//   시켜서 하는 일 말고, 해곰이 먼저 알려 준다: 출근하는 날 해곰을 열면 "오늘 일정은 이래요. 이 일정에 장소가 없던데 정할까요?"
//
//   정한 것 (2026-12-15, 주인):
//     · 알리는 곳 — 해곰을 열면 첫 화면에 (지금). 휴대폰 알림은 진짜 앱이 나오면.
//     · 처음부터 켜 둔다. 싫은 사람은 내 계정에서 끈다.
//     · 해곰은 묻기만 한다. 단추를 눌러야 한다 (누르면 보통의 대화로 이어지고, 바꾸는 일은 거기서 확인을 거친다).
//
//   만드는 방식:
//     · AI 를 부르지 않는다 — 일정과 메일 수를 코드가 읽어 정해진 말로 적는다. 빠르고, 지어내지 않는다.
//     · 본인 것만 본다 (해곰 캘린더의 공용 + 내 일정, 본인이 연결한 메일 · 캘린더). 남에게 보이지 않는다.
//     · 출근하는 날 = 월~금 중 쉬는 날이 아닌 날 (agent/holidays.js — 공휴일 표 + 회사가 따로 쉬는 날).
//     · 다음 평일이 쉬는 날이면 한 줄 알려 준다 ("내일은 성탄절이라 쉬는 날이에요").
//     · 하루에 한 번 — 닫으면 그날은 다시 나오지 않는다.
// ==========================================
const calendar = require("./calendar");
const profile = require("./profile");
const holidays = require("./holidays");

const KEY = "agent.proactive";
const TZ = calendar._internals.TZ;
const CACHE_MS = 10 * 60 * 1000;
const OUTSIDE_MS = 5000; // 연결한 메일 · 캘린더를 기다리는 시간. 넘으면 해곰 캘린더만으로 말한다

const cache = new Map(); // username → { day, at, card }

const docs = () => require("../db/documents");
const read = () => docs().get(KEY, { users: {} });
const mine = (username) => (read().users || {})[username] || {};

function localParts(date) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false, weekday: "short" }).formatToParts(date).map((x) => [x.type, x.value]));
  return { ymd: `${p.year}-${p.month}-${p.day}`, hour: Number(p.hour) % 24, weekday: p.weekday };
}
const isWorkday = (date) => !["Sat", "Sun"].includes(localParts(date).weekday) && !holidays.isOff(localParts(date).ymd);

/** 내일이 쉬는 날이면 그 이름 (금요일에는 주말이라 말하지 않는다) */
function offTomorrow(today) {
  if (today.weekday === "Fri" || today.weekday === "Sat") return null;
  const hit = holidays.of(holidays._internals.next(today.ymd));
  return hit && hit.off ? hit.name : null;
}
const hhmm = (iso) => new Intl.DateTimeFormat("ko-KR", { timeZone: TZ, hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(iso));

function isOn(username) {
  return mine(username).off !== true;
}

async function setOn(username, on) {
  await docs().mutate(
    KEY,
    (draft) => {
      draft.users = draft.users || {};
      draft.users[username] = { ...(draft.users[username] || {}), off: on ? undefined : true };
    },
    { fallback: { users: {} }, updatedBy: username }
  );
  cache.delete(username);
}

async function dismiss(username, now = new Date()) {
  await docs().mutate(
    KEY,
    (draft) => {
      draft.users = draft.users || {};
      draft.users[username] = { ...(draft.users[username] || {}), dismissed: localParts(now).ymd };
    },
    { fallback: { users: {} }, updatedBy: username }
  );
}

async function removeOf(username) {
  cache.delete(username);
  await docs().mutate(
    KEY,
    (draft) => {
      if (draft.users) delete draft.users[username];
    },
    { fallback: { users: {} } }
  );
}

/** 연결한 메일 · 캘린더에서 오늘 일정과 안 읽은 메일 수 — 정해 둔 flow 를 그대로 돌린다 (skills/builtinOffice.js). 안 되면 조용히 없는 것으로 */
async function fromOutside(user, { run } = {}) {
  const start = run || ((id, args) => require("../skills/executor").start(id, args, { user, source: "proactive" }));
  const safe = async (id, args, pick) => {
    try {
      const out = await start(id, args);
      return pick((out && out.data) || {});
    } catch {
      return null;
    }
  };
  // 오늘 일정은 본인이 연결한 **모든** 캘린더에서 읽는다 (agent/linkedCalendars.js) — flow 는 연결 하나만 본다.
  //   (run 을 넘겨받은 점검에서는 예전처럼 flow 로 읽는다)
  const todayEvents = run
    ? safe("office_schedule", { days: 1 }, (d) => (d.events && Array.isArray(d.events.events) ? d.events.events : null))
    : (async () => {
        try {
          const dayStart = calendar._internals.parseWhen(localParts(new Date()).ymd).date;
          const out = await require("./linkedCalendars").list(user, { from: dayStart, to: new Date(dayStart.getTime() + 24 * 60 * 60 * 1000) });
          return out.from.length || out.events.length ? out.events : null;
        } catch {
          return null;
        }
      })();
  const both = Promise.all([
    todayEvents,
    safe("office_unread_mail", { days: 2 }, (d) => (d.search && Array.isArray(d.search.messages) ? d.search.messages.length : null)),
  ]);
  const late = new Promise((resolve) => setTimeout(() => resolve([null, null]), OUTSIDE_MS).unref());
  const [events, unread] = await Promise.race([both, late]);
  return { events, unread };
}

/** 겹치는 일정 한 쌍을 찾는다 (하루 종일인 것은 빼고) */
function overlap(events) {
  const timed = events.filter((e) => !e.allDay && e.startMs && e.endMs).sort((a, b) => a.startMs - b.startMs);
  for (let i = 1; i < timed.length; i += 1) if (timed[i].startMs < timed[i - 1].endMs) return [timed[i - 1], timed[i]];
  return null;
}

/**
 * 아침 인사 카드를 만든다. 보여 줄 것이 없으면 null (꺼 둠 · 쉬는 날 · 오늘 이미 닫음).
 * @returns {{ day, hello, lines: string[], events: object[], asks: {text, button, prompt, fill}[] } | null}
 */
async function morning(user, { now = new Date(), outside = fromOutside } = {}) {
  if (!user || user.kind === "external") return null;
  const state = mine(user.username);
  const today = localParts(now);
  if (state.off === true || !isWorkday(now) || state.dismissed === today.ymd) return null;

  const hit = cache.get(user.username);
  if (hit && hit.day === today.ymd && now.getTime() - hit.at < CACHE_MS) return hit.card;

  const dayStart = calendar._internals.parseWhen(today.ymd).date;
  const dayEnd = new Date(dayStart.getTime() + 24 * 60 * 60 * 1000);
  const own = calendar.list(user, { from: dayStart, to: dayEnd }).map((e) => {
    const startMs = e.allDay ? dayStart.getTime() : calendar._internals.parseWhen(e.start).date.getTime();
    const endMs = e.end && !e.allDay ? calendar._internals.parseWhen(e.end).date.getTime() : startMs + 60 * 60 * 1000;
    return { id: e.id, title: e.title, allDay: e.allDay, time: e.allDay ? "하루 종일" : hhmm(new Date(startMs).toISOString()), location: e.location || "", customer: e.customer ? e.customer.name || "" : "", from: "haegom", startMs, endMs };
  });

  const { events: linked, unread } = await outside(user);
  const theirs = (linked || [])
    .map((e) => {
      const startMs = Date.parse(e.start || "");
      if (Number.isNaN(startMs)) return null;
      const endMs = Date.parse(e.end || "") || startMs + 60 * 60 * 1000;
      const allDay = Boolean(e.allDay) || /^\d{4}-\d{2}-\d{2}$/.test(String(e.start || ""));
      return { id: "", title: String(e.title || e.summary || "(제목 없음)").slice(0, 120), allDay, time: allDay ? "하루 종일" : hhmm(e.start), location: String(e.location || "").slice(0, 120), customer: "", from: "linked", startMs, endMs };
    })
    .filter((e) => e && e.startMs < dayEnd.getTime() && e.endMs > dayStart.getTime());

  const events = [...own, ...theirs].sort((a, b) => Number(b.allDay) - Number(a.allDay) || a.startMs - b.startMs).slice(0, 12);

  const me = profile.get(user.username) || {};
  const name = me.callMe || user.displayName || user.username;
  const hello = `${today.hour < 11 ? "좋은 아침이에요" : today.hour < 18 ? "안녕하세요" : "늦게까지 수고 많으세요"}, ${name}.`;
  const lines = [events.length ? `오늘 일정은 ${events.length}개예요.` : "오늘은 잡힌 일정이 없어요."];
  const rest = offTomorrow(today);
  if (rest) lines.push(`내일은 ${rest}, 쉬는 날이에요.`);

  // 물어볼 것 — 해곰은 묻기만 한다. 단추를 누르면 그 말이 대화로 간다 (fill: 입력 칸에 채워 두고 사람이 마저 적는다)
  const asks = [];
  for (const e of events) {
    if (asks.length >= 2) break;
    if (e.allDay || e.location) continue;
    asks.push(
      e.from === "haegom"
        ? { text: `${e.time} '${e.title}' 에 장소가 없어요. 정할까요?`, button: "장소 정하기", prompt: `오늘 ${e.time} '${e.title}' 일정 장소를 `, fill: true }
        : { text: `${e.time} '${e.title}' 에 장소가 없어요.` }
    );
  }
  const pair = overlap(events);
  if (pair) asks.push({ text: `'${pair[0].title}' (${pair[0].time}) 와(과) '${pair[1].title}' (${pair[1].time}) 시간이 겹쳐요.`, ...(pair[1].from === "haegom" ? { button: "시간 옮기기", prompt: `오늘 '${pair[1].title}' 일정을 `, fill: true } : {}) });
  if (unread > 0) asks.push({ text: `안 읽은 메일이 ${unread}통 있어요. 정리해 드릴까요?`, button: "정리해 줘", prompt: "안 읽은 메일 정리해 줘" });

  const card = {
    day: today.ymd,
    hello,
    lines,
    events: events.map((e) => ({ time: e.time, title: e.title, location: e.location, customer: e.customer })),
    asks,
  };
  cache.set(user.username, { day: today.ymd, at: now.getTime(), card });
  return card;
}

/** 일정이 바뀌면 다음에 열 때 새로 만든다 */
const forget = (username) => (username ? cache.delete(username) : cache.clear());

module.exports = { morning, dismiss, isOn, setOn, removeOf, forget, _internals: { overlap, isWorkday, localParts, fromOutside } };
