// ==========================================
// LLM 게이트웨이 — 앱 코드는 모델/서버를 몰라도 되도록 "용도"로만 호출
//   generate({ purpose: 'chat', prompt, format: 'json' })
//   chat({ purpose: 'chat', messages, tools })   ← 에이전트 (도구 호출)
//   embedText(text)
// 기본 모델이 연결 오류·5xx·모델 없음(404)으로 실패하면 예비 모델로 한 번 더 시도
// ==========================================
const registry = require("./registry");
const usage = require("./usage");
const { getProvider } = require("./providers");

// 레지스트리가 아직 없을 때(구버전 config.json 만 있는 경우) 쓰는 임시 경로
function legacyCandidate(legacy) {
  return {
    model: { id: "legacy-config", model: legacy.llmModel || "llama3.1", displayName: legacy.llmModel || "llama3.1", options: {} },
    connection: { id: "legacy", type: "ollama", baseUrl: "http://127.0.0.1:11434", apiKey: "", timeoutSeconds: 120 },
  };
}

/**
 * @param order 해곰이 이번 질문에 정한 순서 (llm/router.js 의 plan().order). 없으면 용도별 기본 · 예비 모델
 */
function resolveCandidates(purpose, order) {
  if (!registry.registryExists()) {
    return [legacyCandidate(registry.readLegacyConfig())];
  }
  const data = registry.readRegistry();
  if (Array.isArray(order) && order.length) {
    const picked = order
      .map((id) => {
        const model = data.models.find((m) => m.id === id);
        const connection = model && data.connections.find((c) => c.id === model.connectionId);
        return model && connection ? { model, connection } : null;
      })
      .filter(Boolean);
    if (picked.length) return picked;
  }
  const route = data.routes[purpose] || {};
  const ids = [route.modelId, route.fallbackModelId].filter(Boolean);
  if (ids.length === 0) {
    const label = registry.PURPOSES[purpose] ? registry.PURPOSES[purpose].label : purpose;
    const err = new Error(`"${label}" 에 쓸 모델을 고르지 않았어요. 세부 설정 → AI 모델에서 골라 주세요.`);
    err.status = 503;
    throw err;
  }
  return ids
    .map((id) => {
      const model = data.models.find((m) => m.id === id);
      const connection = model && data.connections.find((c) => c.id === model.connectionId);
      return model && connection ? { model, connection } : null;
    })
    .filter(Boolean);
}

async function runOnModel(purpose, candidate, call, { fallback = false } = {}) {
  const provider = getProvider(candidate.connection.type);
  const runtime = registry.toRuntimeConnection(candidate.connection);
  const started = Date.now();
  try {
    const result = await call(provider, runtime, candidate.model);
    // 비용은 요청 시점의 단가로 계산해서 누적 (나중에 단가를 바꿔도 과거 비용은 그대로)
    let costUsd = registry.costOf(candidate.model.pricing, result.usage.promptTokens, result.usage.completionTokens);
    // 바깥 AI 의 검색은 한 번마다 값이 따로 붙는다
    if (result.searches && provider.webSearchFeeUsd) costUsd = (typeof costUsd === "number" ? costUsd : 0) + result.searches * provider.webSearchFeeUsd;
    usage.record({
      modelId: candidate.model.id,
      purpose,
      ok: true,
      promptTokens: result.usage.promptTokens,
      completionTokens: result.usage.completionTokens,
      costUsd,
      latencyMs: Date.now() - started,
      fallback,
    });
    return {
      ...result,
      usage: { ...result.usage, costUsd },
      modelId: candidate.model.id,
      model: candidate.model.model,
      latencyMs: Date.now() - started,
    };
  } catch (err) {
    usage.record({ modelId: candidate.model.id, purpose, ok: false, latencyMs: Date.now() - started, fallback });
    throw err;
  }
}

/** 이 용도에 예비 모델이 따로 있는가 (빈 응답처럼 오류가 아닌 실패에서 갈아타 볼 수 있는지) */
function hasFallback(purpose = "chat", order) {
  try {
    return resolveCandidates(purpose, order).length > 1;
  } catch {
    return false;
  }
}

/**
 * 방금 답한 AI 의 답을 내보낼 수 없을 때(지어낸 답 — agent/runner.js) 넘겨 볼 바깥 AI 가 있는가.
 *   정해 둔 순서에서 방금 답한 AI 뒤에 있는 바깥 AI 를 앞으로 당긴 새 순서를 돌려준다. 없으면 null.
 *   순서에 바깥 AI 가 없으면(밖으로 내보내면 안 되는 일 — 이 PC 만) 넘기지 않는다.
 */
function outsideAfter(order, answeredId) {
  if (!Array.isArray(order) || !order.length || !registry.registryExists()) return null;
  const data = registry.readRegistry();
  const isOutside = (id) => {
    const model = data.models.find((m) => m.id === id);
    const connection = model && data.connections.find((c) => c.id === model.connectionId);
    return Boolean(connection && registry.isExternal(connection));
  };
  const at = order.indexOf(answeredId);
  const next = order.slice(at + 1).filter((id) => id !== answeredId && isOutside(id));
  if (!next.length) return null;
  return [...next, ...order.filter((id) => !next.includes(id))];
}

async function runWithRoute(purpose, call, { startAt = 0, order } = {}) {
  const candidates = resolveCandidates(purpose, order).slice(startAt);
  if (candidates.length === 0) {
    const err = new Error(`"${purpose}" 에 고른 모델이 더 이상 없어요. 세부 설정 → AI 모델을 확인해 주세요.`);
    err.status = 503;
    throw err;
  }
  let lastError = null;
  for (let index = 0; index < candidates.length; index++) {
    try {
      const fallback = startAt + index > 0;
      const result = await runOnModel(purpose, candidates[index], call, { fallback });
      return { ...result, fallbackUsed: fallback };
    } catch (err) {
      lastError = err;
      const hasNext = index < candidates.length - 1;
      // 해곰이 고른 순서에서는 키 · 한도 문제(401 · 403 · 429)도 다음 AI 로 넘긴다 — 사용자는 AI 를 고른 적이 없다
      const worthRetrying = err.retryable || err.status === 404 || (order && [401, 403, 429].includes(err.status));
      if (!hasNext || !worthRetrying) break;
      console.warn(`[Haegom][llm] ${purpose}: ${candidates[index].model.id} 실패 → ${order ? "다음 AI 로" : "예비 모델로"} 재시도 (${err.message})`);
    }
  }
  throw lastError;
}

function generate({ purpose = "chat", prompt, system, format, options, order }) {
  return runWithRoute(purpose, (provider, connection, model) => provider.generate(connection, model, { prompt, system, format, options }), { order });
}

// 여러 턴 대화 + 도구 호출. 결과: { text, toolCalls:[{id,name,arguments}], providerData?, usage, modelId, model }
/**
 * @param skipPrimary 기본 모델을 건너뛰고 예비 모델로 바로 간다.
 *   오류는 아니지만 쓸 수 없는 응답(빈 응답)을 받았을 때 다른 모델로 갈아타기 위한 것.
 */
function chat({ purpose = "chat", messages, tools, options, skipPrimary = false, order }) {
  return runWithRoute(purpose, (provider, connection, model) => {
    if (typeof provider.chat !== "function") {
      const err = new Error(`${provider.label} 은(는) 대화에 쓸 수 없어요`);
      err.status = 400;
      throw err;
    }
    return provider.chat(connection, model, { messages, tools: tools || [], options });
  }, { startAt: skipPrimary ? 1 : 0, order });
}

/**
 * "답변" 모델이 도구 호출을 할 수 있는지.
 *   { supported: true|false|null, modelId, displayName } — null 은 "알 수 없음"(그대로 시도한다)
 *   제공자가 알려 줄 수 없으면 항상 true 로 본다.
 */
async function toolCallSupport(purpose = "chat", order) {
  try {
    const [first] = resolveCandidates(purpose, order);
    if (!first) return { supported: null, modelId: null, displayName: null };
    const provider = getProvider(first.connection.type);
    const base = { modelId: first.model.id, displayName: first.model.displayName || first.model.model };
    if (typeof provider.supportsTools !== "function") return { ...base, supported: null };
    const runtime = registry.toRuntimeConnection(first.connection);
    return { ...base, supported: await provider.supportsTools(runtime, first.model.model) };
  } catch (err) {
    return { supported: null, modelId: null, displayName: null };
  }
}

// 지금 "답변" 용도에 지정된 모델 정보 (에이전트 화면 안내용)
function describeRoute(purpose = "chat") {
  try {
    const candidates = resolveCandidates(purpose);
    return candidates.map(({ model, connection }) => ({
      modelId: model.id,
      displayName: model.displayName,
      model: model.model,
      provider: connection.type,
      connectionName: connection.name,
      external: registry.registryExists() ? registry.isExternal(connection) : false,
    }));
  } catch {
    return [];
  }
}

// ------------------------------------------
// 바깥 AI 의 검색 기능으로 찾아보기 (integrations/connectors/websearch.js 의 "ai" 제공자)
//   검색을 할 줄 아는 제공자의 모델을 하나 고른다: 지금 답변에 쓰는 모델이 그런 모델이면 그것,
//   아니면 그 연결에서 가장 싼 축(haiku · mini · flash), 그것도 없으면 처음 것.
//   답변은 이 PC 의 AI 가 하고 검색만 바깥 AI 에게 시키는 구성도 그래서 된다.
// ------------------------------------------
function searchCandidate() {
  if (!registry.registryExists()) return null;
  const data = registry.readRegistry();
  const usable = data.models
    .map((model) => ({ model, connection: data.connections.find((c) => c.id === model.connectionId) }))
    .filter((c) => c.connection && c.model.capabilities.includes("chat") && typeof getProvider(c.connection.type).webSearch === "function");
  if (!usable.length) return null;
  const chatId = data.routes.chat && data.routes.chat.modelId;
  return usable.find((c) => c.model.id === chatId) || usable.find((c) => require("./tiers").isCheap(c.model.model)) || usable[0];
}

/** 화면용: 바깥 AI 의 검색을 쓸 수 있는가 */
function webSearchSupport() {
  try {
    const candidate = searchCandidate();
    if (!candidate) return { available: false };
    const provider = getProvider(candidate.connection.type);
    return {
      available: true,
      provider: candidate.connection.type,
      providerLabel: provider.label,
      connectionName: candidate.connection.name,
      model: candidate.model.displayName || candidate.model.model,
      feeUsd: provider.webSearchFeeUsd || null,
    };
  } catch {
    return { available: false };
  }
}

async function webSearch({ query, limit, allowedDomains, blockedDomains, answerFor = null }) {
  const candidate = searchCandidate();
  if (!candidate) {
    const err = new Error("no AI connection that can search the web");
    err.status = 503;
    err.code = "no_search_ai";
    throw err;
  }
  const result = await runOnModel("search", candidate, (provider, connection, model) => provider.webSearch(connection, model, { query, limit, allowedDomains, blockedDomains, answerFor }));
  // answer: 찾아본 AI 가 답까지 썼을 때 (answerFor 를 줬을 때만). modelId 는 "누가 답했는지" 에 쓴다
  return { results: result.results, summary: result.summary, searches: result.searches, model: result.model, ...(result.answer && result.answer.text ? { answer: result.answer, modelId: candidate.model.id } : {}) };
}

async function embedText(text, purpose = "embedding") {
  const result = await runWithRoute(purpose, (provider, connection, model) => provider.embed(connection, model, { input: text }));
  return result.embeddings[0] || null;
}

// 관리자 "Try it": 라우팅과 무관하게 특정 모델 직접 호출 (사용량은 purpose 'test' 로 기록)
async function testModel(modelId, prompt) {
  const data = registry.readRegistry();
  const model = data.models.find((m) => m.id === modelId);
  if (!model) throw new registry.RegistryError("모델을 찾을 수 없어요", 404);
  const connection = data.connections.find((c) => c.id === model.connectionId);
  if (!connection) throw new registry.RegistryError("연결을 찾을 수 없어요", 404);
  const candidate = { model, connection };

  if (model.capabilities.includes("chat")) {
    const result = await runOnModel("test", candidate, (provider, conn, m) =>
      provider.generate(conn, m, { prompt: prompt || "Say hello in one short sentence." })
    );
    return { kind: "chat", text: result.text, usage: result.usage, latencyMs: result.latencyMs };
  }
  const result = await runOnModel("test", candidate, (provider, conn, m) => provider.embed(conn, m, { input: prompt || "Haegom embedding test" }));
  const vector = result.embeddings[0] || [];
  return { kind: "embedding", dimensions: vector.length, preview: vector.slice(0, 6), usage: result.usage, latencyMs: result.latencyMs };
}

module.exports = { generate, chat, embedText, testModel, describeRoute, toolCallSupport, hasFallback, outsideAfter, webSearch, webSearchSupport };
