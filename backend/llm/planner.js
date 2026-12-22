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
const { originOf } = require("./origin");

// 반장 후보를 재 본 표 (npm run bench:plan · 질문 30개 · M3 Pro 18GB · 생각 단계 끔)
//   usable — 맡겨도 되는가 (27/30 이상이고, 회사 일을 인터넷으로 내보내지 않고, 멈추지 않는다)
//   "자동" 은 usable 한 것만 고른다. 표에 없는 모델도 세부 설정에서 직접 앉힐 수 있다 (재 보지 않은 모델이라고 알려 준다).
//   새 모델이 나오면: 재고 → 여기에 한 줄 → 끝. 다른 코드는 모델 이름을 모른다
const PLANNERS = [
  // gemma4:12b — 2026-12-21 에 M5 Pro 48GB 로 다시 쟀다: 30/30 · 보통 0.8초 (가장 느림 1.9초). 18GB 에서는 보통 7.1초였다.
  //   군더더기 17건 — 그중 10건이 필요 없는 think (조회 하나 뒤에 "요약" 을 붙인다 → 간단한 질문이 바깥 AI 로 나간다). 아직 걸러 내지 않는다
  { match: /^gemma4:12b/i, model: "gemma4:12b", score: 30, seconds: 0.8, usable: true, sizeGb: 8, note: "30/30" },
  // 2026-12-21 · M5 Pro 48GB (bench-results/plan-2026-12-21-16-12.md)
  //   gemma4:26b 28/30 · 보통 0.4초 · 군더더기 4건 — 틀린 둘은 계산 단계(calc)를 빠뜨린 것. 맡길 만하지만 점수가 높은 12b 가 먼저 앉는다
  { match: /^gemma4:26b/i, model: "gemma4:26b", score: 28, seconds: 0.4, usable: true, sizeGb: 17, note: "28/30 · 계산 단계를 가끔 빠뜨린다" },
  //   qwen3.5:27b 30/30 이지만 보통 5초 (가장 느림 12.8초) — 순서만 짜는 데 그만큼 쓰면 답이 5초 안에 못 나온다
  { match: /^qwen3\.5:27b/i, model: "qwen3.5:27b", score: 30, seconds: 5, usable: false, sizeGb: 18, note: "30/30 이지만 순서 짜는 데 보통 5초" },
  { match: /^gemma4:(e4b|latest)/i, model: "gemma4:e4b", score: 23, seconds: 1.1, usable: false, sizeGb: 6.6, note: "23/30 · 여러 단계 일을 자주 놓친다" },
  { match: /^gemma4:e2b/i, model: "gemma4:e2b", score: 19, seconds: 0.6, usable: false, sizeGb: 4.6, note: "19/30 · 여러 단계 일은 첫 단계만 한다" },
  { match: /^gpt-oss:20b/i, model: "gpt-oss:20b", score: 17, seconds: 2.2, usable: false, sizeGb: 14, note: "17/30 · 첫 단계만 하고 멈춘다" },
  { match: /^llama3\.2/i, model: "llama3.2:3b", score: 18, seconds: 0.5, usable: false, sizeGb: 2, note: "18/30 · 3분씩 멈추는 일이 있다" },
  { match: /^phi4-mini/i, model: "phi4-mini", score: 16, seconds: 0.8, usable: false, sizeGb: 2.5, note: "16/30 · 회사 일을 인터넷 검색으로 내보낸다" },
  // 2026-12-09 에 넓혀서 잰 것 (npm run bench:plan -- --wide). 셋 다 27 에 못 미쳐서 자동으로는 앉히지 않는다
  { match: /^ministral-3:14b/i, model: "ministral-3:14b", score: 26, seconds: 4.8, usable: false, note: "26/30 · 한 번은 3분 동안 답이 없었다" },
  { match: /^qwen3\.5:9b/i, model: "qwen3.5:9b", score: 25, seconds: 3.7, usable: false, note: "25/30 · 여러 단계 일의 마지막 단계를 빼먹는다" },
  { match: /^ministral-3:8b/i, model: "ministral-3:8b", score: 21, seconds: 3, usable: false, note: "21/30 · 인사에도 답하지 못했다" },
];
const TOTAL = 30;

function measured(modelName) {
  return PLANNERS.find((p) => p.match.test(String(modelName || ""))) || null;
}

const TIMEOUT_MS = 20000;
const MAX_STEPS = 6;

// ------------------------------------------
// 도구 메뉴 — 지금 이 사람에게 연결된 도구를 종류로 묶는다 (반장에게는 종류만 보여 준다)
// ------------------------------------------
const base = (name) => String(name || "").replace(/^.*__/, "");
const KINDS = [
  { id: "mail_search", desc: "회사 메일함에서 메일을 찾고 읽는다 (보낸 사람, 날짜, 첨부 포함)", match: (n) => /^(search_mail|read_mail|list_mail)$/.test(n) },
  { id: "send_mail", desc: "메일을 보낸다 (사람이 확인한 뒤 실행)", match: (n) => /^send_mail$/.test(n) },
  { id: "calendar_list", desc: "회사 일정표에서 일정을 본다", match: (n) => /^(list_events|calendar_view)$/.test(n) },
  { id: "calendar_create", desc: "일정표에 새 일정을 넣거나, 있는 일정의 장소 · 시간을 고친다 (사람이 확인한 뒤 실행)", match: (n) => /^(create_event|calendar_add|calendar_update)$/.test(n) },
  { id: "files_search", desc: "회사 공유 폴더 · 문서 · 위키에서 파일을 찾고 읽는다", match: (n) => /^(search_files|read_file|search_pages|get_page|search_knowledge)$/.test(n) },
  { id: "message_send", desc: "회사 메신저(팀즈 · 슬랙)에 글을 올리거나 보낸다 (사람이 확인한 뒤 실행)", match: (n) => /^(post_message|send_dm)$/.test(n) },
  {
    id: "routine",
    desc: "나중에 해곰이 혼자 할 일을 맡겨 둔다 — 되풀이('매주 월요일마다 …', '매일 아침 …')도, 한 번만('오늘 오후 2시에 …', '내일 아침에 …')도. 맡겨 둔 것을 보거나 지울 때도 쓴다",
    match: (n) => /^(create_routine|list_routines|delete_routine|save_action|my_actions)$/.test(n),
  },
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
    ...(has("routine") ? ["7. '매일 · 매주 …마다' 처럼 되풀이해 달라는 일, '오후 2시에 · 내일 아침에' 처럼 나중의 어느 때에 해 달라는 일은 지금 하지 않는다. routine 하나만 쓴다 (검색 · 정리 · 보내기는 그때 가서 한다)."] : []),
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

// 해곰 자신에 대한 물음 — "너 이름이 뭐니", "넌 누구야", "뭐 할 수 있어". 찾아볼 것이 없다 (재 보니 반장이 이걸 가리는 데만 15초를 썼다, 2026-12-11)
const ABOUT_ME = /^(너|넌|너는|니|네|당신|당신은)?(의)?(이름(이|은)?(뭐|무엇|머)(니|야|예요|에요|냐|임|지|죠|입니까)?|누구(니|야|세요|냐|예요|에요|지|죠|십니까)?|정체가?뭐(니|야|냐)?|자기소개(좀)?(해줘|해봐|해|부탁해)?(요)?|(뭐|뭘|무엇을|뭐를)(할수있|도와줄수있|해줄수있)(어|니|나|나요|어요|냐|지|습니까)?)$/;

function quick(question) {
  const q = String(question || "").trim();
  if (!q || q.length > 20) return null;
  const bare = q.replace(/해곰(아|이|님)?/g, "").replace(/[ㅎㅋ]{2,}/g, "").replace(/[\s!~.?,^:)(♡♥]+/g, "");
  if (bare && (SMALL_TALK.test(bare) || ABOUT_ME.test(bare))) return [{ tool: "answer", input: "" }];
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

const COMPANY_KINDS = ["routine", "mail_search", "send_mail", "calendar_list", "calendar_create", "files_search", "message_send", "work_system"];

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

function chatModels(data) {
  return ((data && data.models) || [])
    .filter((m) => m.capabilities && m.capabilities.includes("chat"))
    .map((model) => {
      const connection = data.connections.find((c) => c.id === model.connectionId);
      return connection ? { model, connection, external: registry.isExternal(connection) } : null;
    })
    .filter(Boolean);
}

/** 등록된 이 PC 의 대화 모델 중에서 반장을 맡겨도 되는 것 — 재 본 점수가 가장 높은 것 */
function pickPlanner(data) {
  const fit = chatModels(data)
    .filter((c) => !c.external)
    .map((c) => ({ c, row: measured(c.model.model) }))
    .filter((x) => x.row && x.row.usable)
    .sort((a, b) => b.row.score - a.row.score || a.row.seconds - b.row.seconds)[0];
  return fit ? { modelId: fit.c.model.id, model: fit.c.model.model, note: fit.row.note, chosen: "auto" } : null;
}

function hasExternalChat(data) {
  return chatModels(data).some((c) => c.external);
}

/** 반장 자리 설정: "auto" (재 본 것 중에서 해곰이 고른다) · "off" (두지 않는다) · 모델 id (직접 앉힌다) */
function seatSetting(data) {
  const value = data && data.routing && data.routing.planner;
  return typeof value === "string" && value ? value : "auto";
}

/**
 * 지금 누가 반장인가.
 *   자동: 고를 것이 있을 때만 (바깥 AI 가 없으면 어차피 전부 이 PC 가 한다), 재 봐서 맡겨도 되는 이 PC 의 모델
 *   직접: 등록된 대화 모델이면 무엇이든 — 바깥 AI 도 된다 (질문이 그 AI 로 나가고 그 AI 의 요금이 든다)
 * @returns {{ modelId, model, note, chosen: "auto"|"manual", external?: boolean, measured?: boolean } | null}
 */
function available() {
  if (!enabled() || !registry.registryExists()) return null;
  const data = registry.readRegistry();
  if (data.routing && data.routing.mode === "fixed") return null;
  const seat = seatSetting(data);
  if (seat === "off") return null;
  if (seat !== "auto") {
    const hit = chatModels(data).find((c) => c.model.id === seat);
    if (hit) {
      const row = measured(hit.model.model);
      return { modelId: hit.model.id, model: hit.model.model, note: row ? row.note : "재 보지 않은 모델", chosen: "manual", external: hit.external, measured: Boolean(row) };
    }
    // 앉혀 둔 모델이 지워졌다 — 자동으로 돌아간다
  }
  if (!hasExternalChat(data)) return null;
  return pickPlanner(data);
}

/** 설정 화면용: 지금 반장, 고를 수 있는 모델과 재 본 결과 */
function status() {
  if (!registry.registryExists()) return { setting: "auto", active: null, options: [], total: TOTAL };
  const data = registry.readRegistry();
  const options = chatModels(data).map((c) => {
    const row = c.external ? null : measured(c.model.model);
    return {
      modelId: c.model.id,
      name: c.model.displayName || c.model.model,
      external: c.external,
      score: row ? row.score : null,
      usable: row ? row.usable : null,
      // 누가 어디서 만든 모델인지 (바깥 AI 는 연결 이름에 이미 회사가 있다)
      ...(c.external ? { maker: null, country: null } : originOf(c.model.model)),
      note: c.external ? "질문이 이 AI 로 나가고, 이 AI 의 요금이 들어요" : row ? row.note : "재 보지 않은 모델",
    };
  });
  let why = null;
  const active = available();
  if (!active) {
    if (!enabled()) why = "env_off";
    else if (data.routing && data.routing.mode === "fixed") why = "fixed_mode";
    else if (seatSetting(data) === "off") why = "off";
    else if (!hasExternalChat(data)) why = "no_external";
    else why = "no_fit_model";
  }
  return { setting: seatSetting(data), active, why, options, total: TOTAL, recommended: PLANNERS.filter((p) => p.usable).map((p) => p.model) };
}

/**
 * 이 PC 사양에 맞는 반장 (쉬운 설정의 사양 판단과 같이 쓴다 — easy/profile.js 의 hardwareTier).
 *   재 본 것은 M3 Pro 18GB 한 대뿐이다. 그래픽 가속이 없는 PC 의 시간은 추정이라 그렇게 말한다.
 * @param {{ tier: string, accelerated: boolean }} hw
 */
function adviseFor(hw) {
  const best = PLANNERS.filter((p) => p.usable).sort((a, b) => b.score - a.score)[0];
  const made = best ? originOf(best.model) : {};
  if (!best || !hw || hw.tier === "none") {
    return { model: null, fit: "none", label: "이 컴퓨터에는 작업 반장을 두기 어려워요", summary: "연결한 AI 가 일의 순서도 직접 정해요. 답은 똑같이 잘 나오고, 간단한 질문까지 연결한 AI 로 가는 점만 달라요." };
  }
  if (!hw.accelerated) {
    return {
      model: best.model,
      ...made,
      sizeGb: best.sizeGb,
      fit: "slow",
      label: "작업 반장을 둘 수 있지만 느릴 수 있어요",
      summary: "그래픽카드가 없어서 일을 나누는 데 10~20초쯤 걸릴 수 있어요 (아직 이런 컴퓨터에서 재 보지 못한 추정이에요). 느리면 반장을 끄고 연결한 AI 에게 전부 맡길 수 있어요.",
    };
  }
  return { model: best.model, ...made, sizeGb: best.sizeGb, fit: "good", label: "작업 반장을 둘 수 있어요", summary: `간단한 일은 이 컴퓨터가, 나머지는 연결한 AI 가 하도록 해곰이 나눠요 (재 본 값: 질문 ${TOTAL}개 중 ${best.score}개).` };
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
        // think:false — 생각 단계를 켜면 같은 답에 80초가 걸렸다 (2026-12-03 측정).
        //   format · think 는 이 PC 의 엔진만 알아듣는다. 바깥 AI 를 반장에 앉혔으면 지시문의 "JSON 으로만" 을 따른다 (parse 가 읽는다)
        options: { temperature: 0, maxTokens: 500, think: false, format: schemaFor(menu) },
      }),
      timeoutMs
    );
    const steps = tidy(parse(response && response.text, menu), menu, { needsWeb, question });
    const ms = Date.now() - started;
    if (!steps) return { steps: null, why: "bad_answer", ms, usage: response && response.usage };
    return { steps, menu, by: "model", plannerId: planner.modelId, model: planner.model, ms, usage: response && response.usage, timing: response && response.timing };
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
    if (step.tool === "routine") return `${i + 1}. This is about a task to be done later (repeating, or once at a given time): schedule it with create_routine (or use list_routines / delete_routine) — do not carry the task out now, and do not say it cannot be scheduled${input}`;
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

module.exports = { make, available, status, adviseFor, measured, seatSetting, pickPlanner, menuFor, systemPrompt, schemaFor, quick, parse, tidy, toolsNeeded, noteFor, describe, PLANNERS, COMPANY_KINDS };
