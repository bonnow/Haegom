// ==========================================
// ServiceNow 점검:  npm run sn:check
//
//   "화면에는 뻔히 보이는데 없다고 답한다" 는 증상은 대개 질의가 틀린 것이다.
//   여기서는 HTTP 만 대역으로 바꿔 두고, 실제로 **어느 테이블에 어떤 질의가** 나가는지를 본다.
//     (1) 상태는 표시 이름이 아니라 저장된 값으로 걸러진다 ("implementation" → -1)
//     (2) 큐·내 작업은 인시던트만이 아니라 task 전체를 본다 (RITM·카탈로그 작업 포함)
// ==========================================
const httpPath = require.resolve("../http");
const realHttp = require("../http");

const calls = [];
let choiceRows = [
  { label: "New", value: "-5" },
  { label: "Assess", value: "-4" },
  { label: "Authorize", value: "-3" },
  { label: "Scheduled", value: "-2" },
  { label: "Implement", value: "-1" },
  { label: "Review", value: "0" },
  { label: "Closed", value: "3" },
  { label: "Cancelled", value: "4" },
];
let incidentChoiceRows = [
  { label: "New", value: "1" },
  { label: "In Progress", value: "2" },
  { label: "On Hold", value: "3" },
  { label: "Resolved", value: "6" },
  { label: "Closed", value: "7" },
];
let choicesReadable = true;
let records = [];
let myGroups = [{ group: "g".repeat(32) }];
let helperStatus = 0; // 0 = 정상
let helperMessage = ""; // 비우면 상태 코드만
let pingBody = { ok: true, helper: "haegom", version: "1.1.0", can_write_journal: true, can_query_as_user: true };
let wrapInResult = false; // ServiceNow 가 {"result": …} 로 감싸는 기본 동작

require.cache[httpPath] = {
  id: httpPath,
  filename: httpPath,
  loaded: true,
  exports: {
    ...realHttp,
    callJson: async (url, options = {}) => {
      const query = options.query || {};
      calls.push({ url, query, body: options.body });
      if (url.includes("/sys_choice")) {
        if (!choicesReadable) throw new realHttp.ConnectorError("no access to sys_choice");
        return { data: { result: /change_request/.test(query.sysparm_query) ? choiceRows : incidentChoiceRows } };
      }
      // 본인 확인·그룹 조회는 레코드 조회와 다른 표를 본다
      const envelope = (body) => (wrapInResult ? { result: body } : body);
      if (url.includes("/haegom/ping")) return { data: envelope(pingBody) };
      if (url.includes("/haegom/query")) {
        if (helperStatus) {
          throw new realHttp.ConnectorError(helperMessage || `ServiceNow lookup failed (${helperStatus})`, { status: helperStatus });
        }
        return { data: envelope({ ok: true, table: "sc_req_item", as: "kim", count: records.length, result: records }) };
      }
      if (url.includes("/sys_user_grmember")) return { data: { result: myGroups } };
      if (url.includes("/sys_user")) return { data: { result: [{ sys_id: "u".repeat(32), name: "Bonseung Gu" }] } };
      if (url.includes("/sys_journal_field")) return { data: { result: [] } };
      return { data: { result: records } };
    },
  },
};

const servicenow = require("./servicenow");

const integration = { id: "sn", name: "ServiceNow", type: "servicenow" };
const ctx = {
  integration,
  config: { instanceUrl: "https://example.service-now.com", restrictToRequester: false },
  secrets: {},
  user: { username: "kim", displayName: "Kim", email: "kim@example.com", groups: [] },
};
const action = (name) => servicenow.actions.find((a) => a.name === name);

// 마지막으로 나간 레코드 질의 (sys_choice 조회는 뺀다)
function lastQuery() {
  const record = [...calls].reverse().find((c) => !c.url.includes("/sys_choice"));
  return record ? record.query.sysparm_query : "";
}

let pass = 0;
const fails = [];
async function check(name, fn) {
  calls.length = 0;
  records = [];
  myGroups = [{ group: "g".repeat(32) }];
  helperStatus = 0;
  helperMessage = "";
  pingBody = { ok: true, helper: "haegom", version: "1.1.0", can_write_journal: true, can_query_as_user: true };
  wrapInResult = false;
  choiceCacheBust();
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

async function run() {
  await check("implementation → Implement 의 실제 값(-1)", async () => {
    await action("search_changes").run(ctx, { state: "implementation" });
    return /(^|\^)state=-1(\^|$)/.test(lastQuery()) || lastQuery();
  });

  await check("Implement / implement / IMPLEMENT 모두 같은 값", async () => {
    const queries = [];
    for (const word of ["Implement", "implement", "IMPLEMENT", "in implementation"]) {
      calls.length = 0;
      await action("search_changes").run(ctx, { state: word });
      queries.push(lastQuery());
    }
    return queries.every((query) => /state=-1/.test(query)) || queries.join(" | ");
  });

  await check("숫자를 주면 그대로 쓴다", async () => {
    await action("search_changes").run(ctx, { state: "-2" });
    return /state=-2/.test(lastQuery()) || lastQuery();
  });

  await check("open 은 상태가 아니라 active 로 거른다", async () => {
    await action("search_changes").run(ctx, { state: "open" });
    const query = lastQuery();
    return (/active=true/.test(query) && !/state=/.test(query)) || query;
  });

  await check("없는 상태는 0건이 아니라 실제 상태 목록을 알려 준다", async () => {
    try {
      await action("search_changes").run(ctx, { state: "banana" });
      return "오류가 나야 한다";
    } catch (err) {
      return (/not a state/.test(err.message) && /Implement/.test(err.message)) || err.message;
    }
  });

  await check("0건이면 무엇으로 걸렀는지 함께 돌려준다", async () => {
    records = [];
    const result = await action("search_changes").run(ctx, { state: "implementation" });
    return (result.count === 0 && result.state === "Implement" && /empty result/.test(result.note)) || JSON.stringify(result);
  });

  await check("고객사가 상태 이름을 바꿔도 그 이름을 따른다", async () => {
    choiceCacheBust();
    choiceRows = [
      { label: "Build", value: "-1" },
      { label: "Ready", value: "-2" },
    ];
    await action("search_changes").run(ctx, { state: "build" });
    const query = lastQuery();
    choiceRows = [{ label: "Implement", value: "-1" }];
    return /state=-1/.test(query) || query;
  });

  await check("sys_choice 를 못 읽으면 표준 상태로 돌아간다", async () => {
    choiceCacheBust();
    choicesReadable = false;
    await action("search_changes").run(ctx, { state: "implementation" });
    choicesReadable = true;
    return /state=-1/.test(lastQuery()) || lastQuery();
  });

  await check("인시던트도 이름으로 건다", async () => {
    choiceCacheBust();
    await action("search_incidents").run(ctx, { state: "in progress" });
    return /state=2/.test(lastQuery()) || lastQuery();
  });

  await check("상태를 안 주면 상태 조건도 없다", async () => {
    await action("search_changes").run(ctx, { query: "vpn" });
    const query = lastQuery();
    return !/state=/.test(query) || query;
  });

  // ---------- 어느 테이블을 보는가 ----------
  // 그룹에 요청항목(RITM)이 걸려 있는데 인시던트만 보고 "없다" 고 답하던 문제
  const RITM = [{ sys_id: "a".repeat(32), number: "RITM0010070", short_description: "Dell Laptop", state: "Open", assignment_group: "IT Service Desk", sys_updated_on: "2026-09-22 15:02:24" }];

  function lastUrl() {
    const record = [...calls].reverse().find((c) => !c.url.includes("/sys_choice"));
    return record ? record.url : "";
  }

  await check("그룹 큐는 인시던트만이 아니라 task 전체를 본다", async () => {
    records = RITM;
    await action("group_tickets").run(ctx, { group: "IT Service Desk" });
    return /\/api\/now\/table\/task$/.test(lastUrl()) || lastUrl();
  });

  await check("요청항목이 큐에 있으면 그대로 돌려준다", async () => {
    records = RITM;
    const result = await action("group_tickets").run(ctx, { group: "IT Service Desk" });
    return (result.count === 1 && result.tickets[0].number === "RITM0010070") || JSON.stringify(result);
  });

  await check("무엇인지 종류를 붙여 준다 (인시던트와 요청을 섞어 말하지 않게)", async () => {
    records = RITM;
    const result = await action("group_tickets").run(ctx, { group: "IT Service Desk" });
    return (result.tickets[0].type === "Requested item" && result.byType["Requested item"] === 1) || JSON.stringify(result);
  });

  await check("링크는 그 레코드의 진짜 테이블로 연다", async () => {
    records = RITM;
    const result = await action("group_tickets").run(ctx, { group: "IT Service Desk" });
    return /sc_req_item\.do/.test(decodeURIComponent(result.tickets[0].url)) || result.tickets[0].url;
  });

  await check("인시던트는 그대로 인시던트로 연다", async () => {
    records = [{ sys_id: "b".repeat(32), number: "INC0012345", short_description: "VPN down", state: "New" }];
    const result = await action("group_tickets").run(ctx, { group: "IT Service Desk" });
    return (result.tickets[0].type === "Incident" && /incident\.do/.test(decodeURIComponent(result.tickets[0].url))) || JSON.stringify(result.tickets[0]);
  });

  await check("모르는 번호 모양이어도 답을 버리지 않는다", async () => {
    records = [{ sys_id: "c".repeat(32), number: "ZZZ999", short_description: "custom record" }];
    const result = await action("group_tickets").run(ctx, { group: "IT Service Desk" });
    return (result.count === 1 && /task\.do/.test(decodeURIComponent(result.tickets[0].url))) || JSON.stringify(result.tickets[0]);
  });

  await check("내게 배정된 것도 task 전체를 본다", async () => {
    records = RITM;
    await action("assigned_to_me").run(ctx, {});
    return /\/api\/now\/table\/task$/.test(lastUrl()) || lastUrl();
  });

  await check("오래된 것도 task 전체를 본다", async () => {
    records = RITM;
    await action("stale_tickets").run(ctx, { group: "IT Service Desk", days: 3 });
    return /\/api\/now\/table\/task$/.test(lastUrl()) || lastUrl();
  });

  // ---------- 큐에서 본 것을 상세에서도 읽을 수 있는가 ----------
  // 팀 큐가 보여 준 티켓을 상세 조회가 "내 것 아님" 으로 막으면, 같은 제품이 같은 레코드를 두고 다른 말을 한다
  const RITM_ROW = [{ sys_id: "d".repeat(32), number: "RITM0010061", short_description: "Contractor hire", state: "Open" }];

  await check("본인 것만 모드에서도 내 팀 큐의 티켓은 읽는다", async () => {
    records = RITM_ROW;
    await action("get_ticket").run({ ...ctx, config: { ...ctx.config, restrictToRequester: true } }, { number: "RITM0010061" });
    const query = [...calls].reverse().find((c) => c.url.includes("/sc_req_item")).query.sysparm_query;
    return (/assignment_groupIN/.test(query) && /assigned_to=/.test(query) && /requested_for=/.test(query)) || query;
  });

  await check("그룹을 못 읽어도 본인 것은 계속 보인다", async () => {
    records = RITM_ROW;
    myGroups = [];
    await action("get_ticket").run({ ...ctx, config: { ...ctx.config, restrictToRequester: true } }, { number: "RITM0010061" });
    const query = [...calls].reverse().find((c) => c.url.includes("/sc_req_item")).query.sysparm_query;
    return (/requested_for=/.test(query) && !/assignment_groupIN/.test(query)) || query;
  });

  await check("제한을 끄면 조건을 붙이지 않는다", async () => {
    records = RITM_ROW;
    await action("get_ticket").run({ ...ctx, config: { ...ctx.config, restrictToRequester: false } }, { number: "RITM0010061" });
    const query = [...calls].reverse().find((c) => c.url.includes("/sc_req_item")).query.sysparm_query;
    return query === "number=RITM0010061" || query;
  });

  await check("못 읽을 때 '삭제됐나 보다' 로 넘겨짚지 말라고 한다", async () => {
    records = [];
    try {
      await action("get_ticket").run({ ...ctx, config: { ...ctx.config, restrictToRequester: true } }, { number: "RITM0010061" });
      return "오류가 나야 한다";
    } catch (err) {
      return (/do not guess that it was removed/.test(err.message) && /can't open it/.test(err.message)) || err.message;
    }
  });

  await check("사용자 권한으로 읽는 연결에는 우리 필터를 덧대지 않는다", async () => {
    records = RITM_ROW;
    const asUser = {
      ...ctx,
      config: { ...ctx.config, restrictToRequester: true, helperPath: "/api/x/haegom" },
      identity: { kind: "impersonate", subject: "kim@acme.com" },
    };
    await action("get_ticket").run(asUser, { number: "RITM0010061" });
    // 대행 모드에서는 helper 로 나간다 — 본문의 query 를 본다
    const call = calls.find((c) => c.url.includes("/haegom/query") && c.body && c.body.table === "sc_req_item");
    const sent = call && call.body ? call.body.query : "(helper 로 나가지 않았다)";
    // ServiceNow 가 이미 판단했으므로 조건은 번호 하나뿐이어야 한다
    return sent === "number=RITM0010061" || sent;
  });

  // ---------- helper 가 반쪽일 때 ----------
  // "요청에 오류가 있었다" 로 끝내면 관리자는 영영 못 찾는다. 무엇을 해야 하는지 문장에 담는다.
  await check("/query 가 없으면 무엇을 깔아야 하는지 말해 준다", async () => {
    helperStatus = 404;
    const asUser = {
      ...ctx,
      config: { ...ctx.config, helperPath: "/api/x/haegom" },
      identity: { kind: "impersonate", subject: "kim@acme.com" },
    };
    try {
      await action("get_ticket").run(asUser, { number: "RITM0010061" });
      return "오류가 나야 한다";
    } catch (err) {
      helperStatus = 0;
      return (/\/query resource/.test(err.message) && /impersonator role/.test(err.message) && /not tell the person the record is missing/.test(err.message)) || err.message;
    }
  });

  await check("권한이 모자라면 롤 문제라고 짚어 준다", async () => {
    helperStatus = 403;
    const asUser = {
      ...ctx,
      config: { ...ctx.config, helperPath: "/api/x/haegom" },
      identity: { kind: "impersonate", subject: "kim@acme.com" },
    };
    try {
      await action("get_ticket").run(asUser, { number: "RITM0010061" });
      return "오류가 나야 한다";
    } catch (err) {
      helperStatus = 0;
      return /impersonator role/.test(err.message) || err.message;
    }
  });

  // ---------- 연결 테스트가 무엇을 말해 주는가 ----------
  const helperCtx = { ...ctx, config: { ...ctx.config, helperPath: "/api/x/haegom" }, integration: { ...integration, authMode: "impersonate" }, user: { username: "admin" } };

  await check("대행 모드 테스트는 관리자 이메일 없이도 경로를 가린다", async () => {
    records = [{ sys_id: "u".repeat(32) }];
    const out = await servicenow.test(helperCtx);
    // 이메일이 없어도 "읽을 수 있다" 는 확인이 나와야 하고, 이메일 얘기는 따로 덧붙는다
    return (/reads as each person ✓/.test(out.summary) && /your own account has no email/.test(out.summary)) || out.summary;
  });

  await check("/query 가 없으면 테스트가 먼저 말해 준다", async () => {
    records = [{ sys_id: "u".repeat(32) }];
    helperStatus = 404;
    const out = await servicenow.test(helperCtx);
    helperStatus = 0;
    return (/cannot read as each person yet/.test(out.summary) && /\/query resource/.test(out.summary)) || out.summary;
  });

  await check("엉뚱한 곳이 답하면 경로를 어떻게 적어야 하는지 알려 준다", async () => {
    records = [{ sys_id: "u".repeat(32) }];
    pingBody = { result: "something else" };
    const out = await servicenow.test(helperCtx);
    return (/not the Haegom helper/.test(out.summary) && /Base API path/.test(out.summary) && /no \/ping or \/query on the end/.test(out.summary)) || out.summary;
  });

  await check("ServiceNow 가 감싸서 주는 응답을 벗겨 낸다", async () => {
    // Scripted REST 는 setBody 한 것을 {"result": …} 로 한 번 감싼다.
    // 이걸 안 벗기면 제대로 깔린 helper 를 "Haegom helper 가 아니다" 로 오해한다 (실제로 그랬다).
    records = [{ sys_id: "u".repeat(32) }];
    wrapInResult = true;
    const out = await servicenow.test(helperCtx);
    return (/helper installed \(v1\.1\.0\)/.test(out.summary) && !/not the Haegom helper/.test(out.summary)) || out.summary;
  });

  await check("감싸서 와도 조회 결과를 제대로 읽는다", async () => {
    records = RITM_ROW;
    wrapInResult = true;
    const asUser = { ...ctx, config: { ...ctx.config, helperPath: "/api/x/haegom" }, identity: { kind: "impersonate", subject: "kim@acme.com" } };
    const result = await action("get_ticket").run(asUser, { number: "RITM0010061" });
    return result.number === "RITM0010061" || JSON.stringify(result);
  });

  await check("없는 리소스는 400 으로 와도 알아본다", async () => {
    // ServiceNow 는 404 가 아니라 400 + "Requested URI does not represent any resource" 를 준다
    records = [{ sys_id: "u".repeat(32) }];
    helperStatus = 400;
    helperMessage = "ServiceNow helper read-as-a-person check failed (400): Requested URI does not represent any resource";
    const out = await servicenow.test(helperCtx);
    return (/\/query resource/.test(out.summary) && /impersonator role/.test(out.summary)) || out.summary;
  });

  await check("예전 helper 는 갈아끼워야 한다고 말해 준다", async () => {
    // v1.0.0 의 ping 은 can_query_as_user 를 아예 돌려주지 않는다
    records = [{ sys_id: "u".repeat(32) }];
    pingBody = { ok: true, helper: "haegom", version: "1.0.0", can_write_journal: true };
    const out = await servicenow.test(helperCtx);
    return /predates reading as each person/.test(out.summary) || out.summary;
  });

  const total = pass + fails.length;
  console.log(`\nServiceNow 질의: ${pass}/${total} 통과`);
  if (fails.length) {
    for (const f of fails) console.error("  ✗", f);
    process.exitCode = 1;
  }
}

// 상태 목록 캐시는 연동 ID 로 묶여 있다 — 다른 ID 를 쓰면 새로 읽는다
let bust = 0;
function choiceCacheBust() {
  integration.id = `sn-${++bust}`;
}

run();
