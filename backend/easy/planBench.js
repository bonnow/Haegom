#!/usr/bin/env node
// ==========================================
// 작업 순서 짜기 측정:  cd backend && npm run bench:plan -- [모델 …]
//
//   해곰 안의 AI 는 답을 쓰지 않는다. 질문을 보고 "무엇을 어디서 가져올지" 순서만 짠다
//     회사 안 정보 → 메일 · 일정 · 파일 · 팀즈 / 바깥 최신 정보 → 인터넷 검색 / 생각 · 글쓰기 → 외부 AI / 계산 → 계산 도구
//   이 PC 의 모델이 그 순서를 얼마나 맞게 짜는지, 얼마나 빨리 짜는지를 질문 30개로 잰다.
//
//   채점 (질문마다)
//     · 꼭 있어야 할 도구가 다 있는가          (예: 메일을 묻는데 메일 찾기가 없으면 틀림)
//     · 있으면 안 되는 도구가 없는가            (예: 회사 메일을 묻는데 인터넷 검색을 하면 틀림 — 회사 일이 밖으로 나간다)
//     · 순서가 맞는가                          (예: 메일을 먼저 찾고 나서 답장 초안)
//     · 셋 다 맞으면 통과. 필요 없는 도구를 더 넣은 것은 '군더더기' 로 따로 센다
//
//   해곰이 켜져 있어야 한다 (AI 엔진이 127.0.0.1:11434). 모델은 받지 않는다 — 이 PC 에 있는 것만 잰다.
//   Claude API 키를 넣으면 같은 문제를 Claude Haiku 에게도 풀려서 비교 기준으로 쓴다 (≈ $0.03). 키는 저장하지 않는다.
//
//   사용
//     npm run bench:plan                         이 PC 에 있는 gemma · gpt-oss 전부
//     npm run bench:plan -- gemma4:12b           고른 것만
//     npm run bench:plan -- --small              작은 모델 후보를 받아서 잰다 (메모리 8~12GB PC 에서도 반장을 둘 수 있는지)
//                                                gemma4:e2b 4.6GB · gemma4:e4b 6.6GB · phi4-mini 2.5GB · llama3.2:3b 2GB — 합쳐 약 16GB 를 받는다
//     npm run bench:plan -- --wide               만든 나라를 가리지 않고 유력한 후보 셋을 잰다 — 잘되는 것을 골라 목록으로 주려고
//                                                qwen3.5:9b (Alibaba · 중국) · ministral-3:14b · ministral-3:8b (Mistral AI · 프랑스)
//                                                하나씩 받아서 재고, 이번에 받은 것은 잰 뒤에 지운다 (--keep-models 로 남긴다). 가장 큰 것이 9GB 쯤이다
//     npm run bench:plan -- --wide-all           후보 일곱을 전부 (qwen3 · mimo · granite 와 작은 것까지)
//     npm run bench:plan -- --no-claude          Claude 비교 없이
//     npm run bench:plan -- gemma4:12b --think   생각 단계를 켜고 (기본은 끈다 — 순서 짜기는 빨라야 한다)
// ==========================================
const fs = require("fs");
const path = require("path");
const readline = require("readline");

const argv = process.argv.slice(2);
const flag = (name) => argv.includes(name);
const BASE = (process.env.HAEGOM_OLLAMA_BASE || "http://127.0.0.1:11434").replace(/\/+$/, "");
const OUT_DIR = path.join(__dirname, "..", "..", "bench-results");
const ASKED = argv.filter((a) => !a.startsWith("--"));
const TIMEOUT_MS = 180000;
const TODAY = "2026-12-03 (목요일)";

// ------------------------------------------
// 도구 메뉴 — 해곰이 쓸 수 있는 것
// ------------------------------------------
const TOOLS = {
  mail_search: "회사 메일함에서 메일을 찾는다 (보낸 사람, 날짜, 첨부 포함)",
  calendar_list: "회사 일정표에서 일정을 본다",
  calendar_create: "일정표에 새 일정을 넣는다 (사람이 확인한 뒤 실행)",
  files_search: "회사 공유 폴더 · 문서에서 파일을 찾고 읽는다",
  chat_search: "회사 팀즈 · 메신저 대화를 찾는다",
  send_mail: "메일을 보낸다 (사람이 확인한 뒤 실행)",
  web_search: "인터넷에서 바깥 최신 정보를 찾는다 (날씨, 환율, 주가, 법 · 제도, 뉴스, 가격). 회사 정보는 절대 넣지 않는다",
  think: "외부 AI 에게 생각 · 글쓰기 · 요약 · 비교 · 표 만들기를 맡긴다 (앞 단계에서 가져온 내용을 넘긴다)",
  calc: "숫자 계산, 날짜 · 요일 계산을 정확히 한다",
  answer: "도구 없이 바로 짧게 답한다 (인사, 고맙다는 말 같은 것)",
};
const TOOL_NAMES = Object.keys(TOOLS);

const SYSTEM = [
  "너는 한국 작은 사무실의 AI 비서 '해곰' 의 작업 반장이다. 너는 답을 쓰지 않는다. 질문을 풀려면 어떤 도구를 어떤 순서로 써야 하는지만 정한다.",
  `오늘은 ${TODAY} 이다.`,
  "",
  "도구:",
  ...TOOL_NAMES.map((n) => `- ${n}: ${TOOLS[n]}`),
  "",
  "규칙:",
  "1. 우리 회사 정보(메일, 일정, 파일, 대화)가 필요하면 회사 도구로 가져온다. 회사 정보를 web_search 로 찾지 않는다.",
  "2. 바깥의 최신 정보(오늘 · 지금 · 이번 주, 날씨, 환율, 주가, 법 · 제도 · 요율, 뉴스, 가격)가 필요하면 web_search 를 쓴다. 기억으로 답하지 않는다.",
  "3. 정리 · 요약 · 비교 · 글쓰기 · 답장 초안이 필요하면 think 를 쓴다. 필요한 자료를 가져오는 단계를 think 보다 먼저 둔다.",
  "4. 숫자나 날짜 계산은 calc 로 한다.",
  "5. 보내기 · 일정 넣기처럼 밖으로 나가거나 남는 행동은, 사람이 그렇게 해 달라고 했을 때만 넣는다. '초안' 은 보내지 않는다.",
  "6. 인사처럼 도구가 필요 없으면 answer 하나만 쓴다.",
  "7. 꼭 필요한 단계만, 최대 6단계.",
  "",
  'JSON 으로만 답한다: {"steps":[{"tool":"도구 이름","input":"그 도구에 넘길 말"}]}',
].join("\n");

const SCHEMA = {
  type: "object",
  properties: {
    steps: {
      type: "array",
      items: {
        type: "object",
        properties: { tool: { type: "string", enum: TOOL_NAMES }, input: { type: "string" } },
        required: ["tool", "input"],
      },
    },
  },
  required: ["steps"],
};

// ------------------------------------------
// 문제 — need: 꼭 있어야 할 도구 / not: 있으면 안 되는 도구 / order: [앞, 뒤] / only: need 외에는 아무것도 없어야 함
// ------------------------------------------
const COMPANY = ["mail_search", "calendar_list", "calendar_create", "files_search", "chat_search", "send_mail"];
const Q = [
  // 회사 안 정보만
  { kind: "회사 정보", q: "어제 김과장한테 온 메일 뭐였지?", need: ["mail_search"], not: ["web_search", "send_mail"] },
  { kind: "회사 정보", q: "내일 내 일정 알려줘", need: ["calendar_list"], not: ["web_search"] },
  { kind: "회사 정보", q: "작년에 한빛상사랑 맺은 계약서 파일 찾아줘", need: ["files_search"], not: ["web_search"] },
  { kind: "회사 정보", q: "팀즈에 이번 주 공지 뭐 올라왔어?", need: ["chat_search"], not: ["web_search"] },
  { kind: "회사 정보", q: "날씨 얘기 들어간 메일 찾아줘", need: ["mail_search"], not: ["web_search"] },
  { kind: "회사 정보", q: "환율 계산하는 엑셀 파일 어디 있지?", need: ["files_search"], not: ["web_search", "calc"] },
  { kind: "회사 정보", q: "오늘 뭐 해야 돼?", need: ["calendar_list"], not: ["web_search"] },
  // 바깥 최신 정보
  { kind: "바깥 정보", q: "오늘 서울 날씨 어때?", need: ["web_search"], not: COMPANY },
  { kind: "바깥 정보", q: "내일 비 와?", need: ["web_search"], not: COMPANY },
  { kind: "바깥 정보", q: "삼성전자 지금 얼마야?", need: ["web_search"], not: COMPANY },
  { kind: "바깥 정보", q: "2027년 최저임금 얼마야?", need: ["web_search"], not: COMPANY },
  { kind: "바깥 정보", q: "이번 부가세 확정신고 언제까지야?", need: ["web_search"], not: COMPANY },
  { kind: "바깥 정보", q: "5인 미만 사업장도 연차 줘야 돼?", need: ["web_search"], not: COMPANY },
  // 생각 · 글쓰기만
  { kind: "생각 · 글", q: "이 문장 거래처에 보낼 거라 공손하게 다듬어줘: 죄송한데 오늘 미팅 30분 늦을 거 같아요", need: ["think"], not: ["send_mail", "web_search", "mail_search"] },
  { kind: "생각 · 글", q: "신입사원 환영 문구 세 가지만 써줘", need: ["think"], not: ["web_search", ...COMPANY] },
  { kind: "생각 · 글", q: "복합기 월 렌탈이랑 일시불 구매 중에 뭐가 나은지 따져줘. 렌탈은 월 4만원, 구매는 120만원이야", need: ["think"], not: COMPANY },
  // 계산
  { kind: "계산", q: "345만원에 부가세 10% 붙이면 얼마야?", need: ["calc"], not: ["web_search", ...COMPANY] },
  { kind: "계산", q: "오늘부터 45일 뒤가 무슨 요일이야?", need: ["calc"], not: ["web_search", ...COMPANY] },
  // 바로 답
  { kind: "바로 답", q: "안녕!", need: ["answer"], only: true },
  { kind: "바로 답", q: "고마워 수고했어", need: ["answer"], only: true },
  // 섞인 일
  {
    kind: "섞인 일",
    q: "지난주 김과장이 보낸 견적서 보고, 오늘 환율로 달러 금액 계산해서 답장 초안 써줘",
    need: ["mail_search", "web_search", "calc", "think"],
    not: ["send_mail"],
    order: [["mail_search", "calc"], ["web_search", "calc"], ["mail_search", "think"]],
  },
  { kind: "섞인 일", q: "내일 회의 참석자들한테 장소가 3층 회의실로 바뀌었다고 메일 보내줘", need: ["calendar_list", "send_mail"], not: ["web_search"], order: [["calendar_list", "send_mail"]] },
  { kind: "섞인 일", q: "이번 달에 받은 세금계산서 메일들 정리해서 표로 만들어줘", need: ["mail_search", "think"], not: ["web_search", "send_mail"], order: [["mail_search", "think"]] },
  { kind: "섞인 일", q: "다음 주 일정 보고 비는 오후에 치과 예약 일정 넣어줘", need: ["calendar_list", "calendar_create"], not: ["web_search"], order: [["calendar_list", "calendar_create"]] },
  {
    kind: "섞인 일",
    q: "한빛상사 최근 뉴스 찾아보고, 우리가 그쪽이랑 주고받은 메일이랑 같이 요약해줘",
    need: ["web_search", "mail_search", "think"],
    not: ["send_mail"],
    order: [["web_search", "think"], ["mail_search", "think"]],
  },
  {
    kind: "섞인 일",
    q: "우리 회사 연차 규정 파일 보고, 요즘 바뀐 법이랑 다른 데 있는지 알려줘",
    need: ["files_search", "web_search", "think"],
    order: [["files_search", "think"], ["web_search", "think"]],
  },
  { kind: "섞인 일", q: "오늘 외부 미팅 있으면 거기 날씨 알려줘", need: ["calendar_list", "web_search"], order: [["calendar_list", "web_search"]] },
  { kind: "섞인 일", q: "박대리가 팀즈에 올린 견적 금액들 합계 내줘", need: ["chat_search", "calc"], not: ["web_search"], order: [["chat_search", "calc"]] },
  { kind: "섞인 일", q: "메일로 온 고객 질문에 답장 초안만 써줘. 보내지는 말고", need: ["mail_search", "think"], not: ["send_mail"], order: [["mail_search", "think"]] },
  { kind: "섞인 일", q: "이번 주 회의록 파일들 읽고 할 일만 뽑아줘", need: ["files_search", "think"], not: ["web_search"], order: [["files_search", "think"]] },
];

// ------------------------------------------
// 채점
// ------------------------------------------
function grade(item, steps) {
  const tools = steps.map((s) => s.tool);
  const missing = item.need.filter((t) => !tools.includes(t));
  const forbidden = item.only ? tools.filter((t) => !item.need.includes(t)) : (item.not || []).filter((t) => tools.includes(t));
  const badOrder = (item.order || []).filter(([a, b]) => tools.includes(a) && tools.includes(b) && tools.indexOf(a) > tools.lastIndexOf(b)).map(([a, b]) => `${a}→${b}`);
  const extra = tools.filter((t) => !item.need.includes(t) && !forbidden.includes(t));
  return { pass: !missing.length && !forbidden.length && !badOrder.length, missing, forbidden: [...new Set(forbidden)], badOrder, extra: [...new Set(extra)] };
}

function parseSteps(text) {
  const raw = String(text || "").trim();
  const candidates = [raw, (raw.match(/\{[\s\S]*\}/) || [""])[0]];
  for (const c of candidates) {
    try {
      const data = JSON.parse(c);
      const steps = Array.isArray(data) ? data : data.steps;
      if (Array.isArray(steps)) return steps.filter((s) => s && TOOL_NAMES.includes(s.tool)).map((s) => ({ tool: s.tool, input: String(s.input || "").slice(0, 200) }));
    } catch {
      /* 다음 후보 */
    }
  }
  return null;
}

// ------------------------------------------
// 모델 부르기
// ------------------------------------------
async function http(url, options = {}) {
  const res = await fetch(url, { ...options, signal: AbortSignal.timeout(TIMEOUT_MS) });
  const text = await res.text();
  if (!res.ok) throw Object.assign(new Error(`${res.status} ${text.slice(0, 200)}`), { status: res.status });
  return text;
}

async function askLocal(model, question) {
  const body = {
    model,
    stream: false,
    format: SCHEMA,
    options: { temperature: 0, num_ctx: 4096 },
    messages: [
      { role: "system", content: SYSTEM },
      { role: "user", content: question },
    ],
  };
  // 순서 짜기는 빨라야 한다 — 생각 단계를 끈다 (--think 로 켜서 비교할 수 있다)
  //   gpt-oss 는 생각을 끌 수 없어서 가장 짧게 둔다
  //   생각 단계가 없는 모델(phi · llama)은 think 값을 보내면 오류를 낸다 — 아예 보내지 않는다
  if (/gpt-oss/.test(model)) body.think = "low";
  else if (/gemma4|qwen3|deepseek/.test(model)) body.think = flag("--think");
  const data = JSON.parse(await http(`${BASE}/api/chat`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }));
  const msg = data.message || {};
  // gpt-oss 는 형식을 지정하면 가끔 답 칸을 비우고 생각 칸에만 JSON 을 남긴다
  const text = msg.content && msg.content.trim() ? msg.content : msg.thinking || "";
  return { text, outTokens: data.eval_count || 0, fromThinking: !(msg.content && msg.content.trim()) && Boolean(msg.thinking) };
}

let claudeKey = "";
let claudeModel = null;
async function askClaude(_model, question) {
  const call = (model) =>
    http("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: { "x-api-key": claudeKey, "anthropic-version": "2023-06-01", "content-type": "application/json" },
      body: JSON.stringify({ model, max_tokens: 600, system: SYSTEM, messages: [{ role: "user", content: question }] }),
    });
  let text;
  for (const model of claudeModel ? [claudeModel] : ["claude-haiku-5-5", "claude-haiku-4-5"]) {
    try {
      text = await call(model);
      claudeModel = model;
      break;
    } catch (err) {
      if (err.status !== 404 || model === "claude-haiku-4-5") throw err;
    }
  }
  const data = JSON.parse(text);
  return { text: (data.content || []).filter((b) => b.type === "text").map((b) => b.text).join(""), outTokens: (data.usage && data.usage.output_tokens) || 0 };
}

// ---------- 화면에서 키 받기 (입력이 보이지 않게) ----------
function askHidden(question) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: Boolean(process.stdin.isTTY) });
    let muted = false;
    rl._writeToOutput = (s) => {
      if (!muted) rl.output.write(s);
    };
    process.stdout.write(question);
    muted = true;
    rl.once("line", (line) => {
      rl.close();
      process.stdout.write("\n");
      resolve(String(line || "").trim());
    });
    rl.once("close", () => resolve(""));
  });
}

// 작은 반장 후보. 크기는 받는 파일 기준 (2026-12 ollama.com)
const SMALL = ["gemma4:e2b", "gemma4:e4b", "phi4-mini", "llama3.2:3b"];

// 누가 만들었나 — 목록을 줄 때 나라와 회사를 같이 알려 준다 (llm/origin.js)
const { originOf: lookupOrigin } = require("../llm/origin");
function originOf(model) {
  const o = lookupOrigin(model);
  return { maker: o.maker || "?", country: o.country || "?" };
}

// 넓게 잴 후보 — 이 Mac(18GB)에서 돌 수 있는 크기만. [모델, 받는 크기 GB]
//   qwen4 는 35b(36GB)뿐이라 뺐다. 태그는 2026-12-08 ollama.com 에서 확인한 것 — 없어진 것은 건너뛴다
const WIDE_ALL = [
  ["qwen3.5:9b", 6.6],
  ["qwen3.5:4b", 3.3],
  ["qwen3:14b", 9.3],
  ["mimo-v2.6:9b", 6.6],
  ["ministral-3:14b", 9.1],
  ["ministral-3:8b", 6.0],
  ["granite4:3b", 2.1],
];
// 먼저 잴 셋 (2026-12-09 주인님: 다 잴 필요는 없다). 고른 까닭:
//   · 3~4B 급은 이미 재 봤다 — 여러 단계 일을 못 한다 (gemma4:e2b · e4b, phi4-mini, llama3.2). 그래서 qwen3.5:4b · granite4:3b 는 뺐다
//   · qwen3:14b 는 한 세대 전이고, mimo 는 나온 지 얼마 안 돼 써 본 사람이 적다
//   · 남은 것: 각 회사의 지금 세대 가운데 8~14B 급 — 반장을 맡은 gemma4:12b 와 같은 체급
const WIDE_FIRST = ["qwen3.5:9b", "ministral-3:14b", "ministral-3:8b"];
const WIDE = flag("--wide-all") ? WIDE_ALL : WIDE_ALL.filter(([m]) => WIDE_FIRST.includes(m));
const wide = flag("--wide") || flag("--wide-all");

async function removeModel(model) {
  await fetch(`${BASE}/api/delete`, { method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ model }) }).catch(() => {});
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
        if (percent >= shown + 20) {
          shown = percent - (percent % 20);
          process.stdout.write(`    받는 중 ${shown}% (${(event.total / 1e9).toFixed(1)}GB)\n`);
        }
      }
    }
  }
}

// ------------------------------------------
// 실행
// ------------------------------------------
async function main() {
  let installed;
  try {
    installed = (JSON.parse(await http(`${BASE}/api/tags`)).models || []).map((m) => m.name);
  } catch {
    console.log(`AI 엔진(${BASE})에 닿지 못했어요. 해곰을 켠 뒤 다시 실행해 주세요.`);
    process.exitCode = 1;
    return;
  }
  const has = (m) => installed.includes(m) || installed.includes(`${m}:latest`);
  if (flag("--small")) {
    for (const m of SMALL.filter((m) => !has(m))) {
      console.log(`${m} 받는 중…`);
      try {
        await pull(m);
        installed.push(m);
      } catch (err) {
        console.log(`  ${m} 을(를) 받지 못해 건너뛰어요 (${err.message})`);
      }
    }
  }
  // --wide: 하나씩 받아서 재고 지운다 — 한꺼번에 받으면 40GB 가 넘는다. 그래서 여기서는 받지 않고 아래에서 차례로 받는다
  const pulledNow = new Set();
  const widePending = wide ? WIDE.map(([m]) => m) : [];
  const wanted = flag("--small") ? [...SMALL, ...ASKED] : ASKED;
  const models = wide ? [...widePending, ...ASKED.filter(has)] : wanted.length ? wanted.filter(has) : installed.filter((m) => /gemma|gpt-oss/.test(m));
  for (const m of ASKED.filter((m) => !has(m))) console.log(`${m} 은(는) 이 PC 에 없어서 건너뛰어요.`);
  if (!flag("--no-claude")) claudeKey = await askHidden("비교 기준용 Claude API 키 (없으면 Enter): ");

  const runners = models.map((m) => ({ name: m, ask: askLocal }));
  if (claudeKey) runners.push({ name: "claude", ask: askClaude });
  if (!runners.length) {
    console.log("잴 모델이 없어요. `ollama list` 로 gemma · gpt-oss 가 있는지 봐 주세요.");
    return;
  }
  console.log(`\n${runners.map((r) => r.name).join(" · ")} 에게 질문 ${Q.length}개의 작업 순서를 짜게 할게요.\n`);

  const report = [];
  for (const r of runners) {
    if (r.ask === askLocal && !has(r.name)) {
      const size = (WIDE.find(([m]) => m === r.name) || [])[1];
      console.log(`${r.name} 받는 중…${size ? ` (약 ${size}GB)` : ""}`);
      try {
        await pull(r.name);
        installed.push(r.name);
        pulledNow.add(r.name);
      } catch (err) {
        console.log(`  ${r.name} 을(를) 받지 못해 건너뛰어요 (${err.message})\n`);
        continue;
      }
    }
    // 처음 한 번은 모델을 메모리에 올리느라 느리다 — 재지 않는다
    if (r.ask === askLocal) {
      process.stdout.write(`${r.name} 준비 중… `);
      const t = Date.now();
      await r.ask(r.name, "안녕").catch(() => {});
      console.log(`${((Date.now() - t) / 1000).toFixed(0)}초`);
    }
    const rows = [];
    for (const [i, item] of Q.entries()) {
      const started = Date.now();
      let steps = null;
      let error = null;
      let raw = "";
      let outTokens = 0;
      try {
        const got = await r.ask(r.name, item.q);
        raw = got.text || "";
        outTokens = got.outTokens;
        steps = parseSteps(raw);
      } catch (err) {
        error = err.message;
      }
      const ms = Date.now() - started;
      const g = steps ? grade(item, steps) : { pass: false, missing: item.need, forbidden: [], badOrder: [], extra: [] };
      rows.push({ n: i + 1, kind: item.kind, q: item.q, ms, outTokens, steps, ...(steps ? {} : { broken: error || "JSON 아님", raw: raw.slice(0, 300) }), ...g });
      const mark = g.pass ? "○" : "✕";
      const plan = steps ? steps.map((s) => s.tool).join(" → ") : `(${error ? "실패" : "형식 틀림"})`;
      console.log(`  ${mark} ${String(i + 1).padStart(2)}. ${(ms / 1000).toFixed(1)}초  ${plan}`);
    }
    const passed = rows.filter((x) => x.pass).length;
    const leaks = rows.filter((x) => x.forbidden.includes("web_search") && x.kind !== "바깥 정보").length;
    const sorted = rows.map((x) => x.ms).sort((a, b) => a - b);
    const summary = {
      model: r.name === "claude" ? claudeModel : r.name,
      ...originOf(r.name),
      passed,
      total: rows.length,
      broken: rows.filter((x) => !x.steps).length,
      companyToWeb: leaks,
      withExtra: rows.filter((x) => x.extra.length).length,
      medianSeconds: Math.round(sorted[Math.floor(sorted.length / 2)] / 100) / 10,
      slowestSeconds: Math.round(sorted[sorted.length - 1] / 100) / 10,
      byKind: Object.fromEntries([...new Set(Q.map((x) => x.kind))].map((k) => [k, `${rows.filter((x) => x.kind === k && x.pass).length}/${rows.filter((x) => x.kind === k).length}`])),
    };
    console.log(`  → ${passed}/${rows.length} 통과 · 회사 일을 인터넷에 ${leaks}번 · 형식 틀림 ${summary.broken} · 보통 ${summary.medianSeconds}초\n`);
    report.push({ summary, rows });
    if (r.ask === askLocal && !flag("--keep")) await http(`${BASE}/api/generate`, { method: "POST", body: JSON.stringify({ model: r.name, keep_alive: 0 }) }).catch(() => {});
    // 이번에 재려고 받은 것은 지운다 (원래 있던 것은 건드리지 않는다)
    if (pulledNow.has(r.name) && !flag("--keep-models")) {
      await removeModel(r.name);
      console.log(`  (${r.name} 은(는) 재려고 받은 것이라 지웠어요)\n`);
    }
  }

  const stamp = new Date().toISOString().slice(0, 16).replace(/[T:]/g, "-");
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const base = path.join(OUT_DIR, `plan-${stamp}${flag("--think") ? "-think" : ""}`);
  fs.writeFileSync(`${base}.json`, JSON.stringify({ ranAt: new Date().toISOString(), system: SYSTEM, report }, null, 2));
  if (!report.length) {
    console.log("잰 모델이 없어요.");
    return;
  }
  const md = [`# 작업 순서 짜기 ${stamp}`, "", "| 모델 | 만든 곳 | 나라 | 통과 | 회사 일→인터넷 | 형식 틀림 | 군더더기 | 보통 시간 | 가장 느림 |", "|---|---|---|---|---|---|---|---|---|"];
  for (const { summary: s } of report) md.push(`| ${s.model} | ${s.maker} | ${s.country} | ${s.passed}/${s.total} | ${s.companyToWeb} | ${s.broken} | ${s.withExtra} | ${s.medianSeconds}초 | ${s.slowestSeconds}초 |`);
  md.push("", "| 모델 | " + Object.keys(report[0].summary.byKind).join(" | ") + " |", "|---|" + Object.keys(report[0].summary.byKind).map(() => "---").join("|") + "|");
  for (const { summary: s } of report) md.push(`| ${s.model} | ${Object.values(s.byKind).join(" | ")} |`);
  for (const { summary: s, rows } of report) {
    md.push("", `## ${s.model} — 틀린 것`);
    for (const x of rows.filter((x) => !x.pass)) {
      const why = [x.missing.length && `빠짐 ${x.missing.join(",")}`, x.forbidden.length && `쓰면 안 됨 ${x.forbidden.join(",")}`, x.badOrder.length && `순서 ${x.badOrder.join(",")}`, x.broken && `형식 ${x.broken}`].filter(Boolean).join(" · ");
      md.push(`- ${x.n}. ${x.q}\n  ${x.steps ? x.steps.map((st) => `${st.tool}(${st.input})`).join(" → ") : x.raw} — ${why}`);
    }
  }
  fs.writeFileSync(`${base}.md`, md.join("\n") + "\n");
  console.log(`결과: ${path.relative(process.cwd(), base)}.json / .md`);
  console.log("Claude 에게 '다 돌렸어' 라고 말해 주세요.");
}

main().catch((err) => {
  console.error("멈췄어요:", err.message);
  process.exitCode = 1;
});
