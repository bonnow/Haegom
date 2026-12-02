// ==========================================
// flow 실행 점검 — 권한과 확인이 실행 시점에 실제로 걸리는지 본다
//
//   채팅 경로(agent/runner.js → integrations/tools.js)는 예전부터 이 검사를 했지만
//   flow 경로는 하지 않아서, 같은 동작이 통로에 따라 다르게 굴었다. 그 회귀를 막는 시험이다.
//   DB·모델·외부 시스템 없이 돌아간다 — 연동과 저장소만 메모리 스텁으로 바꿔 끼운다.
//   실행: npm run flows:run-check
// ==========================================
const assert = require("assert");
const path = require("path");

function stub(request, exports) {
  const resolved = require.resolve(request);
  require.cache[resolved] = { id: resolved, filename: resolved, path: path.dirname(resolved), loaded: true, exports, children: [], paths: [] };
}

// ---------- 스텁 ----------
stub("../db", { query: async () => ({ rows: [] }), tx: async (fn) => fn({ query: async () => ({ rows: [] }) }), withAdvisoryLock: async (k, fn) => fn() });
stub("../security/fieldCrypto", {
  sealText: (c, v) => v, openText: (c, v) => v, sealJson: (c, v) => v, openJson: (c, v) => v,
  openTextSafe: (c, v) => v, userKey: (u) => (u ? `k:${u.username}` : null), legacyUsernameKey: (u) => `l:${u}`,
});
stub("../llm/gateway", { generate: async () => ({ text: "AI WROTE THIS" }), chat: async () => ({ text: "" }), embedText: async () => null });

// 실행 기록은 메모리에
const RUNS = new Map();
let runSeq = 0;
stub("./runs", {
  newId: () => `run_${++runSeq}`,
  create: async ({ id, skill, user }) => RUNS.set(id, { id, skillId: skill.id, userId: user ? `k:${user.username}` : null, status: "running", state: {}, stepLog: [] }),
  save: async (id, patch) => Object.assign(RUNS.get(id) || {}, patch),
  load: async (id) => RUNS.get(id) || null,
  recent: async () => [],
  purgeOlderThan: async () => 0,
});

// ---------- 시험용 연동 ----------
const ACTIONS = {
  servicenow: [
    { name: "retire_asset", label: "Retire an asset", risk: "write", parameters: { type: "object", properties: { asset_tag: { type: "string" } }, required: ["asset_tag"] } },
    { name: "add_comment", label: "Comment on a ticket", risk: "write", parameters: { type: "object", properties: { number: { type: "string" }, text: { type: "string" } } } },
    { name: "my_tickets", label: "My tickets", risk: "read", parameters: { type: "object", properties: {} } },
    {
      name: "create_incident",
      label: "Open an incident",
      risk: "write",
      parameters: { type: "object", properties: { short_description: { type: "string" } } },
      // 방금 만든 레코드를 카드로 — flow 안에서 실행돼도 화면까지 가야 한다
      cards: (result) => (result && result.number ? [{ icon: "🎫", title: result.title || "Ticket raised", subtitle: result.number, url: result.url }] : []),
    },
  ],
  slack: [{ name: "send_dm", label: "Send a direct message", risk: "write", parameters: { type: "object", properties: { email: { type: "string" }, text: { type: "string" } } } }],
};

let INTEGRATIONS = [];
function resetIntegrations() {
  INTEGRATIONS = [
    { id: "servicenow_1", name: "ServiceNow", type: "servicenow", enabled: true, allowedGroups: [], tools: {} },
    { id: "slack_1", name: "Slack", type: "slack", enabled: true, allowedGroups: [], tools: {} },
  ];
}
const find = (id) => INTEGRATIONS.find((i) => i.id === id);

const FLOWS = new Map();
stub("./store", {
  resolveRef: (ref) => {
    const text = String(ref);
    if (text.startsWith("type:")) return INTEGRATIONS.find((i) => i.type === text.slice(5)) || null;
    return find(text) || null;
  },
  get: (id) => FLOWS.get(id) || null,
});
stub("../integrations/connectors", {
  getConnector: (type) => ({ type, label: type, icon: "" }),
  actionsOf: (integration) => ACTIONS[integration.type] || [],
});

// tools 는 진짜를 쓰되 실제 호출만 가로챈다 — userAllowed / validateArgs 는 제품 코드 그대로 시험한다
const toolsLib = require("../integrations/tools");
const CALLS = [];
toolsLib.execute = async (entry, args, opts) => {
  CALLS.push({ action: entry.action.name, args, confirmed: opts.confirmed, user: opts.user ? opts.user.username : null });
  if (entry.action.name === "create_incident") {
    return { ok: true, result: { created: true, number: "INC0012345", title: args.short_description, url: "https://x.service-now.com/inc" }, latencyMs: 1 };
  }
  return { ok: true, result: { done: true }, latencyMs: 1 };
};

const executor = require("./executor");

// ---------- 시험용 flow ----------
function flow(id, steps, extra = {}) {
  const made = { id, label: id, icon: "", status: "published", allowedGroups: [], definition: { trigger: { mode: "chat" }, inputs: [], steps, ...extra } };
  FLOWS.set(id, made);
  return made;
}
const toolStep = (id, action, args = {}, integration = "servicenow_1") => ({ id, type: "tool", integration, action, arguments: args, label: id });
const ALICE = { username: "alice", displayName: "Alice", email: "alice@corp", groups: [] };

let failed = 0;
async function check(name, fn) {
  resetIntegrations();
  CALLS.length = 0;
  RUNS.clear();
  FLOWS.clear();
  try {
    await fn();
    console.log("  ✅", name);
  } catch (err) {
    failed += 1;
    console.log("  ❌", name, "→", err.message);
  }
}

const run = (skill, ctx = {}) => executor.start(skill.id, {}, { user: ALICE, source: "portal", conversationId: null, skill, ...ctx });

(async function main() {
  console.log("\nflow 실행 점검\n");

  // ---------- 확인 ----------
  await check("확인 카드 하나가 그 뒤의 다른 쓰기까지 승인하지 않는다", async () => {
    const f = flow("c1", [
      { id: "ask", type: "confirm", title: "Post an update to #ops?", note: "", show: [{ label: "Channel", value: "#ops" }] },
      { id: "draft", type: "ai", instruction: "write something", saveAs: "draft", context: [], maxChars: 500 },
      toolStep("retire", "retire_asset", { asset_tag: "LAP-0042" }),
    ]);
    const first = await run(f);
    assert.strictEqual(first.status, "confirm", "사람이 만든 카드가 안 떴다");
    const second = await executor.resume(first.runId, { approve: true }, { user: ALICE, source: "portal" });
    assert.strictEqual(second.status, "confirm", `자산 폐기가 카드 없이 실행됐다 (status=${second.status})`);
    assert.match(second.confirm.title, /Retire|retire_asset/i, `두 번째 카드가 그 동작을 말하지 않는다: ${second.confirm.title}`);
    assert.strictEqual(CALLS.filter((c) => c.action === "retire_asset").length, 0, "카드가 뜨기 전에 실행됐다");
  });

  await check("카드 바로 뒤에 이어지는 동작들은 그 카드로 승인된다", async () => {
    const f = flow("c2", [
      { id: "ask", type: "confirm", title: "Close this ticket?", note: "", show: [{ label: "Ticket", value: "INC001" }] },
      toolStep("comment", "add_comment", { number: "INC001", text: "closing" }),
      toolStep("retire", "retire_asset", { asset_tag: "LAP-1" }),
    ]);
    const first = await run(f);
    assert.strictEqual(first.status, "confirm");
    const done = await executor.resume(first.runId, { approve: true }, { user: ALICE, source: "portal" });
    assert.strictEqual(done.status, "done", `이어지는 동작이 막혔다 (${done.status}: ${done.error || ""})`);
    assert.strictEqual(CALLS.length, 2, `실행된 동작 ${CALLS.length}개`);
    assert.ok(CALLS.every((c) => c.confirmed === true), "확인됨으로 기록되지 않았다");
  });

  await check("안전망 카드를 승인하면 그 스텝 하나만 실행된다", async () => {
    const f = flow("c3", [toolStep("a", "retire_asset", { asset_tag: "L1" }), toolStep("b", "add_comment", { number: "INC1", text: "x" })]);
    const first = await run(f);
    assert.strictEqual(first.status, "confirm");
    const second = await executor.resume(first.runId, { approve: true }, { user: ALICE, source: "portal" });
    assert.strictEqual(second.status, "confirm", "두 번째 쓰기가 카드 없이 실행됐다");
    assert.strictEqual(CALLS.length, 1, `${CALLS.length}개가 실행됐다 — 하나여야 한다`);
    assert.strictEqual(CALLS[0].action, "retire_asset");
  });

  await check("읽기 동작에는 카드가 필요 없다", async () => {
    const f = flow("c4", [toolStep("r", "my_tickets")]);
    const out = await run(f);
    assert.strictEqual(out.status, "done", out.error || "");
    assert.strictEqual(CALLS.length, 1);
  });

  // ---------- 권한 ----------
  await check("관리자가 끈 action 은 flow 로도 실행되지 않는다", async () => {
    resetIntegrations();
    find("servicenow_1").tools = { my_tickets: { enabled: false, confirm: false } };
    const out = await run(flow("h1", [toolStep("r", "my_tickets")]));
    assert.strictEqual(out.status, "error", "꺼 둔 동작이 실행됐다");
    assert.match(out.error, /switched off/i, out.error);
    assert.strictEqual(CALLS.length, 0);
  });

  await check("연결 그룹에서 빠진 사람은 flow 로도 못 쓴다", async () => {
    resetIntegrations();
    find("servicenow_1").allowedGroups = ["it-ops"];
    const out = await run(flow("h2", [toolStep("r", "my_tickets")]));
    assert.strictEqual(out.status, "error", "그룹 밖 사용자가 실행했다");
    assert.match(out.error, /access/i, out.error);
  });

  await check("그룹에 속한 사람은 쓸 수 있다", async () => {
    resetIntegrations();
    find("servicenow_1").allowedGroups = ["it-ops"];
    const out = await run(flow("h2b", [toolStep("r", "my_tickets")]), { user: { ...ALICE, groups: ["IT-Ops"] } });
    assert.strictEqual(out.status, "done", out.error || "");
  });

  await check("예약 실행에는 요청한 사람이 없으므로 그룹이 적용되지 않는다", async () => {
    resetIntegrations();
    find("servicenow_1").allowedGroups = ["it-ops"];
    const f = flow("h2c", [toolStep("r", "my_tickets")], { trigger: { mode: "schedule", every: "day", atHour: 8, atMinute: 0 } });
    const out = await run(f, { user: null, source: "schedule" });
    assert.strictEqual(out.status, "done", out.error || "");
  });

  // ---------- notify ----------
  await check("notify 도 그 통로에 확인이 걸려 있으면 카드를 띄운다", async () => {
    const f = flow("h4", [{ id: "tell", type: "notify", to: "bob@corp.com", message: "hello", title: "", channel: "auto", maxRecipients: 25, label: "tell" }]);
    const first = await run(f);
    assert.strictEqual(first.status, "confirm", "Slack DM 이 카드 없이 나갔다");
    assert.match(first.confirm.title, /Slack/i, first.confirm.title);
    assert.ok(first.confirm.fields.some((x) => String(x.value).includes("bob@corp.com")), "받는 사람이 카드에 없다");
    assert.strictEqual(CALLS.length, 0);
    const done = await executor.resume(first.runId, { approve: true }, { user: ALICE, source: "portal" });
    assert.strictEqual(done.status, "done", done.error || "");
    assert.strictEqual(CALLS.length, 1);
    assert.strictEqual(CALLS[0].confirmed, true);
  });

  await check("notify 통로가 꺼져 있으면 조용히 넘어가지 않고 이유를 말한다", async () => {
    resetIntegrations();
    find("slack_1").tools = { send_dm: { enabled: false, confirm: true } };
    const f = flow("h4b", [{ id: "tell", type: "notify", to: "bob@corp.com", message: "hi", title: "", channel: "slack", maxRecipients: 25, label: "tell" }]);
    const out = await run(f);
    assert.strictEqual(out.status, "error");
    assert.match(out.error, /switched off/i, out.error);
  });

  await check("예약 실행의 notify 는 물어볼 사람이 없으니 그대로 보낸다", async () => {
    const f = flow("h4c", [{ id: "tell", type: "notify", to: "bob@corp.com", message: "nightly", title: "", channel: "auto", maxRecipients: 25, label: "tell" }], {
      trigger: { mode: "schedule", every: "day", atHour: 8, atMinute: 0 },
    });
    const out = await run(f, { user: null, source: "schedule" });
    assert.strictEqual(out.status, "done", out.error || "");
    assert.strictEqual(CALLS.length, 1);
  });

  // ---------- 예약 run 의 승인 ----------
  await check("예약 실행이 멈춘 run 은 사람이 승인할 수 없다", async () => {
    const f = flow("s1", [toolStep("a", "retire_asset", { asset_tag: "L1" })], { trigger: { mode: "schedule", every: "day", atHour: 8, atMinute: 0 } });
    const first = await run(f, { user: null, source: "schedule" });
    assert.strictEqual(first.status, "confirm", "예약 실행인데도 카드 없이 지나갔다");
    await assert.rejects(() => executor.resume(first.runId, { approve: true }, { user: ALICE, source: "portal" }), /started by a schedule/);
    assert.strictEqual(CALLS.length, 0);
  });

  // ---------- 카드 ----------
  await check("flow 안에서 만든 레코드도 카드로 나온다", async () => {
    const f = flow("card1", [toolStep("a", "create_incident", { short_description: "Laptop won't start" })]);
    const first = await run(f);
    assert.strictEqual(first.status, "confirm", "쓰기인데 확인 카드가 안 떴다");
    const out = await executor.resume(first.runId, { approve: true }, { user: ALICE, source: "portal" });
    assert.strictEqual(out.status, "done", `상태가 ${out.status}`);
    assert.ok(out.cards && out.cards.length === 1, `카드가 ${out.cards ? out.cards.length : 0}장`);
    assert.strictEqual(out.cards[0].subtitle, "INC0012345");
    assert.ok(out.cards[0].url, "카드에 열어 볼 주소가 없다");
  });

  await check("카드를 선언하지 않은 동작은 카드를 만들지 않는다", async () => {
    const out = await run(flow("card2", [toolStep("r", "my_tickets")]));
    assert.ok(!out.cards, "없는 카드가 생겼다");
  });

  // ---------- 시각대 ----------
  await check("{{now}} 은 예약 실행이 도는 시각대를 따른다", async () => {
    const { localNow, TIME_ZONE } = executor;
    const at = localNow(new Date("2026-09-21T23:30:00Z"));
    assert.strictEqual(at.zone, TIME_ZONE);
    assert.match(at.date, /^\d{4}-\d{2}-\d{2}$/);
    assert.match(at.time, /^\d{2}:\d{2}$/);
    // UTC 기준으로 날짜를 뽑던 예전 방식과 비교: 서울이면 하루가 넘어가야 한다
    if (TIME_ZONE === "Asia/Seoul") {
      assert.strictEqual(at.date, "2026-09-22", "KST 에서 날짜가 안 넘어갔다");
      assert.strictEqual(at.time, "08:30");
    }
  });

  console.log(failed === 0 ? "\n모두 통과 ✅" : `\n실패 ${failed}건 ❌`);
  process.exit(failed === 0 ? 0 : 1);
})();
