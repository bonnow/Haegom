// ==========================================
// 모델을 누가 어디서 만들었나
//   받을 모델을 보여 줄 때 나라와 회사를 같이 알려 준다 (2026-12-09 주인님 결정).
//   나라로 미리 빼지 않는다 — 재서 잘되는 것을 목록으로 보여 주고, 무엇을 쓸지는 사용자가 정한다.
//   새 계열이 나오면 여기에 한 줄.
// ==========================================
const ORIGIN = [
  [/^gemma|^medgemma/i, "Google", "미국"],
  [/^gpt-oss/i, "OpenAI", "미국"],
  [/^phi/i, "Microsoft", "미국"],
  [/^llama|^muse/i, "Meta", "미국"],
  [/^granite/i, "IBM", "미국"],
  [/^lfm/i, "Liquid AI", "미국"],
  [/^nemotron/i, "NVIDIA", "미국"],
  [/^claude/i, "Anthropic", "미국"],
  [/^(ministral|mistral|magistral|devstral)/i, "Mistral AI", "프랑스"],
  [/^qwen|^qwq/i, "Alibaba", "중국"],
  [/^deepseek/i, "DeepSeek", "중국"],
  [/^glm/i, "Z.ai (Zhipu)", "중국"],
  [/^mimo/i, "Xiaomi", "중국"],
  [/^hy\d|^hunyuan/i, "Tencent", "중국"],
  [/^kimi/i, "Moonshot AI", "중국"],
  [/^minimax/i, "MiniMax", "중국"],
  [/^snowflake/i, "Snowflake", "미국"],
];

/** @returns {{ maker: string|null, country: string|null }} 모르는 모델은 null — 지어내지 않는다 */
function originOf(modelName) {
  const hit = ORIGIN.find(([re]) => re.test(String(modelName || "")));
  return hit ? { maker: hit[1], country: hit[2] } : { maker: null, country: null };
}

module.exports = { originOf };
