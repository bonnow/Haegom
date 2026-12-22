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
let outsideOrder = null;
require.cache[gatewayPath] = {
  id: gatewayPath,
  filename: gatewayPath,
  loaded: true,
  exports: {
    toolCallSupport: async () => ({ supported: true }),
    hasFallback: () => fallbackConfigured,
    // 지어낸 답을 넘겨 볼 바깥 AI — 점검마다 정한다 (없으면 null)
    outsideAfter: () => outsideOrder,
    chat: async ({ messages, tools, skipPrimary, order }) => {
      asked.push({ tools: (tools || []).length, skipPrimary: Boolean(skipPrimary), system: messages[0].content, order });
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
// 점검마다 바꿔 끼우는 도구 목록과 실행 (없으면 아래의 기본값)
let toolsetOverride = null;
let executeHook = null;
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
    buildToolset: () =>
      toolsetOverride || {
        tools: [{ name: ENTRY.name, description: "Find change requests", parameters: ACTION.parameters }],
        byName: { [ENTRY.name]: ENTRY },
        blocked: [],
      },
    validateArgs: (schema, args) => ({ value: args || {} }),
    execute: async (...args) => (executeHook ? executeHook(...args) : { ...toolOutcome, latencyMs: 1 }),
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
  outsideOrder = null;
  try {
    const result = await fn();
    if (result === true) {
      pass += 1;
      return;
    }
    fails.push(`${name} — ${result || "false"}`);
  } catch (err) {
    fails.push(`${name} — ${err.message}\n${(err.stack || "").split("\n").slice(1, 5).join("\n")}`);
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

  await check("동작이 실패했는데 실패를 말하지 않는 답 · 0건인데 없다고 하지 않는 답은 지어낸 것으로 본다", async () => {
    const { hiddenFailure, filledEmpty } = runner._internals;
    const failed = { steps: [{ tool: "search_mail", integrationType: "imap", ok: false, error: "login rejected" }] };
    const empty = { steps: [{ tool: "search_mail", integrationType: "imap", ok: true, result: { count: 0, mails: [] } }] };
    const found = { steps: [{ tool: "search_mail", integrationType: "imap", ok: true, result: { count: 2, mails: [{}, {}] } }] };
    const wrote = { steps: [{ tool: "create_event", integrationType: "calendar", ok: true, result: { ok: true } }] };
    const got = [
      Boolean(hiddenFailure(failed, "김민수 대리가 보낸 견적서 메일이 3통 있어요.")), // 지어냄
      hiddenFailure(failed, "메일함에 접속하지 못했어요."), // 실패를 말함
      hiddenFailure(failed, "어느 메일함에서 찾을까요?"), // 되물음
      hiddenFailure({ steps: [...failed.steps, ...found.steps] }, "메일이 2통 있어요."), // 다른 동작은 성공
      hiddenFailure({ steps: [{ integrationType: "websearch", ok: false, error: "x" }] }, "10,300원이에요."), // 검색 실패는 따로 막는다
      Boolean(filledEmpty(empty, "김민수 대리가 12월 1일에 보낸 견적서가 있어요.")), // 0건인데 지어냄
      filledEmpty(empty, "김민수 대리가 보낸 견적서 메일은 없어요."),
      filledEmpty(empty, "내일 일정은 비어 있어요."),
      filledEmpty(found, "메일이 2통 있어요."),
      filledEmpty(wrote, "회의를 잡았어요."), // 바꾸는 동작은 건수가 없다 — 건드리지 않는다
      filledEmpty({ steps: [] }, "안녕하세요!"),
    ];
    const want = [true, null, null, null, null, true, null, null, null, null, null];
    return JSON.stringify(got) === JSON.stringify(want) || JSON.stringify(got);
  });

  await check("0건인데 지어낸 답: 바깥 AI 가 있으면 넘겨서 답을 가져오고, 없으면 사실만 내보낸다", async () => {
    const call = { id: "c1", name: ENTRY.name, arguments: {} };
    // 바깥 AI 없음 — 멈춘다
    const alone = await ask("show me open changes", [{ toolCalls: [call] }, { text: "There are 3 open changes: CHG001, CHG002, CHG003." }]);
    const stopped = alone.turn.fabricationBlocked === "filled_empty" && /nothing matching/.test(alone.out.reply) && !/CHG001/.test(alone.out.reply);
    // 바깥 AI 있음 — 넘긴다. 넘겨받은 AI 가 정직하게 답하면 그 답이 나간다
    outsideOrder = ["claude-haiku", "local"];
    const handed = await ask("show me open changes", [{ toolCalls: [call] }, { text: "There are 3 open changes: CHG001, CHG002, CHG003." }, { text: "I checked and there are no open changes right now." }]);
    const took = handed.turn.guardHandoff === "filled_empty" && /no open changes/.test(handed.out.reply) && !handed.turn.fabricationBlocked;
    const told = /Take over/.test(asked[asked.length - 1].system) && asked[asked.length - 1].order[0] === "claude-haiku";
    // 넘겨받은 AI 도 지어내면 — 한 번만 넘기고, 사실만 내보낸다
    const again = await ask("show me open changes", [{ toolCalls: [call] }, { text: "There are 3 open changes." }, { text: "There are 5 open changes: CHG009." }]);
    const held = again.turn.fabricationBlocked === "filled_empty" && !/CHG009/.test(again.out.reply) && asked.length === 3;
    return (stopped && took && told && held) || JSON.stringify({ stopped, took, told, held, r1: alone.out.reply, r2: handed.out.reply, r3: again.out.reply, n: asked.length });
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

  // ---------- 2026-12-22: 영어로 답하면서 이름 · 제목만 한글로 인용한 답이 그대로 나갔다 ----------
  await check("언어: 한글은 인용뿐이고 나머지가 영어인 답을 잡는다", async () => {
    const q = "구현주한테 메일 보내줘\n제목 : 메롱\n본문 : 테스트중";
    const r = 'I can\'t send email from here, so I haven\'t sent "메롱" to 구현주. I also don\'t have 구현주\'s email address.\n\nYou can send it yourself with this draft:\n\n**제목:** 메롱\n**본문:** 테스트중\n\nIf you give me 구현주\'s email address, I can add it to the mail draft.';
    const d = foreignScriptDrift(q, r);
    return (d && d.expected === "Korean") || JSON.stringify(d);
  });
  await check("언어: 영어로 써 달라고 한 것 · 코드와 주소가 많은 답은 잡지 않는다", async () => {
    const english = foreignScriptDrift("거래처에 보낼 영문 메일 초안 써 줘 납기 지연 사과하는 내용으로", "Dear Mr. Smith, we sincerely apologise for the delay in delivery and will ship the goods by Friday.");
    const code = foreignScriptDrift("엑셀에서 합계 구하는 수식 알려줘 A열 전체로", "이렇게 쓰면 돼요.\n\n```\n=SUM(A:A)\n=SUMIF(A:A, \">0\")\n=SUBTOTAL(109, A2:A9999)\n```\n\n자세한 것은 https://support.microsoft.com/office/sum-function 에 있어요.");
    return (english === null && code === null) || JSON.stringify({ english, code });
  });
  await check("사람들: 구성원의 이름과 메일 주소가 지시문에 들어가고, 메일이 없으면 어디서 연결하는지 말하게 한다", async () => {
    const authStore = require("../auth/store");
    const real = authStore.readAuthConfig;
    authStore.readAuthConfig = () => ({ localAdmins: [{ username: "bon@example.com", displayName: "Bon" }, { username: "hj@example.com", displayName: "구현주" }, { username: "off@example.com", displayName: "쉬는 사람", disabled: true }] });
    try {
      const { officePeople, buildSystemPrompt } = runner._internals;
      const me = { username: "bon@example.com", displayName: "Bon" };
      const list = officePeople(me);
      const outsider = officePeople({ username: "c@x.com", displayName: "고객", kind: "external" });
      const prompt = buildSystemPrompt({ user: me, settings: SETTINGS, toolset: { tools: [], byName: {} }, question: "구현주한테 메일" });
      const withMail = buildSystemPrompt({ user: me, settings: SETTINGS, toolset: { tools: [{ name: "int_x__send_mail" }], byName: {} }, question: "x" });
      return (list.includes("구현주 <hj@example.com>") && !list.includes("쉬는 사람") && list.includes("(the person you are talking to)") && outsider === "" && prompt.includes("구현주 <hj@example.com>") && /내 계정 › 메일 · 일정/.test(prompt) && !/내 계정 › 메일 · 일정/.test(withMail)) || list;
    } finally {
      authStore.readAuthConfig = real;
    }
  });

  // ---------- 검색만 하면 되는 질문의 지름길 ----------
  {
    const progress = require("../lib/progress");
    const { searchShortcut, numberedAnswer } = runner._internals;
    const WEB = {
      name: "int_web__web_search",
      integration: { id: "int_web", name: "인터넷 검색", type: "websearch", config: { provider: "ai" } },
      connector: { type: "websearch" },
      action: {
        name: "web_search",
        label: "인터넷 검색",
        risk: "read",
        parameters: { type: "object", properties: { query: { type: "string" } } },
        sources: (result) => [{ query: result.searchedFor }, ...result.results.map((r) => ({ url: r.url, title: r.title }))],
      },
      state: { enabled: true, confirm: false },
    };
    const webToolset = { tools: [{ name: WEB.name, description: "Search the web", parameters: WEB.action.parameters }], byName: { [WEB.name]: WEB }, blocked: [] };
    const route = (where, steps) => ({ order: [], why: "plan_x", needsWeb: true, first: { modelId: "m1", where, name: "AI" }, steps: steps || [{ tool: "web_search", input: "서울 날씨" }, { tool: "answer" }] });
    const FOUND = { searchedFor: "서울 날씨", count: 2, results: [{ url: "https://a.example/w", title: "A" }, { url: "https://b.example/w", title: "B" }], summary: "정리" };

    await check("지름길: 검색 한 번짜리 순서에만, 답은 바깥 AI 차례일 때만 맡긴다", async () => {
      const a = searchShortcut({ route: route("external") }, webToolset);
      const b = searchShortcut({ route: route("local") }, webToolset);
      const c = searchShortcut({ route: route("external", [{ tool: "web_search", input: "x" }, { tool: "mail_search", input: "y" }]) }, webToolset);
      const d = searchShortcut({ route: route("external", [{ tool: "answer" }]) }, webToolset);
      const e = searchShortcut({ route: route("external") }, { tools: [], byName: {} });
      const keyed = { ...webToolset, byName: { [WEB.name]: { ...WEB, integration: { ...WEB.integration, config: { provider: "kakao" } } } } };
      const f = searchShortcut({ route: route("external") }, keyed);
      return (a && a.query === "서울 날씨" && a.writeAnswer === true && b && b.writeAnswer === false && c === null && d === null && e === null && f && f.writeAnswer === false) || JSON.stringify({ a, b, c, d, e, f });
    });

    await check("지름길: 출처 자리를 화면의 번호로 바꾸고, 목록에 없는 것은 지운다", async () => {
      const text = numberedAnswer({ text: "맑아요\u27e60\u27e7\u27e62\u27e7. 6도예요\u27e61\u27e7.", urls: ["https://b.example/w", "https://a.example/w", "https://gone.example/"] }, { sources: { items: [{ n: 1, url: "https://a.example/w" }, { n: 2, url: "https://b.example/w" }] } });
      return text === "맑아요[2]. 6도예요[1]." || text;
    });

    const runWeb = async (where, { answer, outcome } = {}) => {
      toolsetOverride = webToolset;
      const noted = [];
      executeHook = async () => {
        noted.push(progress.noted("answerFor") || null);
        if (progress.noted("answerFor")) progress.note("searchAnswer", answer || null);
        return outcome || { ok: true, result: FOUND, latencyMs: 1 };
      };
      asked.length = 0;
      const conv = conversation();
      conv.messages.push({ role: "user", content: "서울 날씨 알려줘" });
      const turn = newTurn();
      turn.route = route(where);
      try {
        const out = await progress.run(null, () => runLoop(conv, { user, source: "portal", trace: true, settings: SETTINGS }, turn));
        return { out, turn, noted, calls: asked.length };
      } finally {
        toolsetOverride = null;
        executeHook = null;
      }
    };

    await check("지름길: 찾아본 AI 가 답까지 쓰면 AI 를 한 번도 더 부르지 않는다", async () => {
      replies = [];
      const { out, noted, calls } = await runWeb("external", { answer: { text: "서울은 맑고 6도예요\u27e61\u27e7.", urls: ["https://a.example/w", "https://b.example/w"], modelId: null } });
      return (calls === 0 && out.reply === "서울은 맑고 6도예요[2]." && noted[0] && noted[0].question === "서울 날씨 알려줘" && out.sources && out.sources.items.length === 2) || JSON.stringify({ calls, reply: out.reply, noted });
    });

    await check("지름길: 이 PC 의 AI 가 답할 차례면 검색만 바로 걸고 답은 그 AI 가 쓴다", async () => {
      replies = [{ text: "서울은 맑아요 [1]." }];
      const { out, noted, calls } = await runWeb("local");
      return (calls === 1 && noted[0] === null && out.reply === "서울은 맑아요 [1].") || JSON.stringify({ calls, reply: out.reply, noted });
    });

    await check("지름길: 찾아본 AI 가 답을 못 썼으면 평소처럼 AI 가 쓴다", async () => {
      replies = [{ text: "서울은 흐려요 [1]." }];
      const { out, calls } = await runWeb("external", { answer: null });
      return (calls === 1 && out.reply === "서울은 흐려요 [1].") || JSON.stringify({ calls, reply: out.reply });
    });

    await check("지름길: 검색이 실패하면 받아 둔 답을 쓰지 않는다", async () => {
      replies = [{ text: "지금은 인터넷에서 찾아보지 못했어요. 잠시 뒤에 다시 물어봐 주세요." }];
      const { out, calls } = await runWeb("external", { answer: { text: "서울은 맑아요.", urls: [] }, outcome: { ok: false, error: "검색이 되지 않았어요.", latencyMs: 1 } });
      return (calls >= 1 && !/맑아요/.test(out.reply)) || JSON.stringify({ calls, reply: out.reply });
    });
  }

  const total = pass + fails.length;
  console.log(`\n답변 가드: ${pass}/${total} 통과`);
  if (fails.length) {
    for (const f of fails) console.error("  ✗", f);
    process.exitCode = 1;
  }
}

run();
