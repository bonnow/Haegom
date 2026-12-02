// ==========================================
// 도구 선별 점검 — DB·임베딩 모델 없이 동작을 확인한다
//   임베딩과 벡터 저장소만 메모리 스텁으로 바꿔 끼우고, 선별 로직은 그대로 돌린다.
//   가짜 임베딩은 단어를 버킷에 해싱한 것이라 "단어가 겹칠수록 가깝다" 가 성립한다 —
//   순위 매김 배선이 제대로 돌아가는지 보기에 충분하다.
//   실행: npm run tools:check
// ==========================================
const assert = require("assert");
const crypto = require("crypto");
const path = require("path");

function stub(request, exports) {
  const resolved = require.resolve(request);
  require.cache[resolved] = { id: resolved, filename: resolved, path: path.dirname(resolved), loaded: true, exports, children: [], paths: [] };
}

// ---------- 가짜 임베딩: 단어를 64칸에 해싱 ----------
const DIMS = 64;
let embedFails = false;
let embedCalls = 0;

function fakeVector(text) {
  const vector = new Array(DIMS).fill(0);
  for (const word of String(text).toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2)) {
    const bucket = crypto.createHash("md5").update(word).digest()[0] % DIMS;
    vector[bucket] += 1;
  }
  return vector;
}

stub("../llm/gateway", {
  embedText: async (text) => {
    embedCalls += 1;
    if (embedFails) throw new Error("no embedding model is selected");
    return fakeVector(text);
  },
});

// ---------- 메모리 벡터 저장소 ----------
const store = new Map();
function cosine(a, b) {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i += 1) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
}
stub("../db/vectors", {
  replaceCollection: async (collection, items) => {
    store.set(collection, items);
    return items.length;
  },
  search: async (collection, vector, limit) =>
    (store.get(collection) || [])
      .map((item) => ({ text: item.text, metadata: item.metadata, score: cosine(vector, item.vector) }))
      .sort((a, b) => b.score - a.score)
      .slice(0, limit),
  count: async (collection) => (store.get(collection) || []).length,
});

const selector = require("./toolSelector");

// ---------- 시험용 카탈로그 ----------
function tool(name, description) {
  return { name, description, parameters: { type: "object", properties: {} } };
}

const TOOLS = [
  tool("servicenow_1__my_tickets", "[ServiceNow] List the current user's own incidents and requested items with their state."),
  tool("servicenow_1__get_ticket", "[ServiceNow] Get the details, state, assignee and recent comments of one ticket by its number."),
  tool("servicenow_1__search_knowledge", "[ServiceNow] Search published knowledge articles, how-to guides, fixes and policies."),
  tool("servicenow_1__my_assets", "[ServiceNow] List hardware and software assets assigned to the current user, laptop model, asset tag, serial number."),
  tool("servicenow_1__assets_due", "[ServiceNow] List assets whose warranty ends or that are due for refresh."),
  tool("servicenow_1__search_changes", "[ServiceNow] Find change requests by number, words, state or scheduled window."),
  tool("servicenow_1__schedule_change", "[ServiceNow] Set the planned start and end of an approved change request."),
  tool("servicenow_1__create_problem_from_incident", "[ServiceNow] Create a problem record for the underlying cause of an incident."),
  tool("servicenow_1__group_members", "[ServiceNow] List the members of an assignment group with their email addresses."),
  tool("servicenow_1__decide_approval", "[ServiceNow] Approve or reject one approval waiting on the current user."),
  tool("jira_1__my_issues", "[Jira] List the Jira issues the current user reported or is assigned."),
  tool("jira_1__create_issue", "[Jira] Create a Jira issue in a project."),
  tool("jira_1__sprint_issues", "[Jira] List the issues in the currently open sprint with a count per status."),
  tool("jira_1__update_status", "[Jira] Move one Jira issue through its workflow, for example to In Progress or Done."),
  tool("slack_1__send_dm", "[Slack] Send a direct message to a colleague on Slack, identified by email."),
  tool("m365_1__my_meetings", "[Microsoft 365] List the meetings in the current user's calendar."),
  tool("confluence_1__search_pages", "[Confluence] Search wiki pages by text."),
  tool("skill__sn_resolve_ticket", "[Skill] Use when an agent says a ticket is fixed and wants to close it out."),
  tool("skill__sn_my_assets", "[Skill] Use when someone asks what devices or equipment are assigned to them."),
  tool("skill__jira_sprint_health", "[Skill] Use when someone asks how the sprint is going or what is blocked."),
];

// 시스템 묶기를 시험하려면 byName 에 실제와 같은 모양이 필요하다
function entryFor(name) {
  if (name.startsWith("skill__")) return { name, skill: { id: name.slice(7), integrations: ["servicenow_1"] } };
  const id = name.split("__")[0];
  const label = { servicenow_1: "ServiceNow", jira_1: "Jira", slack_1: "Slack", m365_1: "Microsoft 365", confluence_1: "Confluence" }[id] || id;
  return { name, integration: { id, name: label } };
}
const full = { tools: TOOLS, byName: Object.fromEntries(TOOLS.map((t) => [t.name, entryFor(t.name)])), hasSkills: true };

let failed = 0;
async function check(name, fn) {
  try {
    await fn();
    console.log("  ✅", name);
  } catch (err) {
    failed += 1;
    console.log("  ❌", name, "→", err.message);
  }
}

function names(result) {
  return result.tools.map((t) => t.name);
}

(async function run() {
  console.log(`\n도구 선별 점검 (카탈로그 ${TOOLS.length}개)\n`);

  await check("카탈로그가 작으면 선별하지 않고 전부 넘긴다", async () => {
    const small = { tools: TOOLS.slice(0, 8), byName: full.byName, hasSkills: true };
    const out = await selector.select(small, "show my tickets", { limit: 12 });
    assert.strictEqual(out.selection.mode, "all");
    assert.strictEqual(out.tools.length, 8);
  });

  await check("질문과 가까운 것만 골라 준다 (+ find_tool)", async () => {
    const out = await selector.select(full, "can you show my ticket list?", { limit: 8 });
    assert.strictEqual(out.selection.mode, "smart");
    assert.ok(out.tools.length <= 10, `${out.tools.length}개나 줬다`); // 8 + open_system + find_tool
    assert.ok(names(out).includes("find_tool"), "find_tool 이 빠졌다");
    assert.ok(names(out).includes("open_system"), "1단계 도구가 빠졌다");
    assert.ok(names(out).includes("servicenow_1__my_tickets"), `티켓 도구가 빠졌다: ${names(out).join(", ")}`);
  });

  await check("자산 질문에는 자산 도구가 들어온다", async () => {
    const out = await selector.select(full, "show me the assets assigned to me, laptop serial number", { limit: 8 });
    const picked = names(out);
    assert.ok(picked.includes("servicenow_1__my_assets") || picked.includes("skill__sn_my_assets"), `자산 도구가 빠졌다: ${picked.join(", ")}`);
  });

  await check("고정 세트는 질문과 무관해도 항상 들어온다", async () => {
    const out = await selector.select(full, "what is the weather like today", { limit: 6 });
    const picked = names(out);
    for (const always of ["servicenow_1__search_knowledge", "servicenow_1__my_tickets", "jira_1__my_issues"]) {
      assert.ok(picked.includes(always), `${always} 가 빠졌다: ${picked.join(", ")}`);
    }
  });

  await check("이번 대화에서 쓴 도구는 계속 남는다", async () => {
    const out = await selector.select(full, "and what about the sprint?", { limit: 6, keep: ["servicenow_1__schedule_change"] });
    assert.ok(names(out).includes("servicenow_1__schedule_change"), "최근 쓴 도구가 빠졌다");
  });

  await check("find_tool 은 이름과 설명을 돌려준다", async () => {
    const found = await selector.searchCatalog("reopen a closed ticket and comment", full, 5);
    assert.ok(found.matches.length > 0, "아무것도 못 찾았다");
    assert.ok(found.matches.every((m) => m.name && m.description), "이름·설명이 빠졌다");
    assert.ok(full.byName[found.matches[0].name], "카탈로그에 없는 이름을 돌려줬다");
  });

  await check("임베딩이 안 되면 전체를 던지지 않고 시스템 라우팅으로 간다", async () => {
    embedFails = true;
    selector.resetIndex();
    const out = await selector.select(full, "show my tickets", { limit: 6 });
    const picked = names(out);
    assert.ok(out.tools.length < TOOLS.length, `${out.tools.length}개를 넘겼다 — 전체(${TOOLS.length})를 던지면 컨텍스트가 넘친다`);
    assert.ok(picked.includes("open_system"), `1단계 도구가 없다: ${picked.join(", ")}`);
    assert.ok(picked.includes("find_tool"), "find_tool 이 없다");
    assert.ok(out.selection.routed === true, "라우팅으로 갔다고 기록되지 않았다");
    embedFails = false;
  });

  await check("open_system 은 그 시스템의 도구만 돌려준다", async () => {
    const systems = selector.systemsOf(full);
    assert.ok(systems.length >= 4, `시스템이 ${systems.length}개뿐이다`);
    const sn = systems.find((x) => x.id === "servicenow_1");
    assert.ok(sn && sn.count >= 10, "ServiceNow 아래에 도구가 안 모였다");
    const opened = selector.listSystem("servicenow_1", full);
    assert.ok(opened.tools.every((t) => t.name.startsWith("servicenow_1__") || t.name.startsWith("skill__")), "남의 시스템 도구가 섞였다");
    assert.ok(opened.tools.every((t) => t.name && t.description), "이름·설명이 빠졌다");
  });

  await check("2단계에서 잘렸으면 잘렸다고 말한다", async () => {
    const out = selector.listSystem("servicenow_1", full, 3);
    assert.strictEqual(out.tools.length, 3);
    assert.match(out.note, /more exist/, `잘라 놓고 말하지 않았다: ${out.note}`);
    assert.match(out.note, /find_tool/, "빠져나갈 길을 알려 주지 않았다");
  });

  await check("2단계 목록은 flow 를 먼저 보여 준다", async () => {
    const out = selector.listSystem("servicenow_1", full, 30);
    const firstSkill = out.tools.findIndex((t) => t.description.startsWith("[Skill]"));
    const firstAction = out.tools.findIndex((t) => !t.description.startsWith("[Skill]"));
    if (firstSkill !== -1 && firstAction !== -1) assert.ok(firstSkill < firstAction, "낱개 동작이 flow 보다 앞에 나왔다");
  });

  await check("모르는 시스템 이름은 목록을 알려 주며 거절한다", async () => {
    const out = selector.listSystem("salesforce_9", full);
    assert.strictEqual(out.tools.length, 0);
    assert.match(out.note, /servicenow_1/);
  });

  await check("1단계 도구는 시스템 수만큼만 커진다 (도구 수와 무관)", async () => {
    const systems = selector.systemsOf(full);
    const tool = selector.openSystemTool(systems);
    const bytes = JSON.stringify(tool).length;
    assert.ok(bytes < 1500, `1단계 도구가 ${bytes}바이트 — 너무 크다`);
    assert.deepStrictEqual(tool.parameters.properties.system.enum.sort(), systems.map((x) => x.id).sort());
  });

  await check("임베딩이 안 될 때도 find_tool 은 단어로 찾는다", async () => {
    embedFails = true;
    const found = await selector.searchCatalog("sprint", full, 5);
    assert.ok(found.matches.some((m) => m.name.includes("sprint")), `단어 검색 실패: ${JSON.stringify(found.matches)}`);
    embedFails = false;
  });

  await check("카탈로그가 그대로면 다시 임베딩하지 않는다", async () => {
    const before = embedCalls;
    await selector.select(full, "first question", { limit: 6 });
    const afterFirst = embedCalls;
    await selector.select(full, "second question", { limit: 6 });
    const afterSecond = embedCalls;
    // 두 번째 호출은 질문 임베딩 1번만 늘어야 한다
    assert.strictEqual(afterSecond - afterFirst, 1, `재색인이 일어났다 (${before} → ${afterFirst} → ${afterSecond})`);
  });

  await check("권한이 다른 두 사람이 번갈아 말해도 서로의 색인을 지우지 않는다", async () => {
    selector.resetIndex();
    // A 는 전부, B 는 ServiceNow 만 쓸 수 있다
    const aTools = TOOLS;
    const bTools = TOOLS.filter((t) => t.name.startsWith("servicenow_") || t.name.startsWith("skill__sn_"));
    const a = { tools: aTools, byName: Object.fromEntries(aTools.map((t) => [t.name, entryFor(t.name)])), hasSkills: true };
    const b = { tools: bTools, byName: Object.fromEntries(bTools.map((t) => [t.name, entryFor(t.name)])), hasSkills: true };

    await selector.select(a, "show my tickets", { limit: 8 });
    await selector.select(b, "show my tickets", { limit: 8 });
    const before = embedCalls;
    // 번갈아 두 번 더 — 재색인이 일어나면 호출이 20개씩 늘어난다
    await selector.select(a, "any open incidents?", { limit: 8 });
    await selector.select(b, "any open incidents?", { limit: 8 });
    const added = embedCalls - before;
    assert.strictEqual(added, 2, `질문 임베딩 2번만 늘어야 하는데 ${added}번 늘었다 — 서로의 색인을 지우고 있다`);

    // B 에게 A 만 가진 도구가 새어 나가지 않는다
    const out = await selector.select(b, "send a slack message to my colleague", { limit: 8 });
    assert.ok(!names(out).some((n) => n.startsWith("slack_") || n.startsWith("jira_")), `권한 밖 도구가 들어왔다: ${names(out).join(", ")}`);
  });

  await check("색인이 여러 개여도 status 는 답한다", async () => {
    const info = selector.status();
    assert.ok(info.indexes >= 2, `색인 ${info.indexes}개`);
    assert.ok(info.indexed > 0);
  });

  // ---------- 모듈(group) 라우팅: 시스템 → 모듈 → 동작 ----------
  // 실제 ServiceNow 커넥터(액션마다 group)를 그대로 쓴다
  const { getConnector, actionsOf } = require("../integrations/connectors");
  const snConnector = getConnector("servicenow");
  function grouped(config) {
    const integration = { id: "servicenow_1", name: "ServiceNow", type: "servicenow", config };
    const tools = [];
    const byName = {};
    for (const action of actionsOf(integration)) {
      const name = `servicenow_1__${action.name}`;
      tools.push(tool(name, `[ServiceNow] ${action.description}`));
      byName[name] = { name, integration, connector: snConnector, action };
    }
    const skill = (id, action) => ({ id, integrations: ["servicenow_1"], definition: { steps: [{ type: "tool", integration: "type:servicenow", action }] } });
    for (const [id, action] of [["sn_my_assets", "my_assets"], ["sn_resolve_ticket", "resolve_ticket"]]) {
      if (!actionsOf(integration).some((a) => a.name === action)) continue;
      const name = `skill__${id}`;
      tools.push(tool(name, `[Skill] ${id}`));
      byName[name] = { name, skill: skill(id, action) };
    }
    const jira = { id: "jira_1", name: "Jira", type: "jira" };
    tools.push(tool("jira_1__my_issues", "[Jira] List my issues"));
    byName["jira_1__my_issues"] = { name: "jira_1__my_issues", integration: jira, connector: getConnector("jira"), action: { name: "my_issues" } };
    return { tools, byName, hasSkills: true };
  }
  const allOn = grouped({});

  await check("모듈이 있는 시스템은 1단계 요약에 모듈을 싣고, group 인자를 준다", async () => {
    const systems = selector.systemsOf(allOn);
    const sn = systems.find((x) => x.id === "servicenow_1");
    assert.deepStrictEqual(sn.groups.map((g) => g.id), ["itsm", "knowledge", "assets", "change"]);
    assert.match(sn.summary, /modules: itsm, knowledge, assets, change/);
    const open = selector.openSystemTool(systems);
    assert.ok(open.parameters.properties.group.enum.includes("assets"), "group 인자가 없다");
    assert.ok(JSON.stringify(open).length < 1500, "1단계 도구가 너무 크다");
    const jira = systems.find((x) => x.id === "jira_1");
    assert.strictEqual(jira.groups.length, 0, "모듈이 없는 시스템에 모듈이 생겼다");
  });

  await check("group 없이 열면 모듈 목록만 준다 (동작은 아직)", async () => {
    const out = selector.listSystem("servicenow_1", allOn);
    assert.strictEqual(out.tools.length, 0);
    assert.ok(out.groups.find((g) => g.group === "itsm" && g.count >= 15 && g.covers), JSON.stringify(out.groups));
    assert.match(out.note, /open_system again/);
  });

  await check("모듈을 열면 그 모듈의 동작과 flow 만, flow 먼저", async () => {
    const out = selector.listSystem("servicenow_1", allOn, 30, "assets");
    const names = out.tools.map((t) => t.name);
    assert.ok(names.includes("servicenow_1__my_assets") && names.includes("skill__sn_my_assets"), names.join(", "));
    assert.ok(!names.some((n) => /create_incident|search_knowledge|skill__sn_resolve/.test(n)), `다른 모듈이 섞였다: ${names.join(", ")}`);
    assert.strictEqual(names[0], "skill__sn_my_assets", "flow 가 먼저 나오지 않았다");
    assert.match(out.system, /Assets/);
  });

  await check("flow 는 자기가 부르는 동작의 모듈로 간다", async () => {
    const assets = selector.listSystem("servicenow_1", allOn, 30, "assets").tools.map((t) => t.name);
    const itsm = selector.listSystem("servicenow_1", allOn, 30, "itsm").tools.map((t) => t.name);
    assert.ok(assets.includes("skill__sn_my_assets") && itsm.includes("skill__sn_resolve_ticket") && !itsm.includes("skill__sn_my_assets"));
  });

  await check("없는 모듈 이름이면 모듈 목록을 다시 준다", async () => {
    const out = selector.listSystem("servicenow_1", allOn, 30, "hr");
    assert.strictEqual(out.tools.length, 0);
    assert.match(out.note, /no module called "hr"/);
    assert.ok(out.groups.length === 4);
  });

  await check("모듈이 없는 시스템은 예전처럼 바로 동작을 준다", async () => {
    const out = selector.listSystem("jira_1", allOn);
    assert.deepStrictEqual(out.tools.map((t) => t.name), ["jira_1__my_issues"]);
  });

  console.log(failed === 0 ? "\n모두 통과 ✅" : `\n실패 ${failed}건 ❌`);
  process.exit(failed === 0 ? 0 : 1);
})();
