// ==========================================
// 위젯 데이터
//   GET  /api/widgets/data/:type      위젯 본문에 채울 실제 데이터
//   POST /api/widgets/actions/:type   위젯에서 시작하는 쓰기 동작 (허용 목록만)
//
// 데이터는 관리자가 Integrations 에서 켜 둔 읽기 도구를 그대로 쓴다.
//   · 사용자에게 허용되지 않은 연동/도구는 애초에 toolset 에 없다 (권한은 한 곳에서만 판단)
//   · 실행은 integrations/tools.execute 를 거치므로 감사/활동 기록도 그대로 남는다
//   · 연결이 없으면 오류가 아니라 status: "not_configured" — 위젯은 안내 문구를 보여준다
// ==========================================
const tools = require("../integrations/tools");
const portalContent = require("./portalContent");
const quickLinks = require("./quickLinks");

const CACHE_TTL_MS = 60 * 1000;
const cache = new Map(); // `${user}:${type}` → { at, payload }

function cacheKey(user, type) {
  return `${(user && user.username) || "anonymous"}:${type}`;
}

function invalidate(user) {
  const prefix = `${(user && user.username) || "anonymous"}:`;
  for (const key of cache.keys()) if (key.startsWith(prefix)) cache.delete(key);
}

// ------------------------------------------
// 연동 도구 호출 도우미
// ------------------------------------------
function findEntry(toolset, connectorType, actionName) {
  return Object.values(toolset.byName).find((entry) => entry.integration.type === connectorType && entry.action.name === actionName) || null;
}

/** 도구가 없으면 { missing: true }, 있으면 실행 결과 */
async function call(toolset, user, connectorType, actionName, args = {}) {
  const entry = findEntry(toolset, connectorType, actionName);
  if (!entry) {
    // 연결 자체가 없는 것과, 내 권한으로 읽을 자격이 아직 없는 것은 다른 이야기다
    const blocked = (toolset.blocked || []).find((b) => b.type === connectorType);
    if (blocked) return { missing: true, ok: false, needsConnection: blocked.reason, error: blocked.message, integration: blocked.name };
    return { missing: true, ok: false };
  }
  const outcome = await tools.execute(entry, args, { user, source: "widget" });
  return { ...outcome, integration: entry.integration.name };
}

function firstError(...results) {
  const failed = results.find((r) => r && !r.missing && r.ok === false && !r.needsConnection);
  return failed ? failed.error : null;
}

// 위임 자격이 없어서 막힌 경우 — 통합 계정 데이터를 대신 보여주지 않고 연결을 안내한다 (docs/permissions.md)
function needsConnection(...results) {
  const blocked = results.find((r) => r && r.needsConnection);
  return blocked ? { status: "needs_connection", reason: blocked.needsConnection, message: blocked.error, integration: blocked.integration } : null;
}

/**
 * 해곰 캘린더(agent/calendar.js)의 일정 — 공용 일정 + 이 사람의 내 일정.
 * 어느 회사에나 있는 것이라, 업무 시스템을 하나도 연결하지 않아도 위젯에 보여 줄 것이 생긴다.
 */
function haegomEvents(user, fromMs, toMs) {
  try {
    return require("../agent/calendar")
      .list(user, { from: new Date(fromMs), to: new Date(toMs) })
      .map((e) => ({
        subject: e.title,
        start: e.start,
        // 날짜와 시각은 사무실 시간으로 미리 적어 준다 — 보는 사람의 기기 시간대에 따라 달라지지 않게
        day: String(e.start).slice(0, 10),
        timeLabel: e.allDay === true ? "종일" : formatTime(e.start),
        allDay: e.allDay === true,
        location: e.location || "",
        organizer: (e.customer && e.customer.name) || (e.where === "shared" ? "공용 일정" : "내 일정"),
        url: "/calendar",
        source: "haegom",
      }));
  } catch {
    return [];
  }
}
const startOfToday = () => new Date(`${new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Seoul" }).format(new Date())}T00:00:00+09:00`).getTime();
const DAY_MS = 24 * 60 * 60 * 1000;

// ------------------------------------------
// 위젯별 데이터 제공자
// ------------------------------------------
const providers = {
  // ---- 관리자가 등록하는 콘텐츠 ----
  company_updates(_toolset, user) {
    const updates = portalContent.forUser("announcements", user);
    return { status: updates.length ? "ok" : "empty", updates };
  },

  featured_apps(_toolset, user) {
    const apps = portalContent.forUser("featuredApps", user);
    return { status: apps.length ? "ok" : "empty", apps };
  },

  // 관리자 링크 + 사용자가 담은 링크 (사용자가 위젯 안에서 직접 고친다)
  async quick_links(_toolset, user) {
    const view = await quickLinks.forUser(user);
    return { status: view.links.length ? "ok" : "empty", ...view };
  },

  // ---- 내 요청 / 승인 ----
  async requests(toolset, user) {
    const [tickets, approvals, jira] = await Promise.all([
      call(toolset, user, "servicenow", "my_tickets", { status: "open", limit: 10 }),
      call(toolset, user, "servicenow", "my_approvals", { limit: 10 }),
      call(toolset, user, "jira", "my_issues", { limit: 5 }),
    ]);
    if (tickets.missing && approvals.missing && jira.missing) return { status: "not_configured" };
    const blocked = needsConnection(tickets, approvals, jira);
    if (blocked) return blocked;

    const open = (tickets.ok && tickets.result.tickets) || [];
    const waiting = (approvals.ok && approvals.result.approvals) || [];
    const issues = (jira.ok && (jira.result.issues || jira.result.tasks)) || [];
    const error = firstError(tickets, approvals, jira);
    const total = open.length + waiting.length + issues.length;
    return {
      status: total ? "ok" : error ? "error" : "empty",
      error,
      tickets: open,
      approvals: waiting,
      issues,
      counts: { tickets: open.length, approvals: waiting.length, issues: issues.length },
    };
  },

  // ---- 지식 문서 ----
  async popular_content(toolset, user) {
    const result = await call(toolset, user, "servicenow", "popular_knowledge", { limit: 6 });
    if (result.missing) return { status: "not_configured" };
    if (result.needsConnection) return needsConnection(result);
    if (!result.ok) return { status: "error", error: result.error };
    const articles = result.result.articles || [];
    return { status: articles.length ? "ok" : "empty", articles };
  },

  async content_author(toolset, user) {
    const result = await call(toolset, user, "servicenow", "knowledge_authors", { limit: 6 });
    if (result.missing) return { status: "not_configured" };
    if (result.needsConnection) return needsConnection(result);
    if (!result.ok) return { status: "error", error: result.error };
    const authors = result.result.authors || [];
    return { status: authors.length ? "ok" : "empty", authors, sampled: result.result.sampled };
  },

  // ---- 오늘 챙길 것 (여러 연동을 한 화면에) ----
  async inbox_summary(toolset, user) {
    const [mine, approvals, assigned, events] = await Promise.all([
      call(toolset, user, "servicenow", "my_tickets", { status: "open", limit: 5 }),
      call(toolset, user, "servicenow", "my_approvals", { limit: 5 }),
      call(toolset, user, "servicenow", "assigned_to_me", { limit: 5 }),
      call(toolset, user, "m365", "my_events", { days: 1 }),
    ]);
    // 해곰 캘린더의 오늘 일정은 언제나 있다 — 업무 시스템이 하나도 없어도 이 위젯은 쓸모가 있다
    const today = haegomEvents(user, startOfToday(), startOfToday() + DAY_MS);
    const nothingConnected = mine.missing && approvals.missing && assigned.missing && events.missing;
    const blocked = nothingConnected ? null : needsConnection(mine, approvals, assigned, events);
    if (blocked && !today.length) return blocked;

    const highlights = [];
    for (const item of today) {
      highlights.push({ kind: "event", icon: "📅", title: item.subject, meta: [item.allDay ? "하루 종일" : formatTime(item.start), item.organizer].filter(Boolean).join(" · "), url: item.url });
    }
    for (const item of (approvals.ok && approvals.result.approvals) || []) {
      highlights.push({
        kind: "approval",
        icon: "✋",
        title: `내 승인 대기: ${item.record || "a request"}`,
        meta: item.waitingSince ? `since ${item.waitingSince}` : "",
        url: item.url,
      });
    }
    for (const item of (assigned.ok && assigned.result.tickets) || []) {
      highlights.push({ kind: "assigned", icon: "🛠", title: item.title || item.number, meta: `${item.number} · assigned to you`, url: item.url });
    }
    for (const item of (events.ok && events.result.events) || []) {
      highlights.push({ kind: "event", icon: "📅", title: item.subject, meta: item.start ? formatTime(item.start) : "", url: item.joinUrl || item.url });
    }
    for (const item of (mine.ok && mine.result.tickets) || []) {
      highlights.push({ kind: "ticket", icon: "🎫", title: item.title || item.number, meta: `${item.number} · ${item.state || "open"}`, url: item.url });
    }

    const error = nothingConnected ? null : firstError(mine, approvals, assigned, events);
    return {
      status: highlights.length ? "ok" : error ? "error" : "empty",
      error,
      highlights: highlights.slice(0, 12),
      counts: {
        approvals: ((approvals.ok && approvals.result.approvals) || []).length,
        assigned: ((assigned.ok && assigned.result.tickets) || []).length,
        events: ((events.ok && events.result.events) || []).length + today.length,
        tickets: ((mine.ok && mine.result.tickets) || []).length,
      },
    };
  },

  // ---- 내 최신 티켓 + 나에게 걸린 승인 ----
  async ticket_details(toolset, user) {
    const [list, approvals] = await Promise.all([
      call(toolset, user, "servicenow", "my_tickets", { status: "open", limit: 1 }),
      call(toolset, user, "servicenow", "my_approvals", { limit: 1 }),
    ]);
    if (list.missing && approvals.missing) return { status: "not_configured" };
    const blocked = needsConnection(list, approvals);
    if (blocked) return blocked;
    if (!list.missing && !list.ok && approvals.missing) return { status: "error", error: list.error };

    const summary = ((list.ok && list.result.tickets) || [])[0] || null;
    let ticket = summary;
    if (summary && summary.number) {
      const detail = await call(toolset, user, "servicenow", "get_ticket", { number: summary.number });
      if (detail.ok) ticket = { ...summary, ...detail.result };
    }
    const approval = ((approvals.ok && approvals.result.approvals) || [])[0] || null;
    return { status: ticket || approval ? "ok" : "empty", ticket, approval, canDecide: Boolean(approval && findEntry(toolset, "servicenow", "decide_approval")) };
  },

  // ---- 일정 (날짜를 고르면 그 날 일정) ----
  async date_picker(toolset, user) {
    // 해곰 캘린더(지난 한 달 ~ 앞으로 두 달) + 연결되어 있으면 Microsoft 365 의 회의
    const own = haegomEvents(user, startOfToday() - 31 * DAY_MS, startOfToday() + 62 * DAY_MS);
    const result = await call(toolset, user, "m365", "my_events", { days: 14 });
    const outside = result.ok ? result.result.events || [] : [];
    return {
      status: "ok",
      calendar: true,
      events: [...own, ...outside],
      ...(result.ok && result.result.timeZone ? { timeZone: result.result.timeZone } : {}),
      ...(result.needsConnection ? { needsConnection: result.needsConnection } : {}),
      ...(!result.ok && !result.missing && !result.needsConnection ? { error: result.error } : {}),
    };
  },

  // ---- 빠른 요청 ----
  create_url(toolset) {
    if (findEntry(toolset, "servicenow", "create_incident")) return { status: "ok", canSubmit: true };
    const blocked = (toolset.blocked || []).find((b) => b.type === "servicenow");
    if (blocked) return { status: "needs_connection", reason: blocked.reason, message: blocked.message };
    return { status: "not_configured", canSubmit: false };
  },
};

function formatTime(value) {
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return String(value);
  return parsed.toLocaleTimeString("ko-KR", { hour: "numeric", minute: "2-digit", timeZone: "Asia/Seoul" });
}

// ------------------------------------------
// 위젯에서 시작하는 쓰기 동작 (허용 목록)
//   사용자가 위젯의 버튼을 직접 누른 것이 확인(confirm) 이다 — 그대로 활동 기록에 남는다
// ------------------------------------------
const WRITE_ACTIONS = {
  "create_url:submit": {
    connector: "servicenow",
    action: "create_incident",
    build: (body) => ({
      short_description: String(body.title || "").slice(0, 160),
      description: String(body.description || "").slice(0, 4000),
      urgency: ["1", "2", "3"].includes(String(body.urgency)) ? String(body.urgency) : "3",
    }),
    validate: (args) => (args.short_description.trim() ? null : "Describe what you need in one line."),
  },
  "ticket_details:decide": {
    connector: "servicenow",
    action: "decide_approval",
    build: (body) => ({ approval_id: String(body.approvalId || ""), decision: body.decision === "rejected" ? "rejected" : "approved" }),
    validate: (args) => (args.approval_id ? null : "That approval is no longer available."),
  },
};

async function runWidgetAction(user, type, name, body) {
  const spec = WRITE_ACTIONS[`${type}:${name}`];
  if (!spec) {
    const err = new Error("알 수 없는 위젯 동작");
    err.status = 404;
    throw err;
  }
  const toolset = tools.buildToolset(user);
  const entry = findEntry(toolset, spec.connector, spec.action);
  if (!entry) {
    const err = new Error("이 동작은 쓸 수 없어요. 관리자가 켜지 않았어요.");
    err.status = 409;
    throw err;
  }
  const args = spec.build(body || {});
  const problem = spec.validate(args);
  if (problem) {
    const err = new Error(problem);
    err.status = 400;
    throw err;
  }
  const outcome = await tools.execute(entry, args, { user, source: "widget", confirmed: true });
  invalidate(user);
  if (!outcome.ok) {
    const err = new Error(outcome.error || "The action failed.");
    err.status = 502;
    throw err;
  }
  return outcome.result;
}

// ------------------------------------------
async function getWidgetData(user, type, { fresh = false } = {}) {
  const provider = providers[type];
  if (!provider) return null;

  const key = cacheKey(user, type);
  const hit = cache.get(key);
  if (!fresh && hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.payload;

  const toolset = tools.buildToolset(user);
  let payload;
  try {
    payload = { ...(await provider(toolset, user)), fetchedAt: new Date().toISOString() };
  } catch (err) {
    console.warn(`[Haegom][widgets] '${type}' 데이터 준비 실패:`, err.message);
    payload = { status: "error", error: "지금은 이 위젯을 불러올 수 없어요.", fetchedAt: new Date().toISOString() };
  }
  cache.set(key, { at: Date.now(), payload });
  return payload;
}

module.exports = { getWidgetData, runWidgetAction, invalidate, DATA_TYPES: Object.keys(providers) };
