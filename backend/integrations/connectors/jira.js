// ==========================================
// Jira 커넥터 — Cloud (REST v3) / Data Center (REST v2)
// 도구: 이슈 검색(JQL), 내 이슈, 이슈 조회, 이슈 생성, 코멘트 추가
// ==========================================
const { ConnectorError, callJson, trimBase, clip } = require("../http");
const cards = require("./jiraCards");
const { requireEmail, createCache, limitArg } = require("./common");
const { authFields, authHeader, adfToText, textToAdf } = require("./atlassian");
const buildExtraActions = require("./jiraActions");

const accountCache = createCache(10 * 60 * 1000);
const KEY_RE = /^[A-Z][A-Z0-9_]+-\d+$/;
const FIELDS = "summary,status,assignee,reporter,priority,issuetype,project,updated,created";

function isCloud(ctx) {
  return ctx.config.deployment !== "datacenter";
}

function api(ctx) {
  return isCloud(ctx) ? "/rest/api/3" : "/rest/api/2";
}

function jiraCall(ctx, path, options = {}) {
  return callJson(trimBase(ctx.config.siteUrl) + path, {
    ...options,
    headers: { Authorization: authHeader(ctx) },
    timeoutMs: ctx.timeoutMs,
    label: ctx.integration.name || "Jira",
  });
}

function issueUrl(ctx, key) {
  return `${trimBase(ctx.config.siteUrl)}/browse/${encodeURIComponent(key)}`;
}

function jqlString(value) {
  return `"${String(value || "").replace(/["\\]/g, " ").trim()}"`;
}

function summarizeIssue(ctx, issue) {
  const f = issue.fields || {};
  return {
    key: issue.key,
    summary: f.summary,
    type: f.issuetype && f.issuetype.name,
    status: f.status && f.status.name,
    priority: f.priority && f.priority.name,
    assignee: f.assignee ? f.assignee.displayName : "Unassigned",
    reporter: f.reporter && f.reporter.displayName,
    project: f.project && f.project.key,
    updated: f.updated,
    url: issueUrl(ctx, issue.key),
  };
}

async function search(ctx, jql, limit) {
  const query = { jql, maxResults: limit, fields: FIELDS };
  const path = isCloud(ctx) ? `${api(ctx)}/search/jql` : `${api(ctx)}/search`;
  const { data } = await jiraCall(ctx, path, { query, action: "search" });
  return (data.issues || []).map((issue) => summarizeIssue(ctx, issue));
}

function validKey(key) {
  const value = String(key || "").trim().toUpperCase();
  if (!KEY_RE.test(value)) throw new ConnectorError(`"${clip(key, 30)}" doesn't look like an issue key (e.g. OPS-123).`);
  return value;
}

// 이메일 → Cloud accountId / DC user name
async function currentUserRef(ctx) {
  const email = requireEmail(ctx.user);
  const cacheKey = `${ctx.integration.id}:${email.toLowerCase()}`;
  const cached = accountCache.get(cacheKey);
  if (cached) return cached;
  let ref = null;
  if (isCloud(ctx)) {
    const { data } = await jiraCall(ctx, `${api(ctx)}/user/search`, { query: { query: email, maxResults: 5 }, action: "user lookup" });
    const match = (Array.isArray(data) ? data : []).find((u) => (u.emailAddress || "").toLowerCase() === email.toLowerCase()) || (Array.isArray(data) ? data[0] : null);
    if (match) ref = match.accountId;
  } else {
    const { data } = await jiraCall(ctx, `${api(ctx)}/user/search`, { query: { username: email, maxResults: 5 }, action: "user lookup" });
    const match = Array.isArray(data) ? data[0] : null;
    if (match) ref = match.name || match.key;
  }
  if (!ref) throw new ConnectorError(`No Jira user was found for ${email}.`);
  accountCache.set(cacheKey, ref);
  return ref;
}

// ---------- 도구 ----------
/**
 * 검색어로 이슈를 찾는다.
 * 예전에는 JQL 을 통째로 받았다 — 다른 Jira 동작은 전부 jqlString() 으로 값을 따옴표 처리하는데
 * 이 하나만 예외였고, 그래서 티켓 본문에 심어 둔 한 줄로 프로젝트 경계를 넘는 조회가 가능했다.
 * 이제는 검색어와 프로젝트만 받고 JQL 은 여기서 만든다.
 */
async function searchIssues(ctx, args) {
  const limit = limitArg(args.limit, 10, 20);
  const text = String(args.text || "").trim();
  if (!text) throw new ConnectorError("Say what to search for.");
  const clauses = [`text ~ ${jqlString(text)}`];
  const project = String(args.project || ctx.config.defaultProject || "").trim();
  if (project) {
    if (!/^[A-Za-z][A-Za-z0-9_]{0,29}$/.test(project)) throw new ConnectorError(`"${clip(args.project, 30)}" is not a project key.`);
    clauses.push(`project = ${jqlString(project.toUpperCase())}`);
  }
  const jql = `${clauses.join(" AND ")} ORDER BY updated DESC`;
  const issues = await search(ctx, jql, limit);
  return { jql, count: issues.length, issues };
}

async function myIssues(ctx, args) {
  const ref = await currentUserRef(ctx);
  const limit = limitArg(args.limit, 10, 20);
  const open = args.status !== "all";
  const jql = `(assignee = ${jqlString(ref)} OR reporter = ${jqlString(ref)})${open ? " AND statusCategory != Done" : ""} ORDER BY updated DESC`;
  const issues = await search(ctx, jql, limit);
  return { status: open ? "open" : "all", count: issues.length, issues };
}

async function getIssue(ctx, args) {
  const key = validKey(args.key);
  const { data } = await jiraCall(ctx, `${api(ctx)}/issue/${encodeURIComponent(key)}`, {
    query: { fields: `${FIELDS},description,comment` },
    action: "issue lookup",
  });
  const f = data.fields || {};
  const comments = ((f.comment && f.comment.comments) || []).slice(-5).map((c) => ({
    by: c.author && c.author.displayName,
    at: c.created,
    text: adfToText(c.body, 800),
  }));
  return { ...summarizeIssue(ctx, data), description: adfToText(f.description, 2500), recentComments: comments };
}

async function createIssue(ctx, args) {
  const project = String(args.project || ctx.config.defaultProject || "").trim().toUpperCase();
  if (!/^[A-Z][A-Z0-9_]+$/.test(project)) throw new ConnectorError("Give the project key, e.g. OPS.");
  const description = `${args.description || ""}\n\nRequested by ${ctx.user.displayName}${ctx.user.email ? ` (${ctx.user.email})` : ""} via Haegom.`.trim();
  const body = {
    fields: {
      project: { key: project },
      summary: clip(args.summary, 250),
      issuetype: { name: clip(args.issueType || "Task", 60) },
      description: isCloud(ctx) ? textToAdf(description) : description,
    },
  };
  const { data } = await jiraCall(ctx, `${api(ctx)}/issue`, { method: "POST", body, action: "issue creation" });
  return { created: true, key: data.key, url: issueUrl(ctx, data.key) };
}

async function addComment(ctx, args) {
  const key = validKey(args.key);
  const text = `${clip(args.comment, 4000)}\n\n— ${ctx.user.displayName} (via Haegom)`;
  await jiraCall(ctx, `${api(ctx)}/issue/${encodeURIComponent(key)}/comment`, {
    method: "POST",
    body: { body: isCloud(ctx) ? textToAdf(text) : text },
    action: "comment",
  });
  return { updated: true, key, url: issueUrl(ctx, key) };
}

async function test(ctx) {
  const started = Date.now();
  const { data } = await jiraCall(ctx, `${api(ctx)}/myself`, { action: "sign-in check" });
  return { summary: `Signed in as ${data.displayName || data.name || data.emailAddress || "service account"}`, latencyMs: Date.now() - started };
}

const KEY_PARAM = { type: "string", description: "Issue key, e.g. OPS-123" };

module.exports = {
  type: "jira",
  label: "Jira",
  category: "업무 관리",
  icon: "🧩",
  description: "Jira 이슈를 찾고, 만들고, 댓글을 달아요.",
  docsHint: "Issues are created and commented on as the connected account; the requester's name is added to the text.",
  fields: [
    { key: "siteUrl", label: "Site URL", type: "url", required: true, placeholder: "https://yourcompany.atlassian.net" },
    ...authFields("Jira"),
    { key: "defaultProject", label: "Default project key", type: "text", placeholder: "OPS", help: "Used when the person doesn't name a project." },
  ],
  test,
  actions: [
    {
      name: "search_issues",
      label: "Search issues",
      risk: "read",
      description: "Search Jira issues by words, optionally within one project.",
      parameters: {
        type: "object",
        properties: {
          text: { type: "string", description: "Words to search for" },
          project: { type: "string", description: "Optional project key, e.g. OPS" },
          limit: { type: "integer", description: "Maximum number of issues (1-20, default 10)" },
        },
        required: ["text"],
      },
      cards: cards.issueCards,
      followUps: cards.FOLLOW_UPS.issues,
      run: searchIssues,
    },
    {
      name: "my_issues",
      label: "List my issues",
      risk: "read",
      description: "List Jira issues assigned to or reported by the current user.",
      parameters: {
        type: "object",
        properties: {
          status: { type: "string", enum: ["open", "all"], description: "open (default) or all" },
          limit: { type: "integer", description: "Maximum number of issues (1-20, default 10)" },
        },
      },
      cards: cards.issueCards,
      followUps: cards.FOLLOW_UPS.issues,
      run: myIssues,
    },
    {
      name: "get_issue",
      label: "Get issue details",
      risk: "read",
      description: "Get the description, status, assignee and recent comments of one Jira issue.",
      parameters: { type: "object", properties: { key: KEY_PARAM }, required: ["key"] },
      cards: (result) => (result && result.key ? [cards.issueCard(result)] : []),
      followUps: cards.FOLLOW_UPS.issues,
      run: getIssue,
    },
    {
      name: "create_issue",
      label: "Create an issue",
      risk: "write",
      description: "Create a Jira issue. Ask for the project and a clear summary if they are missing.",
      parameters: {
        type: "object",
        properties: {
          project: { type: "string", description: "Project key, e.g. OPS (optional if a default project is set)" },
          summary: { type: "string", description: "Issue title" },
          description: { type: "string", description: "Details" },
          issueType: { type: "string", description: "Issue type name, e.g. Task, Bug, Story (default Task)" },
        },
        required: ["summary"],
      },
      summarize: (args) => `Create a Jira issue: “${clip(args.summary, 80)}”`,
      run: createIssue,
    },
    {
      name: "add_comment",
      label: "Comment on an issue",
      risk: "write",
      description: "Add a comment to a Jira issue.",
      parameters: {
        type: "object",
        properties: { key: KEY_PARAM, comment: { type: "string", description: "Comment text" } },
        required: ["key", "comment"],
      },
      summarize: (args) => `Comment on ${String(args.key || "").toUpperCase()}`,
      run: addComment,
    },
    // 상태 전환 · 담당자 · 큐 조회 · 기한/우선순위 (jiraActions.js)
    ...buildExtraActions({ jiraCall, api, isCloud, search, validKey, currentUserRef, issueUrl, jqlString }),
  ],
};
