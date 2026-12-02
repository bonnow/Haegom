// ==========================================
// Jira — 상태 전환 · 담당자 · 큐 조회 · 기한/우선순위 정리
//   jira.js 의 도우미를 받아 액션 배열을 만든다. Cloud(REST v3)·Data Center(REST v2) 모두 같은 경로를 쓴다.
// ==========================================
const { ConnectorError, clip } = require("../http");
const cards = require("./jiraCards");
const { limitArg } = require("./common");

const MAX_BULK = 20;

module.exports = function buildActions(h) {
  const { jiraCall, api, isCloud, search, validKey, currentUserRef, issueUrl, jqlString } = h;

  /** 이메일 → Cloud accountId / DC user name */
  async function userRef(ctx, email) {
    const text = String(email || "").trim();
    if (!text) throw new ConnectorError("Give the person's work email.");
    if (isCloud(ctx)) {
      const { data } = await jiraCall(ctx, `${api(ctx)}/user/search`, { query: { query: text, maxResults: 5 }, action: "user lookup" });
      const list = Array.isArray(data) ? data : [];
      const match = list.find((u) => (u.emailAddress || "").toLowerCase() === text.toLowerCase()) || list[0];
      if (!match) throw new ConnectorError(`No Jira user was found for ${clip(text, 60)}.`);
      return { ref: match.accountId, name: match.displayName, field: { accountId: match.accountId } };
    }
    const { data } = await jiraCall(ctx, `${api(ctx)}/user/search`, { query: { username: text, maxResults: 5 }, action: "user lookup" });
    const match = Array.isArray(data) ? data[0] : null;
    if (!match) throw new ConnectorError(`No Jira user was found for ${clip(text, 60)}.`);
    const name = match.name || match.key;
    return { ref: name, name: match.displayName || name, field: { name } };
  }

  function keyList(value, label) {
    const raw = Array.isArray(value) ? value : String(value || "").split(/[,\s]+/);
    const keys = [...new Set(raw.map((k) => String(k || "").trim().toUpperCase()).filter(Boolean))];
    if (!keys.length) throw new ConnectorError(`${label} — give at least one issue key.`);
    if (keys.length > MAX_BULK) throw new ConnectorError(`That is ${keys.length} issues — ${MAX_BULK} at a time is the limit.`);
    return keys.map(validKey);
  }

  /** 여러 이슈에 같은 변경을 적용하고 결과를 모은다 (반복문이 아니라 상한이 있는 일괄 처리) */
  async function applyToEach(keys, fn) {
    const updated = [];
    const failed = [];
    for (const key of keys) {
      try {
        await fn(key);
        updated.push(key);
      } catch (err) {
        failed.push({ key, error: err.message });
      }
    }
    if (!updated.length) throw new ConnectorError(`Nothing could be updated — ${failed.slice(0, 3).map((f) => `${f.key}: ${f.error}`).join("; ")}`);
    return { updated, failed };
  }

  // ------------------------------------------
  // 상태 · 담당자
  // ------------------------------------------
  async function listTransitions(ctx, args) {
    const key = validKey(args.key);
    const { data } = await jiraCall(ctx, `${api(ctx)}/issue/${encodeURIComponent(key)}/transitions`, { action: "transition lookup" });
    return {
      key,
      transitions: (data.transitions || []).map((t) => ({ id: t.id, name: t.name, to: t.to && t.to.name })),
      url: issueUrl(ctx, key),
    };
  }

  async function updateStatus(ctx, args) {
    const key = validKey(args.key);
    const wanted = String(args.status || "").trim().toLowerCase();
    if (!wanted) throw new ConnectorError("Say which status to move it to.");
    const { data } = await jiraCall(ctx, `${api(ctx)}/issue/${encodeURIComponent(key)}/transitions`, { action: "transition lookup" });
    const transitions = data.transitions || [];
    const match =
      transitions.find((t) => String(t.name).toLowerCase() === wanted) ||
      transitions.find((t) => t.to && String(t.to.name).toLowerCase() === wanted) ||
      transitions.find((t) => String(t.name).toLowerCase().includes(wanted));
    if (!match) {
      throw new ConnectorError(`${key} cannot move to "${clip(args.status, 40)}" from where it is. Available: ${transitions.map((t) => t.name).join(", ") || "none"}.`);
    }
    await jiraCall(ctx, `${api(ctx)}/issue/${encodeURIComponent(key)}/transitions`, {
      method: "POST",
      body: { transition: { id: match.id } },
      action: "status change",
    });
    return { updated: true, key, status: (match.to && match.to.name) || match.name, url: issueUrl(ctx, key) };
  }

  async function assignIssue(ctx, args) {
    const keys = keyList(args.keys || args.key, "Assign");
    const person = await userRef(ctx, args.assignee_email);
    const outcome = await applyToEach(keys, (key) =>
      jiraCall(ctx, `${api(ctx)}/issue/${encodeURIComponent(key)}/assignee`, { method: "PUT", body: person.field, action: "assignment" })
    );
    return { ...outcome, assignee: person.name, urls: outcome.updated.map((k) => issueUrl(ctx, k)) };
  }

  // ------------------------------------------
  // 큐 조회
  // ------------------------------------------
  function projectClause(project) {
    const value = String(project || "").trim();
    return value ? `project = ${jqlString(value.toUpperCase())} AND ` : "";
  }

  async function myTasks(ctx, args) {
    const ref = await currentUserRef(ctx);
    const limit = limitArg(args.limit, 15, 50);
    const scope = ["overdue", "due_soon", "recent", "all"].includes(args.scope) ? args.scope : "all";
    const base = `assignee = ${jqlString(ref)} AND statusCategory != Done`;
    const clause =
      scope === "overdue"
        ? `${base} AND duedate < startOfDay() ORDER BY duedate ASC`
        : scope === "due_soon"
          ? `${base} AND duedate >= startOfDay() AND duedate <= endOfWeek() ORDER BY duedate ASC`
          : scope === "recent"
            ? `${base} AND updated >= -7d ORDER BY updated DESC`
            : `${base} ORDER BY duedate ASC, updated DESC`;
    const issues = await search(ctx, clause, limit);
    return { scope, count: issues.length, issues };
  }

  async function unassignedIssues(ctx, args) {
    const limit = limitArg(args.limit, 15, 50);
    const jql = `${projectClause(args.project)}assignee IS EMPTY AND statusCategory != Done ORDER BY created DESC`;
    const issues = await search(ctx, jql, limit);
    return { count: issues.length, issues };
  }

  async function epicIssues(ctx, args) {
    const epic = validKey(args.epic_key);
    const limit = limitArg(args.limit, 25, 50);
    // Cloud 는 parent, 예전 DC 는 "Epic Link" — 둘 다 시도한다
    let issues = await search(ctx, `parent = ${jqlString(epic)} ORDER BY status ASC`, limit).catch(() => null);
    if (!issues || !issues.length) {
      issues = await search(ctx, `"Epic Link" = ${jqlString(epic)} ORDER BY status ASC`, limit).catch(() => []);
    }
    return { epic, count: issues.length, issues };
  }

  async function openEpics(ctx, args) {
    const limit = limitArg(args.limit, 20, 50);
    const mine = args.mine === true ? `assignee = ${jqlString(await currentUserRef(ctx))} AND ` : "";
    const jql = `${projectClause(args.project)}${mine}issuetype = Epic AND statusCategory != Done ORDER BY updated DESC`;
    const issues = await search(ctx, jql, limit);
    return { count: issues.length, issues };
  }

  async function sprintIssues(ctx, args) {
    const limit = limitArg(args.limit, 50, 100);
    const jql = `${projectClause(args.project)}sprint IN openSprints() ORDER BY status ASC`;
    const issues = await search(ctx, jql, limit);
    const byStatus = {};
    for (const issue of issues) byStatus[issue.status] = (byStatus[issue.status] || 0) + 1;
    const blocked = issues.filter((i) => /block|imped/i.test(`${i.status} ${i.priority}`));
    return { count: issues.length, byStatus, blocked: blocked.map((i) => ({ key: i.key, summary: i.summary, status: i.status })), issues };
  }

  async function staleIssues(ctx, args) {
    const days = Math.max(1, Math.min(Number(args.days) || 7, 180));
    const limit = limitArg(args.limit, 25, 100);
    const jql = `${projectClause(args.project)}statusCategory != Done AND updated <= -${days}d AND assignee IS NOT EMPTY ORDER BY updated ASC`;
    const issues = await search(ctx, jql, limit);
    // 알림을 보내려면 이메일이 필요하다 — 요약에는 표시 이름만 있어서 한 번 더 읽는다
    const emails = await assigneeEmails(ctx, issues.map((i) => i.key));
    return { days, count: issues.length, issues: issues.map((i) => ({ ...i, assigneeEmail: emails.byKey[i.key] || null })), assigneeEmails: emails.list };
  }

  async function assigneeEmails(ctx, keys) {
    const byKey = {};
    const list = new Set();
    for (const key of keys.slice(0, 50)) {
      try {
        const { data } = await jiraCall(ctx, `${api(ctx)}/issue/${encodeURIComponent(key)}`, { query: { fields: "assignee" }, action: "assignee lookup" });
        const email = data.fields && data.fields.assignee && data.fields.assignee.emailAddress;
        if (email) {
          byKey[key] = email;
          list.add(email);
        }
      } catch (e) {
        // 이메일이 가려진 사이트도 있다 — 없는 대로 둔다
      }
    }
    return { byKey, list: [...list] };
  }

  async function highSeverity(ctx, args) {
    const days = Math.max(1, Math.min(Number(args.days) || 7, 180));
    const limit = limitArg(args.limit, 25, 50);
    const priorities = (args.priorities || "Highest,High").split(",").map((p) => jqlString(p.trim())).filter(Boolean).join(", ");
    const jql = `${projectClause(args.project)}priority IN (${priorities}) AND created >= -${days}d ORDER BY created DESC`;
    const issues = await search(ctx, jql, limit);
    return { days, count: issues.length, issues };
  }

  async function issuesByKeyword(ctx, args) {
    const text = String(args.text || "").trim();
    if (!text) throw new ConnectorError("Give something to search for.");
    const limit = limitArg(args.limit, 15, 50);
    const jql = `${projectClause(args.project)}text ~ ${jqlString(text)} ORDER BY updated DESC`;
    const issues = await search(ctx, jql, limit);
    return { count: issues.length, issues };
  }

  // ------------------------------------------
  // 기한 · 우선순위
  // ------------------------------------------
  function isoDate(value, label) {
    const text = String(value || "").trim();
    if (!text) return undefined;
    const parsed = new Date(text.length <= 10 ? `${text}T00:00:00Z` : text);
    if (Number.isNaN(parsed.getTime())) throw new ConnectorError(`${label} is not a date I can read — use 2026-03-01.`);
    return parsed.toISOString().slice(0, 10);
  }

  async function updateDueDate(ctx, args) {
    const keys = keyList(args.keys || args.key, "Set a due date");
    const due = isoDate(args.due_date, "The due date");
    if (!due) throw new ConnectorError("Give the due date, e.g. 2026-03-01.");
    const outcome = await applyToEach(keys, (key) =>
      jiraCall(ctx, `${api(ctx)}/issue/${encodeURIComponent(key)}`, { method: "PUT", body: { fields: { duedate: due } }, action: "due date update" })
    );
    return { ...outcome, dueDate: due };
  }

  async function updatePriority(ctx, args) {
    const keys = keyList(args.keys || args.key, "Set a priority");
    const priority = String(args.priority || "").trim();
    if (!priority) throw new ConnectorError("Say which priority, e.g. High.");
    const outcome = await applyToEach(keys, (key) =>
      jiraCall(ctx, `${api(ctx)}/issue/${encodeURIComponent(key)}`, { method: "PUT", body: { fields: { priority: { name: priority } } }, action: "priority update" })
    );
    return { ...outcome, priority };
  }

  // ------------------------------------------
  // 액션 정의
  // ------------------------------------------
  const KEY_PARAM = { type: "string", description: "Issue key, e.g. OPS-123" };
  const KEYS_PARAM = { type: "string", description: `One issue key or several separated by commas (up to ${MAX_BULK})` };
  const PROJECT_PARAM = { type: "string", description: "Project key, e.g. OPS (leave empty for every project the account can see)" };

  return [
    {
      name: "list_transitions",
      label: "Where an issue can go next",
      risk: "read",
      description: "List the statuses an issue can move to from where it is now. Use this before changing a status if you are unsure of the wording.",
      parameters: { type: "object", properties: { key: KEY_PARAM }, required: ["key"] },
      run: listTransitions,
    },
    {
      name: "update_status",
      label: "Move an issue to another status",
      risk: "write",
      description: "Move one issue through its workflow, e.g. to In Progress or Done. The status must be one the issue can reach from where it is.",
      parameters: { type: "object", properties: { key: KEY_PARAM, status: { type: "string", description: "Status to move to, e.g. In Progress" } }, required: ["key", "status"] },
      summarize: (args) => `Move ${String(args.key || "").toUpperCase()} to ${args.status}`,
      run: updateStatus,
    },
    {
      name: "assign_issue",
      label: "Assign issues to someone",
      risk: "write",
      description: "Set the assignee of one or several issues, by the person's work email.",
      parameters: {
        type: "object",
        properties: { keys: KEYS_PARAM, assignee_email: { type: "string", description: "Assignee's work email" } },
        required: ["keys", "assignee_email"],
      },
      summarize: (args) => `Assign ${args.keys} to ${args.assignee_email}`,
      run: assignIssue,
    },
    {
      name: "my_tasks",
      label: "My Jira tasks",
      risk: "read",
      description: "List the issues assigned to the current user — everything, only overdue, only due this week, or only recently updated.",
      parameters: {
        type: "object",
        properties: {
          scope: { type: "string", enum: ["all", "overdue", "due_soon", "recent"], description: "Default all" },
          limit: { type: "integer", description: "Maximum (1-50, default 15)" },
        },
      },
      cards: cards.issueCards,
      followUps: cards.FOLLOW_UPS.issues,
      run: myTasks,
    },
    {
      name: "unassigned_issues",
      label: "Unassigned issues",
      risk: "read",
      description: "List open issues with nobody assigned, so they can be picked up.",
      parameters: { type: "object", properties: { project: PROJECT_PARAM, limit: { type: "integer", description: "Maximum (1-50, default 15)" } } },
      cards: cards.issueCards,
      followUps: cards.FOLLOW_UPS.queue,
      run: unassignedIssues,
    },
    {
      name: "epic_issues",
      label: "Issues under an epic",
      risk: "read",
      description: "List the issues that belong to one epic, with their status.",
      parameters: { type: "object", properties: { epic_key: { type: "string", description: "Epic key, e.g. OPS-10" }, limit: { type: "integer", description: "Maximum (1-50, default 25)" } }, required: ["epic_key"] },
      cards: cards.issueCards,
      run: epicIssues,
    },
    {
      name: "open_epics",
      label: "Open epics",
      risk: "read",
      description: "List epics that are still in progress, optionally only the ones assigned to the current user.",
      parameters: {
        type: "object",
        properties: { project: PROJECT_PARAM, mine: { type: "boolean", description: "Only epics assigned to the current user" }, limit: { type: "integer", description: "Maximum (1-50, default 20)" } },
      },
      run: openEpics,
    },
    {
      name: "sprint_issues",
      label: "What is in the open sprint",
      risk: "read",
      description: "List the issues in the currently open sprint with a count per status and anything that looks blocked.",
      parameters: { type: "object", properties: { project: PROJECT_PARAM, limit: { type: "integer", description: "Maximum (1-100, default 50)" } } },
      cards: cards.issueCards,
      followUps: cards.FOLLOW_UPS.queue,
      run: sprintIssues,
    },
    {
      name: "stale_issues",
      label: "Issues with no recent update",
      risk: "read",
      description: "Find open, assigned issues that have not been touched for a number of days, with the assignees' email addresses — for nudges.",
      parameters: {
        type: "object",
        properties: {
          project: PROJECT_PARAM,
          days: { type: "integer", description: "Untouched for at least this many days (default 7)" },
          limit: { type: "integer", description: "Maximum (1-100, default 25)" },
        },
      },
      cards: cards.issueCards,
      followUps: cards.FOLLOW_UPS.queue,
      run: staleIssues,
    },
    {
      name: "high_severity_issues",
      label: "High-severity issues",
      risk: "read",
      description: "List issues raised recently at the given priorities (Highest and High by default).",
      parameters: {
        type: "object",
        properties: {
          project: PROJECT_PARAM,
          priorities: { type: "string", description: "Comma-separated priority names (default Highest,High)" },
          days: { type: "integer", description: "How far back to look (default 7)" },
          limit: { type: "integer", description: "Maximum (1-50, default 25)" },
        },
      },
      cards: cards.issueCards,
      followUps: cards.FOLLOW_UPS.queue,
      run: highSeverity,
    },
    {
      name: "issues_by_keyword",
      label: "Find issues by keyword",
      risk: "read",
      description: "Search issue text for words, without having to write JQL.",
      parameters: {
        type: "object",
        properties: { text: { type: "string", description: "Words to look for" }, project: PROJECT_PARAM, limit: { type: "integer", description: "Maximum (1-50, default 15)" } },
        required: ["text"],
      },
      cards: cards.issueCards,
      run: issuesByKeyword,
    },
    {
      name: "update_due_date",
      label: "Set a due date",
      risk: "write",
      description: "Set the due date on one or several issues.",
      parameters: { type: "object", properties: { keys: KEYS_PARAM, due_date: { type: "string", description: "Due date, e.g. 2026-03-01" } }, required: ["keys", "due_date"] },
      summarize: (args) => `Set the due date of ${args.keys} to ${args.due_date}`,
      run: updateDueDate,
    },
    {
      name: "update_priority",
      label: "Set a priority",
      risk: "write",
      description: "Set the priority on one or several issues, e.g. High.",
      parameters: { type: "object", properties: { keys: KEYS_PARAM, priority: { type: "string", description: "Priority name, e.g. High" } }, required: ["keys", "priority"] },
      summarize: (args) => `Set ${args.keys} to ${args.priority}`,
      run: updatePriority,
    },
  ];
};
