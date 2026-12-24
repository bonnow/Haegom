// ==========================================
// 세금 달력 — 우리 회사에 해당하는 신고 · 납부 기한만 고른다 (챙김 장부 — agent/ledger.js)
//
//   사장님이 답하는 것은 세 가지뿐이다 (db: app.business)
//     type  — sole(개인사업자) | corp(법인)
//     staff — 직원이 있는가 (급여를 주는 사람이 있는가)
//     vat   — general(일반과세) | simple(간이과세). 법인은 늘 일반과세다
//
//   날짜는 법에 적힌 날이고, 그날이 토요일 · 일요일 · 공휴일이면 다음 평일로 밀린다 (국세기본법 제5조).
//   공휴일은 해곰 안의 표로 안다 (agent/holidays.js) — 표가 아는 해(UNTIL)까지만 밀린 날을 정확히 안다.
//
//   어디서 확인했나 (2026-12-24)
//     · 부가가치세 · 종합소득세 · 법인세 — 국세청 "신고납부기한" (https://www.nts.go.kr/nts/cm/cntnts/cntntsView.do?cntntsId=8649)
//     · 원천세 — 다음 달 10일. 개인 일반과세자의 부가세 예정고지(4월 · 10월), 종합소득세 중간예납(11월 30일), 법인세 중간예납(8월 31일) — 국세청 안내
//     · 4대보험료 — 다음 달 10일 (고용 · 산재: 보험료징수법 제16조의7. 국민연금 · 건강보험도 같은 날)
//   넣지 않은 것: 법인지방소득세, 지급명세서, 간이과세자 예정부과, 면세사업자 사업장현황신고 — 확인하지 못했거나 회사마다 달라서.
//   해곰은 날짜만 알린다. 얼마를 내는지, 우리 회사가 예외인지는 세무사가 안다 — 그래서 항목마다 그렇게 적는다.
// ==========================================
const holidays = require("./holidays");

const DAY = 24 * 60 * 60 * 1000;
const addDays = (ymd, days) => new Date(Date.parse(`${ymd}T00:00:00Z`) + days * DAY).toISOString().slice(0, 10);
const weekdayOf = (ymd) => new Date(`${ymd}T00:00:00Z`).getUTCDay();

const sole = (b) => b.type === "sole";
const corp = (b) => b.type === "corp";
const general = (b) => corp(b) || b.vat === "general";

const RULES = [
  { id: "vat-final", name: "부가가치세 확정 신고 · 납부", dates: ["01-25", "07-25"], who: general },
  { id: "vat-simple", name: "부가가치세 신고 · 납부 (간이과세자)", dates: ["01-25"], who: (b) => sole(b) && b.vat === "simple" },
  { id: "vat-pre-corp", name: "부가가치세 예정 신고 · 납부", dates: ["04-25", "10-25"], who: corp },
  { id: "vat-pre-sole", name: "부가가치세 예정고지 납부", dates: ["04-25", "10-25"], who: (b) => sole(b) && b.vat === "general", note: "세무서가 보낸 고지서가 있을 때만 내요." },
  { id: "income", name: "종합소득세 신고 · 납부", dates: ["05-31"], who: sole, note: "성실신고확인 대상이면 6월 30일까지예요." },
  { id: "income-mid", name: "종합소득세 중간예납", dates: ["11-30"], who: sole, note: "세무서가 보낸 고지서가 있을 때만 내요." },
  { id: "corp", name: "법인세 신고 · 납부", dates: ["03-31"], who: corp, note: "12월 결산 법인 기준이에요." },
  { id: "corp-mid", name: "법인세 중간예납", dates: ["08-31"], who: corp, note: "12월 결산 법인 기준이에요." },
  { id: "withholding", name: "원천세 신고 · 납부", monthly: 10, who: (b) => b.staff === true, note: "반기별 납부 승인을 받았다면 1월과 7월에만 내요." },
  { id: "insurance", name: "4대보험료 납부", monthly: 10, who: (b) => b.staff === true },
];

/** 그날이 토요일 · 일요일 · 공휴일이면 다음 평일로 (사무실이 공휴일에 일하는지와는 상관없다 — 나라의 달력으로 본다) */
function shift(ymd) {
  let day = ymd;
  for (let i = 0; i < 12 && ([0, 6].includes(weekdayOf(day)) || holidays._internals.TABLE[day]); i += 1) day = addDays(day, 1);
  return day;
}

const answered = (b) => Boolean(b && (b.type === "sole" || b.type === "corp") && typeof b.staff === "boolean" && (b.type === "corp" || b.vat === "general" || b.vat === "simple"));

/**
 * from 부터 days 일 안에 오는 기한 (우리 회사에 해당하는 것만, 가까운 것부터).
 * @returns {{ key, id, name, due, lawDate, note }[]}
 */
function upcoming(business, { from, days = 31 } = {}) {
  if (!answered(business)) return [];
  const until = addDays(from, days);
  const year = Number(from.slice(0, 4));
  const out = [];
  for (const rule of RULES) {
    if (!rule.who(business)) continue;
    const lawDates = [];
    for (const y of [year - 1, year, year + 1]) {
      if (rule.monthly) for (let m = 1; m <= 12; m += 1) lawDates.push(`${y}-${String(m).padStart(2, "0")}-${String(rule.monthly).padStart(2, "0")}`);
      else for (const md of rule.dates) lawDates.push(`${y}-${md}`);
    }
    for (const lawDate of lawDates) {
      const due = shift(lawDate);
      if (due < from || due > until) continue;
      out.push({ key: `tax:${rule.id}:${lawDate}`, id: rule.id, name: rule.name, due, lawDate, note: rule.note || "", monthly: Boolean(rule.monthly) });
    }
  }
  return out.sort((a, b) => a.due.localeCompare(b.due) || a.id.localeCompare(b.id));
}

module.exports = { upcoming, shift, answered, RULES, KNOWN_UNTIL: holidays.UNTIL };
