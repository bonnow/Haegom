// ==========================================
// 골든 데이터 점수판 자가진단:  npm run golden:check
//
//   점수 기준이 바뀌면 "어떤 티켓이 학습 재료로 들어가는지" 가 바뀐다.
//   좋은 해결 노트가 떨어지거나 "완료" 한 단어가 통과하면 어시스턴트 답변이 같이 나빠지므로
//   여기서 실제 모양의 티켓으로 확인한다.
// ==========================================
const g = require("./goldenScore");

let pass = 0;
const fails = [];

function check(name, fn) {
  try {
    const result = fn();
    if (result === true) { pass += 1; return; }
    fails.push(`${name} — ${result || "false"}`);
  } catch (err) {
    fails.push(`${name} — ${err.message}`);
  }
}

const eq = (a, b, what) => (a === b ? true : `${what}: ${JSON.stringify(a)} ≠ ${JSON.stringify(b)}`);

// 실제 상담 기록에 가까운 표본 -----------------------------------------
const GOOD_KO = {
  number: "INC0010035",
  short_description: "회의실 프린터 인쇄 안됨",
  description: "3층 회의실 프린터에서 문서가 출력되지 않습니다. 인쇄 대기열에만 쌓이고 진행되지 않습니다.",
  close_notes: "원인은 Print Spooler 서비스 중단이었습니다. 1) 서비스 재시작 2) 사용자 PC 재부팅 3) 프린터 드라이버 v3.2.1 재설치 후 정상 출력 확인.",
  sys_updated_on: "2026-09-01 10:00:00",
};
const GOOD_EN = {
  number: "INC0010036",
  short_description: "VPN disconnects every few minutes",
  description: "Remote users on the Seoul office VPN lose the tunnel roughly every 4 minutes.",
  close_notes: "Root cause was an MTU mismatch on the new firewall. Set the tunnel MTU to 1400 with 'set vpn ipsec mtu 1400', reloaded the peer and confirmed a 2 hour stable session.",
  sys_updated_on: "2026-08-20 03:00:00",
};
const BOILER = { number: "INC0010037", short_description: "메일 안됨", description: "메일이 오지 않습니다.", close_notes: "완료", sys_updated_on: "2026-09-10 10:00:00" };
const BOILER_EN = { number: "INC0010038", short_description: "Laptop slow", description: "Laptop is slow.", close_notes: "Resolved.", sys_updated_on: "2026-09-10 10:00:00" };
const STALE = { ...GOOD_KO, number: "INC0009000", sys_updated_on: "2019-01-05 10:00:00" };
const HTMLY = { ...GOOD_KO, number: "INC0010039", close_notes: `<p>${GOOD_KO.close_notes}</p>` };

// 1~5: 기본값과 정규화 ---------------------------------------------------
check("defaults have every criterion", () => {
  const d = g.defaults();
  return g.CRITERIA.every((c) => d.criteria[c.key] && typeof d.criteria[c.key].weight === "number") || "missing criterion";
});
check("default weights add up to 100", () => eq(g.CRITERIA.reduce((n, c) => n + c.weight, 0), 100, "sum"));
check("normalize clamps a silly weight and threshold", () => {
  const n = g.normalize({ threshold: 500, criteria: { resolutionDepth: { weight: 999 } } });
  return eq(n.threshold, 100, "threshold") === true && eq(n.criteria.resolutionDepth.weight, 100, "weight") === true ? true : "not clamped";
});
check("all-zero weights fall back to defaults", () => {
  const zeroed = {};
  for (const c of g.CRITERIA) zeroed[c.key] = { weight: 0 };
  const n = g.normalize({ criteria: zeroed });
  return eq(n.criteria.notBoilerplate.weight, 25, "weight");
});
check("stale day must come after fresh day", () => {
  const n = g.normalize({ criteria: { freshness: { freshDays: 400, staleDays: 100 } } });
  return n.criteria.freshness.staleDays > n.criteria.freshness.freshDays || "stale <= fresh";
});
check("phrases are trimmed, lowercased and de-duplicated", () => {
  const n = g.normalize({ criteria: { notBoilerplate: { phrases: [" Done ", "done", "", "DONE", "처리"] } } });
  return eq(JSON.stringify(n.criteria.notBoilerplate.phrases), JSON.stringify(["done", "처리"]), "phrases");
});
check("garbage input still yields a usable setting", () => {
  const n = g.normalize("nonsense");
  return eq(n.threshold, 60, "threshold");
});

// 8~14: 채점 -------------------------------------------------------------
check("a well-worked Korean ticket scores high", () => {
  const s = g.scoreRecord(GOOD_KO).score;
  return s >= 70 || `scored ${s}`;
});
check("a well-worked English ticket scores high", () => {
  const s = g.scoreRecord(GOOD_EN).score;
  return s >= 70 || `scored ${s}`;
});
check("'완료' alone scores far below the default threshold", () => {
  const s = g.scoreRecord(BOILER).score;
  return s <= 25 || `scored ${s}`;
});
check("'Resolved.' alone scores far below the default threshold", () => {
  const s = g.scoreRecord(BOILER_EN).score;
  return s <= 25 || `scored ${s}`;
});
check("an old ticket loses only the freshness points", () => {
  const fresh = g.scoreRecord(GOOD_KO);
  const old = g.scoreRecord(STALE);
  if (old.score >= fresh.score) return "old ticket did not lose points";
  const same = fresh.parts.filter((p) => p.key !== "freshness").every((p, i) => p.points === old.parts.filter((q) => q.key !== "freshness")[i].points);
  return same || "a criterion other than freshness changed";
});
check("no date is not punished", () => {
  const s = g.scoreRecord({ ...GOOD_KO, sys_updated_on: "" });
  return eq(s.parts.find((p) => p.key === "freshness").fraction, 1, "freshness");
});
check("HTML close notes score the same as plain text", () => eq(g.scoreRecord(HTMLY).score, g.scoreRecord(GOOD_KO).score, "score"));
check("a score never leaves 0–100", () => {
  const all = [GOOD_KO, GOOD_EN, BOILER, STALE, HTMLY, {}].map((r) => g.scoreRecord(r).score);
  return all.every((s) => s >= 0 && s <= 100) || `out of range: ${all}`;
});
check("an empty record does not throw and scores low", () => {
  const s = g.scoreRecord({}).score;
  return s <= 15 || `scored ${s}`;
});

// 17~23: 묶음 채점 -------------------------------------------------------
const BATCH = [GOOD_KO, GOOD_EN, BOILER, BOILER_EN, STALE];

check("the threshold decides what is kept", () => {
  const strict = g.grade(BATCH, { threshold: 95, dedupe: false }).summary;
  const loose = g.grade(BATCH, { threshold: 0, dedupe: false }).summary;
  return (strict.kept < loose.kept && loose.kept === BATCH.length) || `strict ${strict.kept} loose ${loose.kept}`;
});
check("the default threshold keeps the good ones and drops the boilerplate", () => {
  const graded = g.grade(BATCH, {});
  const kept = graded.scored.filter((s) => s.kept).map((s) => s.record.number);
  return (kept.includes("INC0010035") && kept.includes("INC0010036") && !kept.includes("INC0010037") && !kept.includes("INC0010038")) || `kept ${kept.join(",")}`;
});
check("repeat symptoms collapse to one when dedupe is on", () => {
  const twice = [GOOD_KO, { ...GOOD_KO, number: "INC0010040" }];
  const on = g.grade(twice, { dedupe: true }).summary;
  const off = g.grade(twice, { dedupe: false }).summary;
  return (on.kept === 1 && on.dropped.duplicate === 1 && off.kept === 2) || `on ${on.kept} off ${off.kept}`;
});
check("every fetched record lands in exactly one band", () => {
  const s = g.grade(BATCH, {}).summary;
  return eq(s.bands.reduce((n, b) => n + b.count, 0), s.fetched, "band total");
});
check("kept + dropped adds up", () => {
  const s = g.grade(BATCH, {}).summary;
  return eq(s.kept + s.dropped.belowThreshold + s.dropped.duplicate, s.fetched, "total");
});
check("the report says how each criterion did", () => {
  const s = g.grade(BATCH, {}).summary;
  const boiler = s.criteria.find((c) => c.key === "notBoilerplate");
  return (boiler && boiler.zero === 2 && boiler.avg >= 0 && boiler.avg <= 100) || `zero ${boiler && boiler.zero}`;
});
check("zero weight removes a criterion's influence", () => {
  const withIt = g.scoreRecord(STALE, g.normalize({})).score;
  const without = g.scoreRecord(STALE, g.normalize({ criteria: { freshness: { weight: 0 } } })).score;
  return without > withIt || `${without} <= ${withIt}`;
});
check("an empty batch does not divide by zero", () => {
  const s = g.grade([], {}).summary;
  return eq(s.fetched, 0, "fetched") === true && eq(s.scores.avg, 0, "avg") === true ? true : "bad empty summary";
});

// 24~27: 화면에 넘기는 것 -------------------------------------------------
check("samples never carry the close notes", () => {
  const graded = g.grade(BATCH, {});
  const blob = JSON.stringify(g.samples(graded.scored));
  return (!blob.includes("Print Spooler") && !blob.includes("MTU")) || "resolution text leaked into the admin screen";
});
check("near misses are the ones closest to the threshold first", () => {
  const graded = g.grade(BATCH, { threshold: 100 });
  const near = g.samples(graded.scored).nearMiss;
  return near.length > 1 ? near.every((s, i) => i === 0 || near[i - 1].score >= s.score) || "not sorted" : true;
});
check("describe() gives the screen everything it must draw", () => {
  const d = g.describe();
  return (d.criteria.length === g.CRITERIA.length && d.criteria.every((c) => c.label && c.help) && d.signals.length > 0 && d.bandLabels.length === 5) || "incomplete definition";
});
check("describe() is a copy — editing it cannot change the rules", () => {
  const d = g.describe();
  d.criteria[0].defaultWeight = 1;
  return eq(g.describe().criteria[0].defaultWeight, g.CRITERIA[0].weight, "weight");
});

// 28~30: 보조 함수 -------------------------------------------------------
check("boilerplate list covers the usual closings", () => {
  const words = ["완료", "처리완료", "해결되었습니다", "resolved", "Fixed.", "n/a", "-", "  "];
  const missed = words.filter((w) => !g.isBoilerplate(w, g.DEFAULT_PHRASES));
  return missed.length === 0 || `not caught: ${missed.join(", ")}`;
});
check("a real resolution is not mistaken for boilerplate", () => {
  return !g.isBoilerplate(GOOD_KO.close_notes, g.DEFAULT_PHRASES) || "real resolution flagged as boilerplate";
});
check("titles that differ only in punctuation dedupe together", () =>
  eq(g.normalizeTitle("프린터 인쇄 안됨!!"), g.normalizeTitle("프린터   인쇄 안됨"), "key"));

// ------------------------------------------------------------------------
console.log(`\n골든 데이터 점수 기준: ${pass}/${pass + fails.length} 통과`);
if (fails.length) {
  for (const f of fails) console.error("  ✗", f);
  process.exitCode = 1;
} else {
  const demo = g.grade([GOOD_KO, GOOD_EN, BOILER, BOILER_EN, STALE], {}).summary;
  console.log(`  표본 5건 → ${demo.kept}건 통과 (평균 ${demo.scores.avg}점, 기준점 ${demo.threshold}점)`);
}
