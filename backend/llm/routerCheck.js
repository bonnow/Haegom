// ==========================================
// 해곰이 AI 를 고르는 규칙 점검:  npm run router:check
//   레지스트리는 메모리로, 제공자는 가짜로 바꿔 끼우고
//   (1) 질문을 어떻게 가리는지 (2) 어떤 순서로 맡기는지 (3) 실패하면 다음으로 넘어가는지를 본다.
// ==========================================
const assert = require("assert");
const path = require("path");

function stub(request, exports) {
  const resolved = require.resolve(request);
  require.cache[resolved] = { id: resolved, filename: resolved, path: path.dirname(resolved), loaded: true, exports, children: [], paths: [] };
}

const mem = new Map();
stub("../db/documents", {
  get: (key, fallback) => (mem.has(key) ? structuredClone(mem.get(key)) : typeof fallback === "function" ? fallback() : fallback),
  has: (key) => mem.has(key),
  async mutate(key, fn, options) {
    const draft = mem.has(key) ? structuredClone(mem.get(key)) : structuredClone(typeof options.fallback === "function" ? options.fallback() : options.fallback || {});
    const value = await fn(draft);
    mem.set(key, structuredClone(draft));
    return value;
  },
  set: async (key, value) => void mem.set(key, structuredClone(value)),
});
stub("./usage", { record: () => {} });

const router = require("./router");
const registry = require("./registry");
const providers = require("./providers");

// 가짜 제공자: 모델 이름으로 어떻게 답할지 정한다
const calls = [];
let behaviour = {};
for (const type of ["ollama", "anthropic", "openai"]) {
  const real = providers.getProvider(type);
  real.chat = async (connection, model) => {
    calls.push(model.model);
    const b = behaviour[model.model];
    if (b instanceof Error) throw b;
    return { text: b || `answer from ${model.model}`, toolCalls: [], usage: { promptTokens: 10, completionTokens: 5 } };
  };
}
const gateway = require("./gateway");

function setRegistry({ locals = [], externals = [], chatRoute = null, mode } = {}) {
  const connections = [];
  const models = [];
  if (locals.length) connections.push({ id: "builtin-ollama", type: "ollama", name: "내장 Ollama", baseUrl: "http://127.0.0.1:11434", apiKey: "", external: false });
  for (const m of locals) models.push({ id: m.replace(/[^a-z0-9]+/g, "-"), connectionId: "builtin-ollama", model: m, displayName: m, capabilities: ["chat"], options: {} });
  for (const e of externals) {
    if (!connections.some((c) => c.id === e.connection)) connections.push({ id: e.connection, type: e.type, name: e.name, baseUrl: "https://api.example.com", apiKey: "k" });
    models.push({ id: e.model.replace(/[^a-z0-9]+/g, "-"), connectionId: e.connection, model: e.model, displayName: e.model, capabilities: ["chat"], options: {} });
  }
  const doc = { connections, models, routes: { chat: { modelId: chatRoute, fallbackModelId: null }, embedding: { modelId: null, fallbackModelId: null } } };
  if (mode) doc.routing = { mode };
  mem.set("llm.registry", doc);
}

const CLAUDE = { connection: "claude", type: "anthropic", name: "Claude (Anthropic)", model: "claude-haiku-4-5" };
const CLAUDE_SMART = { connection: "claude", type: "anthropic", name: "Claude (Anthropic)", model: "claude-sonnet-4-5" };

let passed = 0;
async function check(name, fn) {
  await fn();
  passed++;
  console.log(`  ✓ ${name}`);
}

(async () => {
  console.log("질문 가리기");
  await check("짧은 물음은 간단하다", () => {
    assert.strictEqual(router.assess("오늘 Perth 날씨 어때").level, 0);
    assert.strictEqual(router.assess("내 일정 알려 줘").level, 0);
  });
  await check("쓰기 · 분석 · 정리는 한 단계 올린다", () => {
    const r = router.assess("이번 분기 매출을 지난 분기랑 비교해서 정리해 줘");
    assert.strictEqual(r.level, 1);
    assert.ok(r.reasons.length);
  });
  await check("길고, 여러 가지를 한꺼번에 시키면 더 올린다", () => {
    const q = "다음을 해 줘\n1. 거래처 목록 정리\n2. 견적 비교\n3. 보고서 초안 작성\n" + "자세히 ".repeat(200);
    assert.ok(router.assess(q).level >= 2);
  });
  await check("아주 긴 대화도 반영한다", () => {
    const messages = [{ role: "user", content: "가".repeat(16000) }];
    assert.strictEqual(router.assess("이어서 해 줘", messages).level, 1);
  });

  await check("지금 바깥 세상의 일은 인터넷이 필요하다고 본다 — 회사 일정은 아니다", () => {
    for (const q of ["퍼스 날씨 어떠니?", "아니 오늘 날씨가 어떠냐고", "오늘 환율 얼마야", "어제 경기 결과 알려 줘", "최신 소식 찾아봐"]) {
      assert.strictEqual(router.assess(q).needsWeb, true, q);
    }
    for (const q of ["오늘 내 일정 알려 줘", "안녕", "이 메일 정리해 줘", "오늘 회의 몇 시야?"]) {
      assert.strictEqual(router.assess(q).needsWeb, false, q);
    }
  });

  console.log("이 PC 의 AI 가 해낼 수 있는 정도 (재 본 값)");
  await check("gpt-oss:20b 는 보통까지, gemma4:12b 는 간단한 것만, 3B 는 다른 AI 가 없을 때만", () => {
    assert.strictEqual(router.localAbility("gpt-oss:20b"), 2);
    assert.strictEqual(router.localAbility("gpt-oss:120b"), 3);
    assert.strictEqual(router.localAbility("gemma4:12b"), 1);
    assert.strictEqual(router.localAbility("llama3.2:3b"), 0);
    assert.strictEqual(router.localAbility("llama3.1"), 0);
  });

  console.log("맡기는 순서");
  await check("간단한 질문은 이 PC 먼저, 안 되면 Claude", () => {
    setRegistry({ locals: ["gpt-oss:20b"], externals: [CLAUDE] });
    const p = router.plan({ question: "오늘 일정 알려 줘" });
    assert.deepStrictEqual(p.order, ["gpt-oss-20b", "claude-haiku-4-5"]);
    assert.strictEqual(p.first.where, "local");
    assert.strictEqual(p.first.name, "이 PC 의 AI");
    assert.strictEqual(p.why, "local_can");
  });
  await check("이 PC 에 버거운 일은 Claude 먼저, 이 PC 는 인터넷이 끊겼을 때를 위해 맨 뒤", () => {
    setRegistry({ locals: ["gpt-oss:20b"], externals: [CLAUDE] });
    const q = "아래 자료로 보고서 초안을 써 줘\n1. 매출\n2. 비용\n3. 인원\n" + "자료 ".repeat(300);
    const p = router.plan({ question: q });
    assert.deepStrictEqual(p.order, ["claude-haiku-4-5", "gpt-oss-20b"]);
    assert.strictEqual(p.first.name, "Claude");
    assert.strictEqual(p.why, "too_hard_for_local");
  });
  await check("느린 모델(gemma4:12b)은 간단한 것만 맡는다", () => {
    setRegistry({ locals: ["gemma4:12b"], externals: [CLAUDE] });
    assert.strictEqual(router.plan({ question: "회의 몇 시야?" }).first.where, "local");
    assert.strictEqual(router.plan({ question: "이 메일 정리해 줘" }).first.where, "external");
  });
  await check("한국어가 약한 모델은 바깥 AI 가 있으면 먼저 맡지 않는다 (새 설치의 llama3.1 포함)", () => {
    setRegistry({ locals: ["llama3.1"], externals: [CLAUDE] });
    const p = router.plan({ question: "안녕" });
    assert.deepStrictEqual(p.order, ["claude-haiku-4-5", "llama3-1"]);
    assert.strictEqual(p.why, "local_weak");
  });
  await check("인터넷이 필요한 질문은 검색을 확실히 부르는 바깥 AI 먼저", () => {
    setRegistry({ locals: ["gpt-oss:20b"], externals: [CLAUDE] });
    const p = router.plan({ question: "퍼스 날씨 어떠니?" });
    assert.deepStrictEqual(p.order, ["claude-haiku-4-5", "gpt-oss-20b"]);
    assert.strictEqual(p.why, "needs_web");
    assert.strictEqual(p.needsWeb, true);
    setRegistry({ locals: ["gpt-oss:20b"] });
    assert.deepStrictEqual(router.plan({ question: "퍼스 날씨 어떠니?" }).order, ["gpt-oss-20b"], "바깥 AI 가 없으면 이 PC 가 한다");
  });
  await check("이 PC 에 모델이 여럿이면 가장 잘하는 것 하나만 쓴다", () => {
    setRegistry({ locals: ["llama3.1", "gpt-oss:20b"], externals: [CLAUDE], chatRoute: "llama3-1" });
    assert.deepStrictEqual(router.plan({ question: "안녕" }).order, ["gpt-oss-20b", "claude-haiku-4-5"]);
  });
  await check("기본 AI 를 직접 골랐으면: 바깥 AI 면 그 AI 먼저, 이 PC 의 모델이면 그 모델이 답한다", async () => {
    setRegistry({ locals: ["gpt-oss:20b", "gemma4:12b"], externals: [CLAUDE] });
    await registry.updateRouting({ defaultModelId: "claude-haiku-4-5" });
    const out = router.plan({ question: "안녕", plannerId: "gemma4-12b" });
    assert.strictEqual(out.why, "default_outside");
    assert.strictEqual(out.order[0], "claude-haiku-4-5");
    assert.strictEqual(out.order[out.order.length - 1], "gemma4-12b", "이 PC 는 맨 뒤 예비");
    assert.deepStrictEqual(router.plan({ question: "안녕", localOnly: true }).order.length, 1, "밖으로 못 나가는 일은 이 PC 만");
    await registry.updateRouting({ defaultModelId: "gpt-oss-20b" });
    assert.strictEqual(router.plan({ question: "안녕", plannerId: "gemma4-12b" }).order[0], "gpt-oss-20b");
    await assert.rejects(() => registry.updateRouting({ defaultModelId: "nope" }), /기본 AI/);
  });
  await check("간단한 일이 바깥 AI 로 나갈 때는 싼 모델(haiku 급)이 먼저, 어려운 일만 좋은 모델이 먼저 (2026-12-22 주인 결정 — 요금)", async () => {
    setRegistry({ locals: ["gemma4:12b"], externals: [CLAUDE_SMART, CLAUDE] });
    // 반장이 조회 하나 뒤에 "바깥 AI 에게 맡기기" 를 붙인 경우 — 바깥으로 나가되 싼 모델로
    const simple = router.plan({ question: "내일 내 일정 알려줘", steps: [{ tool: "calendar_list" }, { tool: "think" }], plannerId: "gemma4-12b" });
    assert.strictEqual(simple.why, "plan_outside");
    assert.deepStrictEqual(simple.order, ["claude-haiku-4-5", "claude-sonnet-4-5", "gemma4-12b"]);
    const mail = router.plan({ question: "어제 김과장한테 온 메일 뭐였지?", steps: [{ tool: "mail_search" }, { tool: "think" }], plannerId: "gemma4-12b" });
    assert.strictEqual(mail.order[0], "claude-haiku-4-5");
    // 길고 여러 가지를 한꺼번에 시키는 일은 좋은 모델이 먼저
    const hard = router.plan({ question: "지난 분기 매출 자료를 분석해서 보고서 초안을 써 줘.\n1. 거래처별 매출\n2. 전년 대비 증감\n3. 다음 분기 전망", steps: [{ tool: "files_search" }, { tool: "think" }], plannerId: "gemma4-12b" });
    assert.strictEqual(hard.order[0], "claude-sonnet-4-5");
    // 기본 두뇌를 바깥 AI 로 골라 둔 경우에도 같다 (기본으로 가리킨 것이 좋은 모델이어도, 간단한 일은 싼 모델이 먼저)
    await registry.updateRouting({ defaultModelId: "claude-sonnet-4-5" });
    assert.strictEqual(router.plan({ question: "내일 내 일정 알려줘" }).order[0], "claude-haiku-4-5");
  });
  await check("대화창에서 두뇌를 골랐으면 그 두뇌가 먼저 — 바깥 AI 를 고르면 이 PC 를 건너뛴다", () => {
    setRegistry({ locals: ["gemma4:26b", "gemma4:12b"], externals: [CLAUDE, CLAUDE_SMART] });
    const auto = router.plan({ question: "안녕", plannerId: "gemma4-12b" });
    assert.strictEqual(auto.order[0], "gemma4-12b", "고르지 않으면 평소대로 이 PC 먼저");
    const outside = router.plan({ question: "안녕", plannerId: "gemma4-12b", pick: "claude-sonnet-4-5" });
    assert.strictEqual(outside.why, "picked");
    assert.strictEqual(outside.order[0], "claude-sonnet-4-5");
    assert.ok(outside.order.includes("claude-haiku-4-5") && outside.order[outside.order.length - 1] === "gemma4-12b", "고른 AI 가 실패하면 나머지가 받는다");
    const inside = router.plan({ question: "지난 분기 매출을 분석해서 보고서를 써 줘", plannerId: "gemma4-12b", pick: "gemma4-26b" });
    assert.strictEqual(inside.order[0], "gemma4-26b", "이 PC 의 두뇌를 골랐으면 어려운 일도 그 두뇌가 먼저");
    assert.strictEqual(router.plan({ question: "안녕", plannerId: "gemma4-12b", pick: "nope" }).order[0], "gemma4-12b", "없는 두뇌를 고르면 무시한다");
    assert.deepStrictEqual(router.plan({ question: "안녕", localOnly: true, pick: "claude-sonnet-4-5" }).order.every((id) => /gemma/.test(id)), true, "밖으로 못 나가는 일은 골라도 이 PC");
  });
  await check("바깥 AI 만 있으면 그것만, 이 PC 만 있으면 그것만", () => {
    setRegistry({ externals: [CLAUDE] });
    assert.deepStrictEqual(router.plan({ question: "안녕" }).order, ["claude-haiku-4-5"]);
    setRegistry({ locals: ["gpt-oss:20b"] });
    const p = router.plan({ question: "보고서 써 줘 ".repeat(200) });
    assert.deepStrictEqual(p.order, ["gpt-oss-20b"]);
    assert.strictEqual(p.why, "no_external");
  });
  await check("같은 회사 모델이 둘이면 간단한 일엔 싼 쪽, 복잡한 일엔 좋은 쪽", () => {
    setRegistry({ externals: [CLAUDE_SMART, CLAUDE] });
    assert.strictEqual(router.plan({ question: "안녕" }).order[0], "claude-haiku-4-5");
    assert.strictEqual(router.plan({ question: "보고서 초안 써 줘\n1. a\n2. b\n3. c\n" + "자료 ".repeat(300) }).order[0], "claude-sonnet-4-5");
  });
  await check("기밀이 섞였으면 이 PC 의 AI 만", () => {
    setRegistry({ locals: ["gpt-oss:20b"], externals: [CLAUDE] });
    const p = router.plan({ question: "보고서 써 줘 ".repeat(200), localOnly: true });
    assert.deepStrictEqual(p.order, ["gpt-oss-20b"]);
    assert.strictEqual(p.why, "local_only");
  });
  await check("세부 설정에서 '직접 정하기' 로 바꾸면 예전처럼 정해 둔 모델을 쓴다", () => {
    setRegistry({ locals: ["gpt-oss:20b"], externals: [CLAUDE], chatRoute: "claude-haiku-4-5", mode: "fixed" });
    const p = router.plan({ question: "안녕" });
    assert.strictEqual(p.mode, "fixed");
    assert.deepStrictEqual(p.order, ["claude-haiku-4-5"]);
  });
  await check("새 설치는 해곰이 고르는 쪽이 기본이다", () => {
    setRegistry({ locals: ["gpt-oss:20b"] });
    assert.strictEqual(router.routingMode(registry.readRegistry()), "auto");
  });

  console.log("실패하면 다음 AI 로");
  await check("이 PC 의 AI 가 꺼져 있으면 Claude 가 답한다", async () => {
    setRegistry({ locals: ["gpt-oss:20b"], externals: [CLAUDE] });
    const p = router.plan({ question: "안녕" });
    calls.length = 0;
    behaviour = { "gpt-oss:20b": Object.assign(new Error("connect ECONNREFUSED"), { retryable: true }) };
    const out = await gateway.chat({ messages: [{ role: "user", content: "안녕" }], order: p.order });
    assert.deepStrictEqual(calls, ["gpt-oss:20b", "claude-haiku-4-5"]);
    assert.strictEqual(out.modelId, "claude-haiku-4-5");
    assert.strictEqual(out.fallbackUsed, true);
    assert.strictEqual(router.answeredBy(out.modelId).name, "Claude");
  });
  await check("바깥 AI 의 키가 틀렸거나 한도가 찼으면 이 PC 의 AI 로 넘어간다", async () => {
    setRegistry({ locals: ["gpt-oss:20b"], externals: [CLAUDE] });
    const p = router.plan({ question: "보고서 써 줘 ".repeat(200) });
    for (const status of [401, 429]) {
      calls.length = 0;
      behaviour = { "claude-haiku-4-5": Object.assign(new Error("nope"), { status }) };
      const out = await gateway.chat({ messages: [{ role: "user", content: "x" }], order: p.order });
      assert.deepStrictEqual(calls, ["claude-haiku-4-5", "gpt-oss:20b"], `status ${status}`);
      assert.strictEqual(router.answeredBy(out.modelId).where, "local");
    }
  });
  await check("빈 답 사다리의 '다른 AI 로' 단계는 정한 순서의 다음 AI 다", async () => {
    setRegistry({ locals: ["gpt-oss:20b"], externals: [CLAUDE] });
    const p = router.plan({ question: "안녕" });
    assert.strictEqual(gateway.hasFallback("chat", p.order), true);
    calls.length = 0;
    behaviour = {};
    await gateway.chat({ messages: [{ role: "user", content: "x" }], order: p.order, skipPrimary: true });
    assert.deepStrictEqual(calls, ["claude-haiku-4-5"]);
  });
  await check("지어낸 답을 넘겨 볼 바깥 AI: 방금 답한 AI 뒤의 바깥 AI 를 앞으로 당긴다 — 이 PC 뿐이면 넘기지 않는다", () => {
    setRegistry({ locals: ["gemma4:12b"], externals: [CLAUDE, CLAUDE_SMART] });
    assert.deepStrictEqual(gateway.outsideAfter(["gemma4-12b", "claude-haiku-4-5", "claude-sonnet-4-5"], "gemma4-12b"), ["claude-haiku-4-5", "claude-sonnet-4-5", "gemma4-12b"]);
    assert.deepStrictEqual(gateway.outsideAfter(["claude-haiku-4-5", "claude-sonnet-4-5", "gemma4-12b"], "claude-haiku-4-5"), ["claude-sonnet-4-5", "claude-haiku-4-5", "gemma4-12b"]);
    assert.strictEqual(gateway.outsideAfter(["gemma4-12b"], "gemma4-12b"), null, "밖으로 내보내면 안 되는 일");
    assert.strictEqual(gateway.outsideAfter(["claude-sonnet-4-5", "gemma4-12b"], "claude-sonnet-4-5"), null, "뒤에 남은 바깥 AI 가 없다");
  });
  await check("AI 가 하나뿐이면 넘어갈 곳이 없다고 정확히 말한다", () => {
    setRegistry({ externals: [CLAUDE] });
    assert.strictEqual(gateway.hasFallback("chat", router.plan({ question: "안녕" }).order), false);
  });

  console.log(`\n${passed} checks passed`);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
