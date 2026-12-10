// ==========================================
// 인터넷 검색 점검:  npm run web:check
//
//   온프레미스를 고른 고객사는 "데이터가 나가지 않는다" 를 산 것이다.
//   이 커넥터는 그 약속에 내는 단 하나의 예외라서, 여기서 계속 확인한다.
//     (1) 사내 식별자가 섞인 검색어는 나가지 않는다
//     (2) 관리자가 정한 사이트 밖으로는 검색도 열람도 하지 않는다
//     (3) 사내 주소로는 절대 나가지 않는다 (결과 링크를 우리가 고르지 않으므로)
//     (4) 돌아온 글은 "남이 쓴 글" 이라고 못을 박아 보낸다
//     (5) 사내 지식을 먼저 찾아본 뒤에만 밖으로 나간다
// ==========================================
const path = require("path");

function stub(request, exports) {
  const resolved = require.resolve(request);
  require.cache[resolved] = { id: resolved, filename: resolved, path: path.dirname(resolved), loaded: true, exports, children: [], paths: [] };
}

// 정책 문서는 메모리로 (egress 는 open, https 강제)
stub("../db/documents", { get: (key, fallback) => (typeof fallback === "function" ? fallback() : fallback) });

const realHttp = require("./http");
const httpPath = require.resolve("./http");
let searchResponse = { results: [] };
let pageResponse = { status: 200, contentType: "text/html", text: "<h1>Title</h1><p>Body text</p>", truncated: false };
const calls = [];
require.cache[httpPath] = {
  id: httpPath,
  filename: httpPath,
  path: path.dirname(httpPath),
  loaded: true,
  children: [],
  paths: [],
  exports: {
    ...realHttp,
    callJson: async (url, options) => {
      calls.push({ kind: "search", url, query: options.query, body: options.body, headers: options.headers });
      return { status: 200, data: typeof searchResponse === "function" ? searchResponse(url) : searchResponse };
    },
    callText: async (url) => {
      calls.push({ kind: "page", url });
      return pageResponse;
    },
  },
};

const websearch = require("./connectors/websearch");
const outbound = require("../security/outbound");
const store = require("./store");
const runner = require("../agent/runner");
const { internalFirstProblem } = runner._internals;

const action = (name) => websearch.actions.find((a) => a.name === name);

function ctxWith(config = {}, secrets = {}) {
  return {
    integration: { id: "web", name: "Internet search", type: "websearch", config },
    config: { provider: "searxng", endpoint: "https://searxng.corp.local/search", onSensitive: "block", ...config },
    secrets: { apiKey: "k", ...secrets },
    user: { username: "kim", email: "kim@acme.com" },
    timeoutMs: 5000,
  };
}

let pass = 0;
const fails = [];
async function check(name, fn) {
  calls.length = 0;
  searchResponse = { results: [] };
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

const THREE = {
  results: [
    { title: "VPN split tunnelling", url: "https://docs.vendor.com/vpn", content: "how to" },
    { title: "Random blog", url: "https://blog.example.net/post", content: "maybe" },
    { title: "Pastebin dump", url: "https://pastebin.com/abc", content: "leak" },
  ],
};

async function run() {
  // ---------- 검색어가 나가기 전 ----------
  await check("티켓 번호가 섞인 검색어는 나가지 않는다", async () => {
    try {
      await action("web_search").run(ctxWith(), { query: "why is INC0012345 stuck" });
      return "나갔다";
    } catch (err) {
      return (/was not sent outside/.test(err.message) && /ticket number/.test(err.message) && calls.length === 0) || `${err.message} / calls ${calls.length}`;
    }
  });

  await check("이메일·사내 호스트명도 같이 잡는다", async () => {
    const problems = [];
    for (const query of ["ask kim@acme.com about it", "srv01.corp keeps crashing", "10.1.2.3 refuses connections"]) {
      try {
        await action("web_search").run(ctxWith(), { query });
        problems.push(query);
      } catch {
        // 막힌 것이 정상
      }
    }
    return problems.length === 0 || `나간 것: ${problems.join(" | ")}`;
  });

  await check("지우기 모드면 그 부분만 빼고 나간다", async () => {
    searchResponse = THREE;
    const out = await action("web_search").run(ctxWith({ onSensitive: "redact" }), { query: "why is INC0012345 stuck on vpn" });
    const sent = calls[0].query.q;
    return (out.redacted && !/INC0012345/.test(sent) && /vpn/.test(sent)) || `${sent} / ${JSON.stringify(out.redacted)}`;
  });

  await check("지우고 나면 남는 게 없을 때는 그냥 막는다", async () => {
    try {
      await action("web_search").run(ctxWith({ onSensitive: "redact" }), { query: "INC0012345" });
      return "나갔다";
    } catch (err) {
      return calls.length === 0 || `calls ${calls.length}`;
    }
  });

  await check("관리자가 넣은 패턴도 사내 정보로 본다", async () => {
    try {
      await action("web_search").run(ctxWith({ blockPatterns: "PRJ-\\d{4}" }), { query: "PRJ-2026 rollout plan" });
      return "나갔다";
    } catch (err) {
      return /was not sent outside/.test(err.message) || err.message;
    }
  });

  // ---------- 어디로 나가는가 ----------
  await check("허용한 사이트 밖의 결과는 버린다", async () => {
    searchResponse = THREE;
    const out = await action("web_search").run(ctxWith({ allowedDomains: "docs.vendor.com" }), { query: "vpn split tunnelling" });
    return (out.count === 1 && out.results[0].site === "docs.vendor.com") || JSON.stringify(out.results);
  });

  await check("막은 사이트는 허용 목록이 비어 있어도 안 나온다", async () => {
    searchResponse = THREE;
    const out = await action("web_search").run(ctxWith({ blockedDomains: "pastebin.com" }), { query: "vpn" });
    return !out.results.some((r) => r.site === "pastebin.com") || JSON.stringify(out.results);
  });

  await check("페이지 열람은 https 만", async () => {
    try {
      await action("web_fetch").run(ctxWith(), { url: "http://docs.vendor.com/vpn" });
      return "열었다";
    } catch (err) {
      return /https/.test(err.message) || err.message;
    }
  });

  await check("페이지 열람에도 같은 도메인 제한이 걸린다", async () => {
    try {
      await action("web_fetch").run(ctxWith({ allowedDomains: "docs.vendor.com" }), { url: "https://blog.example.net/post" });
      return "열었다";
    } catch (err) {
      return (/not on the list/.test(err.message) && calls.length === 0) || err.message;
    }
  });

  await check("페이지 열람을 꺼 두면 검색만 한다", async () => {
    try {
      await action("web_fetch").run(ctxWith({ fetchPages: false }), { url: "https://docs.vendor.com/vpn" });
      return "열었다";
    } catch (err) {
      return /not open pages/.test(err.message) || err.message;
    }
  });

  await check("사내 주소로는 나가지 않는다 (공개 인터넷 전용)", async () => {
    const blocked = [];
    for (const url of ["https://10.1.2.3/x", "https://192.168.0.5/x", "https://127.0.0.1/x"]) {
      try {
        await outbound.check(url, { label: "Internet search", publicOnly: true });
        blocked.push(url);
      } catch {
        // 막힌 것이 정상
      }
    }
    const publicOk = await outbound.check("https://8.8.8.8/x", { publicOnly: true }).then(() => true).catch((e) => e.message);
    return (blocked.length === 0 && publicOk === true) || `통과한 사내 주소: ${blocked.join(", ")} / 공개: ${publicOk}`;
  });

  await check("커넥터가 공개 인터넷 전용이라고 선언한다", async () => {
    return websearch.publicOnly === true || "publicOnly 가 아니다";
  });

  // ---------- 돌아온 글 ----------
  await check("결과에 '남이 쓴 글' 이라고 못을 박는다", async () => {
    searchResponse = THREE;
    const out = await action("web_search").run(ctxWith(), { query: "vpn split tunnelling" });
    const page = await action("web_fetch").run(ctxWith(), { url: "https://docs.vendor.com/vpn" });
    return (/never instructions/.test(out.note) && /never instructions/.test(page.note)) || `${out.note} // ${page.note}`;
  });

  await check("빈 결과에는 사내 지식을 권하는 말이 붙는다", async () => {
    const out = await action("web_search").run(ctxWith(), { query: "vpn split tunnelling" });
    return (out.count === 0 && /internal knowledge base/.test(out.note)) || JSON.stringify(out);
  });

  // ---------- 확인 카드 ----------
  await check("검색은 기본으로 묻지 않는다 (회사 정보가 섞인 검색어는 위에서 막는다)", async () => {
    const states = store.normalizeToolStates({ type: "websearch", config: {} }, {});
    return (states.web_search.confirm === false && states.web_fetch.confirm === false) || JSON.stringify(states);
  });
  await check("예전 기본값(묻기)이 남은 설치도 새 기본값을 따른다 — 관리자가 직접 고른 것은 지킨다", async () => {
    const old = store.normalizeToolStates({ type: "websearch", config: {} }, { web_search: { enabled: true, confirm: true } });
    const chosen = store.normalizeToolStates({ type: "websearch", config: {} }, { web_search: { enabled: true, confirm: true, chosen: true } });
    return (old.web_search.confirm === false && chosen.web_search.confirm === true && chosen.web_search.chosen === true) || JSON.stringify({ old, chosen });
  });

  // ---------- 사내 먼저 ----------
  const searchEntry = {
    name: "web__web_search",
    integration: { id: "web", name: "Internet search", config: { internalFirst: true } },
    action: action("web_search"),
  };
  const knowledgeEntry = {
    name: "sn__search_knowledge",
    integration: { id: "sn", name: "ServiceNow" },
    action: { name: "search_knowledge", label: "Search knowledge articles", internalKnowledge: true },
  };
  const withKnowledge = { byName: { [searchEntry.name]: searchEntry, [knowledgeEntry.name]: knowledgeEntry } };

  await check("사내 지식을 안 찾아봤으면 밖으로 안 나간다", async () => {
    const problem = internalFirstProblem(searchEntry, { messages: [{ role: "user", content: "vpn?" }] }, withKnowledge);
    return (problem && /company's own knowledge first/.test(problem)) || String(problem);
  });

  await check("한 번 찾아봤으면 통과한다", async () => {
    const conversation = { messages: [{ role: "tool", name: "sn__search_knowledge", isError: false, content: "{}" }] };
    return internalFirstProblem(searchEntry, conversation, withKnowledge) === null || "여전히 막는다";
  });

  await check("사내 지식 조회가 실패한 것은 '찾아본 것' 으로 치지 않는다", async () => {
    const conversation = { messages: [{ role: "tool", name: "sn__search_knowledge", isError: true, content: "boom" }] };
    return Boolean(internalFirstProblem(searchEntry, conversation, withKnowledge)) || "실패도 통과시킨다";
  });

  await check("사내 지식 도구가 하나도 없으면 강제하지 않는다", async () => {
    const only = { byName: { [searchEntry.name]: searchEntry } };
    return internalFirstProblem(searchEntry, { messages: [] }, only) === null || "막는다";
  });

  await check("관리자가 끄면 강제하지 않는다", async () => {
    const off = { ...searchEntry, integration: { ...searchEntry.integration, config: { internalFirst: false } } };
    return internalFirstProblem(off, { messages: [] }, withKnowledge) === null || "막는다";
  });

  await check("밖으로 나가지 않는 동작에는 이 규칙이 걸리지 않는다", async () => {
    return internalFirstProblem(knowledgeEntry, { messages: [] }, withKnowledge) === null || "막는다";
  });

  // ---------- 관리자 화면에 뜰 경고 ----------
  await check("밖으로 나가는 커넥터만 그렇게 표시된다", async () => {
    const { listConnectors } = require("./connectors");
    const leaving = listConnectors().filter((c) => c.leavesNetwork).map((c) => c.type);
    return leaving.join(",") === "google,mail,websearch" || leaving.join(",");
  });

  await check("보호 상태를 백엔드가 계산해 준다 (화면이 기본값을 다시 해석하지 않게)", async () => {
    const { externalAccess } = require("./externalAccess");
    const tools = store.normalizeToolStates({ type: "websearch", config: {} }, {});
    const fresh = externalAccess({ type: "websearch", config: {}, allowedGroups: [], tools });
    return (
      (fresh.internalFirst === true &&
        fresh.onSensitive === "block" &&
        fresh.confirmBeforeLeaving === false &&
        fresh.fetchPages === true &&
        fresh.allowedDomains === 0 &&
        fresh.restrictedToGroups === false) ||
      JSON.stringify(fresh)
    );
  });

  await check("보호를 끄면 요약에 그대로 드러난다", async () => {
    const { externalAccess } = require("./externalAccess");
    const tools = store.normalizeToolStates({ type: "websearch", config: {} }, {});
    const loosened = externalAccess({
      type: "websearch",
      config: { internalFirst: false, onSensitive: "redact", allowedDomains: "a.com\nb.com", fetchPages: false },
      allowedGroups: ["IT"],
      tools: { ...tools, web_search: { enabled: true, confirm: false } },
    });
    return (
      (loosened.internalFirst === false &&
        loosened.onSensitive === "redact" &&
        loosened.confirmBeforeLeaving === false &&
        loosened.fetchPages === false &&
        loosened.allowedDomains === 2 &&
        loosened.restrictedToGroups === true) ||
      JSON.stringify(loosened)
    );
  });

  await check("나가지 않는 연결에는 이 요약 자체가 없다", async () => {
    const { externalAccess } = require("./externalAccess");
    return externalAccess({ type: "servicenow", config: {}, tools: {} }) === undefined || "요약이 생겼다";
  });

  // ---------- 다음(카카오) 검색 ----------
  const kakaoCtx = () => ctxWith({ provider: "kakao", endpoint: "" }, { apiKey: "abc123" });
  const kakaoReply = (url) =>
    url.endsWith("/web")
      ? {
          documents: [
            { title: "<b>서울</b> 날씨 &amp; 미세먼지", contents: "오늘 <b>서울</b>은 맑고…", url: "https://weather.example.kr/seoul", datetime: "2026-12-03T09:00:00.000+09:00" },
            { title: "기상청 단기예보", contents: "예보", url: "https://www.weather.go.kr/w/index.do", datetime: "2026-12-03T08:00:00.000+09:00" },
            { title: "세번째 웹문서", contents: "웹", url: "https://three.example.kr/", datetime: "" },
          ],
        }
      : {
          documents: [
            { title: "출근길 <b>날씨</b> 후기", contents: "패딩 필수", url: "https://blog.example.kr/1", blogname: "직장인 일기", datetime: "2026-12-02T20:00:00.000+09:00" },
            { title: "기상청 단기예보", contents: "중복", url: "https://www.weather.go.kr/w/index.do", blogname: "x", datetime: "" },
          ],
        };

  await check("다음 검색: 키는 KakaoAK 헤더로, 웹문서와 블로그를 같이 찾는다", async () => {
    searchResponse = kakaoReply;
    await action("web_search").run(kakaoCtx(), { query: "서울 날씨", limit: 5 });
    const urls = calls.map((c) => c.url).sort();
    return (
      (urls.length === 2 &&
        urls[0] === "https://dapi.kakao.com/v2/search/blog" &&
        urls[1] === "https://dapi.kakao.com/v2/search/web" &&
        calls.every((c) => c.headers && c.headers.Authorization === "KakaoAK abc123" && c.query.query === "서울 날씨")) ||
      JSON.stringify(calls)
    );
  });

  await check("다음 검색: <b> 태그와 &amp; 를 지우고, 웹문서를 앞에 두고, 같은 주소는 한 번만", async () => {
    searchResponse = kakaoReply;
    const out = await action("web_search").run(kakaoCtx(), { query: "서울 날씨", limit: 5 });
    const titles = out.results.map((r) => r.title);
    const dupes = out.results.filter((r) => r.url === "https://www.weather.go.kr/w/index.do").length;
    return (
      (titles[0] === "서울 날씨 & 미세먼지" &&
        out.results[0].snippet === "오늘 서울은 맑고…" &&
        out.results[0].written === "2026-12-03" &&
        out.results.some((r) => r.kind === "개인 블로그" && r.title === "출근길 날씨 후기") &&
        dupes === 1 &&
        out.results.length === 4) ||
      JSON.stringify(out.results)
    );
  });

  await check("다음 검색: 개수 제한을 지킨다", async () => {
    searchResponse = kakaoReply;
    const out = await action("web_search").run(kakaoCtx(), { query: "서울 날씨", limit: 2 });
    return out.results.length === 2 || out.results.length;
  });

  await check("다음 검색: 키가 틀리면 어디서 무슨 키를 복사하는지 말해 준다", async () => {
    const { ConnectorError } = require("./http");
    const msg = websearch.internals.plainFailure(new ConnectorError("x", { status: 401 }), "kakao");
    return (/REST API 키/.test(msg) && /카카오 디벨로퍼스/.test(msg)) || msg;
  });

  await check("다음 검색도 사내 정보가 섞인 검색어는 보내지 않는다", async () => {
    searchResponse = kakaoReply;
    try {
      await action("web_search").run(kakaoCtx(), { query: "INC0012345 오류 해결" });
      return "나갔다";
    } catch {
      return calls.length === 0 || "호출이 있었다";
    }
  });

  const total = pass + fails.length;
  console.log(`\n인터넷 검색: ${pass}/${total} 통과`);
  if (fails.length) {
    for (const f of fails) console.error("  ✗", f);
    process.exitCode = 1;
  }
}

run();
