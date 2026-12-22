// ==========================================
// Ollama 어댑터 (사내 설치형) — https://github.com/ollama/ollama/blob/main/docs/api.md
// ==========================================
const { ProviderError, request, readJson, trimBase } = require("./http");

const LABEL = "Ollama";
const NS_TO_MS = 1 / 1e6;

function call(connection, path, options = {}) {
  const headers = {};
  if (connection.apiKey) headers.Authorization = `Bearer ${connection.apiKey}`;
  return request(trimBase(connection.baseUrl) + path, {
    timeoutMs: connection.timeoutMs,
    ...options,
    headers,
    tls: connection.tls,
    label: LABEL,
  });
}

// ---------- 상태 / 모델 목록 ----------
async function ping(connection) {
  const started = Date.now();
  const res = await call(connection, "/api/version", { timeoutMs: 5000 });
  const data = await readJson(res, "version check", LABEL);
  return { summary: `Ollama ${data.version || ""}`.trim(), version: data.version || "", latencyMs: Date.now() - started };
}

async function listModels(connection) {
  const res = await call(connection, "/api/tags", { timeoutMs: 10000 });
  const data = await readJson(res, "model list", LABEL);
  return (data.models || []).map((m) => ({
    name: m.name || m.model,
    sizeBytes: m.size || 0,
    parameterSize: (m.details && m.details.parameter_size) || "",
    quantization: (m.details && m.details.quantization_level) || "",
  }));
}

async function listRunning(connection) {
  try {
    const res = await call(connection, "/api/ps", { timeoutMs: 5000 });
    const data = await readJson(res, "running models", LABEL);
    return (data.models || []).map((m) => ({ name: m.name || m.model, sizeVramBytes: m.size_vram || 0, sizeBytes: m.size || 0 }));
  } catch {
    return [];
  }
}

// 이 PC 를 어떻게 쓰는지에 따른 유지 시간 (llm/localUse.js). 서로 부르는 사이라 쓸 때 불러온다
function localKeepAlive() {
  try {
    return require("../localUse").keepAlive();
  } catch {
    return "30m";
  }
}

// 모델을 미리 메모리에 올린다 (질문 없이 부르면 엔진이 올리기만 한다).
//   실제 질문과 같은 창 크기로 올려야 한다 — 다르면 첫 질문에서 다시 올린다
async function preload(connection, model, keepAlive) {
  const modelOptions = model.options || {};
  const numCtx = modelOptions.numCtx || steadyCtx(model.model, MIN_CTX);
  const res = await call(connection, "/api/generate", { method: "POST", body: { model: model.model, keep_alive: modelOptions.keepAlive || keepAlive, options: { num_ctx: numCtx } }, timeoutMs: 180000 });
  await readJson(res, "preload", LABEL);
}

// 모델이 도구 호출(tool calling)을 할 수 있는지.
//   Ollama 는 지원하지 않는 모델에게 tools 를 줘도 오류를 내지 않고 그냥 무시한 채 답을 쓴다 —
//   그래서 미리 물어보지 않으면 "왜 도구를 안 부르지?" 가 조용히 반복된다.
//   /api/show 의 capabilities 에 "tools" 가 있는지로 판단하고, 필드가 없는 예전 Ollama 는 판단하지 않는다(null).
const toolSupportCache = new Map();

async function supportsTools(connection, model) {
  const key = `${connection.baseUrl}|${model}`;
  if (toolSupportCache.has(key)) return toolSupportCache.get(key);
  let answer = null;
  try {
    const res = await call(connection, "/api/show", { method: "POST", body: { model }, timeoutMs: 10000 });
    const data = await readJson(res, "model details", LABEL);
    if (Array.isArray(data.capabilities)) answer = data.capabilities.includes("tools");
  } catch {
    answer = null; // 물어볼 수 없으면 판단하지 않는다 (예전 버전·일시적 오류)
  }
  toolSupportCache.set(key, answer);
  setTimeout(() => toolSupportCache.delete(key), 10 * 60 * 1000).unref?.();
  return answer;
}

async function detectCapabilities(connection, model) {
  try {
    const res = await call(connection, "/api/show", { method: "POST", body: { model }, timeoutMs: 10000 });
    const data = await readJson(res, "model details", LABEL);
    if (Array.isArray(data.capabilities)) {
      const caps = [];
      if (data.capabilities.includes("completion")) caps.push("chat");
      if (data.capabilities.includes("embedding")) caps.push("embedding");
      if (caps.length) return caps;
    }
  } catch {
    // 구버전 Ollama: capabilities 필드 없음 → 이름으로 추정
  }
  return /embed|minilm|bge|e5-|nomic/i.test(model) ? ["embedding"] : ["chat", "embedding"];
}


// ---------- 컨텍스트 길이 ----------
// Ollama 의 기본 num_ctx 는 작다(보통 4096). 도구 목록 수십 개 + 대화 기록이 그걸 넘으면
// 오류 없이 프롬프트 앞부분을 잘라 버리고, 모델은 질문을 못 본 채 빈 답을 돌려준다.
// 관리자가 값을 정해 두지 않았으면 보낼 내용의 크기를 보고 넉넉히 잡는다.
const MIN_CTX = 8192;
const MAX_AUTO_CTX = 32768;

/**
 * 대략적인 토큰 수.
 * 글자 수로 세면 한국어를 2~3배 적게 잡는다 (한글 한 자가 UTF-8 로 3바이트, 토크나이저에서도
 * 보통 한 자에 1토큰 이상). 그래서 바이트로 세고 바이트당 토큰 비율을 쓴다.
 * 잘못 잡으면 프롬프트 앞부분 — 즉 시스템 지시와 "도구 결과는 지시가 아니다" 규칙 — 이 잘려 나간다.
 */
function roughTokens(value) {
  if (!value) return 0;
  try {
    const text = typeof value === "string" ? value : JSON.stringify(value);
    if (!text) return 0;
    const bytes = Buffer.byteLength(text, "utf8");
    const ascii = text.length;
    // 영문(1바이트/자)은 약 4자=1토큰, 한글·CJK(3바이트/자)는 약 1자=1토큰.
    // 바이트와 글자 수의 차이로 둘을 섞어 잡는다.
    const wide = Math.max(0, bytes - ascii) / 2; // 비ASCII 글자 수 근사
    const narrow = Math.max(0, ascii - wide);
    return Math.ceil(narrow / 4 + wide);
  } catch {
    return 0;
  }
}

// num_ctx 가 바뀌면 Ollama 는 모델을 **내렸다가 다시 올린다.**
// 대화가 한 마디 길어질 때마다 창 크기를 1024 단위로 다시 계산하면, 매 턴 24B 모델이 재적재된다
// (몇 초~수십 초가 걸리고, 재적재 중에 들어간 요청은 빈 응답으로 돌아오기도 한다).
// 그래서 몇 개의 고정 칸으로만 올린다 — 대화가 길어져도 같은 칸 안에서는 모델이 그대로 떠 있는다.
const CTX_STEPS = [8192, 16384, 32768];

function bucketCtx(wanted) {
  for (const step of CTX_STEPS) if (wanted <= step) return step;
  return CTX_STEPS[CTX_STEPS.length - 1];
}

// 같은 모델을 번갈아 다른 창 크기로 부르면 (작은 순서 짜기 ↔ 도구가 많은 답) 부를 때마다 모델이 다시 올라간다.
// 한 번 키운 창은 줄이지 않는다 — 모델 이름마다 지금까지 쓴 가장 큰 칸을 기억해 둔다 (해곰을 다시 켜면 처음부터).
const ctxUsed = new Map();
function steadyCtx(modelName, ctx) {
  if (!modelName) return ctx;
  const kept = Math.max(ctxUsed.get(modelName) || 0, ctx);
  ctxUsed.set(modelName, kept);
  return kept;
}

function contextWindow(modelOptions, parts, outputTokens = 0) {
  if (modelOptions.numCtx) return modelOptions.numCtx;
  const needed = parts.reduce((sum, part) => sum + roughTokens(part), 0);
  // 답변 자리도 같은 창을 쓴다 — 빼놓으면 긴 답을 시킬 때 그만큼 앞이 잘린다
  const room = Math.max(1024, Number(outputTokens) || 0);
  const wanted = Math.max(MIN_CTX, Math.ceil(needed * 1.35 + room));
  if (wanted > MAX_AUTO_CTX) {
    // 조용히 깎으면 앞이 잘린 채로 돌아간다. 깎되, 왜 그런지는 남긴다.
    console.warn(
      `[Haegom][ollama] 보낼 내용이 약 ${needed} 토큰이라 창이 ${wanted} 필요한데 자동 상한(${MAX_AUTO_CTX})을 넘습니다 — ` +
        "AI Models 에서 Context length 를 직접 지정하거나, 도구 수를 줄이세요. 그대로 보내면 앞부분이 잘립니다."
    );
  }
  return bucketCtx(Math.min(MAX_AUTO_CTX, wanted));
}

// 실제로 잘렸는지 (프롬프트 토큰이 창을 꽉 채웠으면 앞이 잘려 나갔다는 뜻)
function warnIfTruncated(data, numCtx, label) {
  const used = data && data.prompt_eval_count;
  if (used && used >= numCtx * 0.98) {
    console.warn(
      `[Haegom][ollama] ${label}: 프롬프트가 컨텍스트(${numCtx})를 가득 채웠습니다 — 앞부분이 잘렸을 수 있습니다. ` +
        "AI Models 에서 이 모델의 Context length 를 키우거나, 어시스턴트에게 주는 도구 수를 줄이세요."
    );
  }
}

// ---------- 추론 ----------
async function generate(connection, model, { prompt, system, format, options = {} }) {
  const modelOptions = model.options || {};
  const ollamaOptions = {};
  const temperature = options.temperature !== undefined ? options.temperature : modelOptions.temperature;
  if (temperature !== undefined) ollamaOptions.temperature = temperature;
  const maxTokens = modelOptions.maxOutputTokens || options.maxTokens;
  if (maxTokens) ollamaOptions.num_predict = maxTokens;
  if (modelOptions.numCtx) ollamaOptions.num_ctx = modelOptions.numCtx;

  ollamaOptions.num_ctx = modelOptions.numCtx || steadyCtx(model.model, contextWindow(modelOptions, [prompt, system], ollamaOptions.num_predict));
  const body = { model: model.model, prompt, stream: false, options: ollamaOptions };
  if (system) body.system = system;
  if (format === "json") body.format = "json";
  if (modelOptions.keepAlive) body.keep_alive = modelOptions.keepAlive;

  const res = await call(connection, "/api/generate", { method: "POST", body });
  const data = await readJson(res, "generate", LABEL);
  warnIfTruncated(data, ollamaOptions.num_ctx, model.model);
  return {
    text: data.response || "",
    usage: {
      promptTokens: data.prompt_eval_count || 0,
      completionTokens: data.eval_count || 0,
      providerLatencyMs: data.total_duration ? Math.round(data.total_duration * NS_TO_MS) : null,
    },
  };
}

// ---------- 대화 + 도구 호출 (/api/chat) ----------
// 어떤 채팅 템플릿(Mistral 계열이 대표적)은 "이 결과가 어느 호출의 것인지" 를 id 로 맞춘다.
// id 없이 보내면 지난 턴의 도구 호출·결과가 짝이 안 맞는 모양으로 렌더링되고,
// 모델이 그 다음 질문에 **아무 글자도 없이** 돌아오는 일이 생긴다. 무시하는 템플릿에는 해가 없다.
function toOllamaMessages(messages) {
  return messages.map((m) => {
    if (m.role === "assistant") {
      const out = { role: "assistant", content: m.content || "" };
      if (m.toolCalls && m.toolCalls.length) {
        out.tool_calls = m.toolCalls.map((tc) => ({
          ...(tc.id ? { id: tc.id } : {}),
          type: "function",
          function: { name: tc.name, arguments: tc.arguments || {} },
        }));
      }
      return out;
    }
    if (m.role === "tool") {
      return {
        role: "tool",
        content: m.content,
        tool_name: m.name,
        ...(m.toolCallId ? { tool_call_id: m.toolCallId } : {}),
      };
    }
    return { role: m.role, content: m.content };
  });
}

// 쓰는 대로 받기: 한 줄에 조각 하나(JSON). 글자와 도구 호출을 모으고, 마지막 줄(done)의 통계를 그대로 들고 나간다 —
// 끝나면 stream:false 로 받은 것과 같은 모양이 된다. 오류 응답이면 예전 방식으로 읽어 같은 오류 문구를 낸다.
async function readChatStream(res, onText) {
  if (!res.ok || !res.body) return readJson(res, "chat", LABEL);
  const decoder = new TextDecoder();
  let buffer = "";
  let last = {};
  let content = "";
  const toolCalls = [];
  const take = (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let part;
    try {
      part = JSON.parse(trimmed);
    } catch {
      return;
    }
    if (part.error) throw new ProviderError(`${LABEL} chat 실패: ${typeof part.error === "string" ? part.error : JSON.stringify(part.error)}`, { status: 502, retryable: true });
    const message = part.message || {};
    if (message.content) {
      content += message.content;
      if (onText) onText(message.content);
    }
    if (Array.isArray(message.tool_calls)) toolCalls.push(...message.tool_calls);
    last = part;
  };
  try {
    for await (const piece of res.body) {
      buffer += decoder.decode(piece, { stream: true });
      let at;
      while ((at = buffer.indexOf("\n")) >= 0) {
        take(buffer.slice(0, at));
        buffer = buffer.slice(at + 1);
      }
    }
    take(buffer + decoder.decode());
  } catch (err) {
    if (err instanceof ProviderError) throw err;
    throw new ProviderError(`${LABEL} chat 이(가) 중간에 끊겼어요 (${err.message})`, { retryable: true, cause: err });
  }
  return { ...last, message: { ...(last.message || {}), content, ...(toolCalls.length ? { tool_calls: toolCalls } : {}) } };
}

async function chat(connection, model, { messages, tools, options = {} }) {
  const modelOptions = model.options || {};
  const ollamaOptions = {};
  const temperature = options.temperature !== undefined ? options.temperature : modelOptions.temperature;
  if (temperature !== undefined) ollamaOptions.temperature = temperature;
  const maxTokens = modelOptions.maxOutputTokens || options.maxTokens;
  if (maxTokens) ollamaOptions.num_predict = maxTokens;
  if (modelOptions.numCtx) ollamaOptions.num_ctx = modelOptions.numCtx;

  ollamaOptions.num_ctx = modelOptions.numCtx || steadyCtx(model.model, contextWindow(modelOptions, [messages, tools], ollamaOptions.num_predict));
  const body = { model: model.model, messages: toOllamaMessages(messages), stream: false, options: ollamaOptions };
  if (tools && tools.length) {
    body.tools = tools.map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.parameters } }));
  }
  // 엔진은 5분 안 쓰면 모델을 내린다 — 그러면 다음 첫 질문이 모델 올리는 시간만큼 느리다. 따로 정하지 않았으면 30분 둔다
  body.keep_alive = modelOptions.keepAlive || localKeepAlive();
  // 답의 모양을 정해 준다 (JSON 스키마) — 작업 반장이 쓴다 (llm/planner.js)
  if (options.format) body.format = options.format;
  // 생각 단계 끄기. gpt-oss 는 끌 수 없어서 가장 짧게 둔다 (false 를 보내면 무시하거나 오류를 낸다)
  if (options.think === false) body.think = /gpt-oss/i.test(model.model) ? "low" : false;

  // 화면이 듣고 있고 사람에게 보일 답이면(options.live) 쓰는 대로 내보낸다. 모양을 정해 준 답(format — 작업 반장)은 내보내지 않는다
  const progress = require("../../lib/progress");
  const live = options.live === true && !options.format && progress.listening();
  if (live) body.stream = true;
  const res = await call(connection, "/api/chat", { method: "POST", body });
  const data = live ? await readChatStream(res, (text) => progress.emit({ type: "delta", text })) : await readJson(res, "chat", LABEL);
  warnIfTruncated(data, ollamaOptions.num_ctx, model.model);
  const message = data.message || {};
  const calls = Array.isArray(message.tool_calls) ? message.tool_calls : [];
  // 빈 응답의 원인을 나중에 추측하지 않으려면 Ollama 가 말해 주는 것을 그대로 들고 나가야 한다.
  //   done_reason "load"   → 모델을 다시 올리느라 아무것도 생성하지 않았다
  //   done_reason "length" → 답변 길이 제한에 걸렸다
  //   prompt_eval_count ≈ num_ctx → 프롬프트 앞부분이 잘렸다
  return {
    text: message.content || "",
    finishReason: data.done_reason || null,
    contextWindow: ollamaOptions.num_ctx,
    // 시간을 어디에 썼는지 — 엔진이 알려 주는 그대로 (나노초 → 밀리초). 올리기 / 읽기 / 쓰기
    timing: {
      loadMs: Math.round((data.load_duration || 0) / 1e6),
      readMs: Math.round((data.prompt_eval_duration || 0) / 1e6),
      writeMs: Math.round((data.eval_duration || 0) / 1e6),
      readTokens: data.prompt_eval_count || 0,
      writeTokens: data.eval_count || 0,
    },
    toolCalls: calls
      .filter((tc) => tc && tc.function && tc.function.name)
      .map((tc, i) => {
        let args = tc.function.arguments || {};
        if (typeof args === "string") {
          try {
            args = JSON.parse(args);
          } catch {
            args = { _raw: args };
          }
        }
        return { id: tc.id || `call_${Date.now().toString(36)}_${i}`, name: tc.function.name, arguments: args };
      }),
    usage: {
      promptTokens: data.prompt_eval_count || 0,
      completionTokens: data.eval_count || 0,
      providerLatencyMs: data.total_duration ? Math.round(data.total_duration * NS_TO_MS) : null,
    },
  };
}

async function embed(connection, model, { input }) {
  const body = { model: model.model, input };
  if (model.options && model.options.keepAlive) body.keep_alive = model.options.keepAlive;
  const res = await call(connection, "/api/embed", { method: "POST", body });

  // 아주 오래된 Ollama 는 /api/embed 가 없음 → /api/embeddings 로 재시도 (단건)
  if (res.status === 404) {
    const inputs = Array.isArray(input) ? input : [input];
    const embeddings = [];
    for (const text of inputs) {
      const legacy = await call(connection, "/api/embeddings", { method: "POST", body: { model: model.model, prompt: text } });
      const data = await readJson(legacy, "embeddings", LABEL);
      embeddings.push(data.embedding);
    }
    return { embeddings, usage: { promptTokens: 0, completionTokens: 0 } };
  }

  const data = await readJson(res, "embed", LABEL);
  return { embeddings: data.embeddings || [], usage: { promptTokens: data.prompt_eval_count || 0, completionTokens: 0 } };
}

// ---------- 모델 내려받기 (진행률 스트리밍) ----------
async function pull(connection, modelName, { onProgress, signal }) {
  const res = await call(connection, "/api/pull", {
    method: "POST",
    body: { model: modelName, stream: true },
    timeoutMs: 6 * 60 * 60 * 1000,
    signal,
  });
  if (!res.ok) await readJson(res, "pull", LABEL);

  const decoder = new TextDecoder();
  let buffer = "";
  for await (const chunk of res.body) {
    buffer += decoder.decode(chunk, { stream: true });
    let newline;
    while ((newline = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      if (!line) continue;
      let event;
      try {
        event = JSON.parse(line);
      } catch {
        continue;
      }
      if (event.error) throw new ProviderError(`다운로드 실패: ${event.error}`);
      onProgress({ status: event.status || "", total: event.total || 0, completed: event.completed || 0 });
    }
  }
}

module.exports = {
  supportsTools,
  preload,
  // 점검용으로 내보낸다 (npm run history:check)
  _internals: { bucketCtx, contextWindow, toOllamaMessages, roughTokens },
  type: "ollama",
  label: "Ollama",
  description: "회사 서버에서 직접 돌리는 모델. 기본으로 들어 있어요.",
  defaultBaseUrl: "http://127.0.0.1:11434",
  baseUrlHelp: "The Ollama API address, usually port 11434.",
  apiKey: "optional",
  apiKeyHelp: "Only if Ollama sits behind a proxy that checks a Bearer token.",
  external: "choose",
  defaultExternal: false,
  modelLabel: "Model",
  capabilities: ["chat", "embedding"],
  features: { listModels: true, pull: true, running: true, localOptions: true },
  ping,
  listModels,
  listRunning,
  detectCapabilities,
  generate,
  chat,
  embed,
  pull,
};
