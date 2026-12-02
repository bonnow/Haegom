// ==========================================
// 대화 기록이 모델에게 어떤 모양으로 가는가:  npm run history:check
//
//   "자산 목록은 잘 나오는데 그 다음 질문에 답을 못 한다" 는 증상은 여기서 난다.
//   지난 턴의 도구 호출·결과가 모델 템플릿이 소화하지 못하는 모양으로 가거나,
//   창 크기(num_ctx)가 매 턴 바뀌어 모델이 다시 적재되는 경우다.
// ==========================================
const conversations = require("./conversations");
const ollama = require("../llm/providers/ollama");

const { bucketCtx, contextWindow, toOllamaMessages } = ollama._internals;

let pass = 0;
const fails = [];
function check(name, fn) {
  try {
    const r = fn();
    if (r === true) { pass += 1; return; }
    fails.push(`${name} — ${r || "false"}`);
  } catch (err) {
    fails.push(`${name} — ${err.message}`);
  }
}

// 실제로 났던 대화: 자산 목록 → (도구 호출 + 결과) → 다음 질문
const HISTORY = [
  { role: "user", content: "show my asset list" },
  { role: "assistant", content: "", toolCalls: [{ id: "call_a1", name: "servicenow__my_assets", arguments: {} }] },
  { role: "tool", toolCallId: "call_a1", name: "servicenow__my_assets", content: '{"assets":[{"name":"MacBook Air"}]}' },
  { role: "assistant", content: "Here is your asset list." },
  { role: "user", content: "I need new equipment. What can I request?" },
];

// ---------- 창 크기 ----------
check("대화가 한 마디 길어져도 창 크기는 그대로다 (모델이 다시 적재되지 않게)", () => {
  const small = contextWindow({}, [HISTORY.slice(0, 2)], 1024);
  const bigger = contextWindow({}, [HISTORY], 1024);
  return small === bigger || `${small} vs ${bigger}`;
});
check("창 크기는 정해진 칸으로만 올라간다", () => {
  const seen = new Set();
  for (let n = 1; n <= 40000; n += 137) seen.add(bucketCtx(n));
  return [...seen].every((v) => [8192, 16384, 32768].includes(v)) || [...seen].join(",");
});
check("칸은 필요한 만큼은 준다", () => (bucketCtx(9000) === 16384 && bucketCtx(8192) === 8192 ? true : `${bucketCtx(9000)} / ${bucketCtx(8192)}`));
check("관리자가 값을 정했으면 그대로 쓴다", () => (contextWindow({ numCtx: 4096 }, [HISTORY]) === 4096 ? true : "overridden"));
check("아주 긴 대화도 상한 안에서 멈춘다", () => contextWindow({}, ["가".repeat(400000)], 1024) === 32768);

// ---------- 모델에게 가는 메시지 모양 ----------
check("도구 호출에 id 가 남는다 (결과와 짝이 맞아야 하는 템플릿이 있다)", () => {
  const out = toOllamaMessages(HISTORY);
  const call = out.find((m) => m.tool_calls);
  return (call.tool_calls[0].id === "call_a1" && call.tool_calls[0].type === "function") || JSON.stringify(call);
});
check("도구 결과에도 어느 호출의 것인지 남는다", () => {
  const out = toOllamaMessages(HISTORY);
  const tool = out.find((m) => m.role === "tool");
  return (tool.tool_call_id === "call_a1" && tool.tool_name === "servicenow__my_assets") || JSON.stringify(tool);
});
check("id 가 없던 예전 기록도 그대로 보낼 수 있다", () => {
  const out = toOllamaMessages([{ role: "assistant", content: "", toolCalls: [{ name: "x", arguments: {} }] }, { role: "tool", name: "x", content: "{}" }]);
  return (out[0].tool_calls[0].id === undefined && out[1].tool_call_id === undefined) || JSON.stringify(out);
});
check("메시지 수는 변하지 않는다", () => toOllamaMessages(HISTORY).length === HISTORY.length);

// ---------- 빈 응답 재시도용 변환 ----------
check("도구 메시지가 사라진다", () => {
  const flat = conversations.flattenToolExchanges(HISTORY);
  return flat.every((m) => m.role !== "tool" && !m.toolCalls) || JSON.stringify(flat.map((m) => m.role));
});
check("도구가 돌려준 내용은 남는다", () => {
  const flat = conversations.flattenToolExchanges(HISTORY);
  return JSON.stringify(flat).includes("MacBook Air") || "lost the result";
});
check("사용자 질문은 그대로, 순서도 그대로", () => {
  const flat = conversations.flattenToolExchanges(HISTORY);
  const users = flat.filter((m) => m.role === "user").map((m) => m.content);
  return (users.length === 2 && users[1].startsWith("I need new equipment") && flat[flat.length - 1].role === "user") || JSON.stringify(users);
});
check("도구를 쓴 적이 없으면 아무것도 바뀌지 않는다", () => {
  const plain = [{ role: "user", content: "hi" }, { role: "assistant", content: "hello" }];
  return JSON.stringify(conversations.flattenToolExchanges(plain)) === JSON.stringify(plain) || "changed";
});
check("연속된 도구 호출은 한 덩어리로 눕는다", () => {
  const many = [
    { role: "user", content: "q" },
    { role: "assistant", content: "", toolCalls: [{ id: "1", name: "a", arguments: {} }] },
    { role: "tool", toolCallId: "1", name: "a", content: "A" },
    { role: "assistant", content: "", toolCalls: [{ id: "2", name: "b", arguments: {} }] },
    { role: "tool", toolCallId: "2", name: "b", content: "B" },
  ];
  const flat = conversations.flattenToolExchanges(many);
  return (flat.length === 2 && flat[1].content.includes("A") && flat[1].content.includes("B")) || JSON.stringify(flat);
});
check("눕힌 기록은 빈 메시지를 만들지 않는다", () => {
  const flat = conversations.flattenToolExchanges(HISTORY);
  return flat.every((m) => typeof m.content === "string" && m.content.length > 0) || JSON.stringify(flat);
});

console.log(`\n대화 기록 · 모델 창: ${pass}/${pass + fails.length} 통과`);
if (fails.length) {
  for (const f of fails) console.error("  ✗", f);
  process.exitCode = 1;
}
