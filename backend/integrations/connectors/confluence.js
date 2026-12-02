// ==========================================
// Confluence 커넥터 — Cloud (…/wiki) / Data Center, REST v1 (CQL 검색)
// 도구: 페이지 검색, 페이지 읽기, 페이지 만들기
// ==========================================
const { ConnectorError, callJson, trimBase, htmlToText, escapeHtml, clip } = require("../http");
const { limitArg } = require("./common");
const { authFields, authHeader } = require("./atlassian");

function confluenceCall(ctx, path, options = {}) {
  return callJson(trimBase(ctx.config.siteUrl) + path, {
    ...options,
    headers: { Authorization: authHeader(ctx) },
    timeoutMs: ctx.timeoutMs,
    label: ctx.integration.name || "Confluence",
  });
}

function pageUrl(ctx, webui) {
  if (!webui) return undefined;
  return trimBase(ctx.config.siteUrl) + webui;
}

function cqlString(value) {
  return `"${String(value || "").replace(/["\\]/g, " ").trim()}"`;
}

async function searchPages(ctx, args) {
  const limit = limitArg(args.limit, 5, 10);
  let cql = `type = page AND text ~ ${cqlString(args.query)}`;
  const space = String(args.space || ctx.config.defaultSpace || "").trim();
  if (space) cql += ` AND space = ${cqlString(space)}`;
  try {
    const { data } = await confluenceCall(ctx, "/rest/api/search", { query: { cql, limit }, action: "search" });
    return {
      pages: (data.results || []).map((r) => ({
        id: r.content && r.content.id,
        title: (r.content && r.content.title) || r.title,
        space: r.resultGlobalContainer && r.resultGlobalContainer.title,
        excerpt: htmlToText(r.excerpt, 400),
        updated: r.lastModified,
        url: pageUrl(ctx, r.url || (r.content && r.content._links && r.content._links.webui)),
      })),
    };
  } catch (err) {
    if (err.status !== 404) throw err;
    // 구버전 Data Center: /rest/api/search 없음
    const { data } = await confluenceCall(ctx, "/rest/api/content/search", { query: { cql, limit, expand: "space" }, action: "search" });
    return {
      pages: (data.results || []).map((r) => ({
        id: r.id,
        title: r.title,
        space: r.space && r.space.name,
        url: pageUrl(ctx, r._links && r._links.webui),
      })),
    };
  }
}

async function getPage(ctx, args) {
  const id = String(args.id || "").trim();
  if (!/^\d+$/.test(id)) throw new ConnectorError("Give the numeric page ID from search results.");
  const { data } = await confluenceCall(ctx, `/rest/api/content/${id}`, { query: { expand: "body.storage,space,version" }, action: "page lookup" });
  return {
    id: data.id,
    title: data.title,
    space: data.space && data.space.name,
    version: data.version && data.version.number,
    updated: data.version && data.version.when,
    content: htmlToText(data.body && data.body.storage && data.body.storage.value, 6000),
    url: pageUrl(ctx, data._links && data._links.webui),
  };
}

async function createPage(ctx, args) {
  const space = String(args.space || ctx.config.defaultSpace || "").trim();
  if (!space) throw new ConnectorError("Give the space key where the page should be created.");
  const paragraphs = String(args.content || "")
    .split(/\n{2,}/)
    .map((p) => `<p>${escapeHtml(p.trim()).replace(/\n/g, "<br/>")}</p>`)
    .join("");
  const body = {
    type: "page",
    title: clip(args.title, 250),
    space: { key: space },
    body: {
      storage: {
        value: `${paragraphs}<p><em>Created by Haegom for ${escapeHtml(ctx.user.displayName)}.</em></p>`,
        representation: "storage",
      },
    },
  };
  if (args.parentId && /^\d+$/.test(String(args.parentId))) body.ancestors = [{ id: String(args.parentId) }];
  const { data } = await confluenceCall(ctx, "/rest/api/content", { method: "POST", body, action: "page creation" });
  return { created: true, id: data.id, title: data.title, url: pageUrl(ctx, data._links && data._links.webui) };
}

async function test(ctx) {
  const started = Date.now();
  const { data } = await confluenceCall(ctx, "/rest/api/space", { query: { limit: 1 }, action: "sign-in check" });
  const count = data && typeof data.size === "number" ? data.size : null;
  return { summary: count === 0 ? "Connected — no spaces visible to this account" : "Connected", latencyMs: Date.now() - started };
}

module.exports = {
  type: "confluence",
  label: "Confluence",
  category: "지식 자료",
  icon: "📘",
  description: "위키 페이지를 찾아 읽고 새로 만들어요.",
  docsHint: "Search results only include spaces the connected account can see.",
  fields: [
    {
      key: "siteUrl",
      label: "Site URL",
      type: "url",
      required: true,
      placeholder: "https://yourcompany.atlassian.net/wiki",
      help: "For Cloud include /wiki. For Data Center use the base URL, e.g. https://wiki.corp.local.",
    },
    ...authFields("Confluence"),
    { key: "defaultSpace", label: "Default space key", type: "text", placeholder: "IT", help: "Optional. Limits searches to this space when none is named." },
  ],
  test,
  actions: [
    {
      name: "search_pages",
      internalKnowledge: true,
      label: "Search pages",
      risk: "read",
      description: "Search Confluence pages (internal documentation, runbooks, policies) and return titles, excerpts and page IDs.",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string", description: "Search words" },
          space: { type: "string", description: "Optional space key" },
          limit: { type: "integer", description: "Maximum number of pages (1-10, default 5)" },
        },
        required: ["query"],
      },
      run: searchPages,
    },
    {
      name: "get_page",
      label: "Read a page",
      risk: "read",
      description: "Read the text content of a Confluence page by ID (from search results).",
      parameters: { type: "object", properties: { id: { type: "string", description: "Page ID" } }, required: ["id"] },
      run: getPage,
    },
    {
      name: "create_page",
      label: "Create a page",
      risk: "write",
      description: "Create a new Confluence page with plain-text content.",
      parameters: {
        type: "object",
        properties: {
          space: { type: "string", description: "Space key" },
          title: { type: "string", description: "Page title" },
          content: { type: "string", description: "Page text; separate paragraphs with a blank line" },
          parentId: { type: "string", description: "Optional parent page ID" },
        },
        required: ["title", "content"],
      },
      summarize: (args) => `Create a Confluence page: “${clip(args.title, 80)}”`,
      run: createPage,
    },
  ],
};
