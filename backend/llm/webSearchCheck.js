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
    // raw: 쓰는 대로 보내는 응답 (조각을 따로따로 보낸다 — 조각이 글자 중간에서 끊겨도 되는지 같이 본다)
    if (out.raw) {
      res.setHeader("Content-Type", out.type || "text/event-stream");
      const bytes = Buffer.from(out.raw, "utf8");
      const step = out.step || 37;
      for (let i = 0; i < bytes.length; i += step) res.write(bytes.subarray(i, i + step));
      return res.end();
    }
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

  await check("답까지 쓰게 하면: 질문을 그대로 묻고, 찾기 전에 한 말은 빼고, 인용한 곳에 출처 자리를 넣는다", async () => {
    reply = { body: SEARCHED };
    seen.length = 0;
    const out = await anthropic.webSearch(connection, model, { query: "Perth weather today", answerFor: { question: "퍼스 날씨 알려줘", style: "짧게 말해요", today: "2026년 12월 22일 화요일" } });
    const sent = seen[0].body;
    assert.ok(/shown to them as the answer/.test(sent.system) && sent.system.includes("짧게 말해요") && sent.system.includes("2026년 12월 22일"));
    assert.ok(sent.messages[0].content.startsWith("퍼스 날씨 알려줘") && sent.messages[0].content.includes("Perth weather today"));
    assert.strictEqual(out.answer.text, "오늘 퍼스는 맑고 최고 31도예요.\u27e60\u27e7");
    assert.deepStrictEqual(out.answer.urls, ["https://www.bom.gov.au/wa/forecasts/perth.shtml"]);
    assert.ok(!out.answer.text.includes("찾아볼게요"));
    // 답을 맡기지 않았을 때는 예전 그대로다
    const plain = await anthropic.webSearch(connection, model, { query: "Perth weather today" });
    assert.strictEqual(plain.answer, undefined);
    assert.ok(/search step/.test(seen[1].body.system));
  });

  // ---------- 쓰는 대로 받기 ----------
  const progress = require("../lib/progress");
  const sse = (events) => events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join("");
  const listen = async (fn) => {
    const got = [];
    const out = await progress.run((e) => got.push(e), fn);
    return { out, got, text: got.filter((e) => e.type === "delta").map((e) => e.text).join("") };
  };

  await check("대화: 쓰는 대로 내보내고, 끝나면 예전과 같은 모양으로 돌려준다 (도구 호출 포함)", async () => {
    reply = {
      raw: sse([
        { type: "message_start", message: { usage: { input_tokens: 50, output_tokens: 1 } } },
        { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
        { type: "ping" },
        { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "안녕하세요, 오늘 일정은 " } },
        { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "회의 두 개예요. 첫 회의는 10시에 시작해요." } },
        { type: "content_block_stop", index: 0 },
        { type: "content_block_start", index: 1, content_block: { type: "tool_use", id: "toolu_1", name: "cal__list", input: {} } },
        { type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: '{"day":"2026' } },
        { type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: '-12-22"}' } },
        { type: "content_block_stop", index: 1 },
        { type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 40 } },
        { type: "message_stop" },
      ]),
    };
    seen.length = 0;
    const { out, text } = await listen(() => anthropic.chat(connection, model, { messages: [{ role: "user", content: "오늘 일정" }], tools: [], options: { live: true } }));
    assert.strictEqual(seen[0].body.stream, true);
    assert.strictEqual(out.text, "안녕하세요, 오늘 일정은 회의 두 개예요. 첫 회의는 10시에 시작해요.");
    assert.strictEqual(text, out.text, "화면에 간 글자가 답과 같아야 한다");
    assert.deepStrictEqual(out.toolCalls, [{ id: "toolu_1", name: "cal__list", arguments: { day: "2026-12-22" } }]);
    assert.deepStrictEqual(out.usage, { promptTokens: 50, completionTokens: 40 });
  });

  await check("대화: 듣는 화면이 없거나 보일 답이 아니면 예전 방식으로 부른다", async () => {
    reply = { body: { content: [{ type: "text", text: "네." }], usage: { input_tokens: 1, output_tokens: 1 } } };
    seen.length = 0;
    await anthropic.chat(connection, model, { messages: [{ role: "user", content: "x" }], tools: [], options: { live: true } });
    const { got } = await listen(() => anthropic.chat(connection, model, { messages: [{ role: "user", content: "x" }], tools: [], options: {} }));
    assert.ok(!seen[0].body.stream && !seen[1].body.stream);
    assert.strictEqual(got.length, 0);
  });

  await check("대화: 쓰는 도중의 오류는 오류로 알리고, 오류 응답은 예전과 같은 말로 알린다", async () => {
    reply = { raw: sse([{ type: "message_start", message: { usage: {} } }, { type: "error", error: { type: "overloaded_error", message: "Overloaded" } }]) };
    await assert.rejects(() => listen(() => anthropic.chat(connection, model, { messages: [{ role: "user", content: "x" }], tools: [], options: { live: true } })), (err) => err.retryable === true && /Overloaded/.test(err.message));
    reply = { status: 401, body: { type: "error", error: { type: "authentication_error", message: "invalid x-api-key" } } };
    await assert.rejects(() => listen(() => anthropic.chat(connection, model, { messages: [{ role: "user", content: "x" }], tools: [], options: { live: true } })), (err) => err.status === 401 && /API key/.test(err.message));
  });

  await check("답까지 쓰는 검색: 찾기 전의 말은 보여 주지 않고, 찾은 뒤의 답만 쓰는 대로 보여 준다", async () => {
    reply = {
      raw: sse([
        { type: "message_start", message: { usage: { input_tokens: 10 } } },
        { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
        { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "퍼스 날씨를 찾아볼게요. 잠시만 기다려 주세요." } },
        { type: "content_block_stop", index: 0 },
        { type: "content_block_start", index: 1, content_block: { type: "server_tool_use", id: "srv1", name: "web_search", input: {} } },
        { type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: '{"query":"Perth weather today"}' } },
        { type: "content_block_stop", index: 1 },
        { type: "content_block_start", index: 2, content_block: { type: "web_search_tool_result", tool_use_id: "srv1", content: [{ type: "web_search_result", url: "https://www.bom.gov.au/wa/forecasts/perth.shtml", title: "Perth Forecast", encrypted_content: "x" }] } },
        { type: "content_block_stop", index: 2 },
        { type: "content_block_start", index: 3, content_block: { type: "text", text: "", citations: [] } },
        { type: "content_block_delta", index: 3, delta: { type: "citations_delta", citation: { type: "web_search_result_location", url: "https://www.bom.gov.au/wa/forecasts/perth.shtml", title: "Perth Forecast", cited_text: "Sunny. Max 31." } } },
        { type: "content_block_delta", index: 3, delta: { type: "text_delta", text: "오늘 퍼스는 맑고 최고 31도예요. " } },
        { type: "content_block_delta", index: 3, delta: { type: "text_delta", text: "자외선이 강해요." } },
        { type: "content_block_stop", index: 3 },
        { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 30, server_tool_use: { web_search_requests: 1 } } },
        { type: "message_stop" },
      ]),
      step: 11,
    };
    const { out, got, text } = await listen(() => anthropic.webSearch(connection, model, { query: "Perth weather today", answerFor: { question: "퍼스 날씨 알려줘" } }));
    assert.strictEqual(text, "오늘 퍼스는 맑고 최고 31도예요. 자외선이 강해요.");
    assert.ok(!text.includes("찾아볼게요"));
    assert.strictEqual(out.answer.text, "오늘 퍼스는 맑고 최고 31도예요. 자외선이 강해요.\u27e60\u27e7");
    assert.strictEqual(out.searches, 1);
    assert.strictEqual(out.results[0].snippet, "Sunny. Max 31.");
    assert.ok(got.some((e) => e.type === "stage" && e.kind === "search" && e.label === "Perth weather today"));
    assert.ok(got.some((e) => e.type === "stage" && e.kind === "write"));
  });

  await check("표시만 쓰고 끝난 답은 화면에 번쩍이지 않는다 (처음 몇 자는 모았다가 내보낸다)", async () => {
    const got = [];
    await progress.run((e) => got.push(e), async () => {
      progress.emit({ type: "delta", text: "[[NEED" });
      progress.emit({ type: "delta", text: "_TOOLS]]" });
      progress.emit({ type: "reset" });
      progress.emit({ type: "delta", text: "네, " });
      progress.emit({ type: "delta", text: "오늘은 화요일이고 동지예요." });
      progress.emit({ type: "delta", text: " 좋은 하루 보내세요." });
    });
    assert.ok(got.length >= 1 && got.every((e) => e.type === "delta"), "지울 것이 없으면 지우라는 말도 보내지 않는다");
    assert.strictEqual(got.map((e) => e.text).join(""), "네, 오늘은 화요일이고 동지예요. 좋은 하루 보내세요.");
  });

  await check("이 PC 의 AI: 쓰는 대로 내보내고 통계는 마지막 조각에서 받는다", async () => {
    const ollama = require("./providers/ollama");
    const lines = [
      { message: { role: "assistant", content: "서울은 " }, done: false },
      { message: { role: "assistant", content: "맑아요. 한글이 조각 사이에서 끊겨도 돼요." }, done: false },
      { message: { role: "assistant", content: "", tool_calls: [{ function: { name: "cal__list", arguments: { day: "today" } } }] }, done: false },
      { message: { role: "assistant", content: "" }, done: true, done_reason: "stop", prompt_eval_count: 700, eval_count: 20, eval_duration: 2e9, load_duration: 1e6, prompt_eval_duration: 3e8, total_duration: 3e9 },
    ];
    reply = { raw: lines.map((l) => JSON.stringify(l)).join("\n") + "\n", type: "application/x-ndjson", step: 5 };
    seen.length = 0;
    const local = { name: "내장 Ollama", baseUrl: connection.baseUrl, timeoutMs: 5000 };
    const { out, text } = await listen(() => ollama.chat(local, { model: "gemma4:26b", options: { numCtx: 8192 } }, { messages: [{ role: "user", content: "서울 날씨" }], tools: [], options: { live: true } }));
    assert.strictEqual(seen[0].body.stream, true);
    assert.strictEqual(out.text, "서울은 맑아요. 한글이 조각 사이에서 끊겨도 돼요.");
    assert.strictEqual(text, out.text);
    assert.strictEqual(out.toolCalls[0].name, "cal__list");
    assert.strictEqual(out.usage.completionTokens, 20);
    assert.strictEqual(out.timing.writeMs, 2000);
    // 작업 반장처럼 모양을 정해 준 답은 내보내지 않는다
    reply = { body: { message: { content: "{}" }, done: true } };
    const quiet = await listen(() => ollama.chat(local, { model: "gemma4:12b", options: { numCtx: 8192 } }, { messages: [{ role: "user", content: "x" }], tools: [], options: { live: true, format: { type: "object" } } }));
    assert.strictEqual(quiet.got.length, 0);
    assert.strictEqual(seen[1].body.stream, false);
  });

  server.close();
  console.log(`\n${passed} checks passed`);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
