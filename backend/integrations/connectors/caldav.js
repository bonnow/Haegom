// ==========================================
// 일정 (CalDAV) — 메일(IMAP)과 같은 계정 · 같은 비밀번호로 일정을 읽는다
//   메일 약속(IMAP/SMTP)에는 일정이 없어서, 일정을 여는 서비스에만 따로 붙는다 (connectors/mail.js 의 표에 caldav 가 있는 곳).
//   확인한 곳: 네이버 캘린더 (caldav.calendar.naver.com, 네이버 아이디 + 애플리케이션 비밀번호).
//   Google 캘린더는 비밀번호로는 안 된다 (OAuth 만 받는다) — "Google 로 로그인" 연결이 맡는다.
//
//   하는 일: ① 내 캘린더 목록 찾기 (PROPFIND 세 번) ② 기간 안의 일정 받기 (REPORT) ③ iCalendar 글을 읽어 정리.
//   반복 일정은 서버에 펼쳐 달라고 하고, 안 펼쳐 주면 흔한 규칙(매일 · 매주 · 매달 · 매년)만 여기서 펼친다.
// ==========================================
const { ConnectorError, clip } = require("../http");
const outbound = require("../../security/outbound");

const TIMEOUT_MS = 20 * 1000;
const MAX_CALENDARS = 12;

const plainTest = () => process.env.HAEGOM_MAIL_ALLOW_PLAIN === "1";

async function dav(url, { method, depth, body, user, pass }) {
  const target = new URL(url);
  const local = plainTest() && (target.hostname === "127.0.0.1" || target.hostname === "localhost");
  if (!local) {
    if (target.protocol !== "https:") throw new ConnectorError("일정 서버는 보안 연결(https)만 돼요.", { status: 400 });
    await outbound.check(target.toString(), { label: "일정 서버", publicOnly: true });
  }
  let res;
  try {
    res = await fetch(target, {
      method,
      headers: { Authorization: `Basic ${Buffer.from(`${user}:${pass}`).toString("base64")}`, "Content-Type": "application/xml; charset=utf-8", ...(depth != null ? { Depth: String(depth) } : {}) },
      body,
      redirect: "follow",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (err) {
    throw new ConnectorError("일정 서버에 연결하지 못했어요. 잠시 뒤에 다시 해 보세요.", { status: 502 });
  }
  if (res.status === 401 || res.status === 403) throw new ConnectorError("일정 서버가 로그인을 받아 주지 않았어요. 앱 비밀번호가 맞는지 확인해 주세요.", { status: 401 });
  if (res.status >= 400) throw new ConnectorError(`일정 서버에서 문제가 생겼어요 (${res.status}).`, { status: 502 });
  return { text: await res.text(), url: res.url || target.toString() };
}

// ---------- XML: 이름공간 접두사가 서버마다 달라서 (D: · d: · 없음) 이름만 보고 찾는다 ----------
const unxml = (s) => String(s).replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#13;/g, "\r").replace(/&#10;/g, "\n").replace(/&amp;/g, "&");
const inner = (xml, name) => {
  const m = new RegExp(`<(?:[\\w-]+:)?${name}(?:\\s[^>]*)?>([\\s\\S]*?)</(?:[\\w-]+:)?${name}>`, "i").exec(xml);
  return m ? m[1] : null;
};
const blocks = (xml, name) => [...xml.matchAll(new RegExp(`<(?:[\\w-]+:)?${name}(?:\\s[^>]*)?>([\\s\\S]*?)</(?:[\\w-]+:)?${name}>`, "gi"))].map((m) => m[1]);
const hrefIn = (xml, name) => {
  const box = inner(xml, name);
  const href = box && inner(box, "href");
  return href ? unxml(href).trim() : null;
};

const PROPFIND = (props) => `<?xml version="1.0" encoding="utf-8"?><d:propfind xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:prop>${props}</d:prop></d:propfind>`;

/** 내 캘린더 목록 [{ url, name }] */
async function findCalendars(base, auth) {
  const first = await dav(base, { method: "PROPFIND", depth: 0, body: PROPFIND("<d:current-user-principal/>"), ...auth });
  const principal = hrefIn(first.text, "current-user-principal");
  if (!principal) throw new ConnectorError("일정 서버에서 내 계정을 찾지 못했어요.", { status: 502 });
  const principalUrl = new URL(principal, first.url).toString();
  const second = await dav(principalUrl, { method: "PROPFIND", depth: 0, body: PROPFIND("<c:calendar-home-set/>"), ...auth });
  const home = hrefIn(second.text, "calendar-home-set");
  if (!home) throw new ConnectorError("일정 서버에서 내 캘린더 위치를 찾지 못했어요.", { status: 502 });
  const homeUrl = new URL(home, second.url).toString();
  const third = await dav(homeUrl, { method: "PROPFIND", depth: 1, body: PROPFIND("<d:resourcetype/><d:displayname/><c:supported-calendar-component-set/>"), ...auth });
  const out = [];
  for (const response of blocks(third.text, "response")) {
    const type = inner(response, "resourcetype") || "";
    if (!/<(?:[\w-]+:)?calendar[\s/>]/i.test(type)) continue;
    // 할 일(VTODO)만 담는 목록은 뺀다
    const comps = inner(response, "supported-calendar-component-set");
    if (comps && !/VEVENT/i.test(comps)) continue;
    const href = inner(response, "href");
    if (!href) continue;
    out.push({ url: new URL(unxml(href).trim(), third.url).toString(), name: unxml(inner(response, "displayname") || "").trim() || "캘린더" });
    if (out.length >= MAX_CALENDARS) break;
  }
  return out;
}

// ---------- iCalendar ----------
const stamp = (d) => d.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");

// 어떤 시간대의 "벽시계 시각" 이 UTC 로 언제인지. Intl 로 그 시간대의 차이를 구한다
function zonedToUtc(y, mo, d, h, mi, s, tz) {
  const guess = Date.UTC(y, mo - 1, d, h, mi, s);
  try {
    const parts = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }).formatToParts(new Date(guess));
    const get = (t) => Number(parts.find((p) => p.type === t).value);
    const shown = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"), get("second"));
    return new Date(guess - (shown - guess));
  } catch {
    return new Date(guess); // 모르는 시간대 — UTC 로 본다
  }
}

/** "DTSTART;TZID=Asia/Seoul:20261210T140000" 같은 줄의 값 → { date: Date, allDay } */
function parseWhen(params, value, fallbackTz) {
  const v = String(value || "").trim();
  const day = /^(\d{4})(\d{2})(\d{2})$/.exec(v);
  if (day || /VALUE=DATE(?!-)/i.test(params)) {
    const m = day || /^(\d{4})(\d{2})(\d{2})/.exec(v);
    if (!m) return null;
    return { date: new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])), allDay: true, ymd: `${m[1]}-${m[2]}-${m[3]}` };
  }
  const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z?)$/.exec(v);
  if (!m) return null;
  if (m[7] === "Z") return { date: new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6])), allDay: false };
  const tz = (/TZID=([^;:]+)/i.exec(params) || [])[1] || fallbackTz;
  return { date: zonedToUtc(+m[1], +m[2], +m[3], +m[4], +m[5], +m[6], tz), allDay: false };
}

const untext = (s) => String(s || "").replace(/\\n/gi, "\n").replace(/\\([,;\\])/g, "$1").trim();

function parseEvents(ics, fallbackTz) {
  // 긴 줄은 다음 줄 첫 칸을 띄워 잇는다 — 먼저 편다
  const lines = String(ics).replace(/\r\n/g, "\n").replace(/\n[ \t]/g, "").split("\n");
  const events = [];
  let cur = null;
  for (const line of lines) {
    if (/^BEGIN:VEVENT/i.test(line)) cur = {};
    else if (/^END:VEVENT/i.test(line)) {
      if (cur && cur.start) events.push(cur);
      cur = null;
    } else if (cur) {
      const m = /^([A-Za-z-]+)((?:;[^:]*)?):(.*)$/.exec(line);
      if (!m) continue;
      const [, key, params, value] = m;
      const k = key.toUpperCase();
      if (k === "SUMMARY") cur.title = untext(value);
      else if (k === "LOCATION") cur.location = untext(value);
      else if (k === "DTSTART") cur.start = parseWhen(params, value, fallbackTz);
      else if (k === "DTEND") cur.end = parseWhen(params, value, fallbackTz);
      else if (k === "RRULE") cur.rrule = value;
      else if (k === "RECURRENCE-ID") cur.override = true;
      else if (k === "STATUS") cur.status = value.trim().toUpperCase();
      else if (k === "UID") cur.uid = value.trim();
    }
  }
  return events.filter((e) => e.status !== "CANCELLED");
}

const DAY = 24 * 60 * 60 * 1000;
const WEEKDAYS = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"];

// 서버가 반복 일정을 펼쳐 주지 않았을 때 — 흔한 규칙만 펼친다. 모르는 규칙이면 첫 번만 둔다
function expand(event, from, to) {
  const start = event.start.date.getTime();
  const length = event.end ? event.end.date.getTime() - start : event.start.allDay ? DAY : 0;
  const one = (t) => ({ ...event, start: { ...event.start, date: new Date(t) }, end: { ...(event.end || event.start), date: new Date(t + length) } });
  if (!event.rrule) return start < to.getTime() && start + Math.max(length, 1) > from.getTime() ? [one(start)] : [];
  const rule = Object.fromEntries(event.rrule.split(";").map((p) => p.split("=")).filter((p) => p.length === 2).map(([k, v]) => [k.toUpperCase(), v]));
  const interval = Math.max(1, Number(rule.INTERVAL) || 1);
  const until = rule.UNTIL ? (parseWhen("", rule.UNTIL, "UTC") || {}).date : null;
  const count = rule.COUNT ? Number(rule.COUNT) : Infinity;
  const out = [];
  let made = 0;
  const push = (t) => {
    if (until && t > until.getTime() + DAY - 1) return false;
    made += 1;
    if (made > count) return false;
    if (t < to.getTime() && t + Math.max(length, 1) > from.getTime()) out.push(one(t));
    return t < to.getTime();
  };
  const base = new Date(start);
  if (rule.FREQ === "DAILY") {
    for (let t = start, i = 0; i < 4000 && push(t); i++, t += interval * DAY);
  } else if (rule.FREQ === "WEEKLY") {
    const days = (rule.BYDAY ? rule.BYDAY.split(",").map((d) => WEEKDAYS.indexOf(d.slice(-2))) : [base.getUTCDay()]).filter((d) => d >= 0).sort();
    const weekStart = start - base.getUTCDay() * DAY;
    outer: for (let w = 0; w < 600; w++) {
      for (const d of days) {
        const t = weekStart + w * interval * 7 * DAY + d * DAY;
        if (t < start) continue;
        if (!push(t)) break outer;
      }
    }
  } else if (rule.FREQ === "MONTHLY" && !rule.BYDAY) {
    for (let i = 0; i < 400; i++) {
      const d = new Date(base);
      d.setUTCMonth(base.getUTCMonth() + i * interval);
      if (d.getUTCDate() !== base.getUTCDate()) continue; // 31일이 없는 달은 건너뛴다
      if (!push(d.getTime())) break;
    }
  } else if (rule.FREQ === "YEARLY" && !rule.BYDAY) {
    for (let i = 0; i < 100; i++) {
      const d = new Date(base);
      d.setUTCFullYear(base.getUTCFullYear() + i * interval);
      if (!push(d.getTime())) break;
    }
  } else {
    push(start);
  }
  return out;
}

const REPORT = (from, to) =>
  `<?xml version="1.0" encoding="utf-8"?><c:calendar-query xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:prop><d:getetag/><c:calendar-data><c:expand start="${stamp(from)}" end="${stamp(to)}"/></c:calendar-data></d:prop><c:filter><c:comp-filter name="VCALENDAR"><c:comp-filter name="VEVENT"><c:time-range start="${stamp(from)}" end="${stamp(to)}"/></c:comp-filter></c:comp-filter></c:filter></c:calendar-query>`;

// 그 시간대의 시각을 "2026-12-10T14:00:00+09:00" 꼴로 — 사람이 읽을 때도, AI 가 읽을 때도 헷갈리지 않게
function localIso(date, tz) {
  const p = new Intl.DateTimeFormat("en-CA", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }).formatToParts(date);
  const get = (t) => p.find((x) => x.type === t).value;
  const shown = Date.UTC(+get("year"), +get("month") - 1, +get("day"), +get("hour"), +get("minute"), +get("second"));
  const off = Math.round((shown - date.getTime()) / 60000);
  const sign = off < 0 ? "-" : "+";
  const abs = Math.abs(off);
  return `${get("year")}-${get("month")}-${get("day")}T${get("hour")}:${get("minute")}:${get("second")}${sign}${String(Math.floor(abs / 60)).padStart(2, "0")}:${String(abs % 60).padStart(2, "0")}`;
}

function sortKey(event, tz) {
  const d = event.start.date;
  return event.start.allDay ? zonedToUtc(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate(), 0, 0, 0, tz).getTime() : d.getTime();
}

/**
 * 기간 안의 일정.
 * @param account { url, user, pass }  @param range { from: Date, to: Date }  @param tz 보여 줄 시간대 (예: Asia/Seoul)
 */
async function listEvents(account, { from, to, limit = 20, tz = "Asia/Seoul" }) {
  const auth = { user: account.user, pass: account.pass };
  const calendars = await findCalendars(account.url, auth);
  if (!calendars.length) return { calendars: [], events: [] };
  const all = [];
  for (const cal of calendars) {
    let text;
    try {
      ({ text } = await dav(cal.url, { method: "REPORT", depth: 1, body: REPORT(from, to), ...auth }));
    } catch (err) {
      if (err.status === 401) throw err;
      continue; // 한 캘린더가 말을 안 들어도 나머지는 보여 준다
    }
    for (const data of blocks(text, "calendar-data")) {
      for (const event of parseEvents(unxml(data), tz)) {
        for (const hit of expand(event, from, to)) all.push({ ...hit, calendar: cal.name });
      }
    }
  }
  // 반복 일정의 한 번만 고친 것(RECURRENCE-ID)과 원래 것이 같이 오면 겹친다 — 같은 일정 · 같은 시각은 하나만
  const seen = new Set();
  const events = all
    // 종일 일정은 그날 맨 앞에 — 날짜만 있는 일정은 UTC 0시로 읽히므로 보여 줄 시간대의 0시로 옮겨서 줄 세운다
    .sort((a, b) => sortKey(a, tz) - sortKey(b, tz))
    .filter((e) => {
      const key = `${e.uid || e.title}|${e.start.date.getTime()}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, limit)
    .map((e) => ({
      title: clip(e.title || "(제목 없음)", 200),
      start: e.start.allDay ? e.start.date.toISOString().slice(0, 10) : localIso(e.start.date, tz),
      end: e.end ? (e.start.allDay ? e.end.date.toISOString().slice(0, 10) : localIso(e.end.date, tz)) : "",
      allDay: e.start.allDay,
      ...(e.location ? { location: clip(e.location, 200) } : {}),
      calendar: e.calendar,
    }));
  return { calendars: calendars.map((c) => c.name), events };
}

module.exports = { listEvents, findCalendars, _internals: { parseEvents, expand, parseWhen, zonedToUtc, localIso } };
