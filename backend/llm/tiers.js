// ==========================================
// 바깥 AI 모델의 급 — 한 곳에서 정한다 (2026-12-22)
//   해곰은 간단한 일에는 싼 모델을, 어려운 일에는 좋은 모델을 먼저 부른다 (llm/router.js).
//   예전에는 이름에 mini · flash 가 들어 있는지로 가렸는데, 회사들이 이름을 바꾸면 못 알아봤다
//   (OpenAI 6 세대는 luna · terra · sol · astra — mini 도 nano 도 없다).
//   새 모델이 나오면 여기에 한 줄만 넣는다. 가격은 2026-12-22 에 각 회사 공식 가격표에서 확인한 것 (100만 토큰당 입력/출력 달러).
//
//     fast  — 싼 급:   Claude Haiku 5.5 0.10/0.50 · gpt-6-luna 0.10/0.50 · Gemini Flash-Lite 0.25/1.50
//     mid   — 중간:    gpt-6.1-terra 1/5 · Gemini Flash 1.50/9
//     smart — 좋은 급: Claude Sonnet 5.5 2/10 · gpt-6.2-sol 2/10 · Gemini Pro 2/12
//     top   — 가장 비싼 급 (해곰이 알아서 고르지는 않는다): Opus · Fable · gpt-6.3-astra
//
//   한국어 사무 문제 50개로 잰 값 (npm run bench:models, 2026-12-22):
//     Claude Sonnet 5.5 50/50 · 평균 2.3초 · 50문제에 약 0.21달러
//     Claude Haiku 5.5  48/50 · 평균 1.6초 · 50문제에 약 0.01달러 (Sonnet 의 20분의 1)
//     ChatGPT · Gemini 는 아직 재지 못했다 (키가 없다)
// ==========================================
const TABLE = [
  // Anthropic
  [/haiku/i, "fast"],
  [/sonnet/i, "smart"],
  [/opus|fable|mythos/i, "top"],
  // OpenAI — 6 세대
  [/^gpt-[\d.]+-luna/i, "fast"],
  [/^gpt-[\d.]+-terra/i, "mid"],
  [/^gpt-[\d.]+-sol/i, "smart"],
  [/^gpt-[\d.]+-astra/i, "top"],
  // OpenAI — 예전 이름
  [/^gpt-[\w.]+-(mini|nano)\b/i, "fast"],
  [/^gpt-[\w.]+-pro\b/i, "top"],
  [/^gpt-[\d.]+$|^gpt-4o$/i, "smart"],
  // Google
  [/^gemini-.*flash-lite/i, "fast"],
  [/^gemini-.*flash/i, "mid"],
  [/^gemini-.*pro/i, "smart"],
  // xAI
  [/^grok-.*(fast|mini)/i, "fast"],
  [/^grok-[\d.]+$/i, "smart"],
];

/** @returns {"fast"|"mid"|"smart"|"top"|null} 모르는 이름은 null — 짐작하지 않는다 */
function gradeOf(modelName) {
  const hit = TABLE.find(([re]) => re.test(String(modelName || "")));
  return hit ? hit[1] : null;
}

/** 간단한 일에 쓸 만큼 싼가 (싼 급 · 중간 급) */
const isCheap = (modelName) => ["fast", "mid"].includes(gradeOf(modelName));

/**
 * 일의 어려움에 따라 어느 모델을 먼저 부를지 — 점수가 높을수록 먼저
 *   어려운 일(level 2 이상): 좋은 급 > 가장 비싼 급 > 중간 > 싼 급
 *   그 밖: 싼 급 > 중간 > 좋은 급 > 가장 비싼 급
 */
function rank(modelName, level) {
  const grade = gradeOf(modelName);
  const hard = { smart: 2, top: 1.5, mid: 1, fast: 0 };
  const easy = { fast: 2, mid: 1.5, smart: 0.5, top: 0 };
  const table = level >= 2 ? hard : easy;
  return grade ? table[grade] : 1;
}

module.exports = { gradeOf, isCheap, rank };
