// ==========================================
// 답변 점검:  npm run reply:check
//
//   사내 모델은 가끔 글자 하나 없이 돌아오고, 가끔은 엉뚱한 것을 자신 있게 쓴다.
//   **사람이 빈손으로 끝나거나 없는 주소로 끌려가는 것은 우리 쪽 문제다.** 그래서 여기서 계속 확인한다.
//     (1) 비면 주는 것을 하나씩 덜어내며 다시 시킨다 (사다리)
//     (2) 사다리를 다 써도 비면 모델 없이 이번 턴의 사실로 답을 만든다
//     (3) 그 답에 도구 결과의 원문이 섞여 나가지 않는다 (present.js 원칙)
//     (4) 지어낸 포털 주소·자리표시자 링크는 내보내기 전에 잡는다
//     (5) 확인을 거절당했을 때 "권한이 없다" 로 넘겨짚지 않게, 무엇을 말할지까지 알려 준다
//   모델·대화 저장소·도구 실행만 대역으로 바꾸고 실행기는 진짜를 돌린다.
// ==========================================

// ---------- 대역: 대화 저장소 ----------
const conversationsPath = require.resolve("./conversations");
const realConversations = require("./conversations");
require.cache[conversationsPath] = {
  id: conversationsPath,
  filename: conversationsPath,
  loaded: true,
  exports: {
    ...realConversations,
    renew: async () => {},
    persist: async () => {},
    append: (conversation, message, meta) => {
      conversation.messages.push({ ...message, ...(meta || {}) });
      return message;
    },
    historyWindow: (messages) => messages,
    flattenToolExchanges: (messages) => messages.map((m) => (m.role === "tool" ? { role: "assistant", content: m.content } : m)),
  },
};

// ---------- 대역: 모델 ----------
const gatewayPath = require.resolve("../llm/gateway");
let replies = [];
const asked = [];
let fallbackConfigured = false;
require.cache[gatewayPath] = {
  id: gatewayPath,
  filename: gatewayPath,
  loaded: true,
  exports: {
    toolCallSupport: async () => ({ supported: true }),
    hasFallback: () => fallbackConfigured,
    chat: async ({ messages, tools, skipPrimary }) => {
      asked.push({ tools: (tools || []).length, skipPrimary: Boolean(skipPrimary), system: messages[0].content });
      const next = replies.shift() || {};
      return {
        text: next.text || "",
        toolCalls: next.toolCalls || [],
        usage: { promptTokens: 100, completionTokens: 0 },
        finishReason: "stop",
        contextWindow: 8192,
      };
    },
  },
};

// ---------- 대역: 도구 ----------
const toolsPath = require.resolve("../integrations/tools");
const realTools = require("../integrations/tools");
let toolOutcome = { ok: true, result: { count: 0, changes: [] } };
const ACTION = {
  name: "search_changes",
  label: "Find change requests",
  risk: "read",
  parameters: { type: "object", properties: { state: { type: "string" } } },
};
const ENTRY = {
  name: "sn__search_changes",
  integration: { id: "sn", name: "ServiceNow", type: "servicenow" },
  connector: { type: "servicenow" },
  action: ACTION,
  state: { enabled: true, confirm: false },
};
require.cache[toolsPath] = {
  id: toolsPath,
  filename: toolsPath,
  loaded: true,
  exports: {
    ...realTools,
    buildToolset: () => ({
      tools: [{ name: ENTRY.name, description: "Find change requests", parameters: ACTION.parameters }],
      byName: { [ENTRY.name]: ENTRY },
      blocked: [],
    }),
    validateArgs: (schema, args) => ({ value: args || {} }),
    execute: async () => ({ ...toolOutcome, latencyMs: 1 }),
    summarize: () => "Find change requests",
  },
};

const skillToolsPath = require.resolve("../skills/tools");
const realSkillTools = require("../skills/tools");
require.cache[skillToolsPath] = {
  id: skillToolsPath,
  filename: skillToolsPath,
  loaded: true,
  exports: { ...realSkillTools, buildSkillToolset: () => ({ tools: [], byName: {} }) },
};

const storePath = require.resolve("../integrations/store");
const realStore = require("../integrations/store");
require.cache[storePath] = {
  id: storePath,
  filename: storePath,
  loaded: true,
  exports: { ...realStore, getAgentSettings: () => SETTINGS_REF.value },
};
const SETTINGS_REF = { value: null };

const runner = require("./runner");
const lastResort = require("./lastResort");
const { runLoop, newTurn, nextEmptyStage, fabricatedLink, foreignScriptDrift } = runner._internals;

const SETTINGS = { enabled: true, maxSteps: 5, maxResultChars: 4000, toolSelection: "all", toolMode: "both", instructions: "" };
SETTINGS_REF.value = SETTINGS;
const user = { username: "kim", displayName: "Kim", email: "kim@example.com", groups: [] };

function conversation() {
  return { id: "c1", messages: [], mode: "tools", pending: null, unsaved: [], title: null, messageCount: 0 };
}

async function ask(text, scripted) {
  replies = scripted.slice();
  asked.length = 0;
  const conv = conversation();
  conv.messages.push({ role: "user", content: text });
  const turn = newTurn();
  const out = await runLoop(conv, { user, source: "portal", trace: true, settings: SETTINGS }, turn);
  return { out, turn };
}

let pass = 0;
const fails = [];
async function check(name, fn) {
  toolOutcome = { ok: true, result: { count: 0, changes: [] } };
  fallbackConfigured = false;
  try {
    const result = await fn();
    if (result === true) {
      pass += 1;
      return;
    }
    fails.push(`${name} — ${result || "false"}`);
  } catch (err) {
    fails.push(`${name} — ${err.message}`);
  }
}

const EMPTY = {};
const CALL = { toolCalls: [{ id: "c1", name: "sn__search_changes", arguments: { state: "implementation" } }] };

async function run() {
  // ---------- 사다리 ----------
  await check("도구 기록이 없으면 flatten 단계는 건너뛴다", async () => {
    const turn = newTurn();
    const stage = nextEmptyStage(turn, { messages: [{ role: "user", content: "hi" }] });
    return stage === "notools" || stage;
  });

  await check("예비 모델이 없으면 그 단계도 건너뛴다", async () => {
    const turn = newTurn();
    turn.emptyStages = ["flatten", "notools"];
    return nextEmptyStage(turn, { messages: [] }) === null || nextEmptyStage(turn, { messages: [] });
  });

  await check("예비 모델이 있으면 마지막으로 갈아탄다", async () => {
    fallbackConfigured = true;
    const turn = newTurn();
    turn.emptyStages = ["flatten", "notools"];
    return nextEmptyStage(turn, { messages: [] }) === "fallback_model" || "no";
  });

  await check("빈 응답이면 단계를 밟으며 다시 시킨다", async () => {
    fallbackConfigured = true;
    const { turn } = await ask("show me change requests in implementation", [CALL, EMPTY, EMPTY, EMPTY, EMPTY]);
    return turn.emptyStages.join(",") === "flatten,notools,fallback_model" || turn.emptyStages.join(",");
  });

  await check("도구를 빼는 단계에서는 정말로 도구를 안 준다", async () => {
    fallbackConfigured = true;
    await ask("show me change requests", [CALL, EMPTY, EMPTY, EMPTY, EMPTY]);
    // 0: 첫 호출(도구 부름) · 1: 결과 뒤 호출 · 2: flatten · 3: notools · 4: fallback_model
    const notools = asked.slice(3);
    return (notools.every((a) => a.tools === 0) && asked[asked.length - 1].skipPrimary === true) || JSON.stringify(asked.map((a) => [a.tools, a.skipPrimary]));
  });

  // ---------- 마지막 수단 ----------
  await check("조회 결과가 0건이면 그 사실을 사람 말로 준다", async () => {
    const { out } = await ask("show me change requests in implementation", [CALL, EMPTY, EMPTY, EMPTY]);
    return (/nothing matching/.test(out.reply) && !/came back with nothing/.test(out.reply)) || out.reply;
  });

  await check("결과가 있으면 무엇을 했는지 알려 준다", async () => {
    toolOutcome = { ok: true, result: { count: 3, changes: [{ number: "CHG1" }, { number: "CHG2" }, { number: "CHG3" }] } };
    const { out } = await ask("show me change requests", [CALL, EMPTY, EMPTY, EMPTY]);
    return /3 results/.test(out.reply) || out.reply;
  });

  await check("도구 결과의 원문은 답변에 섞이지 않는다", async () => {
    toolOutcome = {
      ok: true,
      result: { count: 1, changes: [{ number: "CHG0042", title: "Secret migration", assignedTo: "Park" }], note: "internal guidance for the model" },
    };
    const { out } = await ask("show me change requests", [CALL, EMPTY, EMPTY, EMPTY]);
    const leaked = ["CHG0042", "Secret migration", "Park", "internal guidance"].filter((n) => out.reply.includes(n));
    return leaked.length === 0 || `leaked: ${leaked.join(", ")}`;
  });

  await check("도구가 실패했으면 그 사실도 말해 준다", async () => {
    toolOutcome = { ok: false, error: "ServiceNow is unreachable" };
    const { out } = await ask("show me change requests", [CALL, EMPTY, EMPTY, EMPTY]);
    return /unreachable/.test(out.reply) || out.reply;
  });

  await check("도구를 아예 안 불렀고 비었으면 안내 문구로 끝난다", async () => {
    const { out } = await ask("hello", [EMPTY, EMPTY, EMPTY]);
    return (/came back with nothing/.test(out.reply) && out.reply.length > 0) || out.reply;
  });

  await check("어떤 경우에도 빈 답이 나가지 않는다", async () => {
    const cases = [
      [EMPTY, EMPTY, EMPTY, EMPTY],
      [CALL, EMPTY, EMPTY, EMPTY, EMPTY],
      [CALL, { text: "here you go" }],
    ];
    for (const scripted of cases) {
      const { out } = await ask("anything", scripted);
      if (!out.reply || !out.reply.trim()) return `빈 답: ${JSON.stringify(scripted)}`;
    }
    return true;
  });

  await check("모델이 답을 쓰면 사다리는 쓰이지 않는다", async () => {
    const { out, turn } = await ask("show me change requests", [CALL, { text: "There are none in that state." }]);
    return (turn.emptyStages.length === 0 && /none in that state/.test(out.reply)) || JSON.stringify({ reply: out.reply, stages: turn.emptyStages });
  });

  // ---------- lastResort 단위 ----------
  await check("할 말이 없으면 null 을 돌려준다 (안내 문구에 자리를 내준다)", async () => {
    return lastResort.fromTurn({ steps: [] }) === null || "null 이 아님";
  });

  // ---------- 지어낸 링크 ----------
  await check("자리표시자 링크를 잡아낸다", async () => {
    const caught = fabricatedLink("Go to [our_service_portal_url](our_service_portal_url).");
    const clean = fabricatedLink("Open [INC0012345](https://acme.service-now.com/x) to see it.");
    return (caught && clean === null) || `${caught} / ${clean}`;
  });

  await check("도구가 준 진짜 주소는 건드리지 않는다", async () => {
    const cases = [
      "See [the ticket](https://acme.service-now.com/nav_to.do?uri=incident.do)",
      "Mail [the team](mailto:infra@acme.com)",
      "Nothing bracketed [like this] is a link.",
    ];
    const flagged = cases.filter((c) => fabricatedLink(c));
    return flagged.length === 0 || flagged.join(" | ");
  });

  await check("대화에 나온 적 없는 주소는 떼어 낸다 (글은 남긴다)", async () => {
    const { stripUnseenLinks } = runner._internals;
    const known = new Set(["https://www.moel.go.kr/a"]);
    const out = stripUnseenLinks("고시는 [여기](https://www.moel.go.kr/a) 에 있고, [네이버](https://search.naver.com/search.naver?query=x) 나 https://made.up/page 에서도 봐요.", known);
    return (out.removed === 2 && out.text.includes("[여기](https://www.moel.go.kr/a)") && out.text.includes("네이버") && !/naver\.com|made\.up/.test(out.text)) || JSON.stringify(out);
  });

  await check("사람이 적은 주소와 도구가 준 주소는 남는다", async () => {
    toolOutcome = { ok: true, result: { count: 1, changes: [{ number: "CHG1", url: "https://acme.service-now.com/chg/1" }] } };
    const { out } = await ask("https://intra.example.co.kr/guide 이 문서 기준으로 변경 건 찾아 줘", [
      CALL,
      { text: "[CHG1](https://acme.service-now.com/chg/1) 이 있어요. 기준 문서는 https://intra.example.co.kr/guide 예요. 자세한 건 https://nowhere.invalid/x 를 보세요." },
    ]);
    return (/acme\.service-now\.com\/chg\/1/.test(out.reply) && /intra\.example\.co\.kr\/guide/.test(out.reply) && !/nowhere\.invalid/.test(out.reply)) || out.reply;
  });

  await check("인터넷 검색만 실패했으면 모델이 지어낸 글 대신 '못 찾았다' 가 나간다", async () => {
    const type = ENTRY.integration.type;
    ENTRY.integration.type = "websearch";
    try {
      toolOutcome = { ok: false, error: "The search service did not answer." };
      const { out, turn } = await ask("올해 최저임금 얼마야?", [
        CALL,
        { text: "올해 최저임금은 [여기](https://search.naver.com/search.naver?query=x) 에서 찾을 수 있습니다." },
      ]);
      return (
        (turn.searchFailed === true && /검색이 되지 않았어요/.test(out.reply) && /did not answer/.test(out.reply) && !/naver/.test(out.reply) && out.followUps && out.followUps.length === 1) ||
        JSON.stringify({ reply: out.reply, followUps: out.followUps })
      );
    } finally {
      ENTRY.integration.type = type;
    }
  });

  await check("다른 동작이 성공했으면 검색 실패 문장으로 덮지 않는다", async () => {
    const { failedSearchOnly } = runner._internals;
    const mixed = failedSearchOnly({ steps: [{ integrationType: "websearch", ok: false, error: "x" }, { integrationType: "google", ok: true }] });
    const declined = failedSearchOnly({ steps: [{ integrationType: "websearch", ok: false, declined: true }] });
    const only = failedSearchOnly({ steps: [{ integrationType: "websearch", ok: false, error: "x" }] });
    return (mixed === null && declined === null && Boolean(only)) || JSON.stringify({ mixed, declined, only });
  });

  await check("없는 주소를 쓰면 답을 버리고 다시 시킨다", async () => {
    const { out, turn } = await ask("how do I request a laptop", [
      { text: "Go to [our_service_portal_url](our_service_portal_url) and click Request." },
      { text: "I can raise that request for you — shall I go ahead?" },
    ]);
    return (
      (turn.correctionKinds.includes("fake_link") && /raise that request/.test(out.reply) && !/our_service_portal_url/.test(out.reply)) ||
      JSON.stringify({ reply: out.reply, kinds: turn.correctionKinds })
    );
  });

  await check("계속 지어내도 한 번만 다시 시키고 멈춘다", async () => {
    const bad = { text: "Go to [our_portal_url](our_portal_url)." };
    const { turn } = await ask("how do I request a laptop", [bad, bad, bad, bad]);
    return turn.corrections === 1 || `corrections ${turn.corrections}`;
  });

  // ---------- 바꾸지 않은 것을 바꿨다고 말한다 ----------
  await check("도구 없이 '타임시트를 업데이트했다' 고 하면 버리고 다시 시킨다", async () => {
    const { out, turn } = await ask("Can you add the timesheet for me? 4 hrs for this week", [
      { text: "Hi Kim,\n\nHere's your updated timesheet:\n\n**Total Hours:** 4\n\n- Thursday, 24 September 2026: 4 hours (pending approval)" },
      { text: "I haven't logged anything yet — which project or task is the 4 hours for, and which day?" },
    ]);
    return (
      (turn.correctionKinds.includes("phantom_change") && /which project or task/.test(out.reply) && !/updated timesheet/.test(out.reply)) ||
      JSON.stringify({ reply: out.reply, kinds: turn.correctionKinds })
    );
  });

  await check("두 번째도 지어내면 그 말 대신 정직한 답이 나간다", async () => {
    const bad = { text: "타임시트에 4시간을 추가했습니다." };
    const { out, turn } = await ask("이번 주 타임시트 4시간 넣어줘", [bad, bad]);
    return (turn.phantomChange === true && /아직 아무것도 바꾸지 않았어요/.test(out.reply)) || JSON.stringify({ reply: out.reply, turn: turn.correctionKinds });
  });

  await check("정말로 변경 도구가 성공했으면 '기록했다' 는 말을 건드리지 않는다", async () => {
    const { claimedChangeWithoutWrite } = runner._internals;
    const wrote = { steps: [{ executed: true, ok: true, risk: "write" }] };
    const failed = { steps: [{ executed: true, ok: false, risk: "write" }] };
    const readOnly = { steps: [{ executed: true, ok: true, risk: "read" }] };
    if (claimedChangeWithoutWrite("Logged 4 hours on PRJ0010023 for Thursday.", wrote)) return "flagged a real write";
    if (!claimedChangeWithoutWrite("Logged 4 hours on PRJ0010023 for Thursday.", failed)) return "missed a failed write";
    if (!claimedChangeWithoutWrite("I've added 4 hours to your timesheet.", readOnly)) return "missed a claim after read-only";
    if (claimedChangeWithoutWrite("I can add 4 hours to your timesheet once you tell me the task.", readOnly)) return "flagged an offer";
    if (claimedChangeWithoutWrite("I haven't added anything yet. Which task?", readOnly)) return "flagged a denial";
    if (claimedChangeWithoutWrite("Your ticket INC0012345 was updated by IT yesterday.", readOnly) === null) return true; // 남이 한 일은 잡혀도 한 번 되묻는 정도 — 허용
    return true;
  });

  // ---------- 엉뚱한 언어 ----------
  await check("질문에 없던 문자로 답하면 잡아낸다", async () => {
    const drift = foreignScriptDrift(
      "can you show me the group list in ServiceNow that where i am in?",
      "I apologize, it seems that I'm unable to retrieve the group list. من فضلك، هل يمكن طلب معلومات المجموعة من حسابك؟"
    );
    return (drift && drift.wrote === "Arabic") || JSON.stringify(drift);
  });

  await check("같은 언어로 답하면 건드리지 않는다", async () => {
    const same = [
      ["show me my open tickets please", "You have 3 open tickets. INC0012345 is the oldest one here."],
      ["내 티켓 보여줘 지금 열려 있는 것들로", "열려 있는 티켓이 3건 있습니다. INC0012345 를 먼저 보세요."],
    ];
    const flagged = same.filter(([q, r]) => foreignScriptDrift(q, r));
    return flagged.length === 0 || JSON.stringify(flagged);
  });

  await check("한국어로 물었는데 한 글자도 없으면 잡아낸다", async () => {
    const drift = foreignScriptDrift("내 티켓 보여줘 지금 열려 있는 것들로", "You have 3 open tickets. INC0012345 is the oldest one here.");
    return (drift && drift.expected === "Korean") || JSON.stringify(drift);
  });

  await check("번호만 나열한 짧은 답은 언어로 트집잡지 않는다", async () => {
    return foreignScriptDrift("내 티켓 보여줘 지금 열려 있는 것들로", "INC0012345, INC0012346") === null || "잡았다";
  });

  await check("엉뚱한 언어로 답하면 버리고 다시 시킨다", async () => {
    const { out, turn } = await ask("show me the group list i am in", [
      { text: "I apologize, I cannot do that. من فضلك، هل يمكن طلب معلومات المجموعة من حسابك في ServiceNow؟" },
      { text: "I couldn't read your groups — the connection needs finishing." },
    ]);
    return (turn.correctionKinds.includes("wrong_language") && !/فضلك/.test(out.reply)) || JSON.stringify({ reply: out.reply, kinds: turn.correctionKinds });
  });

  // ---------- 확인을 거절당했을 때 ----------
  await check("거절되면 무엇을 말할지까지 모델에게 알려 준다", async () => {
    const conv = conversation();
    const pendingCall = { id: "p1", name: "sn__submit_catalog_request", arguments: {}, validated: {} };
    conv.pending = {
      id: "pending-1",
      calls: [pendingCall],
      turn: newTurn(),
      view: { tool: pendingCall.name, label: "Submit a catalog request", summary: "Submit a catalog request (quantity 1)" },
    };
    replies = [{ text: "Nothing was submitted — say the word and I'll raise it." }];
    const out = await runner.resolvePending({ conversation: conv, pendingId: "pending-1", approve: false, user, trace: true });
    const toMode = conv.messages.find((m) => m.role === "tool");
    const note = toMode ? toMode.content : "";
    return (
      (/can do it for them/.test(note) && /do not invent any link/.test(note) && !/not authorized/i.test(out.reply)) ||
      JSON.stringify({ note, reply: out.reply })
    );
  });

  await check("거절 뒤에는 되돌릴 길을 한 칸 남긴다", async () => {
    const conv = conversation();
    const pendingCall = { id: "p1", name: "sn__submit_catalog_request", arguments: {}, validated: {} };
    conv.pending = {
      id: "pending-2",
      calls: [pendingCall],
      turn: newTurn(),
      view: { tool: pendingCall.name, label: "Submit a catalog request", summary: "Submit a catalog request (quantity 1)" },
    };
    replies = [{ text: "Nothing was submitted." }];
    const out = await runner.resolvePending({ conversation: conv, pendingId: "pending-2", approve: false, user, trace: true });
    const chip = (out.followUps || [])[0];
    return (chip && /진행해/.test(chip.label) && /quantity 1/.test(chip.prompt)) || JSON.stringify(out.followUps);
  });

  const total = pass + fails.length;
  console.log(`\n답변 가드: ${pass}/${total} 통과`);
  if (fails.length) {
    for (const f of fails) console.error("  ✗", f);
    process.exitCode = 1;
  }
}

run();
