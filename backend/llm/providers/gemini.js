// ==========================================
// Google Gemini 어댑터 — Gemini API (generativelanguage.googleapis.com)
// ==========================================
const { ProviderError, request, readJson, trimBase } = require("./http");

const LABEL = "Google Gemini";
const API_PATH = "/v1beta";

// 사용자가 .../v1beta 까지 넣어도 동작하게
function baseOf(connection) {
  return trimBase(connection.baseUrl).replace(/\/v1(beta)?$/i, "");
}

function modelPath(name) {
  const clean = String(name).replace(/^models\//, "");
  return `${API_PATH}/models/${encodeURIComponent(clean)}`;
}

function call(connection, path, options = {}) {
  return request(baseOf(connection) + path, {
    timeoutMs: connection.timeoutMs,
    ...options,
    headers: { "x-goog-api-key": connection.apiKey || "" },
    tls: connection.tls,
    label: connection.name || LABEL,
  });
}

// ---------- 상태 / 모델 목록 ----------
function capabilitiesFromMethods(methods = []) {
  const caps = [];
  if (methods.includes("generateContent")) caps.push("chat");
  if (methods.includes("embedContent")) caps.push("embedding");
  return caps;
}

async function listModels(connection) {
  const label = connection.name || LABEL;
  const models = [];
  let pageToken = "";
  for (let page = 0; page < 10; page++) {
    const query = `?pageSize=1000${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ""}`;
    const res = await call(connection, `${API_PATH}/models${query}`, { timeoutMs: 15000 });
    const data = await readJson(res, "model list", label);
    for (const m of data.models || []) {
      const capabilities = capabilitiesFromMethods(m.supportedGenerationMethods);
      if (!capabilities.length) continue; // 이미지/음성 전용 등은 제외
      models.push({ name: String(m.name).replace(/^models\//, ""), displayName: m.displayName || "", capabilities });
    }
    if (!data.nextPageToken) break;
    pageToken = data.nextPageToken;
  }
  return models;
}

async function ping(connection) {
  const started = Date.now();
  const models = await listModels(connection);
  return {
    summary: `모델 ${models.length}개 사용 가능`,
    version: API_PATH.slice(1),
    models,
    latencyMs: Date.now() - started,
  };
}

async function listRunning() {
  return [];
}

async function detectCapabilities(connection, model) {
  try {
    const res = await call(connection, modelPath(model), { timeoutMs: 10000 });
    const data = await readJson(res, "model details", connection.name || LABEL);
    const caps = capabilitiesFromMethods(data.supportedGenerationMethods);
    if (caps.length) return caps;
  } catch {
    // 이름으로 추정
  }
  return /embed/i.test(model) ? ["embedding"] : ["chat"];
}

// ---------- 추론 ----------
async function generate(connection, model, { prompt, system, format, options = {} }) {
  const modelOptions = model.options || {};
  const generationConfig = {};
  const temperature = options.temperature !== undefined ? options.temperature : modelOptions.temperature;
  if (temperature !== undefined) generationConfig.temperature = temperature;
  // 사고(thinking) 모델은 출력 토큰 한도에 사고 토큰도 포함되므로, 관리자가 정한 값만 적용한다
  if (modelOptions.maxOutputTokens) generationConfig.maxOutputTokens = modelOptions.maxOutputTokens;
  if (format === "json") generationConfig.responseMimeType = "application/json";

  const body = { contents: [{ role: "user", parts: [{ text: prompt }] }], generationConfig };
  if (system) body.systemInstruction = { parts: [{ text: system }] };

  const res = await call(connection, `${modelPath(model.model)}:generateContent`, { method: "POST", body });
  const label = connection.name || LABEL;
  const data = await readJson(res, "generate", label);

  const candidate = (data.candidates || [])[0];
  if (!candidate) {
    const reason = (data.promptFeedback && data.promptFeedback.blockReason) || "no candidates returned";
    throw new ProviderError(`${label} 이(가) 답하지 않았어요 (${reason})`, { status: 422 });
  }
  const text = ((candidate.content && candidate.content.parts) || [])
    .filter((part) => typeof part.text === "string" && !part.thought)
    .map((part) => part.text)
    .join("");
  const usage = data.usageMetadata || {};
  return {
    text,
    usage: {
      promptTokens: usage.promptTokenCount || 0,
      // 사고 토큰도 출력 단가로 과금됨
      completionTokens: (usage.candidatesTokenCount || 0) + (usage.thoughtsTokenCount || 0),
    },
  };
}

// ---------- 대화 + 도구 호출 ----------
// Gemini 스키마는 OpenAPI 부분집합 → 지원하는 키만 남긴다
function cleanSchema(schema) {
  if (!schema || typeof schema !== "object") return schema;
  const out = {};
  for (const key of ["type", "description", "enum", "format", "minimum", "maximum", "required"]) {
    if (schema[key] !== undefined) out[key] = schema[key];
  }
  if (schema.properties) {
    out.properties = {};
    for (const [name, prop] of Object.entries(schema.properties)) out.properties[name] = cleanSchema(prop);
  }
  if (schema.items) out.items = cleanSchema(schema.items);
  return out;
}

function toGeminiContents(messages) {
  const contents = [];
  const push = (role, parts) => {
    if (!parts.length) return;
    const last = contents[contents.length - 1];
    if (last && last.role === role) last.parts.push(...parts);
    else contents.push({ role, parts: [...parts] });
  };
  for (const m of messages) {
    if (m.role === "system") continue;
    if (m.role === "user") push("user", [{ text: m.content || " " }]);
    else if (m.role === "tool") {
      let result;
      try {
        result = JSON.parse(m.content);
      } catch {
        result = m.content;
      }
      push("user", [{ functionResponse: { name: m.name, response: { result } } }]);
    } else if (m.role === "assistant") {
      // 사고 서명(thoughtSignature)이 붙은 원래 파트를 그대로 돌려줘야 도구 호출이 이어진다
      const raw = m.providerData && m.providerData.geminiParts;
      if (raw && raw.length) push("model", raw);
      else {
        const parts = [];
        if (m.content) parts.push({ text: m.content });
        for (const tc of m.toolCalls || []) parts.push({ functionCall: { name: tc.name, args: tc.arguments || {} } });
        push("model", parts.length ? parts : [{ text: "…" }]);
      }
    }
  }
  return contents;
}

async function chat(connection, model, { messages, tools, options = {} }) {
  const modelOptions = model.options || {};
  const generationConfig = {};
  const temperature = options.temperature !== undefined ? options.temperature : modelOptions.temperature;
  if (temperature !== undefined) generationConfig.temperature = temperature;
  if (modelOptions.maxOutputTokens) generationConfig.maxOutputTokens = modelOptions.maxOutputTokens;

  const body = { contents: toGeminiContents(messages), generationConfig };
  const system = messages
    .filter((m) => m.role === "system")
    .map((m) => m.content)
    .join("\n\n");
  if (system) body.systemInstruction = { parts: [{ text: system }] };
  if (tools && tools.length) {
    body.tools = [
      {
        functionDeclarations: tools.map((t) => {
          const decl = { name: t.name, description: t.description };
          const params = cleanSchema(t.parameters);
          if (params && params.properties && Object.keys(params.properties).length) decl.parameters = params;
          return decl;
        }),
      },
    ];
  }

  const label = connection.name || LABEL;
  const res = await call(connection, `${modelPath(model.model)}:generateContent`, { method: "POST", body });
  const data = await readJson(res, "generate", label);
  const candidate = (data.candidates || [])[0];
  if (!candidate) {
    const reason = (data.promptFeedback && data.promptFeedback.blockReason) || "no candidates returned";
    throw new ProviderError(`${label} 이(가) 답하지 않았어요 (${reason})`, { status: 422 });
  }
  const parts = (candidate.content && candidate.content.parts) || [];
  const usage = data.usageMetadata || {};
  return {
    text: parts
      .filter((p) => typeof p.text === "string" && !p.thought)
      .map((p) => p.text)
      .join(""),
    toolCalls: parts
      .filter((p) => p.functionCall && p.functionCall.name)
      .map((p, i) => ({ id: p.functionCall.id || `call_${Date.now().toString(36)}_${i}`, name: p.functionCall.name, arguments: p.functionCall.args || {} })),
    providerData: { geminiParts: parts },
    usage: {
      promptTokens: usage.promptTokenCount || 0,
      completionTokens: (usage.candidatesTokenCount || 0) + (usage.thoughtsTokenCount || 0),
    },
  };
}

async function embed(connection, model, { input }) {
  const label = connection.name || LABEL;
  const inputs = Array.isArray(input) ? input : [input];
  const path = modelPath(model.model);
  const modelName = `models/${String(model.model).replace(/^models\//, "")}`;

  if (inputs.length === 1) {
    const res = await call(connection, `${path}:embedContent`, {
      method: "POST",
      body: { model: modelName, content: { parts: [{ text: inputs[0] }] } },
    });
    const data = await readJson(res, "embed", label);
    return { embeddings: [data.embedding.values], usage: { promptTokens: 0, completionTokens: 0 } };
  }

  const res = await call(connection, `${path}:batchEmbedContents`, {
    method: "POST",
    body: { requests: inputs.map((text) => ({ model: modelName, content: { parts: [{ text }] } })) },
  });
  const data = await readJson(res, "batch embed", label);
  return { embeddings: (data.embeddings || []).map((e) => e.values), usage: { promptTokens: 0, completionTokens: 0 } };
}

async function pull() {
  throw new ProviderError("모델 다운로드는 Ollama 에서만 돼요", { status: 400 });
}

module.exports = {
  type: "gemini",
  label: "Google Gemini",
  description: "Gemini API (Google AI Studio) 로 쓰는 Gemini 모델.",
  defaultBaseUrl: "https://generativelanguage.googleapis.com",
  baseUrlHelp: "Change only if you go through a gateway or proxy.",
  apiKey: "required",
  apiKeyHelp: "Create one in Google AI Studio under Get API key.",
  external: "always",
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
};
