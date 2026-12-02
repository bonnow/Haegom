// ==========================================
// Anthropic Claude 어댑터 — Messages API (https://docs.anthropic.com/en/api/messages)
// 임베딩 API 는 없으므로 답변(chat) 용도만 지원
// ==========================================
const { ProviderError, request, readJson, trimBase } = require("./http");

const LABEL = "Anthropic";
const API_VERSION = "2023-06-01";
const DEFAULT_MAX_TOKENS = 4096;
const JSON_INSTRUCTION = "Respond with a single valid JSON object only. Do not add any text before or after it.";

// 사용자가 .../v1 까지 넣어도 동작하게
function baseOf(connection) {
  return trimBase(connection.baseUrl).replace(/\/v1$/i, "");
}

function call(connection, path, options = {}) {
  return request(baseOf(connection) + path, {
    timeoutMs: connection.timeoutMs,
    ...options,
    headers: { "x-api-key": connection.apiKey || "", "anthropic-version": API_VERSION },
    tls: connection.tls,
    label: connection.name || LABEL,
  });
}

// ---------- 상태 / 모델 목록 ----------
async function listModels(connection) {
  const label = connection.name || LABEL;
  const models = [];
  let afterId = "";
  for (let page = 0; page < 10; page++) {
    const query = `?limit=1000${afterId ? `&after_id=${encodeURIComponent(afterId)}` : ""}`;
    const res = await call(connection, `/v1/models${query}`, { timeoutMs: 15000 });
    const data = await readJson(res, "model list", label);
    for (const m of data.data || []) models.push({ name: m.id, displayName: m.display_name || "" });
    if (!data.has_more || !data.last_id) break;
    afterId = data.last_id;
  }
  return models;
}

async function ping(connection) {
  const started = Date.now();
  const models = await listModels(connection);
  return {
    summary: `모델 ${models.length}개 사용 가능`,
    version: API_VERSION,
    models,
    latencyMs: Date.now() - started,
  };
}

async function listRunning() {
  return [];
}

async function detectCapabilities() {
  return ["chat"];
}

// ---------- 추론 ----------
async function generate(connection, model, { prompt, system, format, options = {} }) {
  const modelOptions = model.options || {};
  const systemParts = [];
  if (system) systemParts.push(system);
  if (format === "json") systemParts.push(JSON_INSTRUCTION);

  const body = {
    model: model.model,
    max_tokens: modelOptions.maxOutputTokens || options.maxTokens || DEFAULT_MAX_TOKENS,
    messages: [{ role: "user", content: prompt }],
  };
  if (systemParts.length) body.system = systemParts.join("\n\n");
  const temperature = options.temperature !== undefined ? options.temperature : modelOptions.temperature;
  if (temperature !== undefined) body.temperature = Math.min(1, Math.max(0, temperature));

  const res = await call(connection, "/v1/messages", { method: "POST", body });
  const data = await readJson(res, "message", connection.name || LABEL);
  // 529 overloaded 는 readJson 에서 retryable(>=500) 로 처리됨
  let text = (data.content || [])
    .filter((block) => block.type === "text")
    .map((block) => block.text)
    .join("");
  if (format === "json") text = extractJson(text);
  const usage = data.usage || {};
  return {
    text,
    usage: {
      promptTokens: (usage.input_tokens || 0) + (usage.cache_read_input_tokens || 0) + (usage.cache_creation_input_tokens || 0),
      completionTokens: usage.output_tokens || 0,
    },
  };
}

// ---------- 대화 + 도구 호출 ----------
// 연속된 같은 역할 메시지는 하나로 합친다 (tool_result 는 user 메시지의 블록)
function toAnthropicMessages(messages) {
  const out = [];
  const push = (role, blocks) => {
    if (!blocks.length) return;
    const last = out[out.length - 1];
    if (last && last.role === role) last.content.push(...blocks);
    else out.push({ role, content: [...blocks] });
  };
  for (const m of messages) {
    if (m.role === "system") continue;
    if (m.role === "user") push("user", [{ type: "text", text: m.content || " " }]);
    else if (m.role === "tool") {
      push("user", [{ type: "tool_result", tool_use_id: m.toolCallId, content: m.content || "", ...(m.isError ? { is_error: true } : {}) }]);
    } else if (m.role === "assistant") {
      const blocks = [];
      if (m.content) blocks.push({ type: "text", text: m.content });
      for (const tc of m.toolCalls || []) blocks.push({ type: "tool_use", id: tc.id, name: tc.name, input: tc.arguments || {} });
      push("assistant", blocks.length ? blocks : [{ type: "text", text: "…" }]);
    }
  }
  // tool_result 블록은 user 메시지 맨 앞에 와야 한다
  for (const m of out) {
    if (m.role === "user") m.content.sort((a, b) => (a.type === "tool_result" ? 0 : 1) - (b.type === "tool_result" ? 0 : 1));
  }
  return out;
}

async function chat(connection, model, { messages, tools, options = {} }) {
  const modelOptions = model.options || {};
  const system = messages
    .filter((m) => m.role === "system")
    .map((m) => m.content)
    .join("\n\n");
  const body = {
    model: model.model,
    max_tokens: modelOptions.maxOutputTokens || options.maxTokens || DEFAULT_MAX_TOKENS,
    messages: toAnthropicMessages(messages),
  };
  if (system) body.system = system;
  if (tools && tools.length) {
    body.tools = tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.parameters }));
  }
  const temperature = options.temperature !== undefined ? options.temperature : modelOptions.temperature;
  if (temperature !== undefined) body.temperature = Math.min(1, Math.max(0, temperature));

  const res = await call(connection, "/v1/messages", { method: "POST", body });
  const data = await readJson(res, "message", connection.name || LABEL);
  const blocks = data.content || [];
  const usage = data.usage || {};
  return {
    text: blocks
      .filter((b) => b.type === "text")
      .map((b) => b.text)
      .join(""),
    toolCalls: blocks.filter((b) => b.type === "tool_use").map((b) => ({ id: b.id, name: b.name, arguments: b.input || {} })),
    usage: {
      promptTokens: (usage.input_tokens || 0) + (usage.cache_read_input_tokens || 0) + (usage.cache_creation_input_tokens || 0),
      completionTokens: usage.output_tokens || 0,
    },
  };
}

// 코드 펜스(```json) 로 감싸서 오는 경우 벗겨낸다
function extractJson(text) {
  const trimmed = text.trim();
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  if (fenced) return fenced[1];
  const start = trimmed.indexOf("{");
  const end = trimmed.lastIndexOf("}");
  if (start > 0 && end > start) return trimmed.slice(start, end + 1);
  return trimmed;
}

async function embed() {
  throw new ProviderError("Anthropic 은 임베딩 API 가 없어요. 임베딩에는 다른 모델을 골라 주세요", {
    status: 400,
  });
}

async function pull() {
  throw new ProviderError("모델 다운로드는 Ollama 에서만 돼요", { status: 400 });
}

module.exports = {
  type: "anthropic",
  label: "Anthropic Claude",
  description: "Anthropic API 로 쓰는 Claude 모델.",
  defaultBaseUrl: "https://api.anthropic.com",
  baseUrlHelp: "Change only if you go through a gateway or proxy.",
  apiKey: "required",
  apiKeyHelp: "Create one in the Claude Console under API keys.",
  external: "always",
  defaultExternal: true,
  modelLabel: "Model",
  capabilities: ["chat"],
  features: { listModels: true, pull: false, running: false, localOptions: false },
  ping,
  listModels,
  listRunning,
  detectCapabilities,
  generate,
  chat,
  embed,
  pull,
};
