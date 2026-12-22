// ==========================================
// 해곰이 질문마다 어느 AI 에게 맡길지 정한다 (2026-12, docs/internal/big-picture.md › AI)
//
//   가진 AI 를 연결만 하면 여기서 정한다. 기본 AI (routes.chat) 는 AI 목록에서 고를 수 있다 (2026-12-21 주인 결정):
//     기본이 이 PC 의 모델이면 — 그 모델이 이 PC 의 답을 맡고, 아래 순서대로 버거운 일만 바깥으로 나간다
//     기본이 바깥 AI 면 — 그 AI 가 먼저 답한다 (밖으로 내보내면 안 되는 일은 그래도 이 PC 가 한다)
//     1. 질문을 가린다 — 간단한가 복잡한가 (규칙으로. 작은 AI 에게 물어보지 않는다: 틀려도 티가 안 나서)
//     2. 이 PC 의 AI 가 그 정도를 할 수 있는가 — 미리 재 둔 표로 (AI 가 스스로 판단하지 않는다)
//     3. 할 수 있으면 이 PC 먼저, 아니면 연결된 바깥 AI 먼저. 나머지는 실패했을 때 넘어갈 순서로 뒤에 둔다
//   실제로 넘어가는 일은 llm/gateway.js 가 한다 (연결 실패 · 모델 없음 → 다음, 빈 답 → agent/runner.js 의 사다리).
//
//   세부 설정에서 "직접 정하기" 로 바꾼 설치는 예전처럼 routes.chat 의 기본 · 예비 모델을 쓴다.
// ==========================================
const registry = require("./registry");

// 이 PC 에서 도는 모델이 어느 정도까지 해내는가.
//   2026-12-02 에 M3 Pro 18GB 로 한국어 사무 문제 20개를 잰 값에서 출발했다 (npm run bench:models):
//   gpt-oss:20b 20/20 (평균 6초), gemma4:12b 18/20 (평균 25초), llama3.2:3b 3/20.
//   0 = 다른 AI 가 없을 때만, 1 = 간단한 것, 2 = 보통까지, 3 = 복잡한 것까지
const LOCAL_ABILITY = [
  { match: /gpt-oss:120b/i, level: 3, note: "큰 모델" },
  { match: /gpt-oss/i, level: 2, note: "사무 문제 46/50 (2026-12-21) — 새로 권하지는 않는다" },
  // 2026-12-21 · M5 Pro 48GB · 50문제: gemma4:26b 48/50 (평균 4.2초) · qwen3.5:27b 49/50 (10.4초)
  { match: /gemma4:(26|31)b|qwen3\.5:27b/i, level: 2, note: "사무 문제 48/50 이상" },
  { match: /gemma4:(12|27)b|gemma3:27b|mistral-small|qwen3:(14|30|32)b/i, level: 1, note: "되지만 느리다" },
  { match: /./, level: 0, note: "한국어가 약하다" },
];

const LEVEL_NAMES = ["간단", "보통", "복잡", "아주 복잡"];

function localAbility(modelName) {
  const hit = LOCAL_ABILITY.find((row) => row.match.test(String(modelName || "")));
  return hit ? hit.level : 0;
}

// 바깥 AI 모델의 급 — 복잡한 일에는 좋은 쪽, 간단한 일에는 싼 쪽을 먼저 (급은 llm/tiers.js 한 곳에서 정한다)
const tiers = require("./tiers");

// ------------------------------------------
// 질문 가리기
// ------------------------------------------
const HEAVY_WORDS =
  /(보고서|분석|비교|검토|기획|전략|계획서|제안서|초안|요약해|정리해|번역|작성해|써\s?줘|써\s?주세요|만들어\s?줘|장단점|원인|왜\s?그런|코드|수식|계산해|report|analy[sz]e|compare|review|draft|summari[sz]e|translate|write|plan|strategy|pros and cons|explain why)/i;

// 지금 바깥 세상의 일 — AI 가 외워 둔 것으로는 답할 수 없고 인터넷에서 찾아봐야 한다.
//   "오늘" 만으로는 고르지 않는다 ("오늘 내 일정" 은 회사 도구의 일이다). 바깥 주제 낱말이 있어야 한다.
const FRESH_WORDS =
  /(날씨|기온|비\s?와|비\s?오|눈\s?와|미세\s?먼지|태풍|뉴스|속보|환율|주가|주식|시세|코스피|코스닥|금리|유가|기름값|물가|경기\s?결과|스코어|몇\s?대\s?몇|개봉|공휴일|최저\s?임금|weather|forecast|temperature|news|exchange rate|stock price|share price|interest rate|score)/i;
const SEARCH_WORDS = /(검색해|찾아\s?봐|찾아\s?줘|인터넷에서|웹에서|최신\s?(소식|정보|버전)|요즘\s?(나온|뜨는)|search the web|look it up|google it)/i;

function needsFreshInfo(question) {
  const q = String(question || "");
  if (SEARCH_WORDS.test(q)) return { needsWeb: true, why: "찾아봐 달라고 함" };
  if (FRESH_WORDS.test(q)) return { needsWeb: true, why: "지금 바깥 세상의 일" };
  return { needsWeb: false, why: null };
}

function textOf(message) {
  return typeof message.content === "string" ? message.content : "";
}

/**
 * @returns {{ level: number, label: string, reasons: string[] }}
 */
function assess(question, messages = []) {
  const q = String(question || "");
  const reasons = [];
  let level = 0;

  if (q.length > 2000) {
    level += 2;
    reasons.push("아주 긴 질문");
  } else if (q.length > 600) {
    level += 1;
    reasons.push("긴 질문");
  }
  if (HEAVY_WORDS.test(q)) {
    level += 1;
    reasons.push("쓰기 · 분석 · 정리 같은 일");
  }
  const listed = q.split(/\n/).filter((line) => /^\s*(\d+[.)]|[-*•])\s+/.test(line)).length;
  const asks = (q.match(/[?？]/g) || []).length;
  if (listed >= 3 || asks >= 3) {
    level += 1;
    reasons.push("여러 가지를 한꺼번에");
  }
  const total = messages.reduce((sum, m) => sum + textOf(m).length, 0);
  if (total > 15000) {
    level += 1;
    reasons.push("긴 대화");
  }
  level = Math.min(level, 3);
  const fresh = needsFreshInfo(q);
  if (fresh.needsWeb) reasons.push(`인터넷이 필요 (${fresh.why})`);
  return { level, label: LEVEL_NAMES[level], reasons, needsWeb: fresh.needsWeb };
}

// ------------------------------------------
// 후보
// ------------------------------------------
function routingMode(data) {
  return data && data.routing && data.routing.mode === "fixed" ? "fixed" : "auto";
}

function chatCandidates(data) {
  return data.models
    .filter((m) => m.capabilities.includes("chat"))
    .map((model) => {
      const connection = data.connections.find((c) => c.id === model.connectionId);
      if (!connection) return null;
      const external = registry.isExternal(connection);
      return { model, connection, external, ability: external ? null : localAbility(model.model) };
    })
    .filter(Boolean);
}

function externalRank(candidate, level, preferredId) {
  const name = candidate.model.model;
  let score = tiers.rank(name, level);
  if (candidate.model.id === preferredId) score += 0.5; // 같은 급이면 관리자가 마지막에 연결한 것
  return score;
}

/** 화면 · 기록에 쓸 이름: 이 PC 의 AI 는 하나로, 바깥 AI 는 연결 이름으로 */
function describe(candidate) {
  if (!candidate) return null;
  const where = candidate.external ? "external" : "local";
  const connectionName = String(candidate.connection.name || "").replace(/\s*\(.*\)\s*$/, "");
  return {
    modelId: candidate.model.id,
    where,
    name: where === "local" ? "이 PC 의 AI" : connectionName || candidate.model.displayName || candidate.model.model,
    model: candidate.model.displayName || candidate.model.model,
  };
}

/**
 * 이번 질문을 맡길 순서.
 * @param {{ question: string, messages?: object[], localOnly?: boolean }} input
 * @returns {{ mode, order: string[], first, level, label, reasons, why }}
 */
function plan({ question, messages = [], localOnly = false, steps = null, plannerId = null, pick = null } = {}) {
  if (!registry.registryExists()) return { mode: "auto", order: [], first: null, level: 0, label: LEVEL_NAMES[0], reasons: [], why: "no_registry" };
  const data = registry.readRegistry();
  const mode = routingMode(data);
  const preferredId = data.routes.chat && data.routes.chat.modelId;
  const all = chatCandidates(data);
  const byId = (id) => all.find((c) => c.model.id === id);
  const judged = assess(question, messages);

  if (mode === "fixed") {
    const order = [preferredId, data.routes.chat && data.routes.chat.fallbackModelId].filter((id) => id && byId(id));
    return { mode, order, first: describe(byId(order[0])), ...judged, why: "fixed" };
  }

  // 이 PC 의 AI: 가장 잘하는 것 하나만 (같은 엔진에 여러 개를 줄줄이 시키면 기다리기만 길어진다)
  const locals = all
    .filter((c) => !c.external)
    .sort((a, b) => b.ability - a.ability || Number(b.model.id === preferredId) - Number(a.model.id === preferredId));
  // 작업 반장이 있는 설치에서는 이 PC 의 답도 반장 모델이 한다 (반장이 이번에 실패했어도) — 모델 두 개를 번갈아 올리면 그때마다 수십 초가 든다
  //   단, 주인이 기본 AI 로 이 PC 의 모델을 직접 골라 두었으면(routing.defaultModelId) 그 모델이 답한다
  const preferred = byId(data.routing && data.routing.defaultModelId) || null;
  const local = (preferred && !preferred.external && preferred) || (plannerId && locals.find((c) => c.model.id === plannerId)) || locals[0] || null;
  const defaultOutside = preferred && preferred.external ? preferred.connection.id : null;
  const externals = all
    .filter((c) => c.external)
    .sort(
      (a, b) =>
        Number(b.connection.id === defaultOutside) - Number(a.connection.id === defaultOutside) ||
        externalRank(b, judged.level, preferredId) - externalRank(a, judged.level, preferredId)
    );

  let ordered;
  let why;
  if (localOnly) {
    ordered = local ? [local] : [];
    why = "local_only";
  } else if (!local) {
    ordered = externals;
    why = "no_local";
  } else if (!externals.length) {
    ordered = [local];
    why = "no_external";
  } else if (pick && byId(pick)) {
    // 사람이 이번 질문에 쓸 두뇌를 직접 골랐다 (대화창의 두뇌 고르기, 2026-12-22) — 그 두뇌가 먼저다.
    //   바깥 AI 를 골랐으면 이 PC 의 두뇌를 건너뛴다. 고른 두뇌가 실패하면 나머지가 평소 순서로 받는다
    const chosen = byId(pick);
    if (Array.isArray(steps) && steps.some((s) => s.tool === "web_search")) judged.needsWeb = true;
    const rest = [...externals, ...(local ? [local] : [])].filter((c) => c.model.id !== chosen.model.id);
    ordered = [chosen, ...(chosen.external ? rest : [...rest.filter((c) => c.external)])];
    why = "picked";
  } else if (defaultOutside) {
    // 기본 AI 가 바깥 AI — 그 AI 가 먼저 (간단한 일에는 싼 모델, 어려운 일에는 좋은 모델), 이 PC 는 인터넷이 끊겼을 때를 위해 맨 뒤
    if (Array.isArray(steps) && steps.some((s) => s.tool === "web_search")) judged.needsWeb = true;
    ordered = [...externals, local];
    why = "default_outside";
  } else if (Array.isArray(steps) && steps.length) {
    // 작업 반장이 짠 순서 (llm/planner.js) — 필요한 것이 어디에 있는지로 나눈다.
    //   생각 · 글쓰기, 인터넷, 여러 단계 → 바깥 AI 먼저. 인사나 회사 도구 하나 보고 전하는 일 → 이 PC 먼저
    const kinds = steps.map((s) => s.tool);
    if (kinds.includes("web_search")) judged.needsWeb = true;
    // "매주 경제 뉴스 보내 줘" 는 지금 찾아볼 일이 아니다 — 등록만 한다 (찾아보는 것은 그때 가서)
    if (kinds.length && kinds.every((k) => k === "routine")) judged.needsWeb = false;
    // 반복 작업 등록(routine)도 바깥 AI 가 한다 — 할 일 · 때 · 받는 사람을 정확히 받아 적어야 한다
    const outside = kinds.includes("think") || kinds.includes("web_search") || kinds.includes("routine") || judged.needsWeb || steps.length >= 3;
    ordered = outside ? [...externals, local] : [local, ...externals];
    why = outside ? "plan_outside" : "plan_local";
  } else if (judged.needsWeb && local.ability < 3) {
    // 인터넷에서 찾아봐야 하는 질문 — 작은 AI 는 검색을 부르지 않고 외워 둔 것으로 답해 버리는 일이 잦다 (실제: 퍼스 날씨에 계절을 틀린 평년 기온).
    // 검색을 확실히 부르는 바깥 AI 먼저
    ordered = [...externals, local];
    why = "needs_web";
  } else if (local.ability >= 1 && judged.level <= local.ability - 1) {
    // 이 PC 가 해낼 수 있는 정도 — 먼저 시키고, 안 되면 바깥으로
    ordered = [local, ...externals];
    why = "local_can";
  } else {
    // 이 PC 에는 버거운 일 — 바깥 먼저. 인터넷이 끊겼을 때를 위해 이 PC 를 맨 뒤에 둔다
    ordered = [...externals, local];
    why = local.ability === 0 ? "local_weak" : "too_hard_for_local";
  }
  const order = ordered.map((c) => c.model.id);
  return { mode, order, first: describe(ordered[0]), ...judged, why };
}

/** 모델 id 로 "누가 답했는지" */
function answeredBy(modelId) {
  if (!modelId || !registry.registryExists()) return null;
  const data = registry.readRegistry();
  return describe(chatCandidates(data).find((c) => c.model.id === modelId) || null);
}

module.exports = { plan, assess, answeredBy, localAbility, routingMode, needsFreshInfo, LOCAL_ABILITY };
