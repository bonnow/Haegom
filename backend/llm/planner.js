// ==========================================
// 작업 반장: 질문을 풀려면 무엇을 어디서 가져와야 하는지 순서를 짠다 (2026-12-04, docs/internal/big-picture.md › AI)
//
//   이 PC 의 AI 는 답을 쓰는 AI 가 아니라 일을 나눠 맡기는 AI 다.
//     회사 안 정보 → 연결한 업무 도구 / 바깥 최신 정보 → 인터넷 검색 / 생각 · 글쓰기 → 연결한 바깥 AI / 인사 → 바로 답
//   "어려운가 쉬운가" 가 아니라 "필요한 것이 어디에 있는가" 로 나눈다 — 정해진 메뉴에서 고르는 일이라 작은 AI 도 잘한다.
//
//   누가 반장을 하나: 재 본 모델만 (npm run bench:plan, 질문 30개).
//     2026-12-04 · M3 Pro 18GB:  gemma4:12b 30/30 (생각 단계 끔, 보통 7초) · gpt-oss:20b 17/30 (첫 단계만 하고 멈춘다 — 못 맡긴다)
//   반장이 없거나, 늦거나(20초), 엉뚱한 답을 내면 예전 규칙(llm/router.js 의 assess)으로 간다 — 그래서 반장 때문에 답이 안 나오는 일은 없다.
//
//   반장이 짠 순서는 두 곳에 쓰인다 (agent/runner.js):
//     1. 누구에게 맡길지 — 생각 · 검색 · 여러 단계가 있으면 바깥 AI 먼저, 아니면 이 PC 먼저 (router.plan 의 steps)
//     2. 맡은 AI 에게 "이 순서로 하라" 고 알려 주고, 그 순서에 든 도구를 목록에서 빠지지 않게 한다
// ==========================================
const registry = require("./registry");

// 반장을 맡겨도 되는 모델 — 재 본 것만 올린다
const PLANNERS = [{ match: /^gemma4:12b/i, note: "30/30 · 보통 7초 (생각 단계 끔)" }];

const TIMEOUT_MS = 20000;
const MAX_STEPS = 6;

// ------------------------------------------
// 도구 메뉴 — 지금 이 사람에게 연결된 도구를 종류로 묶는다 (반장에게는 종류만 보여 준다)
// ------------------------------------------
const base = (name) => String(name || "").replace(/^.*__/, "");
const KINDS = [
  { id: "mail_search", desc: "회사 메일함에서 메일을 찾고 읽는다 (보낸 사람, 날짜, 첨부 포함)", match: (n) => /^(search_mail|read_mail|list_mail)$/.test(n) },
  { id: "send_mail", desc: "메일을 보낸다 (사람이 확인한 뒤 실행)", match: (n) => /^send_mail$/.test(n) },
  { id: "calendar_list", desc: "회사 일정표에서 일정을 본다", match: (n) => /^list_events$/.test(n) },
  { id: "calendar_create", desc: "일정표에 새 일정을 넣는다 (사람이 확인한 뒤 실행)", match: (n) => /^create_event$/.test(n) },
  { id: "files_search", desc: "회사 공유 폴더 · 문서 · 위키에서 파일을 찾고 읽는다", match: (n) => /^(search_files|read_file|search_pages|get_page|search_knowledge)$/.test(n) },
  { id: "message_send", desc: "회사 메신저(팀즈 · 슬랙)에 글을 올리거나 보낸다 (사람이 확인한 뒤 실행)", match: (n) => /^(post_message|send_dm)$/.test(n) },
  {
    id: "web_search",
    desc: "인터넷에서 바깥 최신 정보를 찾는다 (날씨, 환율, 주가, 법 · 제도, 뉴스, 가격). 회사 정보는 절대 넣지 않는다",
    match: (n) => /^web_search$/.test(n),
  },
];
const WORK_SYSTEM = { id: "work_system", desc: "회사 업무 시스템(요청 · 티켓 · 이슈 등)에서 찾거나 처리한다" };
const THINK = { id: "think", desc: "바깥 AI 에게 생각 · 글쓰기 · 요약 · 비교 · 계산 · 표 만들기를 맡긴다 (앞 단계에서 가져온 내용을 넘긴다)" };
const ANSWER = { id: "answer", desc: "도구 없이 바로 짧게 답한다 (인사, 고맙다는 말 같은 것)" };
const HELPERS = /^(find_tool|open_system|web_fetch)$/;

/**
 * @param {string[]} toolNames 이번에 쓸 수 있는 도구 이름 전부
 * @returns {{ id, desc, tools: string[] }[]}
 */
function menuFor(toolNames = []) {
  const menu = KINDS.map((k) => ({ id: k.id, desc: k.desc, tools: [] }));
  const other = { ...WORK_SYSTEM, tools: [] };
  for (const name of toolNames) {
    const short = base(name);
    if (HELPERS.test(short)) continue;
    const kind = KINDS.find((k) => k.match(short));
    (kind ? menu.find((m) => m.id === kind.id) : other).tools.push(name);
  }
  return [...menu.filter((m) => m.tools.length), ...(other.tools.length ? [other] : []), { ...THINK, tools: [] }, { ...ANSWER, tools: [] }];
}

function systemPrompt(menu, now = new Date()) {
  const today = new Intl.DateTimeFormat("ko-KR", { dateStyle: "full" }).format(now);
  const has = (id) => menu.some((m) => m.id === id);
  return [
    "너는 한국 작은 사무실의 AI 비서 '해곰' 의 작업 반장이다. 너는 답을 쓰지 않는다. 질문을 풀려면 어떤 도구를 어떤 순서로 써야 하는지만 정한다.",
    `오늘은 ${today} 이다.`,
    "",
    "도구:",
    ...menu.map((m) => `- ${m.id}: ${m.desc}`),
    "",
    "규칙:",
    "1. 우리 회사 정보(메일, 일정, 파일, 대화)가 필요하면 회사 도구로 가져온다. 회사 정보를 web_search 로 찾지 않는다.",
    has("web_search")
      ? "2. 바깥의 최신 정보(오늘 · 지금 · 이번 주, 날씨, 환율, 주가, 법 · 제도 · 요율, 뉴스, 가격)가 필요하면 web_search 를 쓴다. 기억으로 답하지 않는다."
      : "2. 바깥의 최신 정보(날씨, 환율, 주가, 법 · 제도, 뉴스, 가격)가 필요하면 think 를 쓴다. answer 로 답하지 않는다.",
    "3. 정리 · 요약 · 비교 · 글쓰기 · 답장 초안 · 계산이 필요하면 think 를 쓴다. 필요한 자료를 가져오는 단계를 think 보다 먼저 둔다.",
    "4. 보내기 · 일정 넣기처럼 밖으로 나가거나 남는 행동은, 사람이 그렇게 해 달라고 했을 때만 넣는다. '초안' 은 보내지 않는다.",
    "5. 인사처럼 도구가 필요 없으면 answer 하나만 쓴다.",
    `6. 꼭 필요한 단계만, 최대 ${MAX_STEPS}단계. 도구 목록에 있는 이름만 쓴다.`,
    "",
    'JSON 으로만 답한다: {"steps":[{"tool":"도구 이름","input":"그 도구에 넘길 말"}]}',
  ].join("\n");
}

function schemaFor(menu) {
  return {
    type: "object",
    properties: {
      steps: {
        type: "array",
        items: { type: "object", properties: { tool: { type: "string", enum: menu.map((m) => m.id) }, input: { type: "string" } }, required: ["tool", "input"] },
      },
    },
    required: ["steps"],
  };
}

// ------------------------------------------
// 반장에게 묻기 전에 — 뻔한 것은 규칙으로 (7초를 기다리게 하지 않는다)
// ------------------------------------------
//   낱말로 시작하는지만 보면 안 된다 — "네이버 주가" 는 "네" 가 아니다. 군말을 떼고 남은 것이 통째로 인사말일 때만
const SMALL_TALK_WORD =
  "안녕(하세요|하십니까)?|안뇽|하이|ㅎㅇ|hi|hello|hey|좋은(아침|오후|저녁)(이에요|입니다)?|고마워(요)?|고맙(습니다|다)|감사(합니다|해요)?|땡큐|thanks|thankyou|수고(했어요?|하셨습니다|하셨어요|하세요)?|ㅇㅋ|오케이|ok|okay|알겠(어요?|습니다)|넵|네|응|ㅇㅇ|굿|잘자(요)?|bye|잘가(요)?";
const SMALL_TALK = new RegExp(`^(${SMALL_TALK_WORD})+$`, "i");

function quick(question) {
  const q = String(question || "").trim();
  if (!q || q.length > 20) return null;
  const bare = q.replace(/해곰(아|이|님)?/g, "").replace(/[ㅎㅋ]{2,}/g, "").replace(/[\s!~.?,^:)(♡♥]+/g, "");
  if (bare && SMALL_TALK.test(bare)) return [{ tool: "answer", input: "" }];
  return null;
}

// ------------------------------------------
// 반장의 답 읽기 · 다듬기
// ------------------------------------------
function parse(text, menu) {
  const ids = menu.map((m) => m.id);
  const raw = String(text || "").trim();
  for (const candidate of [raw, (raw.match(/\{[\s\S]*\}/) || [""])[0]]) {
    try {
      const data = JSON.parse(candidate);
      const steps = Array.isArray(data) ? data : data.steps;
      if (!Array.isArray(steps)) continue;
      return steps.filter((s) => s && ids.includes(s.tool)).map((s) => ({ tool: s.tool, input: String(s.input || "").replace(/\s+/g, " ").trim().slice(0, 200) }));
    } catch {
      /* 다음 후보 */
    }
  }
  return null;
}

const COMPANY_KINDS = ["mail_search", "send_mail", "calendar_list", "calendar_create", "files_search", "message_send", "work_system"];

/**
 * 규칙으로 한 번 더 본다. 고칠 수 있는 것은 고치고, 못 믿을 순서는 버린다 (null → 예전 규칙으로 간다).
 * @param {{ needsWeb?: boolean }} hints llm/router.js 의 needsFreshInfo 결과
 */
function tidy(steps, menu, hints = {}) {
  if (!Array.isArray(steps) || !steps.length) return null;
  let out = steps.slice(0, MAX_STEPS);
  // 다른 일과 섞인 answer 는 군더더기다 ("검색 → answer"). answer 만 남았으면 그대로 둔다
  if (out.some((s) => s.tool !== "answer")) out = out.filter((s) => s.tool !== "answer");
  // 같은 도구를 연달아 부르는 것은 하나로
  out = out.filter((s, i) => i === 0 || s.tool !== out[i - 1].tool);
  const kinds = out.map((s) => s.tool);
  const usesCompany = kinds.some((k) => COMPANY_KINDS.includes(k));
  // 지금 바깥 세상의 일인데(날씨 · 환율 …) 회사 도구도 검색도 없이 답하려 한다 — 검색을 앞에 넣는다
  if (hints.needsWeb && !usesCompany && !kinds.includes("web_search")) {
    if (menu.some((m) => m.id === "web_search")) out = [{ tool: "web_search", input: String(hints.question || "").slice(0, 200) }, ...out.filter((s) => s.tool !== "answer")];
    else if (!kinds.includes("think")) out = [{ tool: "think", input: String(hints.question || "").slice(0, 200) }];
  }
  return out.length ? out : null;
}

// ------------------------------------------
// 반장 고르기 · 묻기
// ------------------------------------------
function enabled() {
  return String(process.env.HAEGOM_PLANNER || "").toLowerCase() !== "off";
}

/** 등록된 이 PC 의 대화 모델 중에서 반장을 맡겨도 되는 것 */
function pickPlanner(data) {
  if (!data || !Array.isArray(data.models)) return null;
  for (const model of data.models) {
    if (!model.capabilities || !model.capabilities.includes("chat")) continue;
    const connection = data.connections.find((c) => c.id === model.connectionId);
    if (!connection || registry.isExternal(connection)) continue;
    const row = PLANNERS.find((p) => p.match.test(String(model.model || "")));
    if (row) return { modelId: model.id, model: model.model, note: row.note };
  }
  return null;
}

function hasExternalChat(data) {
  return data.models.some((m) => {
    if (!m.capabilities || !m.capabilities.includes("chat")) return false;
    const connection = data.connections.find((c) => c.id === m.connectionId);
    return Boolean(connection && registry.isExternal(connection));
  });
}

/**
 * 반장을 쓸 수 있는 설치인가. 고를 것이 있을 때만 쓴다 — 바깥 AI 가 없으면 어차피 전부 이 PC 가 한다.
 * @returns {{ modelId, model } | null}
 */
function available() {
  if (!enabled() || !registry.registryExists()) return null;
  const data = registry.readRegistry();
  if (data.routing && data.routing.mode === "fixed") return null;
  if (!hasExternalChat(data)) return null;
  return pickPlanner(data);
}

function withTimeout(promise, ms) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${Math.round(ms / 1000)}초 안에 답하지 않음`)), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

/**
 * @param {{ question: string, previous?: {role,content}[], toolNames?: string[], needsWeb?: boolean, chat: Function }} input
 *   chat — llm/gateway.js 의 chat (점검에서 가짜로 바꿔 넣는다)
 * @returns {Promise<{ steps, menu, by: "rule"|"model", plannerId?, model?, ms, usage? } | { steps: null, why: string, ms }>}
 */
async function make({ question, previous = [], toolNames = [], needsWeb = false, chat, timeoutMs = TIMEOUT_MS } = {}) {
  const started = Date.now();
  const menu = menuFor(toolNames);
  const fast = quick(question);
  if (fast) return { steps: fast, menu, by: "rule", ms: 0 };
  const planner = available();
  if (!planner) return { steps: null, why: "no_planner", ms: 0 };

  // 앞에서 무슨 얘기를 했는지 조금만 — "그럼 그걸로 보내 줘" 같은 말을 알아듣게
  const context = previous
    .filter((m) => (m.role === "user" || m.role === "assistant") && typeof m.content === "string" && m.content.trim())
    .slice(-2)
    .map((m) => `${m.role === "user" ? "사람" : "해곰"}: ${m.content.replace(/\s+/g, " ").slice(0, 300)}`);
  const user = context.length ? `앞선 대화:\n${context.join("\n")}\n\n이번 질문: ${question}` : String(question || "");

  try {
    const response = await withTimeout(
      chat({
        purpose: "chat",
        order: [planner.modelId],
        messages: [
          { role: "system", content: systemPrompt(menu) },
          { role: "user", content: user.slice(0, 2000) },
        ],
        tools: [],
        // think:false — 생각 단계를 켜면 같은 답에 80초가 걸렸다 (2026-12-03 측정)
        options: { temperature: 0, maxTokens: 500, think: false, format: schemaFor(menu) },
      }),
      timeoutMs
    );
    const steps = tidy(parse(response && response.text, menu), menu, { needsWeb, question });
    const ms = Date.now() - started;
    if (!steps) return { steps: null, why: "bad_answer", ms, usage: response && response.usage };
    return { steps, menu, by: "model", plannerId: planner.modelId, model: planner.model, ms, usage: response && response.usage };
  } catch (err) {
    return { steps: null, why: `failed: ${err.message}`, ms: Date.now() - started };
  }
}

// ------------------------------------------
// 맡은 AI 에게 알려 줄 말 · 목록에서 빠지면 안 되는 도구
// ------------------------------------------
/** 순서에 든 도구 이름들 (질문에 맞는 도구만 골라 보여 줄 때 빠지지 않게) */
function toolsNeeded(plan) {
  if (!plan || !plan.steps || !plan.menu) return [];
  const names = [];
  for (const step of plan.steps) {
    const kind = plan.menu.find((m) => m.id === step.tool);
    for (const name of (kind && kind.tools) || []) if (!names.includes(name)) names.push(name);
  }
  return names;
}

/** 시스템 지시에 붙일 작업 순서 (영어 — 다른 지시와 같은 말로) */
function noteFor(plan) {
  if (!plan || !plan.steps || !plan.menu) return null;
  const real = plan.steps.filter((s) => s.tool !== "answer");
  if (!real.length) return null;
  const lines = real.map((step, i) => {
    const kind = plan.menu.find((m) => m.id === step.tool);
    const input = step.input ? ` — ${step.input}` : "";
    if (step.tool === "think") return `${i + 1}. Then work it out and write the result yourself${input}`;
    const tools = kind && kind.tools.length ? kind.tools.map(base).filter((n, idx, all) => all.indexOf(n) === idx).join(" / ") : step.tool;
    return `${i + 1}. Use ${tools}${input}`;
  });
  return [
    "Haegom has already worked out what this request needs. Follow this plan in order:",
    ...lines,
    "Do each step with the real tool before moving on — never answer a step from memory. Do only what the plan and the person asked: do not send, post or create anything that is not in the plan.",
    "If a step turns out to be impossible or unnecessary, say so briefly instead of inventing a result. If the plan clearly misses something the person asked for, do that too.",
  ].join("\n");
}

function describe(plan) {
  return plan && plan.steps ? plan.steps.map((s) => s.tool).join(" → ") : "";
}

module.exports = { make, available, pickPlanner, menuFor, systemPrompt, schemaFor, quick, parse, tidy, toolsNeeded, noteFor, describe, PLANNERS, COMPANY_KINDS };
