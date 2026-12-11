// ==========================================
// 위젯 데이터 점검:  npm run widgets:check
//
//   위젯 본문은 사용자 데이터를 화면에 그대로 내보낸다. 그래서 여기서 계속 확인한다.
//     (1) 관리자가 넣은 값이 정규화를 거친다 — 특히 링크 (javascript: 같은 건 버린다)
//     (2) 공개 대상(allowedGroups) 이 지켜진다
//     (3) 연동이 없을 때 오류가 아니라 not_configured 로 내려간다
//     (4) 위젯에서 시작하는 쓰기는 허용 목록에 있는 것만, 확인된 것으로 기록된다
//   DB 와 실제 연동은 붙이지 않고 문서 저장소·도구 실행만 대역으로 바꾼다.
// ==========================================
const path = require("path");

// ---------- 대역 ----------
const documentsPath = require.resolve("../db/documents");
let stored = null;
require.cache[documentsPath] = {
  id: documentsPath,
  filename: documentsPath,
  loaded: true,
  exports: {
    get: (key, fallback) => (stored === null ? (typeof fallback === "function" ? fallback() : fallback) : structuredClone(stored)),
    mutate: async (key, fn, { fallback }) => {
      const draft = stored === null ? (typeof fallback === "function" ? fallback() : {}) : structuredClone(stored);
      const result = await fn(draft);
      stored = structuredClone(draft);
      return result;
    },
  },
};

const toolsPath = require.resolve("../integrations/tools");
let toolset = { tools: [], byName: {} };
const executed = [];
let respond = () => ({ ok: true, result: {} });
require.cache[toolsPath] = {
  id: toolsPath,
  filename: toolsPath,
  loaded: true,
  exports: {
    buildToolset: () => toolset,
    execute: async (entry, args, options) => {
      executed.push({ action: entry.action.name, args, options });
      return respond(entry.action.name, args);
    },
  },
};

// user_quick_links 한 행짜리 가짜 테이블 — 실제 SQL 을 그대로 받아 아주 단순하게 흉내낸다
const dbPath = require.resolve("../db");
let quickLinkRows = new Map();
require.cache[dbPath] = {
  id: dbPath,
  filename: dbPath,
  loaded: true,
  exports: {
    query: async (sql, params) => {
      const [userId] = params;
      if (/^SELECT links, hidden/.test(sql)) {
        const row = quickLinkRows.get(userId);
        return { rows: row ? [row] : [] };
      }
      if (/^INSERT INTO user_quick_links/.test(sql)) {
        quickLinkRows.set(userId, { links: JSON.parse(params[1]), hidden: JSON.parse(params[2]), updated_at: new Date() });
        return { rowCount: 1 };
      }
      if (/^DELETE FROM user_quick_links/.test(sql)) {
        quickLinkRows.delete(userId);
        return { rowCount: 1 };
      }
      throw new Error(`unexpected SQL: ${sql}`);
    },
  },
};

const fcPath = require.resolve("../security/fieldCrypto");
require.cache[fcPath] = {
  id: fcPath,
  filename: fcPath,
  loaded: true,
  exports: {
    userKey: (user) => `u1.${(user && user.username) || user}`,
    sealJson: (id, value) => (value === null || value === undefined ? null : JSON.stringify(value)),
    openJsonSafe: (id, value, fallback) => (value === undefined || value === null ? fallback : value),
  },
};

const portalContent = require("./portalContent");
const quickLinks = require("./quickLinks");
const data = require("./data");

function entry(type, name) {
  return { integration: { id: type, type, name: type }, action: { name } };
}
function toolsetOf(...pairs) {
  const byName = {};
  for (const [type, name] of pairs) byName[`${type}__${name}`] = entry(type, name);
  return { tools: [], byName };
}

const user = { username: "kim", displayName: "Kim", groups: ["it"] };

let pass = 0;
const fails = [];
async function check(name, fn) {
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
  // ---------- 관리자 콘텐츠 정규화 ----------
  await check("위험한 링크는 버린다", async () => {
    stored = null;
    await portalContent.saveSection(
      "quickLinks",
      [
        { label: "ok", url: "https://intranet.example.com/a" },
        { label: "relative", url: "/help" },
        { label: "script", url: "javascript:alert(1)" },
        { label: "data", url: "data:text/html,<script>1</script>" },
        { label: "protocol-relative", url: "//evil.example.com" },
      ],
      "tester"
    );
    const links = portalContent.read().quickLinks.map((l) => l.label);
    return links.join(",") === "ok,relative" || links.join(",");
  });

  await check("링크 없는 앱·제목 없는 공지는 저장되지 않는다", async () => {
    stored = null;
    await portalContent.saveSection("featuredApps", [{ name: "No link" }, { name: "Good", url: "https://x.example.com" }], "tester");
    await portalContent.saveSection("announcements", [{ body: "제목이 없다" }, { title: "있다" }], "tester");
    const content = portalContent.read();
    return (content.featuredApps.length === 1 && content.announcements.length === 1) || `${content.featuredApps.length}/${content.announcements.length}`;
  });

  await check("공개 대상 그룹이 아니면 보이지 않는다", async () => {
    stored = null;
    await portalContent.saveSection(
      "quickLinks",
      [
        { label: "everyone", url: "https://a.example.com" },
        { label: "it-only", url: "https://b.example.com", allowedGroups: ["IT"] },
        { label: "hr-only", url: "https://c.example.com", allowedGroups: ["hr"] },
      ],
      "tester"
    );
    const mine = portalContent.forUser("quickLinks", user).map((l) => l.label);
    const anonymous = portalContent.forUser("quickLinks", { username: "x", groups: [] }).map((l) => l.label);
    return (mine.join(",") === "everyone,it-only" && anonymous.join(",") === "everyone") || `${mine} / ${anonymous}`;
  });

  await check("고정한 공지가 맨 위로 온다", async () => {
    stored = null;
    await portalContent.saveSection(
      "announcements",
      [
        { title: "old", publishedAt: "2026-01-01T00:00:00Z" },
        { title: "new", publishedAt: "2026-09-01T00:00:00Z" },
        { title: "pinned", pinned: true, publishedAt: "2020-01-01T00:00:00Z" },
      ],
      "tester"
    );
    const order = portalContent.forUser("announcements", user).map((a) => a.title);
    return order.join(",") === "pinned,new,old" || order.join(",");
  });

  // ---------- 연동이 없을 때 ----------
  await check("연동이 없으면 not_configured", async () => {
    toolset = toolsetOf();
    const results = await Promise.all(
      ["requests", "popular_content", "content_author", "ticket_details", "create_url"].map((type) =>
        data.getWidgetData({ ...user, username: `none-${type}` }, type)
      )
    );
    const bad = results.filter((r) => r.status !== "not_configured");
    return bad.length === 0 || JSON.stringify(bad);
  });

  await check("일정 위젯은 연동이 없어도 달력을 보여준다", async () => {
    toolset = toolsetOf();
    const result = await data.getWidgetData({ ...user, username: "cal" }, "date_picker");
    return (result.status === "ok" && result.calendar === true && Array.isArray(result.events)) || JSON.stringify(result);
  });

  await check("오늘 챙길 것은 업무 시스템이 하나도 없어도 뜬다 (비어 있을 뿐, '연결하세요' 가 아니다)", async () => {
    toolset = toolsetOf();
    const result = await data.getWidgetData({ ...user, username: "inbox-none" }, "inbox_summary");
    return result.status === "empty" || JSON.stringify(result);
  });

  await check("특정 업무 시스템이 있어야 하는 위젯은 그 시스템을 연결한 회사에서만 고를 수 있다", () => {
    const catalog = require("./catalog");
    const types = catalog.getCatalog(user).filter((w) => w.source === "builtin").map((w) => w.type).sort();
    const general = ["company_updates", "date_picker", "featured_apps", "inbox_summary", "quick_links"];
    if (types.join(",") !== general.join(",")) return types.join(",");
    if (catalog.FACTORY_DEFAULT_LAYOUT.some((item) => !general.includes(item.type))) return "기본 배치에 일반 위젯이 아닌 것이 있다";
    return !catalog.getCatalog(user).some((w) => "needs" in w) || "needs 가 화면으로 나간다";
  });

  // ---------- 연동이 있을 때 ----------
  await check("승인·티켓을 함께 모아 준다", async () => {
    toolset = toolsetOf(["servicenow", "my_tickets"], ["servicenow", "my_approvals"]);
    respond = (name) =>
      name === "my_tickets"
        ? { ok: true, result: { tickets: [{ number: "INC001", title: "VPN", state: "In Progress", updated: "2026-09-01 10:00:00" }] } }
        : { ok: true, result: { approvals: [{ approvalId: "a1", record: "RITM002", waitingSince: "2026-09-02 10:00:00" }] } };
    const result = await data.getWidgetData({ ...user, username: "req" }, "requests");
    return (result.status === "ok" && result.counts.tickets === 1 && result.counts.approvals === 1) || JSON.stringify(result);
  });

  await check("연동이 오류를 내도 위젯은 죽지 않는다", async () => {
    toolset = toolsetOf(["servicenow", "popular_knowledge"]);
    respond = () => ({ ok: false, error: "ServiceNow is unreachable" });
    const result = await data.getWidgetData({ ...user, username: "err" }, "popular_content");
    return (result.status === "error" && result.error === "ServiceNow is unreachable") || JSON.stringify(result);
  });

  await check("한 번 가져오면 60초 동안 다시 부르지 않는다", async () => {
    toolset = toolsetOf(["servicenow", "popular_knowledge"]);
    respond = () => ({ ok: true, result: { articles: [{ number: "KB1", title: "VPN" }] } });
    executed.length = 0;
    const who = { ...user, username: "cache" };
    await data.getWidgetData(who, "popular_content");
    await data.getWidgetData(who, "popular_content");
    const cached = executed.length;
    await data.getWidgetData(who, "popular_content", { fresh: true });
    return (cached === 1 && executed.length === 2) || `${cached}/${executed.length}`;
  });

  // ---------- 쓰기 ----------
  await check("허용 목록에 없는 동작은 404", async () => {
    toolset = toolsetOf(["servicenow", "retire_asset"]);
    try {
      await data.runWidgetAction(user, "create_url", "retire", {});
      return "실행되면 안 된다";
    } catch (err) {
      return err.status === 404 || `status ${err.status}`;
    }
  });

  await check("빠른 요청은 제목이 없으면 거절", async () => {
    toolset = toolsetOf(["servicenow", "create_incident"]);
    try {
      await data.runWidgetAction(user, "create_url", "submit", { description: "본문만" });
      return "실행되면 안 된다";
    } catch (err) {
      return err.status === 400 || `status ${err.status}`;
    }
  });

  await check("빠른 요청은 확인된 것으로 기록된다", async () => {
    toolset = toolsetOf(["servicenow", "create_incident"]);
    respond = () => ({ ok: true, result: { number: "INC010" } });
    executed.length = 0;
    const result = await data.runWidgetAction(user, "create_url", "submit", { title: "노트북이 안 켜져요", urgency: "9" });
    const call = executed[0];
    return (
      (result.number === "INC010" && call.options.confirmed === true && call.options.source === "widget" && call.args.urgency === "3") ||
      JSON.stringify({ result, call })
    );
  });

  await check("승인 결정은 approved / rejected 로만 간다", async () => {
    toolset = toolsetOf(["servicenow", "decide_approval"]);
    respond = () => ({ ok: true, result: { done: true } });
    executed.length = 0;
    await data.runWidgetAction(user, "ticket_details", "decide", { approvalId: "a1", decision: "maybe" });
    return executed[0].args.decision === "approved" || executed[0].args.decision;
  });

  // ---------- 퀵 링크: 관리자 링크 + 내 링크 ----------
  await check("내 링크는 관리자 링크 뒤에 붙는다", async () => {
    stored = null;
    quickLinkRows = new Map();
    await portalContent.saveSection("quickLinks", [{ label: "Payroll", url: "https://pay.example.com" }], "admin");
    await quickLinks.save(user, { own: [{ label: "My board", url: "https://board.example.com" }], hidden: [] });
    const view = await quickLinks.forUser(user);
    return (
      view.links.map((l) => `${l.source}:${l.label}`).join(",") === "admin:Payroll,mine:My board" || JSON.stringify(view.links)
    );
  });

  await check("고정한 관리자 링크는 숨길 수 없다", async () => {
    stored = null;
    quickLinkRows = new Map();
    await portalContent.saveSection(
      "quickLinks",
      [
        { id: "pinned", label: "Security policy", url: "https://policy.example.com", locked: true },
        { id: "optional", label: "Cafeteria", url: "https://food.example.com" },
      ],
      "admin"
    );
    await quickLinks.save(user, { own: [], hidden: ["pinned", "optional"] });
    const view = await quickLinks.forUser(user);
    return (
      (view.hidden.join(",") === "optional" && view.links.map((l) => l.label).join(",") === "Security policy") || JSON.stringify(view)
    );
  });

  await check("숨긴 링크는 이름과 함께 되돌릴 수 있게 남는다", async () => {
    const view = await quickLinks.forUser(user);
    return (view.hiddenLinks.length === 1 && view.hiddenLinks[0].label === "Cafeteria") || JSON.stringify(view.hiddenLinks);
  });

  await check("내 링크도 위험한 URL 은 버리고 개수를 제한한다", async () => {
    const own = [{ label: "bad", url: "javascript:alert(1)" }, ...Array.from({ length: 30 }, (_, i) => ({ label: `L${i}`, url: `https://x${i}.example.com` }))];
    const normalized = quickLinks.normalizeOwn(own);
    return (normalized.length === quickLinks.MAX_OWN_LINKS && !normalized.some((l) => l.label === "bad")) || normalized.length;
  });

  await check("저장한 적이 없으면 관리자 링크를 그대로 따라간다", async () => {
    stored = null;
    quickLinkRows = new Map();
    await portalContent.saveSection("quickLinks", [{ label: "Payroll", url: "https://pay.example.com" }], "admin");
    const view = await quickLinks.forUser({ ...user, username: "fresh" });
    return (view.customized === false && view.links.length === 1) || JSON.stringify(view);
  });

  await check("내 설정을 지우면 관리자 링크만 남는다", async () => {
    await quickLinks.save(user, { own: [{ label: "Mine", url: "https://mine.example.com" }], hidden: [] });
    const after = await quickLinks.reset(user);
    return (after.customized === false && after.own.length === 0 && after.links.length === 1) || JSON.stringify(after);
  });

  await check("퀵 링크 위젯도 같은 목록을 내려준다", async () => {
    toolset = toolsetOf();
    const result = await data.getWidgetData({ ...user, username: "ql" }, "quick_links");
    return (result.status === "ok" && result.links.length === 1 && result.maxOwn === quickLinks.MAX_OWN_LINKS) || JSON.stringify(result);
  });

  const total = pass + fails.length;
  console.log(`\n위젯 데이터: ${pass}/${total} 통과`);
  if (fails.length) {
    for (const f of fails) console.error("  ✗", f);
    process.exitCode = 1;
  } else {
    console.log(`  데이터가 있는 위젯 ${data.DATA_TYPES.length}개 · 검사 파일 ${path.basename(__filename)}`);
  }
}

run();
