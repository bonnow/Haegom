// ==========================================
// OpenAI 호환 API 어댑터 — OpenAI, vLLM, LM Studio, LiteLLM, Together, Groq 등
// Base URL 은 /v1 까지 포함 (예: https://api.openai.com/v1, http://gpu01:8000/v1)
// ==========================================
const { ProviderError, request, readJson, trimBase } = require("./http");

const LABEL = "OpenAI-compatible API";
const MAX_ADAPTIVE_RETRIES = 3;

function call(connection, path, options = {}) {
  const headers = {};
  if (connection.apiKey) headers.Authorization = `Bearer ${connection.apiKey}`;
  return request(trimBase(connection.baseUrl) + path, {
    timeoutMs: connection.timeoutMs,
    ...options,
    headers,
    tls: connection.tls,
    label: connection.name || LABEL,
  });
}

// ---------- 상태 / 모델 목록 ----------
async function listModels(connection) {
  const res = await call(connection, "/models", { timeoutMs: 15000 });
  const data = await readJson(res, "model list", connection.name || LABEL);
  const items = Array.isArray(data.data) ? data.data : Array.isArray(data.models) ? data.models : [];
  return items
    .map((m) => ({ name: m.id || m.name, ownedBy: m.owned_by || "" }))
    .filter((m) => m.name)
    .sort((a, b) => a.name.localeCompare(b.name));
}

async function ping(connection) {
  const started = Date.now();
  const models = await listModels(connection);
  return {
    summary: `모델 ${models.length}개 사용 가능`,
    version: "",
    models,
    latencyMs: Date.now() - started,
  };
}

async function listRunning() {
  return [];
}

async function detectCapabilities(_connection, model) {
  return /embed|bge|e5-|gte-|minilm/i.test(model) ? ["embedding"] : ["chat"];
}

// ---------- 추론 ----------
function buildMessages(prompt, system) {
  const messages = [];
  if (system) messages.push({ role: "system", content: system });
  messages.push({ role: "user", content: prompt });
  return messages;
}

// 모델마다 받는 파라미터가 달라서 (o1/gpt-5 계열의 max_completion_tokens, temperature 고정,
// json 모드 미지원 서버 등) 400 오류 메시지를 보고 한 번에 하나씩 조정해서 다시 보낸다.
function adaptBody(body, err) {
  const message = `${err.detail || err.message}`.toLowerCase();
  if (body.response_format && message.includes("response_format")) {
    const next = { ...body };
    delete next.response_format;
    return next;
  }
  if (body.max_tokens !== undefined && message.includes("max_tokens")) {
    const next = { ...body, max_completion_tokens: body.max_tokens };
    delete next.max_tokens;
    return next;
  }
  if (body.temperature !== undefined && message.includes("temperature")) {
    const next = { ...body };
    delete next.temperature;
    return next;
  }
  return null;
}

async function postWithAdaptation(send, body) {
  let current = body;
  for (let attempt = 0; ; attempt++) {
    try {
      return await send(current);
    } catch (err) {
      if (!(err instanceof ProviderError) || err.status !== 400 || attempt >= MAX_ADAPTIVE_RETRIES) throw err;
      const next = adaptBody(current, err);
      if (!next) throw err;
      current = next;
    }
  }
}

function buildChatBody(modelName, model, { prompt, system, format, options = {} }) {
  const modelOptions = model.options || {};
  const body = { model: modelName, messages: buildMessages(prompt, system) };
  const temperature = options.temperature !== undefined ? options.temperature : modelOptions.temperature;
  if (temperature !== undefined) body.temperature = temperature;
  const maxTokens = modelOptions.maxOutputTokens || options.maxTokens;
  if (maxTokens) body.max_tokens = maxTokens;
  if (format === "json") body.response_format = { type: "json_object" };
  return body;
}

function parseChat(data) {
  const choice = (data.choices && data.choices[0]) || {};
  const content = choice.message ? choice.message.content : choice.text;
  const text = Array.isArray(content) ? content.map((p) => p.text || "").join("") : content || "";
  const usage = data.usage || {};
  return {
    text,
    usage: { promptTokens: usage.prompt_tokens || 0, completionTokens: usage.completion_tokens || 0 },
  };
}

async function generate(connection, model, input) {
  const label = connection.name || LABEL;
  const body = buildChatBody(model.model, model, input);
  const data = await postWithAdaptation(async (current) => {
    const res = await call(connection, "/chat/completions", { method: "POST", body: current });
    return readJson(res, "chat completion", label);
  }, body);
  return parseChat(data);
}

// ---------- 대화 + 도구 호출 (에이전트) ----------
// 공통 메시지: {role:'system'|'user'|'assistant'|'tool', content, toolCalls?:[{id,name,arguments}], toolCallId?, name?}
function toOpenAiMessages(messages) {
  return messages.map((m) => {
    if (m.role === "assistant") {
      const out = { role: "assistant", content: m.content || (m.toolCalls && m.toolCalls.length ? null : "") };
      if (m.toolCalls && m.toolCalls.length) {
        out.tool_calls = m.toolCalls.map((tc) => ({
          id: tc.id,
          type: "function",
          function: { name: tc.name, arguments: JSON.stringify(tc.arguments || {}) },
        }));
      }
      return out;
    }
    if (m.role === "tool") return { role: "tool", tool_call_id: m.toolCallId, content: m.content };
    return { role: m.role, content: m.content };
  });
}

function toOpenAiTools(tools) {
  return tools.map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.parameters } }));
}

function parseArguments(raw) {
  if (raw && typeof raw === "object") return raw;
  try {
    return JSON.parse(raw || "{}");
  } catch {
    return { _raw: String(raw) };
  }
}

function buildConversationBody(modelName, model, { messages, tools, options = {} }) {
  const modelOptions = model.options || {};
  const body = { model: modelName, messages: toOpenAiMessages(messages) };
  if (tools && tools.length) body.tools = toOpenAiTools(tools);
  const temperature = options.temperature !== undefined ? options.temperature : modelOptions.temperature;
  if (temperature !== undefined) body.temperature = temperature;
  const maxTokens = modelOptions.maxOutputTokens || options.maxTokens;
  if (maxTokens) body.max_tokens = maxTokens;
  return body;
}

function parseConversation(data) {
  const parsed = parseChat(data);
  const choice = (data.choices && data.choices[0]) || {};
  const calls = (choice.message && choice.message.tool_calls) || [];
  return {
    ...parsed,
    toolCalls: calls
      .filter((tc) => tc && tc.function && tc.function.name)
      .map((tc, i) => ({ id: tc.id || `call_${Date.now().toString(36)}_${i}`, name: tc.function.name, arguments: parseArguments(tc.function.arguments) })),
  };
}

async function chat(connection, model, input) {
  const label = connection.name || LABEL;
  const body = buildConversationBody(model.model, model, input);
  const data = await postWithAdaptation(async (current) => {
    const res = await call(connection, "/chat/completions", { method: "POST", body: current });
    return readJson(res, "chat completion", label);
  }, body);
  return parseConversation(data);
}

function parseEmbeddings(data) {
  const items = Array.isArray(data.data) ? [...data.data] : [];
  items.sort((a, b) => (a.index || 0) - (b.index || 0));
  const usage = data.usage || {};
  return {
    embeddings: items.map((d) => d.embedding),
    usage: { promptTokens: usage.prompt_tokens || usage.total_tokens || 0, completionTokens: 0 },
  };
}

async function embed(connection, model, { input }) {
  const res = await call(connection, "/embeddings", { method: "POST", body: { model: model.model, input } });
  return parseEmbeddings(await readJson(res, "embeddings", connection.name || LABEL));
}

async function pull() {
  throw new ProviderError("모델 다운로드는 Ollama 에서만 돼요", { status: 400 });
}

module.exports = {
  type: "openai",
  label: "OpenAI 호환 API",
  description: "OpenAI, 또는 같은 API 를 쓰는 서버: vLLM, LM Studio, LiteLLM, Together, Groq.",
  defaultBaseUrl: "https://api.openai.com/v1",
  baseUrlHelp: "Include the version path, e.g. https://api.openai.com/v1 or http://gpu01:8000/v1.",
  apiKey: "optional",
  apiKeyHelp: "Required for OpenAI and most cloud services. Self-hosted servers often don't need one.",
  external: "choose",
  defaultExternal: true,
  modelLabel: "Model",
  capabilities: ["chat", "embedding"],
  features: { listModels: true, pull: false, running: false, localOptions: false },
  ping,
  listModels,
  listRunning,
  detectCapabilities,
  generate,
  chat,
  embed,
  pull,
  // Azure 어댑터가 재사용
  internals: { buildChatBody, parseChat, parseEmbeddings, postWithAdaptation, buildConversationBody, parseConversation },
};
