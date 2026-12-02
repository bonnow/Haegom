// ==========================================
// 골든 데이터 점수판 (Golden data score board)
//
//   "예전에 이건 어떻게 풀었나" 의 답 품질은 모델이 아니라 여기 들어간 데이터가 정한다.
//   close_notes 가 "완료" 한 단어인 티켓을 천 건 모아봐야, 나오는 답은
//   "비슷한 사례가 있었고 해결되었습니다" 뿐이다.
//
//   그래서 한 건마다 0~100 점을 매기고, 관리자가 정한 기준점(threshold) 이상만 모은다.
//   기준·가중치·기준점은 모두 관리자 화면(Integrations › ServiceNow › Score board)에서 고친다.
//   여기 있는 값은 "아무것도 안 고쳤을 때" 의 출발점일 뿐이다.
//
//   점수 = Σ(가중치 × 항목점수 0~1) / Σ(가중치) × 100
//   가중치 합으로 나누므로, 가중치를 바꿔도 기준점 60 의 의미는 그대로 "평균 60% 충족" 이다.
// ==========================================

const DOC_KEY = "servicenow.golden.score";
const RUN_KEY = "servicenow.golden.lastRun";

// 내용 없이 닫은 티켓에 자주 적히는 말 (한국어·영어) — 회사마다 다르므로 화면에서 고칠 수 있다
const DEFAULT_PHRASES = [
  "resolved", "fixed", "done", "closed", "complete", "completed", "ok", "n/a", "na", "none", "test",
  "해결", "완료", "처리", "처리완료", "조치", "조치완료", "확인", "확인완료", "종료", "테스트",
];

// 해결 내용에서 "따라 할 수 있는 것" 의 흔적 — 하나 맞을 때마다 1 신호
const SIGNALS = [
  { key: "steps", label: "번호·목록으로 적은 단계", re: /(^|\n)\s*(\d+[.)]|[-*•])\s+\S/ },
  { key: "path", label: "경로·명령어", re: /(^|\s)([A-Za-z]:\\|\/[\w.-]+\/)|\b(sudo|systemctl|regedit|gpupdate|ipconfig|net\s+use|chmod|chown|powershell)\b/i },
  { key: "version", label: "버전·수치", re: /\bv?\d+\.\d+(\.\d+)?\b|\b\d+\s?(GB|MB|TB|%|건|회|분|시간|일)\b/i },
  { key: "action", label: "실제로 한 조치", re: /(재설치|재부팅|초기화|재시작|변경|설정|권한|배포|교체|승인|패치|업데이트|복구|삭제|추가|등록|해제|반영|적용|롤백)|\b(reinstall|reboot|restart|reset|configur|permission|deploy|replace|patch|updat|grant|revok|install|rollback|clear(ed)?\s+cache)\w*/i },
  { key: "cause", label: "원인", re: /(원인|때문|장애\s*지점|근본)|\b(root\s*cause|caused\s+by|due\s+to|because)\b/i },
  { key: "ref", label: "참조 번호(KB·CHG 등)", re: /\b(KB\d{4,}|INC\d{5,}|CHG\d{5,}|RITM\d{5,}|PRB\d{5,}|[A-Z]{2,}-\d{2,})\b/ },
];

// ------------------------------------------
// 기준 정의 — 화면은 이 목록을 그대로 그린다 (label/help 가 곧 설명문)
// ------------------------------------------
const CRITERIA = [
  {
    key: "resolutionDepth",
    label: "Resolution has substance",
    help: "How much was actually written in the close notes. One word teaches nobody anything.",
    weight: 30,
    tunables: [
      { key: "minChars", label: "No credit below", value: 25, min: 0, max: 500, unit: "characters" },
      { key: "fullChars", label: "Full credit at", value: 200, min: 40, max: 4000, unit: "characters" },
    ],
  },
  {
    key: "notBoilerplate",
    label: "Not a boilerplate close",
    help: "Close notes that are only a stock phrase score zero here, however long the ticket ran.",
    weight: 25,
    tunables: [],
    phrases: true, // 화면에서 문구 목록을 편집한다
  },
  {
    key: "actionableDetail",
    label: "Says what was actually done",
    help: "Looks for steps, commands, paths, versions, causes and reference numbers — the parts someone can repeat.",
    weight: 20,
    tunables: [{ key: "fullSignals", label: "Full credit at", value: 4, min: 1, max: 6, unit: "signals" }],
  },
  {
    key: "problemDescribed",
    label: "Problem is described",
    help: "A resolution without a symptom cannot be matched to the next person's symptom.",
    weight: 15,
    tunables: [{ key: "fullChars", label: "Full credit at", value: 80, min: 20, max: 2000, unit: "characters" }],
  },
  {
    key: "freshness",
    label: "Recently resolved",
    help: "Old fixes point at systems that may no longer exist. Tickets with no date are not penalised.",
    weight: 10,
    tunables: [
      { key: "freshDays", label: "Full credit within", value: 180, min: 7, max: 3650, unit: "days" },
      { key: "staleDays", label: "No credit after", value: 730, min: 30, max: 7300, unit: "days" },
    ],
  },
];

const DEFAULT_THRESHOLD = 60;
const DEFAULT_LIMIT = 1000;

function defaults() {
  const criteria = {};
  for (const c of CRITERIA) {
    const entry = { weight: c.weight };
    for (const t of c.tunables) entry[t.key] = t.value;
    if (c.phrases) entry.phrases = DEFAULT_PHRASES.slice();
    criteria[c.key] = entry;
  }
  return { threshold: DEFAULT_THRESHOLD, limit: DEFAULT_LIMIT, dedupe: true, criteria };
}

function clampInt(value, min, max, fallback) {
  const n = Math.round(Number(value));
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

// 화면에서 온 것이든 DB 에서 읽은 것이든, 쓰기 전에 여기를 통과한다 (범위 밖 값으로 점수가 깨지지 않게)
function normalize(input) {
  const raw = input && typeof input === "object" && !Array.isArray(input) ? input : {};
  const base = defaults();
  const out = {
    threshold: clampInt(raw.threshold, 0, 100, base.threshold),
    limit: clampInt(raw.limit, 50, 20000, base.limit),
    dedupe: raw.dedupe === undefined ? base.dedupe : raw.dedupe !== false,
    criteria: {},
  };
  const given = raw.criteria && typeof raw.criteria === "object" ? raw.criteria : {};
  for (const c of CRITERIA) {
    const from = given[c.key] && typeof given[c.key] === "object" ? given[c.key] : {};
    const entry = { weight: clampInt(from.weight, 0, 100, c.weight) };
    for (const t of c.tunables) entry[t.key] = clampInt(from[t.key], t.min, t.max, t.value);
    if (c.phrases) {
      const list = Array.isArray(from.phrases) ? from.phrases : base.criteria[c.key].phrases;
      const seen = new Set();
      entry.phrases = [];
      for (const p of list) {
        const word = String(p || "").trim().toLowerCase().slice(0, 60);
        if (!word || seen.has(word)) continue;
        seen.add(word);
        entry.phrases.push(word);
        if (entry.phrases.length >= 100) break;
      }
    }
    out.criteria[c.key] = entry;
  }
  // 모든 가중치를 0 으로 두면 점수가 의미를 잃는다 — 그때는 기본값으로 되돌린다
  if (!CRITERIA.some((c) => out.criteria[c.key].weight > 0)) {
    for (const c of CRITERIA) out.criteria[c.key].weight = c.weight;
  }
  // 최신성: "언제까지 만점" 이 "언제부터 0점" 보다 뒤면 계산이 뒤집힌다
  const fresh = out.criteria.freshness;
  if (fresh.staleDays <= fresh.freshDays) fresh.staleDays = fresh.freshDays + 30;
  const depth = out.criteria.resolutionDepth;
  if (depth.fullChars <= depth.minChars) depth.fullChars = depth.minChars + 40;
  return out;
}

function stripHtml(text) {
  return String(text || "").replace(/<[^>]*>/g, " ").replace(/&nbsp;/gi, " ").replace(/\s+/g, " ").trim();
}

function bareWord(text) {
  return String(text || "").toLowerCase().replace(/[\s.·\-_,!~()[\]:;'"]/g, "");
}

function isBoilerplate(text, phrases) {
  const bare = bareWord(text);
  if (!bare) return true;
  return (phrases || DEFAULT_PHRASES).some((w) => {
    const word = bareWord(w);
    if (!word) return false;
    return bare === word || bare === `${word}되었습니다` || bare === `${word}됨` || bare === `${word}했습니다` || bare === `${word}합니다` || bare === `${word}함`;
  });
}

function normalizeTitle(text) {
  return String(text || "").toLowerCase().replace(/[^a-z0-9가-힣]+/g, " ").trim();
}

function ramp(value, zeroAt, fullAt) {
  if (fullAt <= zeroAt) return value >= fullAt ? 1 : 0;
  if (value <= zeroAt) return 0;
  if (value >= fullAt) return 1;
  return (value - zeroAt) / (fullAt - zeroAt);
}

// 글자 수는 곧이곧대로 비례하지 않는다. 한국어 두 줄이 영어 다섯 줄만큼의 내용을 담는가 하면,
// 400 자짜리 로그 붙여넣기가 40 자짜리 원인 설명보다 나을 것도 없다.
// 그래서 앞부분을 후하게 쳐주는 곡선(√)을 쓴다 — "짧지만 내용 있는" 해결 노트가 손해 보지 않게.
function curve(fraction) {
  return Math.sqrt(Math.max(0, Math.min(1, fraction)));
}

function daysSince(value) {
  if (!value) return null;
  // ServiceNow 는 'YYYY-MM-DD HH:mm:ss' (UTC) 로 준다
  const text = String(value).trim().replace(" ", "T");
  const stamp = Date.parse(/[Z+]|-\d\d:\d\d$/.test(text) ? text : `${text}Z`);
  if (!Number.isFinite(stamp)) return null;
  return (Date.now() - stamp) / 86400000;
}

function countSignals(text) {
  const hits = [];
  for (const s of SIGNALS) if (s.re.test(text)) hits.push(s.key);
  return hits;
}

// ------------------------------------------
// 한 건 채점 — 화면에 "왜 이 점수인지" 를 그대로 보여줄 수 있게 항목별로 돌려준다
// ------------------------------------------
function scoreRecord(record, settings) {
  const cfg = settings && settings.criteria ? settings : normalize(settings);
  const c = cfg.criteria;
  const resolution = stripHtml(record && record.close_notes);
  const title = stripHtml(record && record.short_description);
  const description = stripHtml(record && record.description);
  const signals = countSignals(resolution);
  const age = daysSince((record && (record.closed_at || record.resolved_at || record.sys_updated_on)) || null);

  const fractions = {
    resolutionDepth: curve(ramp(resolution.length, c.resolutionDepth.minChars, c.resolutionDepth.fullChars)),
    notBoilerplate: isBoilerplate(resolution, c.notBoilerplate.phrases) ? 0 : 1,
    actionableDetail: Math.min(1, signals.length / Math.max(1, c.actionableDetail.fullSignals)),
    problemDescribed: ramp(`${title} ${description}`.trim().length, 0, c.problemDescribed.fullChars),
    freshness: age === null ? 1 : 1 - ramp(age, c.freshness.freshDays, c.freshness.staleDays),
  };

  let total = 0;
  let weightSum = 0;
  const parts = CRITERIA.map((def) => {
    const weight = c[def.key].weight;
    const fraction = Math.max(0, Math.min(1, fractions[def.key]));
    weightSum += weight;
    total += weight * fraction;
    return { key: def.key, label: def.label, weight, fraction, points: Math.round(weight * fraction * 10) / 10 };
  });

  return {
    score: weightSum ? Math.round((total / weightSum) * 100) : 0,
    parts,
    signals,
    dedupeKey: normalizeTitle(title),
  };
}

// ------------------------------------------
// 여러 건을 채점하고 기준점으로 나눈다 (동기화·미리보기 공용)
//   embed 를 주지 않으면 벡터는 만들지 않는다 → 미리보기는 임베딩 모델 없이도 돈다
// ------------------------------------------
function band(score) {
  return Math.min(4, Math.floor(score / 20));
}

const BAND_LABELS = ["0–19", "20–39", "40–59", "60–79", "80–100"];

function grade(records, settings) {
  const cfg = normalize(settings);
  const scored = [];
  const seen = new Set();
  const bands = [0, 0, 0, 0, 0];
  const zeros = {};
  const sums = {};
  for (const def of CRITERIA) {
    zeros[def.key] = 0;
    sums[def.key] = 0;
  }
  let belowThreshold = 0;
  let duplicate = 0;
  let scoreSum = 0;
  let min = null;
  let max = null;

  for (const record of records || []) {
    const result = scoreRecord(record, cfg);
    bands[band(result.score)] += 1;
    scoreSum += result.score;
    if (min === null || result.score < min) min = result.score;
    if (max === null || result.score > max) max = result.score;
    for (const part of result.parts) {
      sums[part.key] += part.fraction;
      if (part.fraction === 0) zeros[part.key] += 1;
    }
    if (result.score < cfg.threshold) {
      belowThreshold += 1;
      scored.push({ record, result, kept: false, reason: "belowThreshold" });
      continue;
    }
    if (cfg.dedupe && result.dedupeKey) {
      if (seen.has(result.dedupeKey)) {
        duplicate += 1;
        scored.push({ record, result, kept: false, reason: "duplicate" });
        continue;
      }
      seen.add(result.dedupeKey);
    }
    scored.push({ record, result, kept: true, reason: null });
  }

  const count = scored.length;
  const criteria = CRITERIA.map((def) => ({
    key: def.key,
    label: def.label,
    help: def.help,
    weight: cfg.criteria[def.key].weight,
    avg: count ? Math.round((sums[def.key] / count) * 100) : 0,
    zero: zeros[def.key],
  }));

  return {
    settings: cfg,
    scored,
    summary: {
      fetched: count,
      kept: scored.filter((s) => s.kept).length,
      threshold: cfg.threshold,
      dropped: { belowThreshold, duplicate },
      scores: { avg: count ? Math.round(scoreSum / count) : 0, min: min === null ? 0 : min, max: max === null ? 0 : max },
      bands: bands.map((n, i) => ({ label: BAND_LABELS[i], count: n })),
      criteria,
    },
  };
}

// 화면에 보여줄 예시 — 해결 내용(close notes) 본문은 담지 않는다 (관리자 화면에 티켓 내용을 흘리지 않기 위해)
function sample(entry) {
  return {
    number: (entry.record && entry.record.number) || "",
    title: stripHtml(entry.record && entry.record.short_description).slice(0, 120),
    score: entry.result.score,
    reason: entry.reason,
    parts: entry.result.parts.map((p) => ({ key: p.key, points: p.points, weight: p.weight })),
  };
}

function samples(scored, size = 5) {
  const kept = scored.filter((s) => s.kept).sort((a, b) => b.result.score - a.result.score);
  const missed = scored.filter((s) => s.reason === "belowThreshold").sort((a, b) => b.result.score - a.result.score);
  return {
    best: kept.slice(0, size).map(sample),
    nearMiss: missed.slice(0, size).map(sample), // 기준점 바로 아래 — 기준점을 내릴지 판단하는 재료
    weakest: kept.slice(-size).reverse().map(sample),
  };
}

// 화면이 폼을 그릴 수 있도록 기준 정의 자체를 내보낸다
function describe() {
  return {
    criteria: CRITERIA.map((c) => ({
      key: c.key,
      label: c.label,
      help: c.help,
      defaultWeight: c.weight,
      tunables: c.tunables.map((t) => ({ ...t })),
      phrases: !!c.phrases,
    })),
    signals: SIGNALS.map((s) => ({ key: s.key, label: s.label })),
    defaults: defaults(),
    bandLabels: BAND_LABELS.slice(),
  };
}

module.exports = {
  DOC_KEY,
  RUN_KEY,
  CRITERIA,
  DEFAULT_PHRASES,
  defaults,
  normalize,
  scoreRecord,
  grade,
  samples,
  describe,
  isBoilerplate,
  normalizeTitle,
  stripHtml,
};
