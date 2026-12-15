// ==========================================
// 쉬는 날 — 공휴일 달력 + 우리 회사가 따로 쉬는 날
//
//   공휴일은 해곰 안에 표로 들어 있다 (인터넷 없이도 안다). 나라가 해마다 발표하는 달력 기준(월력요항)에서 옮겼다.
//     · 2027년: 우주항공청 2027년 월력요항 (2026-06-29 발표). 노동절 · 제헌절이 공휴일에 들어갔다.
//     · 2028년: 지금 규정으로 계산한 날짜 (정식 발표는 2027년 중반) — 그때 다시 맞춘다.
//     · 표는 UNTIL 까지만 안다. 그 뒤는 "모른다" 이고, 모르는 날은 일하는 날로 본다.
//   갑자기 생기는 날(임시공휴일 · 선거일)은 표에 없다 → 관리자가 "회사 쉬는 날" 로 하루 넣으면 된다. 해곰을 업데이트하면 표도 새로 온다.
//   해곰이 바깥에 묻지 않는다 — 설치한 곳이 어디인지 알리지 않으려고.
//
//   사무실마다 다른 것 (db: app.holidays):
//     · work  — 공휴일에도 일한다 (5인 미만 사업장은 공휴일이 쉬는 날이 아닐 수 있다). 켜면 공휴일은 이름만 보이고 일하는 날로 친다.
//     · extra — 회사가 따로 쉬는 날 (창립기념일 · 임시공휴일 · 여름휴가). 관리자가 넣고 뺀다.
// ==========================================
const KEY = "app.holidays";
const UNTIL = "2028-12-31";
const MAX_EXTRA = 60;

const TABLE = {
  "2026-12-25": "성탄절",

  "2027-01-01": "새해 첫날",
  "2027-02-06": "설날 연휴",
  "2027-02-07": "설날",
  "2027-02-08": "설날 연휴",
  "2027-02-09": "대체공휴일 (설날)",
  "2027-03-01": "삼일절",
  "2027-05-01": "노동절",
  "2027-05-03": "대체공휴일 (노동절)",
  "2027-05-05": "어린이날",
  "2027-05-13": "부처님오신날",
  "2027-06-06": "현충일",
  "2027-07-17": "제헌절",
  "2027-07-19": "대체공휴일 (제헌절)",
  "2027-08-15": "광복절",
  "2027-08-16": "대체공휴일 (광복절)",
  "2027-09-14": "추석 연휴",
  "2027-09-15": "추석",
  "2027-09-16": "추석 연휴",
  "2027-10-03": "개천절",
  "2027-10-04": "대체공휴일 (개천절)",
  "2027-10-09": "한글날",
  "2027-10-11": "대체공휴일 (한글날)",
  "2027-12-25": "성탄절",
  "2027-12-27": "대체공휴일 (성탄절)",

  "2028-01-01": "새해 첫날",
  "2028-01-26": "설날 연휴",
  "2028-01-27": "설날",
  "2028-01-28": "설날 연휴",
  "2028-03-01": "삼일절",
  "2028-04-12": "국회의원 선거일",
  "2028-05-01": "노동절",
  "2028-05-02": "부처님오신날",
  "2028-05-05": "어린이날",
  "2028-06-06": "현충일",
  "2028-07-17": "제헌절",
  "2028-08-15": "광복절",
  "2028-10-02": "추석 연휴",
  "2028-10-03": "추석 · 개천절",
  "2028-10-04": "추석 연휴",
  "2028-10-05": "대체공휴일 (개천절)",
  "2028-10-09": "한글날",
  "2028-12-25": "성탄절",
};

class HolidayError extends Error {
  constructor(message) {
    super(message);
    this.status = 400;
  }
}

const docs = () => require("../db/documents");
const read = () => {
  const doc = docs().get(KEY, {}) || {};
  return { work: doc.work === true, extra: Array.isArray(doc.extra) ? doc.extra : [] };
};
const isYmd = (v) => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) && new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) === v;
const next = (ymd, days = 1) => new Date(Date.parse(`${ymd}T00:00:00Z`) + days * 86400000).toISOString().slice(0, 10);

/** 그날이 무슨 날인지. 아무 날도 아니면 null. off: 그날 이 사무실이 쉬는가 */
function of(ymd, settings = read()) {
  const mine = settings.extra.find((d) => d.date === ymd);
  if (mine) return { date: ymd, name: mine.name, kind: "office", off: true };
  const name = TABLE[ymd];
  if (name) return { date: ymd, name, kind: "public", off: !settings.work };
  return null;
}

/** 쉬는 날인가 (주말은 여기서 보지 않는다 — 부르는 쪽이 본다) */
const isOff = (ymd, settings) => Boolean((of(ymd, settings) || {}).off);

/** from ~ to (둘 다 포함) 사이의 날들 */
function between(from, to) {
  if (!isYmd(from) || !isYmd(to) || to < from) return [];
  const settings = read();
  const out = [];
  for (let day = from, n = 0; day <= to && n < 400; day = next(day), n += 1) {
    const hit = of(day, settings);
    if (hit) out.push(hit);
  }
  return out;
}

const settings = () => ({ ...read(), until: UNTIL });

async function setWork(work, { updatedBy } = {}) {
  await docs().mutate(KEY, (draft) => void (draft.work = Boolean(work)), { fallback: {}, updatedBy });
  return settings();
}

async function addExtra({ date, name } = {}, { updatedBy } = {}) {
  if (!isYmd(date)) throw new HolidayError("날짜를 다시 골라 주세요");
  const label = String(name || "").trim().slice(0, 30) || "회사 쉬는 날";
  if (read().extra.length >= MAX_EXTRA && !read().extra.some((d) => d.date === date)) throw new HolidayError(`회사 쉬는 날은 ${MAX_EXTRA}개까지 넣을 수 있어요. 지난 날을 빼 주세요`);
  await docs().mutate(
    KEY,
    (draft) => {
      const list = (Array.isArray(draft.extra) ? draft.extra : []).filter((d) => d && d.date !== date);
      list.push({ date, name: label });
      draft.extra = list.sort((a, b) => a.date.localeCompare(b.date));
    },
    { fallback: {}, updatedBy }
  );
  return settings();
}

async function removeExtra(date, { updatedBy } = {}) {
  await docs().mutate(KEY, (draft) => void (draft.extra = (Array.isArray(draft.extra) ? draft.extra : []).filter((d) => d && d.date !== date)), { fallback: {}, updatedBy });
  return settings();
}

module.exports = { of, isOff, between, settings, setWork, addExtra, removeExtra, HolidayError, UNTIL, _internals: { TABLE, isYmd, next } };
