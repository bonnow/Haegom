// ==========================================
// 바깥 AI 의 검색 점검:  npm run search:check
//   가짜 Anthropic 서버를 세워 놓고, Claude 의 web search 응답을 우리가 쓰는 모양으로 바꾸는지 본다.
//   (진짜 키로 진짜 검색이 되는지는 여기서 보지 않는다 — 쉬운 설정의 "잘 되는지 확인" 이 한다)
// ==========================================
const assert = require("assert");
const http = require("http");
const path = require("path");

// 나가기 정책 문서는 메모리로 (기본값: 어디로든, 사내 주소도 허용)
function stub(request, exports) {
  const resolved = require.resolve(request);
  require.cache[resolved] = { id: resolved, filename: resolved, path: path.dirname(resolved), loaded: true, exports, children: [], paths: [] };
}
stub("../db/documents", { get: (key, fallback) => (typeof fallback === "function" ? fallback() : fallback) });

const anthropic = require("./providers/anthropic");

let reply = null;
const seen = [];
const server = http.createServer((req, res) => {
  let raw = "";
  req.on("data", (c) => (raw += c));
  req.on("end", () => {
    const body = raw ? JSON.parse(raw) : {};
    seen.push({ url: req.url, key: req.headers["x-api-key"], body });
    const out = typeof reply === "function" ? reply(body, seen.length) : reply;
    res.statusCode = out.status || 200;
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify(out.body));
  });
});

const SEARCHED = {
  content: [
    { type: "text", text: "찾아볼게요." },
    { type: "server_tool_use", id: "srvtoolu_1", name: "web_search", input: { query: "Perth weather today" } },
    {
      type: "web_search_tool_result",
      tool_use_id: "srvtoolu_1",
      content: [
        { type: "web_search_result", url: "https://www.bom.gov.au/wa/forecasts/perth.shtml", title: "Perth Forecast", encrypted_content: "xxx", page_age: "December 3, 2026" },
        { type: "web_search_result", url: "https://example.com/other", title: "Other", encrypted_content: "yyy" },
      ],
    },
    { type: "text", text: "오늘 퍼스는 " },
    {
      type: "text",
      text: "맑고 최고 31도예요.",
      citations: [{ type: "web_search_result_location", url: "https://www.bom.gov.au/wa/forecasts/perth.shtml", title: "Perth Forecast", encrypted_index: "e", cited_text: "Sunny. Max 31." }],
    },
  ],
  usage: { input_tokens: 6000, output_tokens: 120, server_tool_use: { web_search_requests: 1 } },
  stop_reason: "end_turn",
};

let passed = 0;
async function check(name, fn) {
  await fn();
  passed++;
  console.log(`  ✓ ${name}`);
}

(async () => {
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const connection = { name: "Claude", baseUrl: `http://127.0.0.1:${server.address().port}`, apiKey: "sk-test", timeoutMs: 5000 };
  const model = { model: "claude-haiku-test", options: {} };

  await check("검색 도구를 실어 보내고, 인용한 곳을 앞에 둔 결과와 정리한 글을 돌려준다", async () => {
    reply = { body: SEARCHED };
    const out = await anthropic.webSearch(connection, model, { query: "오늘 Perth 날씨", limit: 5 });
    const sent = seen[seen.length - 1];
    assert.strictEqual(sent.url, "/v1/messages");
    assert.strictEqual(sent.key, "sk-test");
    assert.strictEqual(sent.body.tools[0].type, "web_search_20250305");
    assert.strictEqual(sent.body.messages[0].content, "오늘 Perth 날씨");
    assert.strictEqual(out.results.length, 2);
    assert.strictEqual(out.results[0].url, "https://www.bom.gov.au/wa/forecasts/perth.shtml");
    assert.strictEqual(out.results[0].snippet, "Sunny. Max 31.");
    assert.ok(out.summary.includes("최고 31도"));
    assert.strictEqual(out.searches, 1);
    assert.strictEqual(out.usage.promptTokens, 6000);
    assert.ok(!JSON.stringify(out).includes("encrypted"), "암호화된 본문은 밖으로 넘기지 않는다");
  });

  await check("허용한 사이트가 있으면 그것만 보낸다 (막은 사이트와 같이 보내면 거절되므로)", async () => {
    reply = { body: SEARCHED };
    await anthropic.webSearch(connection, model, { query: "q", allowedDomains: ["bom.gov.au"], blockedDomains: ["x.com"] });
    const tool = seen[seen.length - 1].body.tools[0];
    assert.deepStrictEqual(tool.allowed_domains, ["bom.gov.au"]);
    assert.strictEqual(tool.blocked_domains, undefined);
  });

  await check("pause_turn 이면 받은 것을 그대로 돌려보내 이어서 받는다", async () => {
    const first = { content: SEARCHED.content.slice(0, 3), usage: { input_tokens: 10, output_tokens: 5, server_tool_use: { web_search_requests: 1 } }, stop_reason: "pause_turn" };
    const second = { content: SEARCHED.content.slice(3), usage: { input_tokens: 20, output_tokens: 7 }, stop_reason: "end_turn" };
    const start = seen.length;
    reply = (body, n) => ({ body: n === start + 1 ? first : second });
    const out = await anthropic.webSearch(connection, model, { query: "q" });
    assert.strictEqual(seen.length, start + 2);
    assert.strictEqual(seen[seen.length - 1].body.messages.length, 2);
    assert.strictEqual(seen[seen.length - 1].body.messages[1].role, "assistant");
    assert.strictEqual(out.usage.promptTokens, 30);
    assert.ok(out.summary.includes("31도"));
  });

  await check("검색이 실패하면 오류로 알린다 (빈 결과인 척하지 않는다)", async () => {
    reply = {
      body: {
        content: [
          { type: "server_tool_use", id: "s", name: "web_search", input: { query: "q" } },
          { type: "web_search_tool_result", tool_use_id: "s", content: { type: "web_search_tool_result_error", error_code: "too_many_requests" } },
        ],
        usage: {},
        stop_reason: "end_turn",
      },
    };
    await assert.rejects(() => anthropic.webSearch(connection, model, { query: "q" }), (err) => err.status === 429);
  });

  await check("찾았는데 맞는 것이 없으면 빈 결과다 (오류가 아니다)", async () => {
    reply = { body: { content: [{ type: "web_search_tool_result", tool_use_id: "s", content: [] }, { type: "text", text: "찾지 못했어요." }], usage: {}, stop_reason: "end_turn" } };
    const out = await anthropic.webSearch(connection, model, { query: "q" });
    assert.strictEqual(out.results.length, 0);
    assert.strictEqual(out.summary, "찾지 못했어요.");
  });

  await check("계정에서 웹 검색이 꺼져 있으면 그 까닭을 사람이 읽을 말로 바꿀 수 있다", async () => {
    reply = { status: 400, body: { type: "error", error: { type: "invalid_request_error", message: "web search is not enabled for this organization" } } };
    const websearch = require("../integrations/connectors/websearch");
    await assert.rejects(
      () => anthropic.webSearch(connection, model, { query: "q" }),
      (err) => /웹 검색이 꺼져/.test(websearch.internals.plainFailure(err, "ai"))
    );
  });

  server.close();
  console.log(`\n${passed} checks passed`);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
