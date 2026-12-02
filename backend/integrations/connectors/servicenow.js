// ==========================================
// ServiceNow 커넥터 — Table API (Basic 인증, 통합용 서비스 계정)
// 도구: 지식 검색, 내 티켓, 티켓 조회, 카탈로그 검색, 카탈로그 요청 제출(catalog request), 인시던트 생성, 코멘트 추가, 내 자산
// "내 것" 은 로그인한 임직원의 이메일로 sys_user 를 찾아서 걸러낸다
// ==========================================
const { ConnectorError, callJson, trimBase, basicAuth, htmlToText, clip } = require("../http");
const cards = require("./servicenowCards");
const { requireEmail, createCache, limitArg } = require("./common");
const buildExtraActions = require("./servicenowActions");

const userCache = createCache(10 * 60 * 1000);

const TABLE_BY_PREFIX = {
  INC: "incident",
  RITM: "sc_req_item",
  REQ: "sc_request",
  SCTASK: "sc_task",
  CHG: "change_request",
  PRB: "problem",
};
const OWNER_QUERY = {
  incident: (id) => `caller_id=${id}^ORopened_by=${id}`,
  sc_req_item: (id) => `requested_for=${id}^ORopened_by=${id}`,
  sc_request: (id) => `requested_for=${id}^ORopened_by=${id}`,
};

// encoded query 에 끼워 넣는 값에서 연산자(^)와 줄바꿈 제거
function q(value) {
  return String(value || "")
    .replace(/[\^\r\n]/g, " ")
    .trim();
}

function base(ctx) {
  return trimBase(ctx.config.instanceUrl);
}

function snCall(ctx, path, options = {}) {
  return callJson(base(ctx) + path, {
    ...options,
    headers: { Authorization: basicAuth(ctx.config.username, ctx.secrets.password) },
    timeoutMs: ctx.timeoutMs,
    label: ctx.integration.name || "ServiceNow",
  });
}

async function table(ctx, name, { query, fields, limit = 10, displayValue = true, action, asService = false } = {}) {
  // 사용자 권한으로 읽기로 한 연결이면 인스턴스 측 helper 가 그 사람으로 조회한다 (docs/permissions.md).
  // ACL·지식문서 user criteria·도메인 분리를 ServiceNow 가 직접 판단한다.
  // asService: 본인 sys_id 찾기처럼 "그 사람 자신에 대한" 조회만 — 인스턴스가 sys_user 읽기를 막아 둬도 동작해야 한다
  if (!asService && ctx.identity && ctx.identity.kind === "impersonate") {
    return queryAsUser(ctx, name, { query, fields, limit, displayValue, action });
  }
  const { data } = await snCall(ctx, `/api/now/table/${name}`, {
    query: {
      sysparm_query: query,
      sysparm_fields: fields,
      sysparm_limit: limit,
      sysparm_display_value: displayValue,
      sysparm_exclude_reference_link: true,
    },
    action: action || `lookup in ${name}`,
  });
  return (data && data.result) || [];
}

// helper 가 없거나 못 하는 상태일 때, "요청에 오류가 있었다" 같은 말로 끝내지 않는다.
// 관리자가 무엇을 해야 하는지 문장에 담아 보낸다 — 이 문장이 그대로 사람에게 전달된다.
// ServiceNow 는 없는 Scripted REST 리소스에 404 가 아니라 **400** 과
// "Requested URI does not represent any resource" 를 돌려준다. 상태 코드만 보면 놓친다.
function isMissingResource(err) {
  if (err.status === 404 || err.status === 405) return true;
  return err.status === 400 && /does not represent any resource|no resource/i.test(String(err.message || ""));
}

function helperProblem(err, ctx) {
  const where = `${ctx.integration.name || "ServiceNow"} (${base(ctx)})`;
  if (isMissingResource(err)) {
    return new ConnectorError(
      `This connection is set to read as each person, but the Haegom helper on ${where} has no /query resource — ` +
        "that is the part that reads with the person's own permissions. An administrator needs to add it " +
        "(System Web Services › Scripted REST APIs › Haegom Agent › New resource, POST /query) and give the integration account the impersonator role. " +
        "Until then nothing can be read. Do not tell the person the record is missing — it is the connection that is incomplete."
    );
  }
  if (err.status === 401 || err.status === 403) {
    return new ConnectorError(
      `The Haegom helper on ${where} refused the integration account (${err.status}). ` +
        "It usually means the account is missing the impersonator role, or the resource's Required roles are set to something it does not have."
    );
  }
  return err;
}

async function queryAsUser(ctx, name, { query, fields, limit, displayValue, action }) {
  let data;
  try {
    ({ data } = await helperCall(ctx, "/query", {
      method: "POST",
      body: {
        on_behalf_of: ctx.identity.subject,
        table: name,
        query: query || "",
        fields: fields || "",
        limit,
        display_value: displayValue,
      },
      action: action || `lookup in ${name}`,
    }));
  } catch (err) {
    throw helperProblem(err, ctx);
  }
  if (!data || data.ok !== true) {
    const code = data && data.error;
    if (code === "user_not_found" || code === "user_inactive") {
      throw new ConnectorError(`No active ServiceNow user matches ${ctx.identity.subject}, so nothing can be read on your behalf.`);
    }
    if (code === "impersonate_unavailable") {
      throw new ConnectorError("This ServiceNow instance cannot answer on each person's behalf. An administrator can switch the connection back in Integrations.");
    }
    throw new ConnectorError((data && data.message) || "The lookup could not be completed.");
  }
  return data.result || [];
}

// ---------- Haegom helper (optional Scripted REST API installed in the instance) ----------
// Lets a comment be attributed to the employee instead of the integration account.
// See servicenow/README.md. When it is not installed, every caller falls back quietly.
function helperBase(ctx) {
  const raw = String(ctx.config.helperPath || "").trim();
  if (!raw) return "";
  const path = raw.startsWith("http") ? raw : `${base(ctx)}${raw.startsWith("/") ? "" : "/"}${raw}`;
  return path.replace(/\/+$/, "");
}

/**
 * Scripted REST API 는 response.setBody() 로 넣은 것을 **{"result": …} 로 한 번 감싸서** 돌려준다.
 * 그걸 벗기지 않으면 우리가 보낸 `ok`/`helper` 가 한 겹 아래에 있어서, 제대로 설치된 helper 를
 * "Haegom helper 가 아니다" 로 오해한다 (그리고 코멘트 귀속은 말없이 폴백된다).
 * 인스턴스 설정에 따라 감싸지 않는 경우도 있으므로, 우리 표시가 바깥에 있으면 그대로 쓴다.
 */
function unwrapHelper(data) {
  if (!data || typeof data !== "object") return data;
  if (data.ok !== undefined || data.helper !== undefined || data.error !== undefined) return data;
  if (data.result && typeof data.result === "object" && !Array.isArray(data.result)) return data.result;
  return data;
}

async function helperCall(ctx, path, options = {}) {
  const root = helperBase(ctx);
  if (!root) throw new ConnectorError("The Haegom helper is not configured for this connection.");
  const response = await callJson(root + path, {
    ...options,
    headers: { Authorization: basicAuth(ctx.config.username, ctx.secrets.password) },
    timeoutMs: ctx.timeoutMs,
    label: `${ctx.integration.name || "ServiceNow"} helper`,
  });
  return { ...response, data: unwrapHelper(response.data) };
}

function recordUrl(ctx, tableName, sysId) {
  return `${base(ctx)}/nav_to.do?uri=${encodeURIComponent(`${tableName}.do?sys_id=${sysId}`)}`;
}

async function currentUserSysId(ctx) {
  const email = requireEmail(ctx.user);
  const key = `${ctx.integration.id}:${email.toLowerCase()}`;
  const cached = userCache.get(key);
  if (cached) return cached;
  const rows = await table(ctx, "sys_user", {
    query: `email=${q(email)}^active=true`,
    fields: "sys_id,name",
    limit: 1,
    displayValue: false,
    asService: true,
    action: "user lookup",
  });
  if (!rows.length) throw new ConnectorError(`No active ServiceNow user has the email ${email}.`);
  userCache.set(key, rows[0].sys_id);
  return rows[0].sys_id;
}

function tableForNumber(number) {
  const value = String(number || "").trim().toUpperCase();
  const match = value.match(/^([A-Z]+)\d{4,}$/);
  if (!match || !TABLE_BY_PREFIX[match[1]]) {
    throw new ConnectorError(`"${clip(number, 30)}" doesn't look like a ticket number (e.g. INC0012345, RITM0010001).`);
  }
  return { number: value, table: TABLE_BY_PREFIX[match[1]] };
}

// 요청자 본인 티켓만 허용할 때 쓰는 조건
const groupCache = new Map(); // `${integrationId}:${email}` → { at, ids }
const GROUP_TTL_MS = 5 * 60 * 1000;

/** 이 사람이 속한 assignment group id 들 */
async function myGroupIds(ctx) {
  const email = requireEmail(ctx.user);
  const key = `${ctx.integration.id}:${email.toLowerCase()}`;
  const hit = groupCache.get(key);
  if (hit && Date.now() - hit.at < GROUP_TTL_MS) return hit.ids;
  const me = await currentUserSysId(ctx);
  const rows = await table(ctx, "sys_user_grmember", {
    query: `user=${me}`,
    fields: "group",
    limit: 50,
    displayValue: false,
    action: "group membership lookup",
  });
  const ids = rows.map((r) => r.group).filter(Boolean);
  groupCache.set(key, { at: Date.now(), ids });
  return ids;
}

/**
 * "본인 것만" 을 쓸 때의 조건.
 *
 *   본인이 올린 것 + **본인에게 배정된 것 + 본인 팀 큐에 있는 것**.
 *   팀 큐에서 보여 준 티켓을 상세 조회에서 "없다" 고 막으면, 같은 제품이 같은 레코드를 두고
 *   다른 말을 하는 것이다 — 사용자는 그것을 버그가 아니라 거짓말로 읽는다.
 */
async function ownerCondition(ctx, tableName) {
  // 사용자 권한으로 읽는 연결이면 무엇을 볼 수 있는지는 ServiceNow 가 이미 판단한다 (docs/permissions.md).
  // 그 위에 우리 필터를 한 겹 더 얹으면, 그 사람이 ServiceNow 에 직접 로그인했을 때 보이는 것보다
  // **덜** 보이게 된다 — 원칙(보이는 것이 같아야 한다)을 우리 쪽에서 깨는 셈이다.
  if (ctx.identity && ctx.identity.kind === "impersonate") return "";
  if (ctx.config.restrictToRequester === false) return "";
  const id = await currentUserSysId(ctx);
  const build = OWNER_QUERY[tableName] || ((sysId) => `opened_by=${sysId}`);
  const parts = [build(id), `assigned_to=${id}`];
  let groups = [];
  try {
    groups = await myGroupIds(ctx);
  } catch {
    groups = []; // 그룹을 못 읽어도 본인 것은 계속 보여야 한다
  }
  if (groups.length) parts.push(`assignment_groupIN${groups.join(",")}`);
  return `^${parts.join("^OR")}`;
}

async function findTicket(ctx, number, fields) {
  const ticket = tableForNumber(number);
  const owner = await ownerCondition(ctx, ticket.table);
  const rows = await table(ctx, ticket.table, {
    query: `number=${ticket.number}${owner}`,
    fields,
    limit: 1,
    action: "ticket lookup",
  });
  if (!rows.length) {
    throw new ConnectorError(
      ctx.config.restrictToRequester === false
        ? `Ticket ${ticket.number} does not exist on this instance.`
        : `${ticket.number} is outside what you can see here: it is not one you raised, one assigned to you, or one in your team's queue. ` +
            "This says nothing about whether the ticket is open, closed or deleted — do not guess that it was removed. " +
            "Tell the person plainly that you can't open it, and offer to ask the group it belongs to."
    );
  }
  return { ...ticket, record: rows[0] };
}

// ---------- 도구 ----------
async function searchKnowledge(ctx, args) {
  const limit = limitArg(args.limit, 5, 10);
  const fields = "sys_id,number,short_description,text,kb_knowledge_base,sys_updated_on";
  let rows = [];
  try {
    rows = await table(ctx, "kb_knowledge", {
      query: `workflow_state=published^123TEXTQUERY321=${q(args.query)}`,
      fields,
      limit,
      action: "knowledge search",
    });
  } catch (err) {
    if (err.status !== 400) throw err; // 텍스트 인덱스가 없는 인스턴스 → 아래 LIKE 검색
  }
  if (!rows.length) {
    const words = q(args.query)
      .split(/\s+/)
      .filter((w) => w.length > 1)
      .slice(0, 3);
    if (words.length) {
      const like = words.map((w) => `short_descriptionLIKE${w}^ORtextLIKE${w}`).join("^OR");
      rows = await table(ctx, "kb_knowledge", { query: `workflow_state=published^${like}`, fields, limit, action: "knowledge search" });
    }
  }
  return {
    articles: rows.map((r) => ({
      number: r.number,
      title: r.short_description,
      knowledgeBase: r.kb_knowledge_base,
      updated: r.sys_updated_on,
      excerpt: htmlToText(r.text, 1200),
      url: `${base(ctx)}/kb_view.do?sysparm_article=${encodeURIComponent(r.number)}`,
    })),
  };
}

async function myTickets(ctx, args) {
  const id = await currentUserSysId(ctx);
  const limit = limitArg(args.limit, 10, 25);
  const status = ["open", "closed", "all"].includes(args.status) ? args.status : "open";
  const stateQuery = status === "open" ? "^active=true" : status === "closed" ? "^active=false" : "";
  const fields = "sys_id,number,short_description,state,priority,opened_at,sys_updated_on";
  const [incidents, items] = await Promise.all([
    table(ctx, "incident", { query: `caller_id=${id}${stateQuery}^ORDERBYDESCsys_updated_on`, fields, limit, action: "incident lookup" }),
    table(ctx, "sc_req_item", {
      query: `requested_for=${id}${stateQuery}^ORDERBYDESCsys_updated_on`,
      fields: `${fields},cat_item`,
      limit,
      action: "request lookup",
    }),
  ]);
  const tickets = [
    ...incidents.map((r) => ({ type: "Incident", table: "incident", ...r })),
    ...items.map((r) => ({ type: "Requested item", table: "sc_req_item", ...r })),
  ]
    .sort((a, b) => String(b.sys_updated_on).localeCompare(String(a.sys_updated_on)))
    .slice(0, limit)
    .map((r) => ({
      number: r.number,
      type: r.type,
      title: r.short_description || r.cat_item || "",
      state: r.state,
      priority: r.priority,
      opened: r.opened_at,
      updated: r.sys_updated_on,
      url: recordUrl(ctx, r.table, r.sys_id),
    }));
  return { status, count: tickets.length, tickets };
}

async function getTicket(ctx, args) {
  const { table: tableName, record } = await findTicket(
    ctx,
    args.number,
    "sys_id,number,short_description,description,state,priority,urgency,assigned_to,assignment_group,opened_at,sys_updated_on,close_notes,cat_item"
  );
  const journal = await table(ctx, "sys_journal_field", {
    query: `element_id=${record.sys_id}^element=comments^ORDERBYDESCsys_created_on`,
    fields: "value,sys_created_by,sys_created_on",
    limit: 5,
    displayValue: false,
    action: "comment lookup",
  }).catch(() => []);
  return {
    number: record.number,
    title: record.short_description || record.cat_item || "",
    description: clip(record.description, 2000),
    state: record.state,
    priority: record.priority,
    assignedTo: record.assigned_to,
    assignmentGroup: record.assignment_group,
    opened: record.opened_at,
    updated: record.sys_updated_on,
    resolution: record.close_notes || undefined,
    recentComments: journal.map((j) => ({ by: j.sys_created_by, at: j.sys_created_on, text: clip(j.value, 800) })),
    url: recordUrl(ctx, tableName, record.sys_id),
  };
}

async function searchCatalog(ctx, args) {
  const limit = limitArg(args.limit, 5, 10);
  const fields = "sys_id,name,short_description,category";
  let rows = [];
  try {
    rows = await table(ctx, "sc_cat_item", {
      query: `active=true^123TEXTQUERY321=${q(args.query)}`,
      fields,
      limit,
      action: "catalog search",
    });
  } catch (err) {
    if (err.status !== 400) throw err;
  }
  if (!rows.length) {
    const word = q(args.query).split(/\s+/)[0] || "";
    rows = await table(ctx, "sc_cat_item", {
      query: `active=true^nameLIKE${word}^ORshort_descriptionLIKE${word}`,
      fields,
      limit,
      action: "catalog search",
    });
  }
  return {
    count: rows.length,
    items: rows.map((r) => ({
      sysId: r.sys_id,
      name: r.name,
      description: r.short_description,
      category: r.category,
      url: `${base(ctx)}/sp?id=sc_cat_item&sys_id=${r.sys_id}`,
    })),
  };
}

// Order a service catalog item in the requester's own name — a request, not an incident
async function submitCatalogRequest(ctx, args) {
  const requestedFor = await currentUserSysId(ctx);
  const itemId = String(args.item_id || "").trim();
  if (!/^[0-9a-f]{32}$/i.test(itemId)) {
    throw new ConnectorError(`"${clip(args.item_id, 40)}" is not a catalog item ID. Search the catalog first and use the sysId it returns.`);
  }
  const quantity = Math.max(1, Math.min(Number(args.quantity) || 1, 20));
  const variables = args.variables && typeof args.variables === "object" && !Array.isArray(args.variables) ? args.variables : {};
  const { data } = await snCall(ctx, `/api/sn_sc/servicecatalog/items/${encodeURIComponent(itemId)}/order_now`, {
    method: "POST",
    body: {
      sysparm_quantity: String(quantity),
      sysparm_requested_for: requestedFor,
      variables: {
        ...variables,
        ...(args.comments ? { additional_comments: clip(args.comments, 2000) } : {}),
      },
    },
    action: "catalog request",
  });
  const record = (data && data.result) || {};
  const number = record.request_number || record.number;
  const created = {
    created: true,
    number,
    quantity,
    url: record.request_id ? recordUrl(ctx, "sc_request", record.request_id) : `${base(ctx)}/sp?id=sc_cat_item&sys_id=${itemId}`,
  };

  // 번호만 돌려주면 사람은 "그래서 뭐가 언제 올라간 건데" 를 다시 물어야 한다.
  // 방금 만든 것을 한 번 읽어서 카드로 보여 줄 만큼만 채운다 — 실패해도 요청은 이미 올라갔으므로 그대로 진행한다.
  if (record.request_id) {
    try {
      const [items, requests] = await Promise.all([
        table(ctx, "sc_req_item", {
          query: `request=${record.request_id}`,
          fields: "number,cat_item,short_description,stage",
          limit: 3,
          action: "requested item lookup",
        }),
        table(ctx, "sc_request", {
          query: `sys_id=${record.request_id}`,
          fields: "number,request_state,opened_at,requested_for",
          limit: 1,
          action: "request lookup",
        }),
      ]);
      const first = items[0] || {};
      const request = requests[0] || {};
      created.item = first.cat_item || first.short_description || undefined;
      created.title = created.item;
      created.state = request.request_state || first.stage || undefined;
      created.opened = request.opened_at || undefined;
      created.requestedFor = request.requested_for || undefined;
      created.items = items.map((r) => ({ number: r.number, name: r.cat_item || r.short_description, stage: r.stage })).filter((r) => r.number);
    } catch (err) {
      console.warn(`[Haegom][servicenow] ${number} 상세를 읽지 못했습니다 (요청은 접수됨): ${err.message}`);
    }
  }
  return created;
}

async function createIncident(ctx, args) {
  const callerId = await currentUserSysId(ctx);
  const urgency = ["1", "2", "3"].includes(String(args.urgency)) ? String(args.urgency) : "3";
  const { data } = await snCall(ctx, "/api/now/table/incident", {
    method: "POST",
    query: { sysparm_display_value: true, sysparm_exclude_reference_link: true, sysparm_fields: "sys_id,number,state" },
    body: {
      caller_id: callerId,
      // so the ticket form shows the employee, not the integration account
      opened_by: callerId,
      short_description: clip(args.short_description, 160),
      description: `${clip(args.description || "", 4000)}\n\n(Created by Haegom on behalf of ${ctx.user.displayName})`.trim(),
      urgency,
    },
    action: "incident creation",
  });
  const record = (data && data.result) || {};
  return {
    created: true,
    number: record.number,
    title: clip(args.short_description, 120),
    state: record.state,
    url: recordUrl(ctx, "incident", record.sys_id),
  };
}

// Attribute the comment to the employee through the instance-side helper.
// Returns null when the helper is not configured, not installed, or could not do it —
// the caller then writes the comment the ordinary way with the name appended.
async function commentViaHelper(ctx, number, text) {
  if (!helperBase(ctx)) return null;
  let userId;
  try {
    userId = await currentUserSysId(ctx);
  } catch {
    return null; // no matching ServiceNow user — nothing to attribute to
  }
  try {
    const { data } = await helperCall(ctx, "/comment", {
      method: "POST",
      body: { number, comment: text, on_behalf_of: userId, type: "comments" },
      action: "comment via the Haegom helper",
    });
    const result = data || {};
    if (result.ok && result.attribution_worked) return { attributedTo: result.attributed_to, mode: result.mode };
    // Installed, but the instance would not let it stamp the author.
    // comment_written tells us whether the helper left the comment on the ticket or took it
    // back out — we must not write a second copy of it.
    const alreadyOnTicket = result.comment_written !== false;
    console.warn(
      `[Haegom][servicenow] the helper stored the comment on ${number} as "${result.attributed_to || "unknown"}"` +
        (alreadyOnTicket ? " — leaving it as it is" : " — writing it the ordinary way instead")
    );
    return alreadyOnTicket ? { attributedTo: null, unattributed: true } : { retry: true };
  } catch (err) {
    const status = err && err.status;
    if (status === 403) throw err; // a real refusal (not their ticket) must not be papered over
    console.warn(`[Haegom][servicenow] the Haegom helper is not answering (${err.message}) — falling back to the name suffix`);
    return null;
  }
}

async function addComment(ctx, args) {
  const { table: tableName, record, number } = await findTicket(ctx, args.number, "sys_id,number");
  const text = clip(args.comment, 4000);
  const url = recordUrl(ctx, tableName, record.sys_id);

  const viaHelper = await commentViaHelper(ctx, number, text);
  if (viaHelper && !viaHelper.retry) {
    // Either it is on the ticket as the employee, or it is on the ticket as this account —
    // in both cases the comment exists and must not be written twice.
    return { updated: true, number, url, attributedTo: viaHelper.attributedTo || null };
  }

  await snCall(ctx, `/api/now/table/${tableName}/${record.sys_id}`, {
    method: "PATCH",
    query: { sysparm_fields: "sys_id" },
    body: { comments: `${text}\n\n— ${ctx.user.displayName} (via Haegom)` },
    action: "comment update",
  });
  return { updated: true, number, url, attributedTo: null };
}

async function myAssets(ctx) {
  const id = await currentUserSysId(ctx);
  const rows = await table(ctx, "alm_asset", {
    query: `assigned_to=${id}^install_status=1`,
    fields: "sys_id,display_name,asset_tag,serial_number,model_category,install_status,warranty_expiration",
    limit: 20,
    action: "asset lookup",
  });
  return {
    assets: rows.map((a) => ({
      name: a.display_name,
      assetTag: a.asset_tag,
      serialNumber: a.serial_number,
      category: a.model_category,
      status: a.install_status,
      warrantyExpires: a.warranty_expiration || null,
      url: recordUrl(ctx, "alm_asset", a.sys_id),
    })),
  };
}

// ---------- 연결 테스트 ----------
async function test(ctx) {
  const started = Date.now();
  const rows = await table(ctx, "sys_user", {
    query: `user_name=${q(ctx.config.username)}`,
    fields: "name,user_name",
    limit: 1,
    displayValue: false,
    asService: true,
    action: "sign-in check",
  });
  const who = rows.length ? rows[0].name || rows[0].user_name : ctx.config.username;
  const parts = [`Signed in as ${who}`];

  // Tell the administrator straight away whether the optional helper is reachable,
  // because without it comments are attributed to this integration account.
  if (helperBase(ctx)) {
    try {
      const { data } = await helperCall(ctx, "/ping", { action: "helper check" });
      if (data && data.ok && (data.helper === "haegom" || data.helper === "dasan")) {
        const notes = [];
        if (data.can_write_journal === false) notes.push("it can't write comments — check its roles");
        // 사용자 권한으로 읽기를 켜 두었는데 조회 리소스가 없으면 그 자리에서 알려 준다
        if (data.can_query_as_user === false) notes.push("the /query resource is missing, so it cannot read as each person");
        // v1.0.0 은 /query 가 생기기 전 버전이다 — ping 자체를 갈아끼워야 이 확인이 의미를 갖는다
        if (data.can_query_as_user === undefined) notes.push("it predates reading as each person — update ping.resource.js and add the /query resource");
        parts.push(`helper installed (v${data.version || "?"}${notes.length ? `, but ${notes.join("; ")}` : ""})`);
        if (ctx.integration && ctx.integration.authMode === "impersonate" && data.can_query_as_user === false) {
          parts.push("⚠ this connection is set to read as each person but the instance cannot do it yet");
        }
      } else {
        // 무엇이 돌아왔는지 말해 주지 않으면 관리자는 경로를 어디부터 고쳐야 할지 모른다
        const got = data && typeof data === "object" ? Object.keys(data).slice(0, 4).join(", ") || "an empty object" : typeof data === "string" ? "a page, not JSON" : "nothing";
        parts.push(
          `⚠ ${helperBase(ctx)}/ping answered with ${got} — that is not the Haegom helper. ` +
            "The path must be the Scripted REST API's Base API path only (like /api/<namespace>/haegom), with no /ping or /query on the end"
        );
      }
    } catch (err) {
      parts.push(`helper not reachable (${err.message}) — comments will show this account instead of the employee`);
    }
  }
  // 사용자 권한으로 읽도록 해 둔 연결이라면, 테스트가 **실제로 그 경로로** 한 번 읽어 본다.
  // ping 만 보고 "설치됨" 이라고 하면, 정작 /query 가 없을 때 사용자가 먼저 알게 된다.
  if (ctx.integration && ctx.integration.authMode === "impersonate") {
    // 확인은 **통합 계정 자신**으로 한다. 테스트를 누른 관리자에게 이메일이 없다는 이유로
    // "경로가 되는지" 를 못 가리면, 정작 고쳐야 할 것이 가려진다.
    try {
      await queryAsUser({ ...ctx, identity: { kind: "impersonate", subject: ctx.config.username } }, "sys_user",
        { query: `user_name=${q(ctx.config.username)}`, fields: "sys_id", limit: 1, displayValue: false, action: "read-as-a-person check" });
      parts.push("reads as each person ✓");
    } catch (err) {
      parts.push(`⚠ cannot read as each person yet — ${err.message}`);
    }
    // 그것과 별개로, 이 사람 자신이 포털에서 쓰려면 이메일이 있어야 한다
    if (!(ctx.user && ctx.user.email)) {
      parts.push("note: your own account has no email address, so your questions in the portal can't be matched to a ServiceNow user (Authentication › Local administrators)");
    }
  }

  return { summary: parts.join(" · "), latencyMs: Date.now() - started };
}

const NUMBER_PARAM = { type: "string", description: "Ticket number, e.g. INC0012345 or RITM0010001" };

// 티켓 라이프사이클 · 자산/CMDB · 변경/문제 (servicenowActions.js)
const EXTRA_ACTIONS = buildExtraActions({ snCall, table, q, base, recordUrl, currentUserSysId, myGroupIds, tableForNumber, findTicket, NUMBER_PARAM });
// 과거 해결 사례 검색 — ServiceNow API 가 아니라 Data Sync 가 모아 둔 벡터 색인을 본다
const KNOWLEDGE_ACTIONS = require("./servicenowKnowledge")({ findTicket, recordUrl, NUMBER_PARAM });

module.exports = {
  type: "servicenow",
  label: "ServiceNow",
  category: "IT 서비스 관리",
  icon: "🛠️",
  description: "티켓, 요청, 지식 문서, 자산.",
  docsHint: "Use an integration user with the itil and knowledge roles (or custom read/write ACLs on the tables below).",
  fields: [
    { key: "instanceUrl", label: "Instance URL", type: "url", required: true, placeholder: "https://yourcompany.service-now.com" },
    { key: "username", label: "User name", type: "text", required: true, placeholder: "haegom.integration" },
    { key: "password", label: "Password", type: "secret", required: true },
    {
      key: "helperPath",
      label: "Haegom helper API path",
      type: "text",
      advanced: true,
      placeholder: "/api/x_1234_haegom/haegom",
      help: "Optional. Install the Scripted REST API from the servicenow/ folder and paste its base path here, and comments Haegom adds will show the employee's name instead of this integration account. Leave empty to append “— <name> (via Haegom)” to the comment text instead.",
    },
    {
      key: "resolutionGroups",
      label: "Who may see past resolutions",
      type: "text",
      advanced: true,
      placeholder: "it-service-desk, it-ops",
      help:
        "SSO groups allowed to see what closed similar tickets — close notes often contain internal steps, account names and who did the work. " +
        "Leave empty to follow the setting below: only an IT-desk connection (“Only show people their own tickets” off) may see them.",
    },
    {
      key: "restrictToRequester",
      label: "Only show people their own tickets",
      type: "boolean",
      default: true,
      help:
        "Ticket lookups, incident searches, comments and asset changes are limited to records the person opened, is the caller for, is assigned, "
        + "or that sit in their team’s queue. Turn it off for an IT desk that works on everyone’s tickets. "
        + "This setting does nothing when the connection reads as each person — ServiceNow decides that, and Haegom does not narrow it further.",
    },
  ],
  test,
  // 이 커넥터가 할 수 있는 신원 (docs/permissions.md)
  authModes: ["service", "impersonate"],
  // 사람·팀을 조회할 수 있다 — 기준 시스템으로 고를 수 있게 backend/directory 가 이 표시를 본다
  directory: require("./servicenowDirectory")({ table, q, base }),
  actions: [
    {
      name: "search_knowledge",
      label: "Search knowledge articles",
      risk: "read",
      internalKnowledge: true,
      description: "Search published ServiceNow knowledge articles (how-to guides, fixes, policies). Use for questions like how to reset a password or set up VPN.",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string", description: "Search words" },
          limit: { type: "integer", description: "Maximum number of articles (1-10, default 5)" },
        },
        required: ["query"],
      },
      cards: cards.listCards("articles", cards.articleCard),
      followUps: cards.FOLLOW_UPS.knowledge,
      run: searchKnowledge,
    },
    {
      name: "my_tickets",
      label: "List my tickets",
      risk: "read",
      description: "List the current user's own incidents and requested items with their state.",
      parameters: {
        type: "object",
        properties: {
          status: { type: "string", enum: ["open", "closed", "all"], description: "Which tickets to list (default open)" },
          limit: { type: "integer", description: "Maximum number of tickets (1-25, default 10)" },
        },
      },
      cards: cards.listCards("tickets", cards.ticketCard),
      followUps: cards.FOLLOW_UPS.myTickets,
      run: myTickets,
    },
    {
      name: "get_ticket",
      label: "Get ticket details",
      risk: "read",
      description: "Get the details, state, assignee and recent comments of one ticket by its number.",
      parameters: { type: "object", properties: { number: NUMBER_PARAM }, required: ["number"] },
      cards: (result) => (result && result.number ? [cards.ticketCard(result)] : []),
      followUps: cards.FOLLOW_UPS.getTicket,
      run: getTicket,
    },
    {
      name: "search_catalog",
      label: "Search the service catalog",
      risk: "read",
      description: "Find service catalog items the user can request (software, hardware, access).",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string", description: "What the user wants to request" },
          limit: { type: "integer", description: "Maximum number of items (1-10, default 5)" },
        },
        required: ["query"],
      },
      cards: cards.listCards("items", cards.catalogCard),
      followUps: cards.FOLLOW_UPS.catalog,
      run: searchCatalog,
    },
    {
      name: "create_incident",
      label: "Create an incident",
      risk: "write",
      description:
        "Open an incident ONLY when something that used to work is broken, failing or unavailable. " +
        "Do NOT use this for requests for new things (hardware, software, accounts, access, licences) — use the service catalog request instead.",
      parameters: {
        type: "object",
        properties: {
          short_description: { type: "string", description: "One-line summary of the problem" },
          description: { type: "string", description: "Details: what happened, error messages, what was tried" },
          urgency: { type: "string", enum: ["1", "2", "3"], description: "1 = high, 2 = medium, 3 = low (default)" },
        },
        required: ["short_description"],
      },
      summarize: (args) => `Open an incident: “${clip(args.short_description, 80)}”`,
      cards: (result) => [cards.createdCard(result)].filter(Boolean),
      followUps: cards.FOLLOW_UPS.created,
      run: createIncident,
    },
    {
      name: "submit_catalog_request",
      label: "Submit a catalog request",
      risk: "write",
      description:
        "Order a service catalog item for the current user (new hardware, software, access, licences). " +
        "Use this — not an incident — whenever the person is asking to GET something. Find the item with the catalog search first and pass its sysId.",
      parameters: {
        type: "object",
        properties: {
          item_id: { type: "string", description: "Catalog item sysId from the catalog search result" },
          quantity: { type: "integer", description: "How many (1-20, default 1)" },
          comments: { type: "string", description: "Why it is needed / any details for the fulfiller" },
        },
        required: ["item_id"],
      },
      summarize: (args) => `Submit a catalog request (quantity ${Math.max(1, Number(args.quantity) || 1)})`,
      // 올라간 요청을 카드로 — 누르면 그 레코드가 열린다
      cards: (result) => [cards.createdCard(result)].filter(Boolean),
      followUps: cards.FOLLOW_UPS.created,
      run: submitCatalogRequest,
    },
    {
      name: "add_comment",
      label: "Add a comment to a ticket",
      risk: "write",
      description: "Add a comment (visible to the requester and IT) to one of the user's tickets.",
      parameters: {
        type: "object",
        properties: { number: NUMBER_PARAM, comment: { type: "string", description: "Comment text" } },
        required: ["number", "comment"],
      },
      summarize: (args) => `Comment on ${String(args.number || "").toUpperCase()}`,
      run: addComment,
    },
    {
      name: "my_assets",
      label: "List my assets",
      risk: "read",
      description: "List hardware and software assets assigned to the current user (laptop model, asset tag, serial number).",
      parameters: { type: "object", properties: {} },
      cards: cards.listCards("assets", cards.assetCard),
      followUps: cards.FOLLOW_UPS.myAssets,
      run: myAssets,
    },
    ...EXTRA_ACTIONS,
    ...KNOWLEDGE_ACTIONS,
  ],
  internals: { snCall, table, q, unwrapHelper, base, recordUrl, currentUserSysId, myGroupIds, test },
};

// ==========================================
// 모듈 그룹
//   ServiceNow 는 한 연결 안에 여러 모듈(ITSM · 지식 · 자산 · 변경)을 가진다.
//   액션마다 group 을 달아 두고, 어시스턴트는 "어느 모듈인가" 를 먼저 고른 다음
//   그 모듈 안의 액션만 본다 (agent/toolSelector.js 의 open_system → group).
//   그룹에 moduleKey 를 달면 연결 설정에서 켠 경우에만, usersKey 를 달면 그 SSO 그룹에게만 나온다.
// ==========================================
const GROUPS = [
  {
    id: "itsm",
    label: "IT 서비스 관리 (티켓 · 요청)",
    description: "Incidents and catalog requests: raise, look up, comment, resolve, reopen; my tickets, assigned work, team queues, approvals, who to contact, how similar tickets were solved.",
  },
  { id: "knowledge", label: "Knowledge base", description: "Search published knowledge articles, popular articles, who writes them." },
  { id: "assets", label: "Assets & CMDB", description: "My devices, asset details, warranty and refresh dates, configuration items, asset owner changes and retirement." },
  { id: "change", label: "Change & problem", description: "Change requests and change windows, problems, raising a change or problem from an incident." },
];

const GROUP_OF = {
  search_knowledge: "knowledge",
  popular_knowledge: "knowledge",
  knowledge_authors: "knowledge",
  my_assets: "assets",
  asset_details: "assets",
  assets_due: "assets",
  lookup_ci: "assets",
  update_asset_owner: "assets",
  retire_asset: "assets",
  search_changes: "change",
  schedule_change: "change",
  create_change_from_incident: "change",
  create_problem_from_incident: "change",
  get_problem: "change",
};

module.exports.actions = module.exports.actions.map((a) => ({ ...a, group: GROUP_OF[a.name] || "itsm" }));
module.exports.groups = GROUPS.map(({ moduleKey, ...g }) => g);

/** 켜진 모듈의 액션만 — 끈 모듈은 도구 목록·flow·관리 화면 어디에도 나오지 않는다 */
function enabledGroups(integration) {
  const config = (integration && integration.config) || {};
  return new Set(GROUPS.filter((g) => !g.moduleKey || config[g.moduleKey] === true).map((g) => g.id));
}
module.exports.enabledGroups = enabledGroups;
/**
 * 모듈별 사용자 제한 — 한 연결에 모든 모듈이 들어 있으므로, "이 모듈은 이 팀만" 같은 제한을 연결 단위로 걸 수 없다.
 * 모듈 설정의 SSO 그룹(usersKey)이 비어 있으면 이 연결을 쓸 수 있는 사람 모두.
 * 예약 실행(사람 없음)은 막지 않는다.
 */
module.exports.allowedFor = (integration, action, user) => {
  const def = GROUPS.find((g) => g.id === (action && action.group));
  if (!def || !def.usersKey || !user) return true;
  const wanted = String(((integration && integration.config) || {})[def.usersKey] || "")
    .split(/[,\n;]+/)
    .map((g) => g.trim().toLowerCase())
    .filter(Boolean);
  if (!wanted.length) return true;
  const mine = (user.groups || []).map((g) => String(g).toLowerCase());
  return wanted.some((g) => mine.includes(g));
};
module.exports.actionsFor = (integration) => {
  const on = enabledGroups(integration);
  return module.exports.actions.filter((a) => on.has(a.group));
};
