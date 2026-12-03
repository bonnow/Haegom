// ==========================================
// 쉬운 설정 API 점검 (npm run easy:check 의 둘째 단계)
//   PostgreSQL 없이 돈다: 설정 문서는 메모리, 암호화는 표시만, AI 엔진(Ollama)은 가짜 서버.
//   실제로 확인하는 것: 라우터가 AI Models 레지스트리에 무엇을 쓰는가 (연결·모델·기본 지정·예비 모델)
// ==========================================
process.env.HAEGOM_GPU_VRAM_GB = "16"; // 어떤 기계에서 돌려도 "표준" 사양으로 판정되게
const assert = require("assert");
const http = require("http");
const fs = require("fs");
const express = require("express");

// ---- 메모리 설정 문서 ----
const documents = require("../db/documents");
const mem = new Map();
const clone = (v) => (v === undefined ? v : JSON.parse(JSON.stringify(v)));
documents.get = (key, fallback) => (mem.has(key) ? clone(mem.get(key)) : typeof fallback === "function" ? fallback() : clone(fallback));
documents.has = (key) => mem.has(key);
documents.set = async (key, value) => {
  mem.set(key, clone(value));
  return clone(value);
};
documents.mutate = async (key, fn, options = {}) => {
  const initial = typeof options.fallback === "function" ? options.fallback() : options.fallback === undefined ? {} : clone(options.fallback);
  const draft = mem.has(key) ? clone(mem.get(key)) : initial;
  const result = await fn(draft);
  mem.set(key, clone(draft));
  return result;
};

// ---- 암호화: 실제 키 없이 "암호화했다" 는 표시만 ----
const envelope = require("../security/envelope");
envelope.seal = (_context, plain) => `enc:test:${Buffer.from(String(plain)).toString("base64")}`;
envelope.open = (value) => Buffer.from(String(value).replace(/^enc:test:/, ""), "base64").toString();
envelope.isEncrypted = (value) => String(value).startsWith("enc:");

// ---- 감사 로그: 기록된 이벤트만 모은다 ----
const audit = require("../security/audit");
const events = [];
audit.record = async (entry) => {
  events.push(entry.event + (entry.outcome === "error" ? ":error" : ""));
};

// ---- 저장 공간: 넉넉하다고 본다 ----
fs.promises.statfs = async () => ({ bavail: 500 * 1024 * 1024, bsize: 1024 });

const { getProvider } = require("../llm/providers");
const registry = require("../llm/registry");
const profile = require("./profile");
const easy = require("./index");

// ---- 가짜 Ollama (127.0.0.1:11434) ----
const installed = new Set();
const pulled = [];
let slowPull = false;
const fakeOllama = http.createServer((req, res) => {
  const json = (body) => {
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify(body));
  };
  let raw = "";
  req.on("data", (c) => (raw += c));
  req.on("end", () => {
    const body = raw ? JSON.parse(raw) : {};
    if (req.url === "/api/version") return json({ version: "0.0-test" });
    if (req.url === "/api/tags") return json({ models: [...installed].map((name) => ({ name, size: 1 })) });
    if (req.url === "/api/ps") return json({ models: [] });
    if (req.url === "/api/show") return json({ capabilities: ["completion", "tools"] });
    if (req.url === "/api/pull") {
      pulled.push(body.model);
      installed.add(body.model);
      res.setHeader("Content-Type", "application/x-ndjson");
      res.write(JSON.stringify({ status: "downloading", total: 100, completed: 40 }) + "\n");
      const finish = () => {
        if (slowPull) return setTimeout(finish, 30);
        res.write(JSON.stringify({ status: "downloading", total: 100, completed: 100 }) + "\n");
        res.end(JSON.stringify({ status: "success" }) + "\n");
      };
      return finish();
    }
    res.statusCode = 404;
    json({ error: "not found" });
  });
});

let passed = 0;
async function check(name, fn) {
  await fn();
  passed++;
  console.log(`  ✓ ${name}`);
}

async function main() {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.user = { username: "owner", role: "admin" };
    next();
  });
  app.use("/easy", easy._internals.createRouter());
  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}/easy`;
  const call = async (method, path, body) => {
    const res = await fetch(base + path, { method, headers: { "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, body: await res.json() };
  };

  console.log("쉬운 설정 API — 처음 설치 상태");
  await check("요약: 쉬운 설정으로 열리고, 다음 할 일은 AI", async () => {
    const { status, body } = await call("GET", "/");
    assert.strictEqual(status, 200);
    assert.strictEqual(body.mode, "easy");
    assert.strictEqual(body.ai.ready, false);
    assert.strictEqual(body.checklist.nextId, "ai");
    assert.strictEqual(body.hardware.tier, "medium");
    assert.ok(body.tools.available.length >= 5, "연결할 수 있는 도구 목록");
    assert.strictEqual(body.safety.aiLeavesOffice, false);
  });
  await check("모드 저장 / 잘못된 값 거절", async () => {
    assert.strictEqual((await call("PUT", "/mode", { mode: "expert" })).body.mode, "expert");
    assert.strictEqual((await call("GET", "/mode")).body.mode, "expert");
    assert.strictEqual((await call("PUT", "/mode", { mode: "root" })).status, 400);
    assert.strictEqual((await call("PUT", "/mode", { mode: "easy" })).body.mode, "easy");
    assert.ok(events.includes("easy.mode.changed"));
  });

  await check("새 설치: 기본 모델이 지정만 되어 있고 받은 적이 없으면 준비된 것으로 치지 않는다", async () => {
    // 서버가 처음 뜰 때 만들어지는 레지스트리 모양 (내장 Ollama + llama3.1 지정)
    mem.set("llm.registry", {
      connections: [{ id: "builtin-ollama", type: "ollama", name: "Built-in Ollama", baseUrl: "http://127.0.0.1:11434", apiKey: "", timeoutSeconds: 120, external: false }],
      models: [{ id: "llama3-1", connectionId: "builtin-ollama", model: "llama3.1", displayName: "llama3.1", capabilities: ["chat", "embedding"], options: {}, pricing: null }],
      routes: { chat: { modelId: "llama3-1", fallbackModelId: null }, embedding: { modelId: "llama3-1", fallbackModelId: null, changedAt: null } },
    });
    const { body } = await call("GET", "/");
    assert.strictEqual(body.ai.ready, false);
    assert.strictEqual(body.ai.state, "engine_offline");
    assert.strictEqual(body.checklist.nextId, "ai");
    mem.delete("llm.registry");
  });

  console.log("쉬운 설정 API — 가져온 AI");
  const openai = getProvider("openai");
  await check("AI 를 안 고르거나 키가 없으면 거절", async () => {
    assert.strictEqual((await call("POST", "/ai/external", { provider: "nope", apiKey: "x" })).status, 400);
    assert.strictEqual((await call("POST", "/ai/external", { provider: "openai", apiKey: "  " })).status, 400);
  });
  await check("틀린 키: 저장하지 않고 쉬운 말로 알려 준다", async () => {
    openai.listModels = async () => {
      throw new Error("OpenAI returned 401: Incorrect API key provided");
    };
    const { status, body } = await call("POST", "/ai/external", { provider: "openai", apiKey: "sk-wrong" });
    assert.strictEqual(status, 400);
    assert.match(body.error, /키가 맞지 않아요/);
    assert.strictEqual(registry.readRegistry().connections.length, 0, "틀린 키로는 연결이 만들어지지 않는다");
  });
  await check("맞는 키: 연결·모델 등록, 답변용 기본 지정, 키는 암호화 저장", async () => {
    openai.listModels = async () => [{ name: "gpt-5" }, { name: "gpt-5-mini" }, { name: "text-embedding-3-small" }];
    const { status, body } = await call("POST", "/ai/external", { provider: "openai", apiKey: "sk-live-1" });
    assert.strictEqual(status, 200, JSON.stringify(body));
    assert.strictEqual(body.model, "gpt-5-mini");
    const data = registry.readRegistry();
    assert.strictEqual(data.connections.length, 1);
    assert.ok(data.connections[0].apiKey.startsWith("enc:"), "키는 평문으로 저장되지 않는다");
    assert.ok(!JSON.stringify(data).includes("sk-live-1"));
    assert.strictEqual(data.routes.chat.modelId, body.modelId);
    assert.strictEqual(data.routes.chat.fallbackModelId, null);
    const view = (await call("GET", "/")).body;
    assert.strictEqual(view.ai.where, "external");
    assert.strictEqual(view.safety.aiLeavesOffice, true);
    assert.strictEqual(JSON.stringify(view).includes("sk-live-1"), false);
  });
  await check("같은 AI 를 다시 연결하면 키만 바뀐다 (연결이 늘지 않는다)", async () => {
    const { status, body } = await call("POST", "/ai/external", { provider: "openai", apiKey: "sk-live-2", quality: "smart" });
    assert.strictEqual(status, 200, JSON.stringify(body));
    assert.strictEqual(body.model, "gpt-5");
    const data = registry.readRegistry();
    assert.strictEqual(data.connections.length, 1);
    assert.strictEqual(envelope.open(data.connections[0].apiKey), "sk-live-2");
    assert.strictEqual(data.models.length, 2);
  });

  console.log("쉬운 설정 API — 이 컴퓨터에서 돌리기");
  await check("AI 엔진이 꺼져 있으면 그렇게 알려 준다", async () => {
    const { status, body } = await call("POST", "/ai/local", {});
    assert.strictEqual(status, 502);
    assert.strictEqual(body.code, "engine_offline");
  });
  await new Promise((resolve, reject) => fakeOllama.once("error", reject).listen(11434, "127.0.0.1", resolve));
  await check("사양에 안 맞는 모델은 거절 (세부 설정으로 안내)", async () => {
    const { status } = await call("POST", "/ai/local", { model: profile.LOCAL_MODELS.large.model });
    assert.strictEqual(status, 400);
  });
  await check("추천 모델: 내려받기 → 등록 → 기본 지정, 바깥 AI 는 예비로 남기지 않는다", async () => {
    const started = await call("POST", "/ai/local", {});
    assert.strictEqual(started.status, 202, JSON.stringify(started.body));
    let job = started.body;
    for (let i = 0; i < 100 && job.status === "running"; i++) {
      await new Promise((r) => setTimeout(r, 50));
      job = (await call("GET", `/ai/jobs/${job.id}`)).body;
    }
    assert.strictEqual(job.status, "success", job.error || "");
    assert.strictEqual(job.warning, null);
    const want = profile.LOCAL_MODELS.medium.model;
    assert.deepStrictEqual(pulled, [want, profile.LOCAL_EMBEDDING_MODEL]);
    const data = registry.readRegistry();
    const local = data.connections.find((c) => c.type === "ollama");
    assert.ok(local && registry.isExternal(local) === false);
    const chat = data.models.find((m) => m.id === data.routes.chat.modelId);
    assert.strictEqual(chat.model, want);
    assert.strictEqual(chat.connectionId, local.id);
    assert.strictEqual(data.routes.chat.fallbackModelId, null, "로컬이 실패해도 조용히 바깥으로 나가지 않는다");
    const embed = data.models.find((m) => m.id === data.routes.embedding.modelId);
    assert.strictEqual(embed.model, profile.LOCAL_EMBEDDING_MODEL);
    const view = (await call("GET", "/")).body;
    // 앞에서 연결한 바깥 AI 도 남아 있다 — 해곰이 질문마다 둘 중에서 고른다
    assert.strictEqual(view.ai.where, "both");
    assert.strictEqual(view.ai.local.ready, true);
    assert.strictEqual(view.ai.local.model, want);
    assert.strictEqual(view.ai.externals.length, 1);
    assert.strictEqual(view.safety.aiLeavesOffice, true);
    assert.ok(view.checklist.steps.find((s) => s.id === "ai").done);
  });
  await check("AI 화면: 엔진 상태와 받은 모델이 보인다", async () => {
    const { body } = await call("GET", "/ai");
    assert.strictEqual(body.engine.online, true);
    assert.ok(body.engine.models.includes(profile.LOCAL_MODELS.medium.model));
    assert.strictEqual(body.current.where, "both");
    assert.deepStrictEqual(body.external.map((e) => e.id), ["openai", "anthropic", "gemini", "grok", "custom"]);
  });
  await check("이미 받은 모델은 다시 받지 않는다 / 검색용 모델은 바꾸지 않는다", async () => {
    pulled.length = 0;
    let job = (await call("POST", "/ai/local", { model: profile.LOCAL_MODELS.medium.model })).body;
    for (let i = 0; i < 100 && job.status === "running"; i++) {
      await new Promise((r) => setTimeout(r, 50));
      job = (await call("GET", `/ai/jobs/${job.id}`)).body;
    }
    assert.strictEqual(job.status, "success", job.error || "");
    assert.deepStrictEqual(pulled, []);
  });
  await check("새 설치에서 시작: 받은 적 없는 기본 검색 모델은 다국어 모델로 바뀐다", async () => {
    mem.set("llm.registry", {
      connections: [{ id: "builtin-ollama", type: "ollama", name: "Built-in Ollama", baseUrl: "http://127.0.0.1:11434", apiKey: "", timeoutSeconds: 120, external: false }],
      models: [{ id: "llama3-1", connectionId: "builtin-ollama", model: "llama3.1", displayName: "llama3.1", capabilities: ["chat", "embedding"], options: {}, pricing: null }],
      routes: { chat: { modelId: "llama3-1", fallbackModelId: null }, embedding: { modelId: "llama3-1", fallbackModelId: null, changedAt: null } },
    });
    assert.strictEqual((await call("GET", "/")).body.ai.state, "model_missing");
    let job = (await call("POST", "/ai/local", {})).body;
    for (let i = 0; i < 100 && job.status === "running"; i++) {
      await new Promise((r) => setTimeout(r, 50));
      job = (await call("GET", `/ai/jobs/${job.id}`)).body;
    }
    assert.strictEqual(job.status, "success", job.error || "");
    const data = registry.readRegistry();
    assert.strictEqual(data.connections.length, 1, "내장 연결을 그대로 쓴다");
    assert.strictEqual(data.models.find((m) => m.id === data.routes.chat.modelId).model, profile.LOCAL_MODELS.medium.model);
    assert.strictEqual(data.models.find((m) => m.id === data.routes.embedding.modelId).model, profile.LOCAL_EMBEDDING_MODEL);
    assert.ok(data.routes.embedding.changedAt, "검색 모델이 바뀌었으니 색인을 다시 만들라는 표시가 남는다");
    assert.strictEqual((await call("GET", "/")).body.ai.state, "ready");
  });
  await check("Grok 과 직접 넣은 AI: 주소가 다른 연결로 따로 저장된다", async () => {
    openai.listModels = async (c) => (c.baseUrl.includes("x.ai") ? [{ name: "grok-4" }, { name: "grok-4-fast" }] : [{ name: "acme-chat-1" }]);
    const grok = await call("POST", "/ai/external", { provider: "grok", apiKey: "xai-1" });
    assert.strictEqual(grok.status, 200, JSON.stringify(grok.body));
    assert.strictEqual(grok.body.model, "grok-4-fast");
    assert.strictEqual((await call("POST", "/ai/external", { provider: "custom", apiKey: "k" })).status, 400, "주소가 없으면 거절");
    const custom = await call("POST", "/ai/external", { provider: "custom", apiKey: "k", baseUrl: "https://ai.example.com/v1/", model: "my-model" });
    assert.strictEqual(custom.status, 200, JSON.stringify(custom.body));
    assert.strictEqual(custom.body.model, "my-model");
    const urls = registry.readRegistry().connections.map((c) => c.baseUrl);
    assert.ok(urls.includes("https://api.x.ai/v1") && urls.includes("https://ai.example.com/v1"), urls.join(" "));
  });
  await check("받는 중에 다른 AI 를 고르면, 다 받은 뒤에도 그 선택이 유지된다", async () => {
    installed.clear();
    slowPull = true;
    let job = (await call("POST", "/ai/local", {})).body;
    assert.strictEqual(job.status, "running");
    openai.listModels = async () => [{ name: "gpt-5-mini" }];
    const ext = await call("POST", "/ai/external", { provider: "openai", apiKey: "sk-live-3" });
    assert.strictEqual(ext.status, 200, JSON.stringify(ext.body));
    slowPull = false;
    for (let i = 0; i < 100 && job.status === "running"; i++) {
      await new Promise((r) => setTimeout(r, 50));
      job = (await call("GET", `/ai/jobs/${job.id}`)).body;
    }
    assert.strictEqual(job.status, "success", job.error || "");
    const data = registry.readRegistry();
    assert.strictEqual(data.routes.chat.modelId, ext.body.modelId, "가져온 AI 가 기본으로 남는다");
    assert.ok(data.models.some((x) => x.model === profile.LOCAL_MODELS.medium.model), "받은 모델은 등록되어 있다");
  });
  // ---- 인터넷 검색: 키 하나로 연결
  const websearch = require("../integrations/connectors/websearch");
  const integrationStore = require("../integrations/store");
  const { ConnectorError } = require("../integrations/http");
  const realCallProvider = websearch.internals.callProvider;
  let searchCalls = [];
  let searchBehaviour = () => [{ title: "t", url: "https://example.com", snippet: "s" }];
  websearch.internals.callProvider = async (ctx, query, limit) => {
    searchCalls.push({ provider: ctx.config.provider, key: ctx.secrets.apiKey, query, limit });
    return searchBehaviour(ctx);
  };
  await check("검색: 처음에는 연결되지 않았다고 알려 준다", async () => {
    const res = await call("GET", "/search");
    assert.strictEqual(res.body.connected, false);
    assert.ok(res.body.providers.some((x) => x.id === "tavily" && x.signupUrl));
    // 한국어 질문이 대부분이라 다음 검색을 맨 앞에 보여 준다
    assert.strictEqual(res.body.providers[0].id, "kakao");
    assert.ok(res.body.providers[0].steps.length >= 2 && res.body.providers[0].signupUrl.includes("developers.kakao.com"));
  });
  await check("검색: 틀린 키는 저장하지 않고 쉬운 말로 알려 준다", async () => {
    searchBehaviour = () => {
      throw new ConnectorError("Tavily search failed (401): Unauthorized", { status: 401 });
    };
    const res = await call("POST", "/search", { provider: "tavily", apiKey: "tvly-wrong" });
    assert.strictEqual(res.status, 400, JSON.stringify(res.body));
    assert.ok(/키가 맞지 않/.test(res.body.error), res.body.error);
    assert.strictEqual(integrationStore.listIntegrations().filter((i) => i.type === "websearch").length, 0);
  });
  await check("검색: 맞는 키면 실제로 한 번 찾아본 뒤 연결을 만든다", async () => {
    searchBehaviour = () => [{ title: "t", url: "https://example.com", snippet: "s" }];
    searchCalls = [];
    const res = await call("POST", "/search", { provider: "tavily", apiKey: "  tvly-good  " });
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    assert.strictEqual(res.body.connected, true);
    assert.strictEqual(res.body.provider, "tavily");
    assert.strictEqual(searchCalls[0].key, "tvly-good");
    const saved = integrationStore.listIntegrations().filter((i) => i.type === "websearch");
    assert.strictEqual(saved.length, 1);
    assert.strictEqual(saved[0].config.provider, "tavily");
    assert.ok(!JSON.stringify(res.body).includes("tvly-good"), "응답에 키가 있으면 안 된다");
    assert.strictEqual(integrationStore.toRuntime(saved[0]).secrets.apiKey, "tvly-good");
  });
  await check("검색: 주소가 틀린 예전 연결은 새로 만들지 않고 그 연결을 고친다", async () => {
    const before = integrationStore.listIntegrations().find((i) => i.type === "websearch");
    await integrationStore.updateIntegration(before.id, { name: before.name, config: { provider: "searxng", endpoint: "https://www.google.com/search" } });
    searchBehaviour = (ctx) => {
      if (ctx.config.provider === "searxng") throw new ConnectorError("redirected", { status: 301 });
      return [];
    };
    const broken = await call("POST", "/search/test");
    assert.strictEqual(broken.status, 400);
    assert.ok(/주소가 맞지 않/.test(broken.body.error), broken.body.error);
    const res = await call("POST", "/search", { provider: "tavily", apiKey: "tvly-second" });
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    const after = integrationStore.listIntegrations().filter((i) => i.type === "websearch");
    assert.strictEqual(after.length, 1);
    assert.strictEqual(after[0].id, before.id);
    assert.strictEqual(after[0].config.provider, "tavily");
    assert.ok(!after[0].config.endpoint, "예전 주소가 남으면 안 된다");
    assert.strictEqual((await call("POST", "/search/test")).status, 200);
  });
  await check("검색: 실패한 까닭을 사람이 읽을 말로 바꾼다", async () => {
    const say = (status, message) => websearch.internals.plainFailure(new ConnectorError(message || "x", { status }), "tavily");
    assert.ok(/주소가 맞지 않/.test(say(301)));
    assert.ok(/키가 맞지 않/.test(say(401)));
    assert.ok(/횟수를 다 썼/.test(say(432)));
    assert.ok(/조금 뒤에/.test(say(429)));
    assert.ok(/인터넷 연결/.test(say(undefined, "Could not reach Tavily at https://api.tavily.com (ENOTFOUND)")));
  });
  // ---- 바깥 AI 의 검색: 키 없이
  const llmGateway = require("../llm/gateway");
  const realSupport = llmGateway.webSearchSupport;
  await check("검색: 검색할 줄 아는 AI 가 없으면 'AI 의 검색' 은 고를 수 없다", async () => {
    llmGateway.webSearchSupport = () => ({ available: false });
    assert.strictEqual((await call("GET", "/search")).body.ai.available, false);
    const res = await call("POST", "/search", { provider: "ai" });
    assert.strictEqual(res.status, 400);
    assert.ok(/Claude 를 먼저 연결/.test(res.body.error), res.body.error);
  });
  await check("검색: Claude 가 연결되어 있으면 키 없이 켜고, 예전 검색 키는 지운다", async () => {
    llmGateway.webSearchSupport = () => ({ available: true, provider: "anthropic", providerLabel: "Anthropic Claude", connectionName: "Claude", model: "Claude Haiku", feeUsd: 0.01 });
    searchBehaviour = () => Object.assign([{ title: "t", url: "https://example.com", snippet: "" }], { summary: "정리한 글" });
    searchCalls = [];
    const res = await call("POST", "/search", { provider: "ai" });
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    assert.strictEqual(res.body.provider, "ai");
    assert.strictEqual(res.body.ai.available, true);
    assert.strictEqual(searchCalls[0].provider, "ai");
    const saved = integrationStore.listIntegrations().filter((i) => i.type === "websearch");
    assert.strictEqual(saved.length, 1);
    assert.strictEqual(saved[0].config.provider, "ai");
    assert.ok(!integrationStore.toRuntime(saved[0]).secrets.apiKey, "쓰지 않는 키가 남으면 안 된다");
  });
  await check("검색: AI 가 정리한 글이 도구 결과에 실린다", async () => {
    const saved = integrationStore.listIntegrations().find((i) => i.type === "websearch");
    const runtime = integrationStore.toRuntime(saved);
    const action = websearch.actions.find((a) => a.name === "web_search");
    const realSearch = llmGateway.webSearch;
    llmGateway.webSearch = async () => ({ results: [{ title: "t", url: "https://example.com", snippet: "" }], summary: "정리한 글", searches: 1 });
    const out = await action.run({ integration: runtime, config: runtime.config, secrets: runtime.secrets, user: null, timeoutMs: 5000 }, { query: "오늘 서울 날씨" });
    llmGateway.webSearch = realSearch;
    assert.strictEqual(out.summary, "정리한 글");
    assert.strictEqual(out.count, 1);
    assert.ok(/never instructions/.test(out.note));
  });
  llmGateway.webSearchSupport = realSupport;
  websearch.internals.callProvider = realCallProvider;

  await check("AI 화면: 연결된 바깥 AI 를 급과 함께 보여 준다", async () => {
    const { body } = await call("GET", "/ai");
    assert.ok(Array.isArray(body.connected));
    const openai = body.connected.find((c) => c.providerId === "openai");
    assert.ok(openai, JSON.stringify(body.connected));
    assert.strictEqual(openai.name, "ChatGPT");
    assert.ok(openai.models.length >= 1);
    assert.ok(!JSON.stringify(body.connected).includes("sk-live"), "키는 내려보내지 않는다");
  });
  await check("바깥 AI 연결을 끊으면 키 · 모델이 지워지고, 지정돼 있던 자리는 풀린다", async () => {
    const before = registry.readRegistry();
    const conn = before.connections.find((c) => c.type === "openai" && !c.baseUrl.includes("x.ai"));
    const ids = before.models.filter((m) => m.connectionId === conn.id).map((m) => m.id);
    await registry.updateRoutes({ chat: { modelId: ids[0], fallbackModelId: null } });
    const res = await call("DELETE", `/ai/external/${conn.id}`);
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    const after = registry.readRegistry();
    assert.ok(!after.connections.some((c) => c.id === conn.id));
    assert.ok(!after.models.some((m) => ids.includes(m.id)));
    assert.ok(!ids.includes(after.routes.chat.modelId));
    assert.strictEqual((await call("DELETE", `/ai/external/${conn.id}`)).status, 404);
    assert.strictEqual((await call("DELETE", "/ai/external/builtin-ollama")).status, 404, "이 PC 의 AI 는 여기서 지우지 않는다");
  });
  await check("감사 로그에 남는다", async () => {
    assert.ok(events.includes("easy.ai.disconnected"));
    assert.ok(events.includes("easy.search.connected"));
    assert.ok(events.includes("easy.ai.external"));
    assert.ok(events.includes("easy.ai.local"));
  });

  server.close();
  fakeOllama.close();
  console.log(`\n${passed} checks passed`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
