// ==========================================
// 작업 반장 점검:  npm run planner:check
//   레지스트리는 메모리로, 제공자는 가짜로 바꿔 끼우고
//   (1) 도구 메뉴 (2) 반장을 쓰는 설치인지 (3) 반장의 답을 읽고 다듬는 규칙 (4) 순서가 맡길 AI 를 어떻게 바꾸는지
//   (5) 맡은 AI 에게 줄 말을 본다.  실제 모델이 순서를 얼마나 잘 짜는지는 npm run bench:plan 이 잰다.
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

const planner = require("./planner");
const router = require("./router");
const providers = require("./providers");

const sent = [];
let reply = () => '{"steps":[]}';
for (const type of ["ollama", "anthropic"]) {
  providers.getProvider(type).chat = async (connection, model, input) => {
    sent.push({ model: model.model, ...input });
    const r = await reply(model.model, input);
    return { text: r, toolCalls: [], usage: { promptTokens: 300, completionTokens: 40 } };
  };
}
const gateway = require("./gateway");

function setRegistry({ locals = ["gemma4:12b"], claude = true, mode } = {}) {
  const connections = [];
  const models = [];
  if (locals.length) connections.push({ id: "builtin-ollama", type: "ollama", name: "내장 Ollama", baseUrl: "http://127.0.0.1:11434", apiKey: "", external: false });
  for (const m of locals) models.push({ id: m.replace(/[^a-z0-9]+/g, "-"), connectionId: "builtin-ollama", model: m, displayName: m, capabilities: ["chat"], options: {} });
  if (claude) {
    connections.push({ id: "claude", type: "anthropic", name: "Claude (Anthropic)", baseUrl: "https://api.example.com", apiKey: "k" });
    models.push({ id: "claude-haiku-5-5", connectionId: "claude", model: "claude-haiku-5-5", displayName: "Haiku", capabilities: ["chat"], options: {} });
  }
  const doc = { connections, models, routes: { chat: { modelId: models[0] ? models[0].id : null, fallbackModelId: null }, embedding: { modelId: null, fallbackModelId: null } } };
  if (mode) doc.routing = { mode };
  mem.set("llm.registry", doc);
}

const TOOLS = ["google__search_mail", "google__read_mail", "google__send_mail", "google__list_events", "websearch__web_search", "websearch__web_fetch", "find_tool", "servicenow__my_tickets"];
const steps = (...tools) => JSON.stringify({ steps: tools.map((tool) => ({ tool, input: `${tool} 에 넘길 말` })) });

let passed = 0;
async function check(name, fn) {
  await fn();
  passed++;
  console.log(`  ✓ ${name}`);
}

(async () => {
  console.log("도구 메뉴");
  await check("연결된 도구만 종류로 묶어 보여 준다 — 없는 종류는 메뉴에 없다", () => {
    const menu = planner.menuFor(TOOLS);
    const ids = menu.map((m) => m.id);
    assert.deepStrictEqual(ids, ["mail_search", "send_mail", "calendar_list", "web_search", "work_system", "think", "answer"]);
    assert.deepStrictEqual(menu.find((m) => m.id === "mail_search").tools, ["google__search_mail", "google__read_mail"]);
    assert.deepStrictEqual(menu.find((m) => m.id === "work_system").tools, ["servicenow__my_tickets"]);
    assert.deepStrictEqual(planner.menuFor([]).map((m) => m.id), ["think", "answer"]);
  });
  await check("반장에게 주는 지시: 메뉴에 있는 도구만 적고, 검색이 없으면 바깥 정보는 think 로", () => {
    const withWeb = planner.systemPrompt(planner.menuFor(TOOLS));
    assert.ok(withWeb.includes("- mail_search:") && withWeb.includes("web_search 를 쓴다") && !withWeb.includes("- files_search:"));
    const noWeb = planner.systemPrompt(planner.menuFor(["google__search_mail"]));
    assert.ok(!noWeb.includes("- web_search:") && noWeb.includes("think 를 쓴다. answer 로 답하지 않는다"));
    assert.deepStrictEqual(planner.schemaFor(planner.menuFor([])).properties.steps.items.properties.tool.enum, ["think", "answer"]);
  });

  console.log("반장을 쓰는 설치인가");
  await check("gemma4:12b + 바깥 AI 가 있으면 쓴다", () => {
    setRegistry();
    assert.strictEqual(planner.available().model, "gemma4:12b");
  });
  await check("재 보니 못하는 모델(gpt-oss:20b 17/30)에게는 맡기지 않는다", () => {
    setRegistry({ locals: ["gpt-oss:20b"] });
    assert.strictEqual(planner.available(), null);
    setRegistry({ locals: ["gpt-oss:20b", "gemma4:12b"] });
    assert.strictEqual(planner.available().model, "gemma4:12b");
  });
  await check("바깥 AI 가 없으면 고를 것이 없으니 쓰지 않는다. '직접 정하기' 설치도 쓰지 않는다", () => {
    setRegistry({ claude: false });
    assert.strictEqual(planner.available(), null);
    setRegistry({ mode: "fixed" });
    assert.strictEqual(planner.available(), null);
  });

  console.log("반장 자리는 갈아 끼울 수 있다");
  const registry = require("./registry");
  await check("직접 앉히기: 재 본 표에 없는 모델도, 바깥 AI 도 된다 — 무엇인지 알려 준다", async () => {
    setRegistry({ locals: ["gpt-oss:20b", "gemma4:12b", "mystery:7b"] });
    await registry.updateRouting({ planner: "mystery-7b" });
    let now = planner.available();
    assert.deepStrictEqual([now.model, now.chosen, now.measured, now.note], ["mystery:7b", "manual", false, "재 보지 않은 모델"]);
    await registry.updateRouting({ planner: "gpt-oss-20b" });
    now = planner.available();
    assert.strictEqual(now.measured, true);
    assert.ok(/17\/30/.test(now.note));
    await registry.updateRouting({ planner: "claude-haiku-5-5" });
    now = planner.available();
    assert.deepStrictEqual([now.model, now.external], ["claude-haiku-5-5", true]);
  });
  await check("바깥 AI 를 앉혀도 순서를 받아 온다 (그 AI 는 format 을 모르므로 지시문의 JSON 을 읽는다)", async () => {
    sent.length = 0;
    reply = () => '```json\n{"steps":[{"tool":"mail_search","input":"세금계산서"},{"tool":"think","input":"표"}]}\n```';
    const made = await planner.make({ question: "세금계산서 메일 표로 정리", toolNames: TOOLS, chat: gateway.chat });
    assert.deepStrictEqual(made.steps.map((s) => s.tool), ["mail_search", "think"]);
    assert.strictEqual(sent[0].model, "claude-haiku-5-5");
  });
  await check("두지 않기 / 다시 자동 / 앉혀 둔 모델이 지워지면 자동으로", async () => {
    await registry.updateRouting({ planner: "off" });
    assert.strictEqual(planner.available(), null);
    assert.strictEqual(planner.status().why, "off");
    await registry.updateRouting({ planner: "auto" });
    assert.strictEqual(planner.available().model, "gemma4:12b");
    await registry.updateRouting({ planner: "mystery-7b" });
    await registry.deleteModel("mystery-7b");
    assert.deepStrictEqual([planner.available().model, planner.available().chosen], ["gemma4:12b", "auto"]);
  });
  await check("없는 모델은 앉힐 수 없고, 반장만 바꿔도 '해곰이 고르기' 설정은 그대로다", async () => {
    await assert.rejects(() => registry.updateRouting({ planner: "nope" }), /대화 모델/);
    assert.throws(() => registry.updateRouting({}), /바꿀 것이 없어요/);
    await registry.updateRouting({ mode: "auto" });
    const r = await registry.updateRouting({ planner: "off" });
    assert.deepStrictEqual([r.mode, r.planner], ["auto", "off"]);
    const r2 = await registry.updateRouting({ mode: "fixed" });
    assert.deepStrictEqual([r2.mode, r2.planner], ["fixed", "off"]);
  });
  await check("설정 화면에 줄 것: 고를 수 있는 모델마다 재 본 점수, 없으면 왜 없는지", () => {
    setRegistry({ locals: ["gpt-oss:20b"] });
    const st = planner.status();
    assert.deepStrictEqual([st.setting, st.active, st.why, st.total], ["auto", null, "no_fit_model", 30]);
    assert.deepStrictEqual(st.recommended, ["gemma4:12b", "gemma4:26b"]);
    const oss = st.options.find((o) => o.modelId === "gpt-oss-20b");
    assert.deepStrictEqual([oss.score, oss.usable, oss.external], [17, false, false]);
    // 누가 어디서 만든 모델인지 같이 준다. 모르는 모델은 지어내지 않는다
    assert.deepStrictEqual([oss.maker, oss.country], ["OpenAI", "미국"]);
    const { originOf } = require("./origin");
    assert.deepStrictEqual(originOf("qwen3.5:9b"), { maker: "Alibaba", country: "중국" });
    assert.deepStrictEqual(originOf("ministral-3:8b"), { maker: "Mistral AI", country: "프랑스" });
    assert.deepStrictEqual(originOf("mystery:7b"), { maker: null, country: null });
    assert.strictEqual(st.options.find((o) => o.external).score, null);
    setRegistry({ claude: false });
    assert.strictEqual(planner.status().why, "no_external");
  });

  console.log("이 컴퓨터 사양에 맞는 반장");
  await check("가속이 되는 PC → 반장을 권한다 / 그래픽카드 없는 16GB → 느릴 수 있다고 말한다 (추정이라고도) / 부족한 PC → 두지 않는다", () => {
    const good = planner.adviseFor({ tier: "medium", accelerated: true });
    assert.deepStrictEqual([good.model, good.fit], ["gemma4:12b", "good"]);
    const slow = planner.adviseFor({ tier: "small", accelerated: false });
    assert.deepStrictEqual([slow.model, slow.fit], ["gemma4:12b", "slow"]);
    assert.ok(/추정/.test(slow.summary));
    const none = planner.adviseFor({ tier: "none", accelerated: false });
    assert.deepStrictEqual([none.model, none.fit], [null, "none"]);
    assert.ok(/답은 똑같이 잘 나오고/.test(none.summary));
  });

  console.log("뻔한 것은 묻지 않는다");
  await check("인사 · 고맙다는 말은 규칙으로 바로 — 모델을 부르지 않는다", async () => {
    setRegistry();
    sent.length = 0;
    for (const q of ["안녕!", "고마워 수고했어", "ㅇㅋ", "thanks", "해곰아 안녕~", "네 감사합니다 ㅎㅎ"]) {
      const made = await planner.make({ question: q, toolNames: TOOLS, chat: gateway.chat });
      assert.deepStrictEqual(made.steps, [{ tool: "answer", input: "" }], q);
      assert.strictEqual(made.by, "rule");
    }
    assert.strictEqual(sent.length, 0);
    assert.strictEqual(planner.quick("안녕하세요 어제 김과장 메일 좀 찾아주세요"), null);
    for (const q of ["네이버 주가 알려줘", "응답 없는 프린터", "안녕 내일 일정 뭐야", "감사 일정 알려줘", "수고비 계산해줘", "ok 그럼 보내줘"]) assert.strictEqual(planner.quick(q), null, q);
  });

  console.log("반장에게 묻기");
  await check("반장 모델에게, 생각 단계를 끄고, 답 모양을 정해서 묻는다", async () => {
    setRegistry({ locals: ["gpt-oss:20b", "gemma4:12b"] });
    sent.length = 0;
    reply = () => steps("mail_search", "think");
    const made = await planner.make({ question: "이번 달 세금계산서 메일 정리해줘", toolNames: TOOLS, chat: gateway.chat });
    assert.deepStrictEqual(made.steps.map((s) => s.tool), ["mail_search", "think"]);
    assert.strictEqual(made.by, "model");
    assert.strictEqual(made.plannerId, "gemma4-12b");
    assert.strictEqual(sent.length, 1);
    assert.strictEqual(sent[0].model, "gemma4:12b");
    assert.strictEqual(sent[0].options.think, false);
    assert.ok(sent[0].options.format.properties.steps);
    assert.strictEqual(sent[0].tools.length, 0);
    assert.ok(sent[0].messages[1].content.includes("세금계산서"));
  });
  await check("앞선 대화를 조금 같이 준다 — '그럼 그걸로 보내 줘' 를 알아듣게", async () => {
    setRegistry();
    sent.length = 0;
    reply = () => steps("send_mail");
    await planner.make({
      question: "그럼 그걸로 보내 줘",
      previous: [{ role: "user", content: "김과장에게 보낼 답장 초안 써줘" }, { role: "assistant", content: "초안이에요: 안녕하세요…" }],
      toolNames: TOOLS,
      chat: gateway.chat,
    });
    assert.ok(sent[0].messages[1].content.includes("사람: 김과장에게 보낼 답장 초안 써줘"));
    assert.ok(sent[0].messages[1].content.includes("이번 질문: 그럼 그걸로 보내 줘"));
  });
  await check("반장이 엉뚱한 답을 내면 버린다 (예전 규칙으로 간다)", async () => {
    setRegistry();
    for (const bad of ["음 잘 모르겠어요", '{"steps":[]}', '{"steps":[{"tool":"hack_the_planet","input":"x"}]}', ""]) {
      reply = () => bad;
      const made = await planner.make({ question: "뭔가 해줘", toolNames: TOOLS, chat: gateway.chat });
      assert.strictEqual(made.steps, null, bad);
      assert.strictEqual(made.why, "bad_answer");
    }
  });
  await check("반장이 늦거나 죽으면 기다리지 않는다", async () => {
    setRegistry();
    reply = () => new Promise((resolve) => setTimeout(() => resolve(steps("think")), 300));
    const slow = await planner.make({ question: "보고서 써줘", toolNames: TOOLS, chat: gateway.chat, timeoutMs: 50 });
    assert.strictEqual(slow.steps, null);
    assert.ok(/failed/.test(slow.why));
    reply = () => {
      throw new Error("ECONNREFUSED");
    };
    const dead = await planner.make({ question: "보고서 써줘", toolNames: TOOLS, chat: gateway.chat });
    assert.strictEqual(dead.steps, null);
  });

  console.log("규칙으로 한 번 더 본다");
  const menu = planner.menuFor(TOOLS);
  const S = (...tools) => tools.map((tool) => ({ tool, input: "x" }));
  await check("다른 일에 붙은 answer 는 뺀다. answer 하나뿐이면 둔다", () => {
    assert.deepStrictEqual(planner.tidy(S("web_search", "answer"), menu).map((s) => s.tool), ["web_search"]);
    assert.deepStrictEqual(planner.tidy(S("answer"), menu).map((s) => s.tool), ["answer"]);
  });
  await check("지금 바깥 세상의 일을 검색 없이 답하려 하면 검색을 넣는다 — 회사 도구를 쓰는 순서는 건드리지 않는다", () => {
    assert.deepStrictEqual(planner.tidy(S("answer"), menu, { needsWeb: true, question: "오늘 환율" }), [{ tool: "web_search", input: "오늘 환율" }]);
    assert.deepStrictEqual(planner.tidy(S("think"), menu, { needsWeb: true, question: "오늘 환율" }).map((s) => s.tool), ["web_search", "think"]);
    assert.deepStrictEqual(planner.tidy(S("mail_search"), menu, { needsWeb: true, question: "날씨 얘기 들어간 메일" }).map((s) => s.tool), ["mail_search"]);
    // 검색이 연결되지 않았으면 바깥 AI 에게
    assert.deepStrictEqual(planner.tidy(S("answer"), planner.menuFor([]), { needsWeb: true, question: "오늘 환율" }).map((s) => s.tool), ["think"]);
  });
  await check("너무 긴 순서는 자르고, 같은 도구를 연달아 부르면 하나로", () => {
    assert.strictEqual(planner.tidy(S("mail_search", "think", "mail_search", "think", "mail_search", "think", "mail_search", "think"), menu).length, 6);
    assert.deepStrictEqual(planner.tidy(S("mail_search", "mail_search", "think"), menu).map((s) => s.tool), ["mail_search", "think"]);
  });

  console.log("순서가 맡길 AI 를 정한다");
  const order = (tools, question = "질문") => {
    const p = router.plan({ question, steps: S(...tools), plannerId: "gemma4-12b" });
    return { first: p.order[0], why: p.why, needsWeb: p.needsWeb, order: p.order };
  };
  await check("인사, 회사 도구 하나 보고 전하는 일 → 이 PC 먼저 (바깥 AI 는 뒤에)", () => {
    setRegistry();
    assert.deepStrictEqual(order(["answer"]), { first: "gemma4-12b", why: "plan_local", needsWeb: false, order: ["gemma4-12b", "claude-haiku-5-5"] });
    assert.strictEqual(order(["calendar_list"], "내일 내 일정 알려줘").first, "gemma4-12b");
    assert.strictEqual(order(["mail_search", "send_mail"]).first, "gemma4-12b");
  });
  await check("생각 · 글쓰기, 인터넷, 세 단계 이상 → 바깥 AI 먼저 (이 PC 는 인터넷이 끊겼을 때를 위해 뒤에)", () => {
    setRegistry();
    assert.deepStrictEqual(order(["mail_search", "think"]).order, ["claude-haiku-5-5", "gemma4-12b"]);
    const web = order(["web_search"], "삼성전자 지금 얼마야?");
    assert.strictEqual(web.first, "claude-haiku-5-5");
    assert.strictEqual(web.needsWeb, true); // 규칙 낱말에 없어도 반장이 검색이라고 했으면 검색이 필요한 질문이다
    assert.strictEqual(order(["calendar_list", "mail_search", "send_mail"]).why, "plan_outside");
  });
  await check("이 PC 의 답은 반장 모델이 한다 — 모델 두 개를 번갈아 올리지 않게", () => {
    setRegistry({ locals: ["gpt-oss:20b", "gemma4:12b"] });
    assert.strictEqual(order(["answer"]).first, "gemma4-12b");
    // 반장이 이번에 순서를 못 짰어도 (규칙으로 갈 때도) 반장 모델이 답한다
    assert.strictEqual(router.plan({ question: "안녕", plannerId: "gemma4-12b" }).order[0], "gemma4-12b");
    // 반장이 없는 설치는 예전대로 더 잘하는 쪽
    assert.strictEqual(router.plan({ question: "안녕" }).order[0], "gpt-oss-20b");
  });
  await check("순서가 없으면 예전 규칙 그대로", () => {
    setRegistry();
    assert.strictEqual(router.plan({ question: "오늘 환율 얼마야" }).why, "needs_web");
    assert.strictEqual(router.plan({ question: "안녕", steps: null }).why, "local_can");
  });

  console.log("맡은 AI 에게 줄 말");
  await check("순서와 실제 도구 이름을 알려 주고, 순서에 든 도구는 목록에서 빠지지 않게 한다", async () => {
    setRegistry();
    reply = () => steps("mail_search", "web_search", "think");
    const made = await planner.make({ question: "견적서 보고 오늘 환율로 계산해서 답장 초안", toolNames: TOOLS, chat: gateway.chat });
    const note = planner.noteFor(made);
    assert.ok(/1\. Use search_mail \/ read_mail/.test(note), note);
    assert.ok(/2\. Use web_search/.test(note));
    assert.ok(/3\. Then work it out and write the result yourself/.test(note));
    assert.ok(/do not send, post or create anything that is not in the plan/.test(note));
    assert.deepStrictEqual(planner.toolsNeeded(made), ["google__search_mail", "google__read_mail", "websearch__web_search"]);
  });
  await check("인사에는 붙일 말이 없다", async () => {
    const made = await planner.make({ question: "안녕", toolNames: TOOLS, chat: gateway.chat });
    assert.strictEqual(planner.noteFor(made), null);
    assert.deepStrictEqual(planner.toolsNeeded(made), []);
  });

  console.log(`\n작업 반장 점검 ${passed}건 통과`);
})().catch((err) => {
  console.error("\n✗", err.message, "\n", err.stack);
  process.exit(1);
});
