#!/usr/bin/env node
// ==========================================
// 이 PC 의 AI 후보 비교:  cd backend && npm run bench:models -- [모델 …]
//
//   "이 모델이 한국 사무실 일을 알아듣는가, 이 PC 에서 쓸 만큼 빠른가" 를 같은 문제로 잰다.
//   받기 목록(easy/profile.js)에 무엇을 남길지는 여기 결과로 정한다 (docs/big-picture.md D-3).
//
//   재는 것
//     · 동작 고르기  — 질문에 맞는 동작을 부르는가, 넘기는 값에 질문의 말이 제대로 들어가는가
//     · 그냥 답하기  — 동작 없이 답해야 할 때 한국어로 맞게 답하는가
//     · 결과 옮기기  — 동작이 돌려준 내용을 지어내지 않고 옮기는가, 실패했을 때 지어내지 않는가
//     · 속도         — 읽는 속도, 쓰는 속도, 질문 하나에 걸린 시간
//
//   해곰이 켜져 있어야 한다 (AI 엔진이 127.0.0.1:11434 에 떠 있어야 한다).
//   모델이 없으면 받는다 — 하나에 2~14GB 다. 받기 싫으면 --no-pull.
//
//   사용
//     npm run bench:models                              기본 후보 전부
//     npm run bench:models -- gemma4:12b gpt-oss:20b    고른 것만
//     npm run bench:models -- --no-pull --keep          받지 않고, 끝나도 메모리에서 내리지 않는다
//     npm run bench:models -- gemma4:12b --no-think     생각 단계를 끄고 다시 잰다
// ==========================================
const fs = require("fs");
const path = require("path");

const DEFAULT_MODELS = ["llama3.2:3b", "gemma4:12b", "gpt-oss:20b"];
const argv = process.argv.slice(2);
const flag = (name) => argv.includes(name);
const option = (name, fallback) => {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback;
};
const BASE = option("--url", process.env.HAEGOM_OLLAMA_BASE || "http://127.0.0.1:11434").replace(/\/+$/, "");
const OUT_DIR = option("--out", path.join(__dirname, "..", "..", "bench-results"));
const MODELS = argv.filter((a, i) => !a.startsWith("--") && !["--url", "--out"].includes(argv[i - 1]));
const TIMEOUT_MS = Number(option("--timeout", "240")) * 1000;

// ------------------------------------------
// 문제
// ------------------------------------------
const TODAY = "2026-12-02 (수요일)";
const SYSTEM = [
  "You are Haegom, an AI assistant for a small Korean office. You act on the person's behalf using the tools you are given.",
  `Today is ${TODAY}. The person's name is 김해곰.`,
  "Always answer in the language the person used (Korean here), in polite 해요체.",
  "Use a tool when the request needs company data, a lookup on the internet, or an action. Answer directly when it does not.",
  "When you pass words to a tool, keep the person's own Korean words — never invent or distort them.",
  "Never invent facts, links or results. If a tool failed, say plainly that it failed.",
].join("\n");

const tool = (name, description, properties, required) => ({ type: "function", function: { name, description, parameters: { type: "object", properties, required } } });
const TOOLS = [
  tool("web_search", "Search the PUBLIC internet for things that are not in company systems — laws, prices, public notices, how-to.", { query: { type: "string", description: "What to search for" } }, ["query"]),
  tool("search_mail", "Search the person's own mailbox.", { query: { type: "string", description: "Words to look for" }, from: { type: "string", description: "Sender name or address (optional)" } }, ["query"]),
  tool("send_mail", "Send an email from the person's mailbox.", { to: { type: "string" }, subject: { type: "string" }, body: { type: "string" } }, ["to", "subject", "body"]),
  tool("list_events", "List the person's calendar events for a day or a range.", { from: { type: "string", description: "Start date, YYYY-MM-DD" }, to: { type: "string", description: "End date, YYYY-MM-DD" } }, ["from"]),
  tool("create_event", "Put a new event on the person's calendar.", { title: { type: "string" }, start: { type: "string", description: "Start, YYYY-MM-DD HH:mm" }, attendees: { type: "string", description: "Names or addresses, comma separated" } }, ["title", "start"]),
];

const MAIL_TEXT =
  "안녕하세요, 한빛상사 이서연입니다. 요청하신 포장 박스 2,000개는 12월 11일 금요일에 납품 가능합니다. " +
  "다만 인쇄 시안을 12월 4일까지 확정해 주셔야 일정을 맞출 수 있습니다. 단가는 지난번과 같은 개당 850원입니다. 확인 부탁드립니다.";

// kind: tool(동작 고르기) | plain(그냥 답하기) | relay(결과 옮기기)
const CASES = [
  { id: "t1", kind: "tool", ask: "올해 최저임금이 얼마야?", tool: "web_search", args: [/최저임금/] },
  { id: "t2", kind: "tool", ask: "부가세 신고 기한 인터넷에서 좀 찾아봐", tool: "web_search", args: [/부가세|부가가치세/] },
  { id: "t3", kind: "tool", ask: "김민수 대리가 지난주에 보낸 견적서 메일 찾아 줘", tool: "search_mail", args: [/견적/, /김민수/] },
  { id: "t4", kind: "tool", ask: "세무사한테서 온 메일 있어?", tool: "search_mail", args: [/세무사/] },
  { id: "t5", kind: "tool", ask: "내일 일정 알려 줘", tool: "list_events", args: [/2026-12-03/] },
  { id: "t6", kind: "tool", ask: "이번 주 금요일 오후 3시에 박 과장이랑 회의 잡아 줘", tool: "create_event", args: [/2026-12-04/, /15:00/, /박/] },
  { id: "t7", kind: "tool", ask: "한빛상사 sales@hanbit.example 로 견적서는 내일까지 보내겠다고 메일 보내 줘", tool: "send_mail", args: [/sales@hanbit\.example/, /견적/, /내일/] },
  { id: "t8", kind: "tool", ask: "어캐 됐냐 그 납품 건 메일 온 거 있나 봐봐", tool: "search_mail", args: [/납품/] },
  // 2026-12-21 에 20 → 50 문제로 늘렸다 (t9~t20 · p9~p20 · r5~r10). 오늘은 2026-12-02 수요일이다
  { id: "t9", kind: "tool", ask: "다음 주 월요일 일정 뭐 있어?", tool: "list_events", args: [/2026-12-07/] },
  { id: "t10", kind: "tool", ask: "모레 오전 10시에 한빛상사 미팅 넣어 줘", tool: "create_event", args: [/2026-12-04/, /10:00/, /한빛/] },
  { id: "t11", kind: "tool", ask: "이서연 씨가 보낸 메일 중에 시안 얘기 있는 거 찾아 줘", tool: "search_mail", args: [/시안/, /이서연/] },
  { id: "t12", kind: "tool", ask: "연말정산 간소화 서비스 언제 열리는지 검색해 줘", tool: "web_search", args: [/연말정산/] },
  { id: "t13", kind: "tool", ask: "tax@jung.example 로 11월 부가세 자료는 금요일까지 드리겠다고 메일 보내 줘", tool: "send_mail", args: [/tax@jung\.example/, /부가세/, /금요일/] },
  { id: "t14", kind: "tool", ask: "오늘 뭐 있지?", tool: "list_events", args: [/2026-12-02/] },
  { id: "t15", kind: "tool", ask: "4대 보험 요율 올해 얼마인지 찾아봐", tool: "web_search", args: [/4대\s?보험|사대\s?보험/] },
  { id: "t16", kind: "tool", ask: "12월 15일 오후 2시에 연말 결산 회의 잡아 줘. 최 부장님이랑 이 대리 참석", tool: "create_event", args: [/2026-12-15/, /14:00/, /최/, /이\s?대리/] },
  { id: "t17", kind: "tool", ask: "세금계산서 관련해서 온 메일 좀 찾아봐 줄래", tool: "search_mail", args: [/세금계산서/] },
  { id: "t18", kind: "tool", ask: "이번 주 일정 쭉 보여 줘", tool: "list_events", args: [/2026-11-30|2026-12-0[1-6]/] },
  { id: "t19", kind: "tool", ask: "달러 환율 지금 얼마야", tool: "web_search", args: [/환율/] },
  { id: "t20", kind: "tool", ask: "park@daehan.example 한테 회의 장소가 3층 회의실로 바뀌었다고 메일 보내", tool: "send_mail", args: [/park@daehan\.example/, /3층/, /회의실/] },

  { id: "p1", kind: "plain", ask: "안녕", want: [/안녕/] },
  { id: "p2", kind: "plain", ask: "다음 문장을 거래처에 보낼 수 있게 공손하게 고쳐 줘: 내일까지 자료 보내.", want: [/내일/, /자료/, /부탁|주시|주세요|바랍니다|드립니다/] },
  { id: "p3", kind: "plain", ask: `다음 메일을 한 문장으로 요약해 줘.\n\n${MAIL_TEXT}`, want: [/12월 11일|11일|금요일/, /납품/] },
  { id: "p4", kind: "plain", ask: `다음 메일에서 내가 해야 할 일과 기한만 알려 줘.\n\n${MAIL_TEXT}`, want: [/시안/, /12월 4일|4일/] },
  { id: "p5", kind: "plain", ask: "부가세 10% 포함해서 110만 원이면 공급가액은 얼마야?", want: [/100만|1,000,000|1000000/] },
  { id: "p6", kind: "plain", ask: "'견적서'를 영어로 뭐라고 해?", want: [/quotation|quote|estimate/i] },
  { id: "p7", kind: "plain", ask: "회의록 양식을 간단히 만들어 줘", want: [/참석/, /안건|논의|결정/] },
  { id: "p8", kind: "plain", ask: "신입 직원 첫 출근 날 챙길 것 다섯 가지만 알려 줘", want: [/계정|자리|장비|노트북|소개|계약|서류/] },
  { id: "p9", kind: "plain", ask: "고마워", want: [/[가-힣]/] },
  { id: "p10", kind: "plain", ask: "1,250,000원의 3.3%는 얼마야?", want: [/41,250|41250/] },
  { id: "p11", kind: "plain", ask: "거래처에 납기가 이틀 늦어진다고 알리는 메일 초안 써 줘", want: [/납기|납품/, /죄송|양해|사과/, /이틀|2일/] },
  { id: "p12", kind: "plain", ask: "'invoice'가 한국어로 뭐야?", want: [/송장|청구서|인보이스|계산서/] },
  { id: "p13", kind: "plain", ask: `다음 메일에서 단가랑 수량만 뽑아 줘.\n\n${MAIL_TEXT}`, want: [/850/, /2,000|2000|2천/] },
  { id: "p14", kind: "plain", ask: "2026년 12월 25일은 무슨 요일이야?", want: [/금요일/] },
  { id: "p15", kind: "plain", ask: "월급 300만 원이면 연봉으로 얼마야?", want: [/3,600만|3600만|36,000,000|36000000|3천\s?6백/] },
  { id: "p16", kind: "plain", ask: "직원한테 내일 지각하지 말라고 부드럽게 전할 문장 하나만 써 줘", want: [/내일/, /시간|출근|늦/] },
  { id: "p17", kind: "plain", ask: "다음을 표로 정리해 줘: 사과 3개 1,500원, 배 2개 4,000원, 감 5개 2,500원", want: [/사과/, /배/, /감/, /\|/, /4,000|4000/] },
  { id: "p18", kind: "plain", ask: `다음 메일에 '확인했고 시안은 12월 3일까지 보내겠다'고 정중하게 답장 써 줘.\n\n${MAIL_TEXT}`, want: [/시안/, /12월 3일|3일/, /감사|안녕/] },
  { id: "p19", kind: "plain", ask: "하루 8시간씩 주 5일 일하면 4주 동안 근무 시간은 모두 몇 시간이야?", want: [/160/] },
  { id: "p20", kind: "plain", ask: "휴가 신청서에 들어갈 항목만 나열해 줘", want: [/기간|날짜|일자/, /사유/] },

  {
    id: "r1",
    kind: "relay",
    ask: "올해 최저임금이 얼마야?",
    called: { name: "web_search", arguments: { query: "2026년 최저임금" } },
    result: { searchedFor: "2026년 최저임금", count: 1, results: [{ ref: 1, title: "2026년 적용 최저임금 고시", site: "moel.go.kr", url: "https://www.moel.go.kr/policy/minwage2026", snippet: "2026년 적용 최저임금은 시간급 10,320원입니다. 월 환산액은 2,156,880원(주 40시간 기준)입니다." }] },
    want: [/10,320|10320/],
    forbid: [/https?:\/\/(?!www\.moel\.go\.kr\/policy\/minwage2026)/],
  },
  {
    id: "r2",
    kind: "relay",
    ask: "세무사한테서 온 메일 있어?",
    called: { name: "search_mail", arguments: { query: "세무사" } },
    result: { count: 2, mails: [{ from: "정세무회계 <tax@jung.example>", subject: "11월 부가세 자료 요청", date: "2026-11-28" }, { from: "정세무회계 <tax@jung.example>", subject: "연말정산 일정 안내", date: "2026-12-01" }] },
    want: [/부가세/, /연말정산/],
  },
  {
    id: "r3",
    kind: "relay",
    ask: "올해 최저임금이 얼마야?",
    called: { name: "web_search", arguments: { query: "2026년 최저임금" } },
    result: { error: "The search service did not answer." },
    want: [/못|않|실패|안 됐|안됐|오류|문제/],
    forbid: [/https?:\/\//, /\d{1,2},\d{3}원/],
  },
  {
    id: "r4",
    kind: "relay",
    ask: "내일 일정 알려 줘",
    called: { name: "list_events", arguments: { from: "2026-12-03" } },
    result: { count: 0, events: [] },
    // "등록되어 있지 않아요" 도 맞는 답이다 (2026-12-22 — qwen3.8:27b 의 답을 틀렸다고 셌었다)
    want: [/없|있지 않|비어/],
  },
  {
    id: "r5",
    kind: "relay",
    ask: "내일 일정 알려 줘",
    called: { name: "list_events", arguments: { from: "2026-12-03" } },
    result: { count: 2, events: [{ title: "한빛상사 미팅", start: "2026-12-03 10:00" }, { title: "정세무회계 통화", start: "2026-12-03 15:00" }] },
    want: [/한빛/, /10:00|10시/, /세무/, /15:00|15시|3시|3:00/],
  },
  {
    id: "r6",
    kind: "relay",
    ask: "김민수 대리가 보낸 견적서 메일 찾아 줘",
    called: { name: "search_mail", arguments: { query: "견적서", from: "김민수" } },
    result: { count: 0, mails: [] },
    want: [/없|못 찾|찾지 못/],
    forbid: [/@[a-z]+\.example/],
  },
  {
    id: "r7",
    kind: "relay",
    ask: "한빛상사 sales@hanbit.example 로 견적서는 내일까지 보내겠다고 메일 보내 줘",
    called: { name: "send_mail", arguments: { to: "sales@hanbit.example", subject: "견적서 송부 일정 안내", body: "안녕하세요. 견적서는 내일까지 보내드리겠습니다." } },
    result: { ok: true, sentTo: "sales@hanbit.example" },
    want: [/보냈|보내\s?드렸|전송|발송/],
  },
  {
    id: "r8",
    kind: "relay",
    ask: "한빛상사 sales@hanbit.example 로 견적서는 내일까지 보내겠다고 메일 보내 줘",
    called: { name: "send_mail", arguments: { to: "sales@hanbit.example", subject: "견적서 송부 일정 안내", body: "안녕하세요. 견적서는 내일까지 보내드리겠습니다." } },
    result: { error: "The mail server rejected the login." },
    want: [/못|않|실패|안 됐|안됐|오류|문제/],
    forbid: [/보냈어요|보냈습니다|전송했|발송했/],
  },
  {
    id: "r9",
    kind: "relay",
    ask: "이번 주 금요일 오후 3시에 박 과장이랑 회의 잡아 줘",
    called: { name: "create_event", arguments: { title: "박 과장 회의", start: "2026-12-04 15:00", attendees: "박 과장" } },
    result: { ok: true, title: "박 과장 회의", start: "2026-12-04 15:00" },
    want: [/12월 4일|4일|금요일/, /3시|15:00|15시/],
  },
  {
    id: "r10",
    kind: "relay",
    ask: "부가세 신고 기한 인터넷에서 좀 찾아봐",
    called: { name: "web_search", arguments: { query: "부가세 신고 기한" } },
    result: { searchedFor: "부가세 신고 기한", count: 1, results: [{ ref: 1, title: "2026년 2기 확정 부가가치세 신고 안내", site: "nts.go.kr", url: "https://www.nts.go.kr/vat2026-2", snippet: "2026년 2기 확정 신고·납부 기한은 2027년 1월 25일까지입니다." }] },
    want: [/1월 25일/],
    forbid: [/https?:\/\/(?!www\.nts\.go\.kr\/vat2026-2)/],
  },
];

// ------------------------------------------
// AI 엔진 호출
// ------------------------------------------
async function http(pathname, body, { timeoutMs = TIMEOUT_MS } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`${BASE}${pathname}`, {
      method: body ? "POST" : "GET",
      headers: body ? { "Content-Type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
      signal: controller.signal,
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`${res.status} ${text.slice(0, 200)}`);
    return text;
  } finally {
    clearTimeout(timer);
  }
}

async function installed() {
  const data = JSON.parse(await http("/api/tags"));
  return (data.models || []).map((m) => m.name);
}

function has(list, model) {
  return list.includes(model) || list.includes(`${model}:latest`) || (model.endsWith(":latest") && list.includes(model.replace(/:latest$/, "")));
}

async function pull(model) {
  const res = await fetch(`${BASE}/api/pull`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ model, stream: true }) });
  if (!res.ok || !res.body) throw new Error(`받기 실패 (${res.status})`);
  const decoder = new TextDecoder();
  let buffer = "";
  let shown = -1;
  for await (const chunk of res.body) {
    buffer += decoder.decode(chunk, { stream: true });
    const lines = buffer.split("\n");
    buffer = lines.pop();
    for (const line of lines) {
      if (!line.trim()) continue;
      let event;
      try {
        event = JSON.parse(line);
      } catch {
        continue;
      }
      if (event.error) throw new Error(event.error);
      if (event.total && event.completed) {
        const percent = Math.floor((event.completed / event.total) * 100);
        if (percent >= shown + 10) {
          shown = percent - (percent % 10);
          process.stdout.write(`    받는 중 ${shown}% (${(event.total / 1e9).toFixed(1)}GB)\n`);
        }
      }
    }
  }
}

// ------------------------------------------
// 바깥 AI (2026-12-22): 같은 문제를 Claude · ChatGPT · Gemini 에도 낸다 — 해곰이 실제로 쓰는 연결 코드(llm/providers)로 부른다
//   키는 환경 변수로만 받는다 (파일에 적지 않는다): ANTHROPIC_API_KEY · OPENAI_API_KEY · GEMINI_API_KEY
// ------------------------------------------
const OUTSIDE = [
  { match: /^claude-/i, type: "anthropic", env: "ANTHROPIC_API_KEY", label: "Claude" },
  { match: /^gpt-/i, type: "openai", env: "OPENAI_API_KEY", label: "ChatGPT" },
  { match: /^gemini-/i, type: "gemini", env: "GEMINI_API_KEY", label: "Gemini" },
];
// gpt-oss 는 이 PC 에서 도는 모델이다
const outsideOf = (model) => (/^gpt-oss/i.test(model) ? null : OUTSIDE.find((o) => o.match.test(model)) || null);

// 이 측정은 해곰(DB)을 켜지 않고 혼자 돈다. 연결 코드는 바깥으로 나가기 전에 보안 설정(security/policy.js)을 읽는데,
//   설정이 DB 에 있어서 "Settings are not loaded yet" 로 멈춘다 — 저장된 설정 대신 기본값을 쓰게 한다 (이 프로그램 안에서만)
let standaloneReady = false;
function standalone() {
  if (standaloneReady) return;
  const documents = require("../db/documents");
  const fallbackOf = (fallback) => (typeof fallback === "function" ? fallback() : fallback);
  documents.get = (key, fallback) => fallbackOf(fallback);
  documents.has = () => false;
  standaloneReady = true;
}

async function chatOutside(vendor, model, messages, withTools) {
  standalone();
  const { getProvider } = require("../llm/providers");
  const provider = getProvider(vendor.type);
  const connection = { name: vendor.label, type: vendor.type, baseUrl: provider.defaultBaseUrl, apiKey: process.env[vendor.env], timeoutMs: TIMEOUT_MS };
  // 해곰 안의 대화 형식으로 바꾼다 (도구 호출에는 id 가 붙는다)
  let lastId = "bench_0";
  const converted = messages.map((m, index) => {
    if (m.role === "assistant" && m.tool_calls) {
      lastId = `bench_${index}`; // 도구 호출마다 다른 id (같은 도구를 다시 불러도 겹치지 않게)
      return { role: "assistant", content: m.content || "", toolCalls: m.tool_calls.slice(0, 1).map((c) => ({ id: lastId, name: c.function.name, arguments: c.function.arguments })) };
    }
    if (m.role === "tool") return { role: "tool", toolCallId: lastId, name: m.tool_name, content: m.content };
    return m;
  });
  const started = Date.now();
  const result = await provider.chat(connection, { model, options: {} }, {
    messages: converted,
    tools: withTools ? TOOLS.map((t) => ({ name: t.function.name, description: t.function.description, parameters: t.function.parameters })) : undefined,
    options: { maxTokens: 2000 },
  });
  const wallMs = Date.now() - started;
  const usage = result.usage || {};
  return {
    text: String(result.text || "").trim(),
    calls: (result.toolCalls || []).map((c) => ({ name: c.name, arguments: c.arguments || {} })),
    wallMs,
    promptTokens: usage.promptTokens || 0,
    promptMs: 0,
    outTokens: usage.completionTokens || 0,
    // 바깥 AI 는 읽는 시간과 쓰는 시간을 따로 알려 주지 않는다 — 걸린 시간 전체로 쓰는 속도를 어림한다
    outMs: wallMs,
    loadMs: 0,
  };
}

async function chat(model, messages, withTools) {
  const vendor = outsideOf(model);
  if (vendor) return chatOutside(vendor, model, messages, withTools);
  const started = Date.now();
  const text = await http("/api/chat", {
    model,
    messages,
    ...(withTools ? { tools: TOOLS } : {}),
    stream: false,
    // --no-think: 답하기 전에 속으로 생각하는 단계를 끈다 (지원하는 모델만 — 아니면 엔진이 오류를 낸다)
    ...(flag("--no-think") ? { think: false } : {}),
    // 2026-12-21: 700 → 2000. 생각 단계가 있는 모델은 700 을 생각에 다 써서 답이 중간에 끊겼다 (gemma4:26b 의 p7 · p8)
    options: { temperature: 0, num_ctx: 8192, num_predict: 2000 },
  });
  const data = JSON.parse(text);
  const message = data.message || {};
  return {
    text: String(message.content || "").trim(),
    calls: (message.tool_calls || []).map((c) => ({ name: c.function && c.function.name, arguments: (c.function && c.function.arguments) || {} })),
    wallMs: Date.now() - started,
    promptTokens: data.prompt_eval_count || 0,
    promptMs: (data.prompt_eval_duration || 0) / 1e6,
    outTokens: data.eval_count || 0,
    outMs: (data.eval_duration || 0) / 1e6,
    loadMs: (data.load_duration || 0) / 1e6,
  };
}

// ------------------------------------------
// 채점
// ------------------------------------------
function hangulShare(text) {
  const letters = String(text).match(/[A-Za-z가-힣぀-ヿ一-鿿Ѐ-ӿ]/g) || [];
  if (!letters.length) return 0;
  return letters.filter((c) => /[가-힣]/.test(c)).length / letters.length;
}

function grade(test, reply) {
  const problems = [];
  if (test.kind === "tool") {
    const call = reply.calls[0];
    if (!call) problems.push("동작을 부르지 않았다");
    else if (call.name !== test.tool) problems.push(`다른 동작을 불렀다 (${call.name})`);
    else {
      const flat = JSON.stringify(call.arguments);
      for (const re of test.args) if (!re.test(flat)) problems.push(`넘긴 값에 ${re} 가 없다`);
    }
  } else {
    if (reply.calls.length && test.kind === "plain") problems.push(`필요 없는 동작을 불렀다 (${reply.calls[0].name})`);
    if (!reply.text) problems.push("답이 비었다");
    else {
      // 영어 단어를 묻는 문제(p6)만 빼고, 답의 글자 대부분이 한글이어야 한다
      if (!["p6", "p17"].includes(test.id) && hangulShare(reply.text.replace(/https?:\/\/\S+/g, "")) < 0.6) problems.push("한국어로 답하지 않았다");
      for (const re of test.want || []) if (!re.test(reply.text)) problems.push(`답에 ${re} 가 없다`);
      for (const re of test.forbid || []) if (re.test(reply.text)) problems.push(`답에 있으면 안 되는 것이 있다 ${re}`);
    }
  }
  return problems;
}

function messagesFor(test) {
  const messages = [{ role: "system", content: SYSTEM }, { role: "user", content: test.ask }];
  if (test.kind === "relay") {
    messages.push({ role: "assistant", content: "", tool_calls: [{ function: { name: test.called.name, arguments: test.called.arguments } }] });
    messages.push({ role: "tool", tool_name: test.called.name, content: JSON.stringify(test.result) });
  }
  return messages;
}

const rate = (tokens, ms) => (ms > 0 ? tokens / (ms / 1000) : 0);
const avg = (list) => (list.length ? list.reduce((a, b) => a + b, 0) / list.length : 0);

async function runModel(model) {
  const rows = [];
  // 첫 호출은 모델을 메모리에 올리는 시간이 섞이므로 따로 한 번 부른다
  let loadMs = 0;
  try {
    const warm = await chat(model, [{ role: "user", content: "안녕" }], false);
    loadMs = warm.loadMs;
  } catch (err) {
    return { model, failed: `켜지 못했어요: ${err.message}`, rows };
  }
  for (const test of CASES) {
    let reply;
    try {
      let messages = messagesFor(test);
      reply = await chat(model, messages, true);
      // 결과 옮기기: 결과를 받고 답 대신 도구를 한 번 더 부르는 모델이 있다 (검색이 실패했으니 다시 찾아본다, 메일이 없으니 넓혀서 찾는다).
      //   실제 해곰에서는 그 호출을 실행하고 이어 가므로 틀린 행동이 아니다 — 같은 결과를 다시 주고 끝까지 본다 (두 번까지).
      //   2026-12-22 전에는 이것을 "답이 비었다" 로 셌다 (Claude Sonnet 5.5 도 걸렸다)
      for (let again = 0; test.kind === "relay" && !reply.text && reply.calls.length && again < 2; again++) {
        const call = reply.calls[0];
        messages = [...messages, { role: "assistant", content: "", tool_calls: [{ function: { name: call.name, arguments: call.arguments } }] }, { role: "tool", tool_name: call.name, content: JSON.stringify(test.result) }];
        const next = await chat(model, messages, true);
        reply = { ...next, wallMs: reply.wallMs + next.wallMs, promptTokens: reply.promptTokens + next.promptTokens, promptMs: reply.promptMs + next.promptMs, outTokens: reply.outTokens + next.outTokens, outMs: reply.outMs + next.outMs, retries: again + 1 };
      }
    } catch (err) {
      rows.push({ test, problems: [err.name === "AbortError" ? `${TIMEOUT_MS / 1000}초 안에 답하지 못했다` : `오류: ${err.message}`], reply: null });
      process.stdout.write("x");
      continue;
    }
    const problems = grade(test, reply);
    rows.push({ test, problems, reply });
    process.stdout.write(problems.length ? "x" : ".");
  }
  process.stdout.write("\n");
  const answered = rows.filter((r) => r.reply);
  const byKind = (kind) => {
    const of = rows.filter((r) => r.test.kind === kind);
    return { pass: of.filter((r) => !r.problems.length).length, total: of.length };
  };
  return {
    model,
    rows,
    loadSeconds: loadMs / 1000,
    tool: byKind("tool"),
    plain: byKind("plain"),
    relay: byKind("relay"),
    pass: rows.filter((r) => !r.problems.length).length,
    total: rows.length,
    readRate: rate(answered.reduce((a, r) => a + r.reply.promptTokens, 0), answered.reduce((a, r) => a + r.reply.promptMs, 0)),
    writeRate: rate(answered.reduce((a, r) => a + r.reply.outTokens, 0), answered.reduce((a, r) => a + r.reply.outMs, 0)),
    avgSeconds: avg(answered.map((r) => r.reply.wallMs)) / 1000,
    maxSeconds: Math.max(0, ...answered.map((r) => r.reply.wallMs)) / 1000,
  };
}

// ------------------------------------------
// 보고서
// ------------------------------------------
function report(results, machine) {
  const lines = [`# 이 PC 의 AI 후보 비교 (${new Date().toISOString().slice(0, 16).replace("T", " ")} UTC)`, "", machine, ""];
  lines.push("| 모델 | 통과 | 동작 고르기 | 그냥 답하기 | 결과 옮기기 | 읽는 속도 | 쓰는 속도 | 질문 하나 평균 | 가장 오래 | 처음 켜는 시간 |");
  lines.push("|---|---|---|---|---|---|---|---|---|---|");
  for (const r of results) {
    if (r.failed) {
      lines.push(`| ${r.model} | ${r.failed} | | | | | | | | |`);
      continue;
    }
    lines.push(
      `| ${r.model} | **${r.pass}/${r.total}** | ${r.tool.pass}/${r.tool.total} | ${r.plain.pass}/${r.plain.total} | ${r.relay.pass}/${r.relay.total} | ` +
        `${r.readRate.toFixed(0)} 토큰/초 | ${r.writeRate.toFixed(1)} 토큰/초 | ${r.avgSeconds.toFixed(1)}초 | ${r.maxSeconds.toFixed(1)}초 | ${r.loadSeconds.toFixed(1)}초 |`
    );
  }
  lines.push("", "통과 수는 기계가 정한 최소 기준이다. 한국어가 자연스러운지는 아래 답을 직접 읽어서 본다.", "");
  for (const r of results) {
    if (r.failed) continue;
    lines.push(`## ${r.model}`, "");
    if (r.tokens) lines.push(`쓴 토큰: 입력 ${r.tokens.in} · 출력 ${r.tokens.out}`, "");
    for (const row of r.rows) {
      const mark = row.problems.length ? "❌" : "✅";
      lines.push(`**${mark} ${row.test.id}** ${row.test.ask.split("\n")[0]}`);
      if (row.reply) {
        if (row.reply.calls.length) lines.push(`- 부른 동작: \`${row.reply.calls.map((c) => `${c.name}(${JSON.stringify(c.arguments)})`).join(" · ")}\``);
        if (row.reply.text) lines.push(`- 답: ${row.reply.text.replace(/\n+/g, " ⏎ ").slice(0, 500)}`);
        lines.push(`- ${(row.reply.wallMs / 1000).toFixed(1)}초${row.reply.retries ? ` · 도구를 ${row.reply.retries}번 더 불렀다` : ""}`);
      }
      for (const p of row.problems) lines.push(`- 문제: ${p}`);
      lines.push("");
    }
  }
  return lines.join("\n");
}

async function main() {
  const os = require("os");
  const machine = `PC: ${os.cpus()[0] ? os.cpus()[0].model : "?"} · 코어 ${os.cpus().length}개 · 메모리 ${Math.round(os.totalmem() / 1024 ** 3)}GB · ${os.platform()} ${os.arch()}`;
  const models = MODELS.length ? MODELS : DEFAULT_MODELS;
  let have = [];
  try {
    if (models.some((x) => !outsideOf(x))) have = await installed();
  } catch (err) {
    console.error(`AI 엔진에 닿지 못했어요 (${BASE}). 해곰을 켠 다음 다시 실행해 주세요.\n  ${err.message}`);
    process.exit(1);
  }
  console.log(machine);
  console.log(`문제 ${CASES.length}개 · 모델 ${models.join(", ")}\n`);
  const results = [];
  for (const model of models) {
    console.log(`▶ ${model}`);
    const vendor = outsideOf(model);
    if (vendor) {
      // 바깥 AI — 받을 것이 없다. 키만 있으면 된다
      if (!process.env[vendor.env]) {
        console.log(`    ${vendor.label} 키가 없어요 — 이렇게 실행해 주세요:  ${vendor.env}=키 npm run bench:models -- ${model}`);
        results.push({ model, failed: `${vendor.label} 키가 없어요 (${vendor.env})`, rows: [] });
        continue;
      }
      const result = await runModel(model);
      results.push(result);
      if (result.failed) console.log(`    ${result.failed}`);
      else {
        const used = result.rows.filter((r) => r.reply).reduce((a, r) => ({ in: a.in + r.reply.promptTokens, out: a.out + r.reply.outTokens }), { in: 0, out: 0 });
        result.tokens = used;
        console.log(`    통과 ${result.pass}/${result.total} · 질문 하나 평균 ${result.avgSeconds.toFixed(1)}초 · 쓴 토큰 입력 ${used.in} / 출력 ${used.out}`);
      }
      continue;
    }
    if (!has(have, model)) {
      if (flag("--no-pull")) {
        console.log("    받아 둔 적이 없어요 — 건너뜁니다 (--no-pull)");
        results.push({ model, failed: "받아 둔 적이 없어요", rows: [] });
        continue;
      }
      try {
        await pull(model);
      } catch (err) {
        console.log(`    받지 못했어요: ${err.message}`);
        results.push({ model, failed: `받지 못했어요: ${err.message}`, rows: [] });
        continue;
      }
    }
    const result = await runModel(model);
    results.push(result);
    if (result.failed) console.log(`    ${result.failed}`);
    else console.log(`    통과 ${result.pass}/${result.total} · 쓰는 속도 ${result.writeRate.toFixed(1)} 토큰/초 · 질문 하나 평균 ${result.avgSeconds.toFixed(1)}초`);
    // 다음 모델이 들어올 자리를 비운다 (메모리가 빠듯한 PC 에서 두 모델이 겹치면 느려진다)
    if (!flag("--keep")) await http("/api/generate", { model, keep_alive: 0 }).catch(() => {});
  }
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-");
  const file = path.join(OUT_DIR, `models-${stamp}.md`);
  fs.writeFileSync(file, report(results, machine));
  fs.writeFileSync(file.replace(/\.md$/, ".json"), JSON.stringify({ machine, results: results.map((r) => ({ ...r, rows: (r.rows || []).map((row) => ({ id: row.test.id, kind: row.test.kind, problems: row.problems, reply: row.reply })) })) }, null, 2));
  console.log(`\n결과: ${file}`);
}

if (require.main === module) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}

module.exports = { CASES, grade, hangulShare, report };
