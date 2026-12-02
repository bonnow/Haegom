// ==========================================
// ServiceNow — 티켓 라이프사이클 · 자산/CMDB · 변경/문제 액션
//   servicenow.js 의 도우미(snCall/table/q …)를 받아 액션 배열을 만들어 돌려준다.
//   이 파일에 있는 것은 모두 Table API 로만 동작한다 (인스턴스에 무언가를 설치할 필요 없음).
// ==========================================
const { ConnectorError, clip } = require("../http");
const { limitArg } = require("./common");
const cards = require("./servicenowCards");

// 관리자가 마음대로 바꾸면 곤란한 필드는 넣지 않는다 (sys_id, caller, 승인 상태 등)
const EDITABLE_TICKET_FIELDS = {
  short_description: (v) => clip(v, 160),
  description: (v) => clip(v, 4000),
  urgency: (v) => (["1", "2", "3"].includes(String(v)) ? String(v) : undefined),
  impact: (v) => (["1", "2", "3"].includes(String(v)) ? String(v) : undefined),
  category: (v) => clip(v, 60),
  subcategory: (v) => clip(v, 60),
  work_notes: (v) => clip(v, 4000),
};

const CHANGE_STATES = { "-5": "New", "-4": "Assess", "-3": "Authorize", "-2": "Scheduled", "-1": "Implement", 0: "Review", 3: "Closed", 4: "Cancelled" };
const INCIDENT_STATES = { 1: "New", 2: "In Progress", 3: "On Hold", 6: "Resolved", 7: "Closed", 8: "Cancelled" };
const FALLBACK_STATES = { incident: INCIDENT_STATES, task: INCIDENT_STATES, change_request: CHANGE_STATES, sc_req_item: INCIDENT_STATES };

// 사람이 쓰는 말 → 인스턴스의 상태 라벨. "implementation" 같은 변형을 여기서 흡수한다
const STATE_SYNONYMS = {
  implementation: "implement",
  implementing: "implement",
  "in implementation": "implement",
  "in implement": "implement",
  inprogress: "in progress",
  "work in progress": "in progress",
  wip: "in progress",
  ongoing: "in progress",
  pending: "on hold",
  awaiting: "on hold",
  assessment: "assess",
  assessing: "assess",
  authorization: "authorize",
  authorisation: "authorize",
  approved: "scheduled",
  planned: "scheduled",
  reviewing: "review",
  cancelled: "canceled",
  done: "closed",
  complete: "closed",
  completed: "closed",
  finished: "closed",
  resolved: "resolved",
};

function normalizeState(value) {
  const text = String(value || "").trim().toLowerCase().replace(/[_-]+/g, " ").replace(/\s+/g, " ");
  return STATE_SYNONYMS[text] || text;
}


function isSysId(value) {
  return /^[0-9a-f]{32}$/i.test(String(value || "").trim());
}

function daysAgoQuery(field, days) {
  const n = Math.max(1, Math.min(Number(days) || 7, 365));
  return `${field}>=javascript:gs.daysAgoStart(${n})`;
}

/** 날짜를 ServiceNow 가 받는 형식으로 (YYYY-MM-DD hh:mm:ss) */
function toSnDateTime(value, label) {
  const text = String(value || "").trim();
  if (!text) return undefined;
  const parsed = new Date(text.includes("T") || text.includes(" ") ? text : `${text}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime())) throw new ConnectorError(`${label} is not a date I can read — use 2026-03-01 14:00 or 2026-03-01.`);
  return parsed.toISOString().slice(0, 19).replace("T", " ");
}

module.exports = function buildActions(h) {
  const { snCall, table, q, base, recordUrl, currentUserSysId, myGroupIds, tableForNumber, findTicket, NUMBER_PARAM } = h;

  // ------------------------------------------
  // 상태 이름 → 인스턴스의 실제 값
  //   ServiceNow 질의는 표시 이름이 아니라 저장된 값으로 걸러진다. 그래서 "implementation" 을 그대로 보내면
  //   오류 없이 0건이 나오고, 사용자는 왜 없는지 알 수 없다. 여기서 값으로 바꾸고,
  //   못 바꾸면 인스턴스에 실제로 있는 상태 이름을 알려 주며 멈춘다.
  //   상태 목록은 고객사마다 다르므로 sys_choice 를 먼저 보고, 못 읽으면 표준값으로 돌아간다.
  // ------------------------------------------
  const choiceCache = new Map(); // `${integrationId}:${table}` → { at, choices: [{ label, value }] }
  const CHOICE_TTL_MS = 10 * 60 * 1000;

  async function stateChoices(ctx, tableName) {
    const key = `${ctx.integration.id}:${tableName}`;
    const hit = choiceCache.get(key);
    if (hit && Date.now() - hit.at < CHOICE_TTL_MS) return hit.choices;

    let choices = [];
    try {
      const rows = await table(ctx, "sys_choice", {
        query: `nameIN${tableName},task^element=state^inactive=false^language=en`,
        fields: "label,value",
        limit: 60,
        displayValue: false,
        action: "state list",
      });
      choices = rows.map((r) => ({ label: String(r.label || "").trim(), value: String(r.value || "").trim() })).filter((c) => c.label && c.value);
    } catch {
      choices = []; // sys_choice 를 못 읽는 인스턴스/계정 → 표준값으로
    }
    if (!choices.length) {
      choices = Object.entries(FALLBACK_STATES[tableName] || {}).map(([value, label]) => ({ label, value: String(value) }));
    }
    choiceCache.set(key, { at: Date.now(), choices });
    return choices;
  }

  /** @returns {{ value?: string, label?: string, activeOnly?: boolean }} */
  async function resolveState(ctx, tableName, input) {
    const raw = String(input || "").trim();
    if (!raw) return {};
    if (/^-?\d+$/.test(raw)) return { value: raw };

    const wanted = normalizeState(raw);
    // "open" / "active" 는 상태값이 아니라 active 플래그로 거른다
    if (["open", "active", "not closed", "outstanding"].includes(wanted)) return { activeOnly: true };

    const choices = await stateChoices(ctx, tableName);
    const lower = (text) => String(text).toLowerCase();
    const match =
      choices.find((c) => lower(c.label) === wanted) ||
      choices.find((c) => normalizeState(c.label) === wanted) ||
      choices.find((c) => lower(c.label).startsWith(wanted)) ||
      choices.find((c) => wanted.startsWith(lower(c.label))) ||
      choices.find((c) => lower(c.label).includes(wanted));
    if (match) return { value: match.value, label: match.label };

    throw new ConnectorError(
      `"${clip(raw, 40)}" is not a state on ${tableName === "change_request" ? "change requests" : "incidents"} in this ServiceNow. ` +
        `The states are: ${choices.map((c) => c.label).join(", ")}.`
    );
  }

  // 담당자로서 손대는 티켓: 본인이 연 것이거나 본인에게 배정된 것
  async function findTicketToWorkOn(ctx, number, fields) {
    if (ctx.config.restrictToRequester === false) return findTicket(ctx, number, fields);
    const ticket = tableForNumber(number);
    const me = await currentUserSysId(ctx);
    const rows = await table(ctx, ticket.table, {
      query: `number=${ticket.number}^caller_id=${me}^ORopened_by=${me}^ORassigned_to=${me}^ORrequested_for=${me}`,
      fields,
      limit: 1,
      action: "ticket lookup",
    });
    if (!rows.length) {
      throw new ConnectorError(`Ticket ${ticket.number} was not found among the tickets you raised or are assigned.`);
    }
    return { ...ticket, record: rows[0] };
  }

  async function groupIdByName(ctx, name) {
    const text = q(name);
    if (isSysId(text)) return text;
    const rows = await table(ctx, "sys_user_group", { query: `name=${text}^ORnameLIKE${text}`, fields: "sys_id,name", limit: 1, displayValue: false, action: "group lookup" });
    if (!rows.length) throw new ConnectorError(`There is no assignment group called "${clip(name, 60)}".`);
    return rows[0].sys_id;
  }

  const TICKET_LIST_FIELDS = "sys_id,number,short_description,state,priority,assigned_to,assignment_group,opened_at,sys_updated_on";

  // task 테이블에서 읽으면 인시던트·요청항목(RITM)·카탈로그 작업이 섞여 온다.
  // 표시 값으로 조회하면 sys_class_name 이 라벨("Requested Item")로 와서 링크를 만들 수 없으므로,
  // 번호 앞글자로 실제 테이블을 되찾는다 (tableForNumber). 모르는 앞글자면 task 로 연다.
  function tableOfRow(r, fallback) {
    try {
      return tableForNumber(r.number).table;
    } catch {
      return fallback;
    }
  }

  // 무엇인지 한눈에 — 모델이 "인시던트" 와 "요청" 을 섞어 말하지 않게
  const TYPE_LABEL = { incident: "Incident", sc_req_item: "Requested item", sc_task: "Catalog task", sc_request: "Request", change_request: "Change", problem: "Problem" };

  function toTicketRow(ctx, r, tableName = "incident") {
    const actual = tableOfRow(r, tableName);
    return {
      number: r.number,
      type: TYPE_LABEL[actual] || undefined,
      title: r.short_description,
      state: r.state,
      priority: r.priority,
      assignedTo: r.assigned_to || null,
      assignmentGroup: r.assignment_group || null,
      opened: r.opened_at,
      updated: r.sys_updated_on,
      url: recordUrl(ctx, actual, r.sys_id),
    };
  }

  // ------------------------------------------
  // 티켓 라이프사이클
  // ------------------------------------------
  async function resolveTicket(ctx, args) {
    const { table: tableName, record, number } = await findTicketToWorkOn(ctx, args.number, "sys_id,number,state");
    if (tableName !== "incident") throw new ConnectorError(`${number} is not an incident — only incidents can be resolved this way.`);
    const notes = clip(args.resolution_notes, 4000);
    if (!notes) throw new ConnectorError("Say what the fix was — the resolution notes cannot be empty.");
    await snCall(ctx, `/api/now/table/incident/${record.sys_id}`, {
      method: "PATCH",
      query: { sysparm_fields: "sys_id" },
      body: {
        state: "6", // Resolved
        close_code: clip(args.close_code, 60) || "Solved (Permanently)",
        close_notes: `${notes}\n\n(Resolved through Haegom by ${(ctx.user && ctx.user.displayName) || "an automation"})`,
      },
      action: "incident resolution",
    });
    return { resolved: true, number, url: recordUrl(ctx, "incident", record.sys_id) };
  }

  async function reopenTicket(ctx, args) {
    const { table: tableName, record, number } = await findTicketToWorkOn(ctx, args.number, "sys_id,number,state");
    if (tableName !== "incident") throw new ConnectorError(`${number} is not an incident — only incidents can be reopened this way.`);
    const reason = clip(args.reason, 2000);
    if (!reason) throw new ConnectorError("Say why it is being reopened.");
    await snCall(ctx, `/api/now/table/incident/${record.sys_id}`, {
      method: "PATCH",
      query: { sysparm_fields: "sys_id" },
      body: { state: "2", comments: `Reopened: ${reason}\n\n— ${(ctx.user && ctx.user.displayName) || "Haegom"}` },
      action: "incident reopen",
    });
    return { reopened: true, number, url: recordUrl(ctx, "incident", record.sys_id) };
  }

  async function updateTicket(ctx, args) {
    const { table: tableName, record, number } = await findTicketToWorkOn(ctx, args.number, "sys_id,number");
    const body = {};
    for (const [key, clean] of Object.entries(EDITABLE_TICKET_FIELDS)) {
      if (args[key] === undefined || args[key] === null || args[key] === "") continue;
      const value = clean(args[key]);
      if (value !== undefined && value !== "") body[key] = value;
    }
    if (args.assignment_group) body.assignment_group = await groupIdByName(ctx, args.assignment_group);
    if (!Object.keys(body).length) throw new ConnectorError("Nothing to change — pass at least one field.");
    await snCall(ctx, `/api/now/table/${tableName}/${record.sys_id}`, {
      method: "PATCH",
      query: { sysparm_fields: "sys_id" },
      body,
      action: "ticket update",
    });
    return { updated: true, number, changed: Object.keys(body), url: recordUrl(ctx, tableName, record.sys_id) };
  }

  async function assignedToMe(ctx, args) {
    const me = await currentUserSysId(ctx);
    const limit = limitArg(args.limit, 10, 50);
    const open = args.status === "all" ? "" : "^active=true";
    // 사람들은 "내가 뭘 맡고 있지" 라고 묻지 "내 인시던트" 라고 묻지 않는다.
    // task 는 인시던트·요청항목·카탈로그 작업·변경·문제의 부모 테이블이다.
    const rows = await table(ctx, "task", {
      query: `assigned_to=${me}${open}^ORDERBYDESCsys_updated_on`,
      fields: TICKET_LIST_FIELDS,
      limit,
      action: "assigned work lookup",
    });
    return { count: rows.length, tickets: rows.map((r) => toTicketRow(ctx, r, "task")) };
  }

  async function myGroupTickets(ctx, args) {
    const groups = args.group ? [await groupIdByName(ctx, args.group)] : await myGroupIds(ctx);
    if (!groups.length) return { count: 0, tickets: [], note: "You are not a member of any assignment group." };
    const limit = limitArg(args.limit, 15, 50);
    const filters = [`assignment_groupIN${groups.join(",")}`];
    if (args.status !== "all") filters.push("active=true");
    if (args.unassigned === true) filters.push("assigned_toISEMPTY");
    const state = await resolveState(ctx, "task", args.state);
    if (state.value) filters.push(`state=${state.value}`);
    if (state.activeOnly) filters.push("active=true");
    // 그룹 큐에는 인시던트만 있는 것이 아니다 — 요청항목(RITM)·카탈로그 작업이 같은 그룹에 걸린다.
    // 인시던트만 보고 "없다" 고 답하면, 화면에 뻔히 보이는 일을 없다고 말하는 셈이다.
    const rows = await table(ctx, "task", {
      query: `${filters.join("^")}^ORDERBYDESCsys_updated_on`,
      fields: TICKET_LIST_FIELDS,
      limit,
      action: "group queue lookup",
    });
    const tickets = rows.map((r) => toTicketRow(ctx, r, "task"));
    const byType = {};
    for (const t of tickets) byType[t.type || "Other"] = (byType[t.type || "Other"] || 0) + 1;
    return { count: tickets.length, groups: groups.length, byType, tickets };
  }

  async function myGroups(ctx) {
    const me = await currentUserSysId(ctx);
    const rows = await table(ctx, "sys_user_grmember", { query: `user=${me}`, fields: "group", limit: 50, action: "group membership lookup" });
    return { groups: rows.map((r) => r.group).filter(Boolean) };
  }

  // ------------------------------------------
  // 누구에게 물어보면 되나
  //   묻는 사람이 IT 담당자면 팀 사람을 알려줘도 된다.
  //   일반 사용자에게는 사람 이름 대신 요청을 대신 올려 주는 것이 맞다 — 티켓을 먼저 권한다.
  //   (권한 통제가 아니라 답변 방식 정책이다 — docs/permissions.md 와는 다른 층)
  // ------------------------------------------
  const END_USER_NOTE =
    "The person asking is not IT staff, so do NOT list individual people, their names or their email addresses. " +
    "Offer first to raise the request for them — use the create-an-incident or catalog-request tool and say what you will write. " +
    "If they would rather write themselves, give the team's shared address and offer to draft the message for them. " +
    "Never suggest they contact a named individual directly.";

  const STAFF_NOTE =
    "The person asking is IT staff, so you may name the people in the team. " +
    "Lead with the team's shared address and manager; list members only as far as it helps them get to the right person.";

  async function contactRouting(ctx, teamName) {
    const directory = require("../../directory");
    const verdict = await directory.audienceFor(ctx.user);
    const staff = verdict.audience === "staff";
    const team = await directory.lookupTeam(ctx.user, teamName, { withMembers: staff });

    if (!team) {
      return {
        audience: verdict.audience,
        team: null,
        note:
          `No team called "${clip(teamName, 60)}" was found. Ask which team they mean, or offer to raise a request and let the service desk route it. ` +
          (staff ? "" : END_USER_NOTE),
      };
    }
    if (team.ambiguous) {
      return { audience: verdict.audience, options: team.ambiguous, note: "Several teams match that name — ask which one they mean before answering." };
    }

    const contact = { name: team.name, description: team.description, email: team.email, url: staff ? team.url : undefined };
    if (staff) {
      return { audience: "staff", team: { ...contact, manager: team.manager, members: team.members || [] }, note: STAFF_NOTE };
    }
    return {
      audience: "end_user",
      team: contact,
      // 일반 사용자에게 권하는 순서를 결과에 분명히 실어 둔다 — 모델이 고르게 두지 않는다
      suggested: ["raise_a_request", "email_the_team"],
      note: END_USER_NOTE,
    };
  }

  async function whoToContact(ctx, args) {
    return contactRouting(ctx, String(args.team || "").trim());
  }

  async function groupMembers(ctx, args) {
    // 일반 사용자에게는 명단 대신 연락 경로를 준다 (같은 질문, 다른 답)
    const routing = await contactRouting(ctx, String(args.group || "").trim());
    if (routing.audience !== "staff") return routing;

    const groupId = await groupIdByName(ctx, args.group);
    // 참조 필드를 한 번에 따라간다 — 이름으로 sys_user 를 다시 뒤지던 방식은 동명이인·표시값에 약했다
    const rows = await table(ctx, "sys_user_grmember", {
      query: `group=${groupId}^user.active=true`,
      fields: "user.name,user.email,user.title",
      limit: limitArg(args.limit, 25, 100),
      action: "group member lookup",
    });
    const people = rows
      .map((r) => ({ name: String(r["user.name"] || "").trim(), email: r["user.email"] || null, title: r["user.title"] || null }))
      .filter((p) => p.name);
    return {
      count: people.length,
      group: args.group,
      members: people,
      emails: people.map((p) => p.email).filter(Boolean),
    };
  }

  async function searchIncidents(ctx, args) {
    const limit = limitArg(args.limit, 10, 50);
    const filters = [];
    // "본인 것만" 이 켜져 있으면 검색도 본인 것 안에서 한다 —
    // 안 그러면 한 줄 검색으로 회사 전체 인시던트 제목과 담당자를 읽을 수 있다
    if (ctx.config.restrictToRequester !== false) {
      const me = await currentUserSysId(ctx);
      filters.push(`opened_by=${me}^ORcaller_id=${me}^ORassigned_to=${me}`);
    }
    const text = q(args.query);
    if (text) filters.push(`short_descriptionLIKE${text}^ORdescriptionLIKE${text}`);
    const state = await resolveState(ctx, "incident", args.state);
    if (state.value) filters.push(`state=${state.value}`);
    if (state.activeOnly) filters.push("active=true");
    if (args.priority) filters.push(`priority=${q(args.priority)}`);
    if (args.open_only !== false) filters.push("active=true");
    if (args.days) filters.push(daysAgoQuery("opened_at", args.days));
    const rows = await table(ctx, "incident", {
      query: `${filters.join("^") || "active=true"}^ORDERBYDESCsys_updated_on`,
      fields: TICKET_LIST_FIELDS,
      limit,
      action: "incident search",
    });
    return { count: rows.length, tickets: rows.map((r) => toTicketRow(ctx, r)) };
  }

  async function staleTickets(ctx, args) {
    const days = Math.max(1, Math.min(Number(args.days) || 3, 90));
    const limit = limitArg(args.limit, 25, 100);
    const filters = ["active=true", `sys_updated_on<=javascript:gs.daysAgo(${days})`];
    if (args.group) filters.push(`assignment_group=${await groupIdByName(ctx, args.group)}`);
    else if (args.mine !== false) {
      const groups = await myGroupIds(ctx);
      if (groups.length) filters.push(`assignment_groupIN${groups.join(",")}`);
    }
    const rows = await table(ctx, "task", {
      query: `${filters.join("^")}^ORDERBYsys_updated_on`,
      fields: `${TICKET_LIST_FIELDS},assigned_to.email`,
      limit,
      action: "stale work lookup",
    });
    return {
      days,
      count: rows.length,
      tickets: rows.map((r) => ({ ...toTicketRow(ctx, r, "task"), assigneeEmail: r["assigned_to.email"] || null })),
      assigneeEmails: [...new Set(rows.map((r) => r["assigned_to.email"]).filter(Boolean))],
    };
  }

  async function myApprovals(ctx, args) {
    const me = await currentUserSysId(ctx);
    const rows = await table(ctx, "sysapproval_approver", {
      query: `approver=${me}^state=requested^ORDERBYDESCsys_created_on`,
      fields: "sys_id,sysapproval,document_id,source_table,sys_created_on",
      limit: limitArg(args.limit, 15, 50),
      action: "approval lookup",
    });
    return {
      count: rows.length,
      approvals: rows.map((r) => ({
        approvalId: r.sys_id,
        record: r.sysapproval || r.document_id,
        table: r.source_table,
        waitingSince: r.sys_created_on,
        url: recordUrl(ctx, "sysapproval_approver", r.sys_id),
      })),
    };
  }

  async function decideApproval(ctx, args) {
    const id = String(args.approval_id || "").trim();
    if (!isSysId(id)) throw new ConnectorError("Pass the approvalId from the pending-approvals lookup.");
    const decision = String(args.decision || "").toLowerCase();
    if (!["approved", "rejected"].includes(decision)) throw new ConnectorError("The decision must be approved or rejected.");
    const me = await currentUserSysId(ctx);
    const rows = await table(ctx, "sysapproval_approver", { query: `sys_id=${id}^approver=${me}^state=requested`, fields: "sys_id,sysapproval", limit: 1, action: "approval check" });
    if (!rows.length) throw new ConnectorError("That approval is not waiting on you (it may already be decided).");
    await snCall(ctx, `/api/now/table/sysapproval_approver/${id}`, {
      method: "PATCH",
      query: { sysparm_fields: "sys_id" },
      body: { state: decision, comments: clip(args.comment, 2000) || undefined },
      action: "approval decision",
    });
    return { decided: decision, record: rows[0].sysapproval, url: recordUrl(ctx, "sysapproval_approver", id) };
  }

  // ------------------------------------------
  // 자산 · CMDB
  // ------------------------------------------
  const ASSET_FIELDS = "sys_id,display_name,asset_tag,serial_number,model_category,model,install_status,assigned_to,warranty_expiration,purchase_date,due_in,cost_center,location";

  function toAsset(ctx, a) {
    return {
      name: a.display_name,
      assetTag: a.asset_tag,
      serialNumber: a.serial_number,
      model: a.model || null,
      category: a.model_category || null,
      status: a.install_status,
      assignedTo: a.assigned_to || null,
      warrantyExpires: a.warranty_expiration || null,
      purchased: a.purchase_date || null,
      dueIn: a.due_in || null,
      costCenter: a.cost_center || null,
      location: a.location || null,
      url: recordUrl(ctx, "alm_asset", a.sys_id),
    };
  }

  async function assetDetails(ctx, args) {
    const text = q(args.asset);
    if (!text) throw new ConnectorError("Say which asset — an asset tag, serial number or name.");
    const filters = [`asset_tag=${text}^ORserial_number=${text}^ORdisplay_nameLIKE${text}`];
    if (ctx.config.restrictToRequester !== false) filters.push(`assigned_to=${await currentUserSysId(ctx)}`);
    const rows = await table(ctx, "alm_asset", { query: filters.join("^"), fields: ASSET_FIELDS, limit: 5, action: "asset lookup" });
    if (!rows.length) throw new ConnectorError(`No asset matching "${clip(args.asset, 40)}"${ctx.config.restrictToRequester !== false ? " is assigned to you" : ""}.`);
    return { count: rows.length, assets: rows.map((a) => toAsset(ctx, a)) };
  }

  async function assetsDue(ctx, args) {
    const what = ["warranty", "refresh"].includes(args.what) ? args.what : "warranty";
    const days = Math.max(1, Math.min(Number(args.within_days) || 60, 730));
    const field = what === "warranty" ? "warranty_expiration" : "due_in";
    const filters = [`${field}ISNOTEMPTY`, `${field}<=javascript:gs.daysAgoEnd(-${days})`, "install_status!=7"];
    if (args.mine === true) filters.push(`assigned_to=${await currentUserSysId(ctx)}`);
    const rows = await table(ctx, "alm_asset", {
      query: `${filters.join("^")}^ORDERBY${field}`,
      fields: `${ASSET_FIELDS},assigned_to.email`,
      limit: limitArg(args.limit, 25, 100),
      action: "asset due lookup",
    });
    return {
      what,
      withinDays: days,
      count: rows.length,
      assets: rows.map((a) => ({ ...toAsset(ctx, a), ownerEmail: a["assigned_to.email"] || null })),
      ownerEmails: [...new Set(rows.map((a) => a["assigned_to.email"]).filter(Boolean))],
    };
  }

  async function lookupCi(ctx, args) {
    const text = q(args.query);
    if (!text) throw new ConnectorError("Say which configuration item to look for.");
    // 테이블 이름을 모델이 정하게 두면 CMDB 조회인 척 sys_user·incident·HR 케이스를 읽어 올 수 있다.
    // 형식 검사만으로는 부족하다 — 실제로 CMDB 인 이름만 받는다.
    const tableName = q(args.ci_class) || "cmdb_ci";
    if (!/^cmdb_ci[a-z0-9_]{0,50}$/.test(tableName)) {
      throw new ConnectorError(`"${clip(args.ci_class, 40)}" is not a CMDB class. Use cmdb_ci, or a class under it such as cmdb_ci_server.`);
    }
    const rows = await table(ctx, tableName, {
      query: `nameLIKE${text}^ORasset_tagLIKE${text}^ORserial_numberLIKE${text}`,
      fields: "sys_id,name,sys_class_name,operational_status,install_status,support_group,assigned_to,location,short_description",
      limit: limitArg(args.limit, 10, 50),
      action: "CMDB lookup",
    });
    return {
      count: rows.length,
      items: rows.map((r) => ({
        name: r.name,
        class: r.sys_class_name,
        operationalStatus: r.operational_status,
        installStatus: r.install_status,
        supportGroup: r.support_group || null,
        assignedTo: r.assigned_to || null,
        location: r.location || null,
        description: clip(r.short_description, 400),
        url: recordUrl(ctx, tableName, r.sys_id),
      })),
    };
  }

  /**
   * 태그·시리얼로 자산을 찾는다.
   * 연결의 "본인 것만" 설정은 읽기(assetDetails)뿐 아니라 여기서도 지켜야 한다 —
   * 안 그러면 누구든 남의 장비를 반납 처리하거나 소유자를 바꿀 수 있다.
   */
  async function findAssetByTag(ctx, tag) {
    const text = q(tag);
    const mine = ctx.config.restrictToRequester !== false;
    const filters = [`asset_tag=${text}^ORserial_number=${text}`];
    if (mine) filters.push(`assigned_to=${await currentUserSysId(ctx)}`);
    const rows = await table(ctx, "alm_asset", { query: filters.join("^"), fields: "sys_id,asset_tag,display_name", limit: 1, displayValue: false, action: "asset lookup" });
    if (!rows.length) {
      throw new ConnectorError(`No asset with tag or serial "${clip(tag, 40)}"${mine ? " is assigned to you" : ""}.`);
    }
    return rows[0];
  }

  async function updateAssetOwner(ctx, args) {
    const asset = await findAssetByTag(ctx, args.asset_tag);
    const email = q(args.owner_email).toLowerCase();
    const users = await table(ctx, "sys_user", { query: `email=${email}^active=true`, fields: "sys_id,name", limit: 1, displayValue: false, action: "user lookup" });
    if (!users.length) throw new ConnectorError(`No active ServiceNow user has the email ${clip(args.owner_email, 60)}.`);
    await snCall(ctx, `/api/now/table/alm_asset/${asset.sys_id}`, {
      method: "PATCH",
      query: { sysparm_fields: "sys_id" },
      body: { assigned_to: users[0].sys_id },
      action: "asset owner update",
    });
    return { updated: true, assetTag: asset.asset_tag, owner: users[0].name, url: recordUrl(ctx, "alm_asset", asset.sys_id) };
  }

  async function retireAsset(ctx, args) {
    const asset = await findAssetByTag(ctx, args.asset_tag);
    await snCall(ctx, `/api/now/table/alm_asset/${asset.sys_id}`, {
      method: "PATCH",
      query: { sysparm_fields: "sys_id" },
      body: { install_status: "7", substatus: "disposed", comments: clip(args.reason, 1000) || undefined },
      action: "asset retirement",
    });
    return { retired: true, assetTag: asset.asset_tag, name: asset.display_name, url: recordUrl(ctx, "alm_asset", asset.sys_id) };
  }

  // ------------------------------------------
  // 변경 · 문제
  // ------------------------------------------
  const CHANGE_FIELDS = "sys_id,number,short_description,state,type,risk,start_date,end_date,assignment_group,assigned_to,cab_required,sys_updated_on";

  function toChange(ctx, r) {
    return {
      number: r.number,
      title: r.short_description,
      state: r.state,
      stateCode: CHANGE_STATES[String(r.state)] || undefined,
      type: r.type,
      risk: r.risk,
      plannedStart: r.start_date || null,
      plannedEnd: r.end_date || null,
      assignmentGroup: r.assignment_group || null,
      assignedTo: r.assigned_to || null,
      url: recordUrl(ctx, "change_request", r.sys_id),
    };
  }

  async function searchChanges(ctx, args) {
    const filters = [];
    if (args.number) filters.push(`number=${q(args.number).toUpperCase()}`);
    if (args.query) filters.push(`short_descriptionLIKE${q(args.query)}`);
    const state = await resolveState(ctx, "change_request", args.state);
    if (state.value) filters.push(`state=${state.value}`);
    if (state.activeOnly) filters.push("active=true");
    if (args.mine === true) filters.push(`assigned_to=${await currentUserSysId(ctx)}`);
    if (args.window_days) {
      const days = Math.max(1, Math.min(Number(args.window_days) || 7, 180));
      filters.push(`start_date<=javascript:gs.daysAgoEnd(-${days})^end_date>=javascript:gs.daysAgoStart(0)`);
    }
    const rows = await table(ctx, "change_request", {
      query: `${filters.join("^") || "active=true"}^ORDERBYstart_date`,
      fields: CHANGE_FIELDS,
      limit: limitArg(args.limit, 15, 50),
      action: "change lookup",
    });
    const result = { count: rows.length, changes: rows.map((r) => toChange(ctx, r)) };
    if (state.label) result.state = state.label;
    // 0건일 때 "이름을 잘못 썼나" 로 헤매지 않게, 무엇으로 걸렀는지 분명히 말해 준다
    if (!rows.length && state.label) {
      result.note = `The filter matched the "${state.label}" state, and there are no change requests in it right now — this is an empty result, not a spelling problem.`;
    }
    return result;
  }

  async function findRecord(ctx, tableName, number, fields) {
    const rows = await table(ctx, tableName, { query: `number=${q(number).toUpperCase()}`, fields, limit: 1, action: `${tableName} lookup` });
    if (!rows.length) throw new ConnectorError(`${String(number).toUpperCase()} was not found.`);
    return rows[0];
  }

  async function scheduleChange(ctx, args) {
    const record = await findRecord(ctx, "change_request", args.number, "sys_id,number,state");
    const start = toSnDateTime(args.start, "The planned start");
    const end = toSnDateTime(args.end, "The planned end");
    if (!start || !end) throw new ConnectorError("Both a planned start and a planned end are needed.");
    if (start >= end) throw new ConnectorError("The planned end must be after the planned start.");
    await snCall(ctx, `/api/now/table/change_request/${record.sys_id}`, {
      method: "PATCH",
      query: { sysparm_fields: "sys_id" },
      body: { start_date: start, end_date: end, work_notes: clip(args.note, 2000) || undefined },
      action: "change scheduling",
    });
    return { scheduled: true, number: record.number, start, end, url: recordUrl(ctx, "change_request", record.sys_id) };
  }

  async function createChangeFromIncident(ctx, args) {
    const incident = await findRecord(ctx, "incident", args.incident_number, "sys_id,number,short_description,description,assignment_group,cmdb_ci");
    const { data } = await snCall(ctx, "/api/now/table/change_request", {
      method: "POST",
      query: { sysparm_display_value: true, sysparm_exclude_reference_link: true, sysparm_fields: "sys_id,number,state" },
      body: {
        type: ["standard", "normal", "emergency"].includes(String(args.type)) ? String(args.type) : "normal",
        short_description: clip(args.short_description, 160) || `Change for ${incident.number}: ${clip(incident.short_description, 120)}`,
        description: `${clip(args.description || incident.description || "", 4000)}\n\nRaised from incident ${incident.number} through Haegom${ctx.user ? ` by ${ctx.user.displayName}` : ""}.`,
        justification: clip(args.justification, 2000) || `Incident ${incident.number}`,
        assignment_group: incident.assignment_group || undefined,
        cmdb_ci: incident.cmdb_ci || undefined,
      },
      action: "change creation",
    });
    const record = (data && data.result) || {};
    // 원래 인시던트에도 흔적을 남긴다
    await snCall(ctx, `/api/now/table/incident/${incident.sys_id}`, {
      method: "PATCH",
      query: { sysparm_fields: "sys_id" },
      body: { work_notes: `Change ${record.number} raised from this incident (via Haegom).` },
      action: "incident work note",
    }).catch(() => {});
    return { created: true, number: record.number, from: incident.number, state: record.state, url: recordUrl(ctx, "change_request", record.sys_id) };
  }

  async function createProblemFromIncident(ctx, args) {
    const incident = await findRecord(ctx, "incident", args.incident_number, "sys_id,number,short_description,description,assignment_group,cmdb_ci");
    const { data } = await snCall(ctx, "/api/now/table/problem", {
      method: "POST",
      query: { sysparm_display_value: true, sysparm_exclude_reference_link: true, sysparm_fields: "sys_id,number,state" },
      body: {
        short_description: clip(args.short_description, 160) || `Problem behind ${incident.number}: ${clip(incident.short_description, 120)}`,
        description: `${clip(args.description || incident.description || "", 4000)}\n\nRaised from incident ${incident.number} through Haegom${ctx.user ? ` by ${ctx.user.displayName}` : ""}.`,
        assignment_group: incident.assignment_group || undefined,
        cmdb_ci: incident.cmdb_ci || undefined,
      },
      action: "problem creation",
    });
    const record = (data && data.result) || {};
    await snCall(ctx, `/api/now/table/incident/${incident.sys_id}`, {
      method: "PATCH",
      query: { sysparm_fields: "sys_id" },
      body: { problem_id: record.sys_id || undefined, work_notes: `Problem ${record.number} raised from this incident (via Haegom).` },
      action: "incident link",
    }).catch(() => {});
    return { created: true, number: record.number, from: incident.number, url: recordUrl(ctx, "problem", record.sys_id) };
  }

  async function getProblem(ctx, args) {
    const record = await findRecord(ctx, "problem", args.number, "sys_id,number,short_description,description,state,cause_notes,fix_notes,assignment_group,assigned_to,opened_at,sys_updated_on");
    const related = await table(ctx, "incident", {
      query: `problem_id.number=${q(args.number).toUpperCase()}`,
      fields: "number,short_description,state",
      limit: 20,
      action: "related incident lookup",
    }).catch(() => []);
    return {
      number: record.number,
      title: record.short_description,
      description: clip(record.description, 2000),
      state: record.state,
      cause: clip(record.cause_notes, 2000) || null,
      fix: clip(record.fix_notes, 2000) || null,
      assignmentGroup: record.assignment_group || null,
      assignedTo: record.assigned_to || null,
      opened: record.opened_at,
      updated: record.sys_updated_on,
      relatedIncidents: related.map((r) => ({ number: r.number, title: r.short_description, state: r.state })),
      url: recordUrl(ctx, "problem", record.sys_id),
    };
  }

  // ------------------------------------------
  // 지식 문서 (포털 위젯용 읽기 전용 집계)
  // ------------------------------------------
  const KB_FIELDS = "sys_id,number,short_description,kb_category,kb_knowledge_base,author,sys_view_count,sys_updated_on";

  function articleUrl(ctx, record) {
    return record.number ? `${base(ctx)}/kb_view.do?sysparm_article=${encodeURIComponent(record.number)}` : recordUrl(ctx, "kb_knowledge", record.sys_id);
  }

  async function publishedArticles(ctx, { orderBy, limit, extraQuery = "" }) {
    const query = `workflow_state=published${extraQuery}^ORDERBYDESC${orderBy}`;
    try {
      return await table(ctx, "kb_knowledge", { query, fields: KB_FIELDS, limit, action: "knowledge lookup" });
    } catch (err) {
      // 인스턴스에 따라 조회수 필드가 없다 → 최근 수정 순으로
      if (err.status !== 400 || orderBy === "sys_updated_on") throw err;
      return table(ctx, "kb_knowledge", {
        query: `workflow_state=published${extraQuery}^ORDERBYDESCsys_updated_on`,
        fields: KB_FIELDS,
        limit,
        action: "knowledge lookup",
      });
    }
  }

  async function popularKnowledge(ctx, args) {
    const limit = limitArg(args.limit, 5, 20);
    const extraQuery = args.category ? `^kb_category.nameLIKE${q(args.category)}` : "";
    const rows = await publishedArticles(ctx, { orderBy: "sys_view_count", limit, extraQuery });
    return {
      count: rows.length,
      articles: rows.map((r) => ({
        number: r.number,
        title: r.short_description,
        category: r.kb_category || r.kb_knowledge_base || null,
        views: Number(r.sys_view_count) || 0,
        author: r.author || null,
        updated: r.sys_updated_on,
        url: articleUrl(ctx, r),
      })),
    };
  }

  async function knowledgeAuthors(ctx, args) {
    const limit = limitArg(args.limit, 5, 20);
    // Table API 에는 group by 가 없어서 최근 공개 문서를 모아 이쪽에서 센다
    const rows = await publishedArticles(ctx, { orderBy: "sys_updated_on", limit: 200 });
    const byAuthor = new Map();
    for (const r of rows) {
      const name = String(r.author || "").trim();
      if (!name) continue;
      const entry = byAuthor.get(name) || { name, articles: 0, views: 0, latest: null, latestTitle: null };
      entry.articles += 1;
      entry.views += Number(r.sys_view_count) || 0;
      if (!entry.latest || String(r.sys_updated_on) > entry.latest) {
        entry.latest = r.sys_updated_on;
        entry.latestTitle = r.short_description;
      }
      byAuthor.set(name, entry);
    }
    const authors = [...byAuthor.values()]
      .sort((a, b) => b.articles - a.articles || b.views - a.views)
      .slice(0, limit);
    return { count: authors.length, sampled: rows.length, authors };
  }

  // ------------------------------------------
  // 액션 정의
  // ------------------------------------------
  const GROUP_PARAM = { type: "string", description: "Assignment group name (leave empty for the groups the person belongs to)" };

  return [
    // ---- 지식 문서 ----
    {
      name: "popular_knowledge",
      label: "List popular knowledge articles",
      risk: "read",
      internalKnowledge: true,
      description: "List the most-read published knowledge articles, newest-updated first when the instance does not track views.",
      parameters: {
        type: "object",
        properties: {
          category: { type: "string", description: "Only articles in this knowledge category" },
          limit: { type: "integer", description: "How many articles (1-20, default 5)" },
        },
      },
      run: popularKnowledge,
    },
    {
      name: "knowledge_authors",
      label: "List knowledge article authors",
      risk: "read",
      description: "List the people who write the most published knowledge articles, with how many articles each of them owns.",
      parameters: { type: "object", properties: { limit: { type: "integer", description: "How many authors (1-20, default 5)" } } },
      run: knowledgeAuthors,
    },
    // ---- 티켓 라이프사이클 ----
    {
      name: "resolve_ticket",
      label: "Resolve an incident",
      risk: "write",
      description: "Mark an incident as resolved with resolution notes. Only for an incident the person raised or is assigned.",
      parameters: {
        type: "object",
        properties: {
          number: NUMBER_PARAM,
          resolution_notes: { type: "string", description: "What the fix was — this is what the requester reads" },
          close_code: { type: "string", description: "Close code, e.g. Solved (Permanently)" },
        },
        required: ["number", "resolution_notes"],
      },
      summarize: (args) => `Resolve ${String(args.number || "").toUpperCase()}`,
      run: resolveTicket,
    },
    {
      name: "reopen_ticket",
      label: "Reopen an incident",
      risk: "write",
      description: "Reopen an incident that was resolved or closed too early, with a reason.",
      parameters: { type: "object", properties: { number: NUMBER_PARAM, reason: { type: "string", description: "Why it is being reopened" } }, required: ["number", "reason"] },
      summarize: (args) => `Reopen ${String(args.number || "").toUpperCase()}`,
      run: reopenTicket,
    },
    {
      name: "update_ticket",
      label: "Update ticket fields",
      risk: "write",
      description: "Change the summary, description, urgency, impact, category or assignment group of a ticket, or add a work note.",
      parameters: {
        type: "object",
        properties: {
          number: NUMBER_PARAM,
          short_description: { type: "string", description: "New one-line summary" },
          description: { type: "string", description: "New details" },
          urgency: { type: "string", enum: ["1", "2", "3"], description: "1 high, 2 medium, 3 low" },
          impact: { type: "string", enum: ["1", "2", "3"], description: "1 high, 2 medium, 3 low" },
          category: { type: "string", description: "Category" },
          subcategory: { type: "string", description: "Subcategory" },
          assignment_group: { type: "string", description: "Assignment group name" },
          work_notes: { type: "string", description: "Internal work note (not shown to the requester)" },
        },
        required: ["number"],
      },
      summarize: (args) => `Update ${String(args.number || "").toUpperCase()}`,
      run: updateTicket,
    },
    {
      name: "assigned_to_me",
      label: "Incidents assigned to me",
      risk: "read",
      description: "List the incidents assigned to the current user as an agent (not the ones they raised).",
      parameters: {
        type: "object",
        properties: { status: { type: "string", enum: ["open", "all"], description: "Default open" }, limit: { type: "integer", description: "Maximum (1-50, default 10)" } },
      },
      cards: cards.listCards("tickets", cards.ticketCard),
      followUps: cards.FOLLOW_UPS.assigned,
      run: assignedToMe,
    },
    {
      name: "group_tickets",
      label: "An assignment group's queue",
      risk: "read",
      description:
        "List everything sitting in an assignment group's queue — incidents, requested items (RITM), catalog tasks, changes and problems. " +
        "Use this whenever someone asks what work, tasks or tickets a team has. Give the group name to look at one specific team.",
      parameters: {
        type: "object",
        properties: {
          group: GROUP_PARAM,
          status: { type: "string", enum: ["open", "all"], description: "Default open" },
          unassigned: { type: "boolean", description: "Only work with nobody assigned" },
          state: { type: "string", description: "State by name or number, e.g. In Progress, On Hold, Resolved, or open for anything not closed" },
          limit: { type: "integer", description: "Maximum (1-50, default 15)" },
        },
      },
      cards: cards.listCards("tickets", cards.ticketCard),
      followUps: cards.FOLLOW_UPS.assigned,
      run: myGroupTickets,
    },
    {
      name: "my_groups",
      label: "My assignment groups",
      risk: "read",
      description: "List the ServiceNow assignment groups the current user belongs to.",
      parameters: { type: "object", properties: {} },
      run: myGroups,
    },
    {
      name: "who_to_contact",
      label: "Who to contact about something",
      risk: "read",
      description:
        "Find who to go to about a team or topic — for example \"who is in the infra team\" or \"who do I ask about VPN\". " +
        "Use this whenever someone asks who to contact, who is in a team, or who owns something. " +
        "It answers differently for IT staff and for everyone else, and its note says how to word the reply.",
      parameters: {
        type: "object",
        properties: { team: { type: "string", description: "Team or assignment group name, e.g. Infrastructure" } },
        required: ["team"],
      },
      // 담당자에게는 사람 카드, 그 밖에는 팀 창구 카드 한 장 — 사람 이름은 실리지 않는다
      cards: (result) => {
        if (!result || !result.team) return [];
        if (result.audience === "staff") return (result.team.members || []).slice(0, 8).map(cards.personCard).filter(Boolean);
        return [cards.teamContactCard(result.team)].filter(Boolean);
      },
      run: whoToContact,
    },
    {
      name: "group_members",
      label: "Assignment group members",
      risk: "read",
      description:
        "List the members of an assignment group with their email addresses. For IT staff only — " +
        "for everyone else it returns the team's contact route instead, and the note says how to answer.",
      parameters: { type: "object", properties: { group: { type: "string", description: "Group name" }, limit: { type: "integer", description: "Maximum (1-100, default 25)" } }, required: ["group"] },
      cards: (result) => (result && result.members ? result.members.slice(0, 8).map(cards.personCard).filter(Boolean) : []),
      run: groupMembers,
    },
    {
      name: "search_incidents",
      label: "Search incidents",
      risk: "read",
      description: "Find incidents by words in the summary or description, with optional state, priority and age filters.",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string", description: "Words to look for" },
          state: { type: "string", description: "State by name or number, e.g. New, In Progress, On Hold, Resolved, Closed" },
          priority: { type: "string", description: "Priority value, e.g. 1" },
          open_only: { type: "boolean", description: "Default true" },
          days: { type: "integer", description: "Only incidents opened within this many days" },
          limit: { type: "integer", description: "Maximum (1-50, default 10)" },
        },
      },
      cards: cards.listCards("tickets", cards.ticketCard),
      followUps: cards.FOLLOW_UPS.assigned,
      run: searchIncidents,
    },
    {
      name: "stale_tickets",
      label: "Tickets with no recent update",
      risk: "read",
      description: "Find open work — incidents, requested items, catalog tasks — that has not been updated for a number of days, with the assignees' email addresses, for nudges and backlog reviews.",
      parameters: {
        type: "object",
        properties: {
          days: { type: "integer", description: "Untouched for at least this many days (default 3)" },
          group: GROUP_PARAM,
          mine: { type: "boolean", description: "Limit to the current user's groups (default true; ignored when a group is named)" },
          limit: { type: "integer", description: "Maximum (1-100, default 25)" },
        },
      },
      cards: cards.listCards("tickets", cards.ticketCard),
      run: staleTickets,
    },
    {
      name: "my_approvals",
      label: "Approvals waiting for me",
      risk: "read",
      description: "List the ServiceNow approvals waiting on the current user, whatever kind of record they are for.",
      parameters: { type: "object", properties: { limit: { type: "integer", description: "Maximum (1-50, default 15)" } } },
      cards: cards.listCards("approvals", cards.approvalCard),
      followUps: cards.FOLLOW_UPS.approvals,
      run: myApprovals,
    },
    {
      name: "decide_approval",
      label: "Approve or reject",
      risk: "write",
      description: "Approve or reject one approval that is waiting on the current user. Use the approvalId from the pending-approvals lookup.",
      parameters: {
        type: "object",
        properties: {
          approval_id: { type: "string", description: "approvalId from the pending-approvals lookup" },
          decision: { type: "string", enum: ["approved", "rejected"], description: "What to do" },
          comment: { type: "string", description: "Optional note recorded with the decision" },
        },
        required: ["approval_id", "decision"],
      },
      summarize: (args) => `${args.decision === "rejected" ? "Reject" : "Approve"} a pending approval`,
      run: decideApproval,
    },

    // ---- 자산 · CMDB ----
    {
      name: "asset_details",
      label: "Asset details",
      risk: "read",
      description: "Look up one asset by tag, serial number or name — status, model, warranty end, purchase date and refresh date.",
      parameters: { type: "object", properties: { asset: { type: "string", description: "Asset tag, serial number or name" } }, required: ["asset"] },
      cards: cards.listCards("assets", cards.assetCard),
      followUps: cards.FOLLOW_UPS.myAssets,
      run: assetDetails,
    },
    {
      name: "assets_due",
      label: "Assets coming due",
      risk: "read",
      description: "List assets whose warranty ends, or that are due for refresh, within a number of days — with the owners' email addresses.",
      parameters: {
        type: "object",
        properties: {
          what: { type: "string", enum: ["warranty", "refresh"], description: "Which date to look at (default warranty)" },
          within_days: { type: "integer", description: "How far ahead to look (default 60)" },
          mine: { type: "boolean", description: "Only the current user's own assets" },
          limit: { type: "integer", description: "Maximum (1-100, default 25)" },
        },
      },
      cards: cards.listCards("assets", cards.assetCard),
      run: assetsDue,
    },
    {
      name: "lookup_ci",
      label: "Look up a configuration item",
      risk: "read",
      description: "Find configuration items in the CMDB by name, asset tag or serial number, with their support group and status.",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string", description: "Name or tag to look for" },
          ci_class: { type: "string", description: "CMDB class to search — must start with cmdb_ci, e.g. cmdb_ci_server (default cmdb_ci)" },
          limit: { type: "integer", description: "Maximum (1-50, default 10)" },
        },
        required: ["query"],
      },
      run: lookupCi,
    },
    {
      name: "update_asset_owner",
      label: "Change who an asset belongs to",
      risk: "write",
      description: "Set the person an asset is assigned to, by their email address.",
      parameters: {
        type: "object",
        properties: { asset_tag: { type: "string", description: "Asset tag or serial number" }, owner_email: { type: "string", description: "New owner's work email" } },
        required: ["asset_tag", "owner_email"],
      },
      summarize: (args) => `Assign ${args.asset_tag} to ${args.owner_email}`,
      run: updateAssetOwner,
    },
    {
      name: "retire_asset",
      label: "Retire an asset",
      risk: "write",
      description: "Mark an asset as retired and disposed. Use when a device is being taken out of service for good.",
      parameters: {
        type: "object",
        properties: { asset_tag: { type: "string", description: "Asset tag or serial number" }, reason: { type: "string", description: "Why it is being retired" } },
        required: ["asset_tag"],
      },
      summarize: (args) => `Retire asset ${args.asset_tag}`,
      run: retireAsset,
    },

    // ---- 변경 · 문제 ----
    {
      name: "search_changes",
      label: "Find change requests",
      risk: "read",
      description: "Find change requests — by number, by words, by state, the ones assigned to the current user, or everything scheduled in the next N days.",
      parameters: {
        type: "object",
        properties: {
          number: { type: "string", description: "Change number, e.g. CHG0030001" },
          query: { type: "string", description: "Words in the summary" },
          state: {
            type: "string",
            description: "State by name or number — New, Assess, Authorize, Scheduled, Implement, Review, Closed, Cancelled — or open for anything still active. Names are matched against this instance's own state list.",
          },
          mine: { type: "boolean", description: "Only changes assigned to the current user" },
          window_days: { type: "integer", description: "Changes whose window falls within this many days from now" },
          limit: { type: "integer", description: "Maximum (1-50, default 15)" },
        },
      },
      cards: cards.listCards("changes", cards.changeCard),
      run: searchChanges,
    },
    {
      name: "schedule_change",
      label: "Set a change window",
      risk: "write",
      description: "Set the planned start and end of an approved change request.",
      parameters: {
        type: "object",
        properties: {
          number: { type: "string", description: "Change number, e.g. CHG0030001" },
          start: { type: "string", description: "Planned start, e.g. 2026-03-01 22:00" },
          end: { type: "string", description: "Planned end" },
          note: { type: "string", description: "Optional work note" },
        },
        required: ["number", "start", "end"],
      },
      summarize: (args) => `Schedule ${String(args.number || "").toUpperCase()} for ${args.start} – ${args.end}`,
      run: scheduleChange,
    },
    {
      name: "create_change_from_incident",
      label: "Raise a change from an incident",
      risk: "write",
      description: "Create a change request off the back of an incident, carrying over its summary, group and configuration item, and note it on the incident.",
      parameters: {
        type: "object",
        properties: {
          incident_number: { type: "string", description: "Incident number, e.g. INC0012345" },
          type: { type: "string", enum: ["standard", "normal", "emergency"], description: "Change type (default normal)" },
          short_description: { type: "string", description: "Summary for the change (defaults to the incident's)" },
          description: { type: "string", description: "What will be changed" },
          justification: { type: "string", description: "Why it is needed" },
        },
        required: ["incident_number"],
      },
      summarize: (args) => `Raise a change from ${String(args.incident_number || "").toUpperCase()}`,
      run: createChangeFromIncident,
    },
    {
      name: "create_problem_from_incident",
      label: "Raise a problem from an incident",
      risk: "write",
      description: "Create a problem record for the underlying cause of an incident and link the incident to it.",
      parameters: {
        type: "object",
        properties: {
          incident_number: { type: "string", description: "Incident number, e.g. INC0012345" },
          short_description: { type: "string", description: "Summary for the problem (defaults to the incident's)" },
          description: { type: "string", description: "What is suspected" },
        },
        required: ["incident_number"],
      },
      summarize: (args) => `Raise a problem from ${String(args.incident_number || "").toUpperCase()}`,
      run: createProblemFromIncident,
    },
    {
      name: "get_problem",
      label: "Problem details",
      risk: "read",
      description: "Get a problem record with its cause and fix notes and the incidents linked to it.",
      parameters: { type: "object", properties: { number: { type: "string", description: "Problem number, e.g. PRB0040001" } }, required: ["number"] },
      run: getProblem,
    },
  ];
};
