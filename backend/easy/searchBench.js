// ==========================================
// 검색 비교:  npm run search:bench   (backend 폴더에서)
//
//   다음(카카오) · Tavily · Claude 검색에 사무실에서 실제로 물을 법한 질문 20개를 똑같이 묻고,
//   돌아온 것을 bench-results/search-<시각>.json · .md 로 남긴다. 어느 쪽이 나은지는 그 파일을 읽고 판단한다.
//
//   키는 실행할 때 화면에서 받는다 (입력이 보이지 않는다). 파일에도, 기록에도 남기지 않는다.
//   키를 넣지 않은 서비스는 건너뛴다.
//
//   드는 돈: 다음 0원 (하루 3만 건 무료) · Tavily 무료 한도에서 20번 · Claude 검색 20번 ≈ $0.2 + 읽은 글 값
// ==========================================
const fs = require("fs");
const path = require("path");
const readline = require("readline");

const QUESTIONS = [
  { q: "오늘 서울 날씨", kind: "지금" },
  { q: "이번 주 원달러 환율", kind: "지금" },
  { q: "오늘 코스피 지수", kind: "지금" },
  { q: "2027년 최저임금", kind: "올해 바뀌는 것" },
  { q: "2027년 4대보험 요율", kind: "올해 바뀌는 것" },
  { q: "2026년 2기 부가세 확정신고 기한", kind: "올해 바뀌는 것" },
  { q: "연말정산 간소화 서비스 2027년 오픈 날짜", kind: "올해 바뀌는 것" },
  { q: "법인세 중간예납 기한", kind: "제도" },
  { q: "육아휴직 급여 상한액", kind: "제도" },
  { q: "5인 미만 사업장 연차 발생 여부", kind: "제도" },
  { q: "퇴직금 계산 방법", kind: "제도" },
  { q: "전자세금계산서 발행 기한 지나면 가산세", kind: "제도" },
  { q: "사업자등록증 재발급 온라인 방법", kind: "방법" },
  { q: "홈택스 공동인증서 등록 오류", kind: "방법" },
  { q: "엑셀 VLOOKUP #N/A 오류 해결", kind: "방법" },
  { q: "윈도우 11 네트워크 프린터 연결 안됨", kind: "방법" },
  { q: "KTX 서울 부산 요금", kind: "가격" },
  { q: "우체국 택배 요금표", kind: "가격" },
  { q: "강남역 근처 소규모 회의실 대여", kind: "동네" },
  { q: "판교 점심 회식 장소 추천", kind: "동네" },
];

const LIMIT = 5;
const TIMEOUT_MS = 30000;
const CLAUDE_MODELS = ["claude-haiku-5-5", "claude-haiku-4-5"];
const CLAUDE_PRICE = { in: 0.1, out: 0.5, perSearch: 0.01 }; // 달러 · 백만 토큰당 (Haiku 5.5, 2026-12)

// ---------- 화면에서 키 받기 (입력이 보이지 않게) ----------
//   붙여 넣은 줄이 한꺼번에 들어와도 잃지 않게 줄을 모아 두고 차례로 꺼낸다
let rl = null;
let muted = false;
const lines = [];
const waiting = [];
function askHidden(question) {
  if (!rl) {
    rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: Boolean(process.stdin.isTTY) });
    rl._writeToOutput = (s) => {
      if (!muted) rl.output.write(s);
    };
    rl.on("line", (line) => (waiting.length ? waiting.shift()(line) : lines.push(line)));
    rl.on("close", () => waiting.splice(0).forEach((w) => w("")));
  }
  process.stdout.write(question);
  muted = true;
  return new Promise((resolve) => {
    const done = (answer) => {
      muted = false;
      process.stdout.write("\n");
      resolve(String(answer || "").trim());
    };
    if (lines.length) done(lines.shift());
    else waiting.push(done);
  });
}

// ---------- 공통 ----------
const plain = (v) =>
  String(v || "")
    .replace(/<[^>]{0,40}>/g, "")
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
const clip = (v, n) => (v.length > n ? `${v.slice(0, n)}…` : v);

async function fetchJson(url, options) {
  const res = await fetch(url, { ...options, signal: AbortSignal.timeout(TIMEOUT_MS) });
  const text = await res.text();
  let data = null;
  try {
    data = JSON.parse(text);
  } catch {
    /* 아래에서 처리 */
  }
  if (!res.ok) {
    const why = (data && (data.message || (data.error && (data.error.message || data.error)) || data.detail)) || text.slice(0, 200);
    throw Object.assign(new Error(`${res.status} ${typeof why === "string" ? why : JSON.stringify(why)}`), { status: res.status });
  }
  return data;
}

async function timed(fn) {
  const started = Date.now();
  try {
    return { ok: true, ms: Date.now() - started, ...(await fn()), ms: Date.now() - started };
  } catch (err) {
    return { ok: false, ms: Date.now() - started, error: err.message };
  }
}

// ---------- 다음 (해곰의 커넥터와 같은 방식: 웹문서 3 + 블로그로 채우기) ----------
async function kakao(key, query) {
  const ask = (kind) =>
    fetchJson(`https://dapi.kakao.com/v2/search/${kind}?${new URLSearchParams({ query, size: String(LIMIT), sort: "accuracy" })}`, {
      headers: { Authorization: `KakaoAK ${key}` },
    });
  const [web, blog] = await Promise.all([ask("web"), ask("blog")]);
  const map = (kind) => (d) => ({ kind, title: plain(d.title), url: d.url, snippet: clip(plain(d.contents), 300), date: d.datetime ? String(d.datetime).slice(0, 10) : "" });
  const webList = (web.documents || []).map(map("웹"));
  const blogList = (blog.documents || []).map(map("블로그"));
  const picked = webList.slice(0, Math.ceil(LIMIT * 0.6));
  for (const r of [...blogList, ...webList.slice(picked.length)]) {
    if (picked.length >= LIMIT) break;
    if (!picked.some((p) => p.url === r.url)) picked.push(r);
  }
  return { results: picked, costUsd: 0 };
}

// ---------- Tavily (해곰과 같은 basic 검색) ----------
async function tavily(key, query) {
  const data = await fetchJson("https://api.tavily.com/search", {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({ query, max_results: LIMIT, search_depth: "basic" }),
  });
  return {
    results: (data.results || []).map((r) => ({ title: plain(r.title), url: r.url, snippet: clip(plain(r.content), 300), date: r.published_date || "" })),
    costUsd: 0.008,
  };
}

// ---------- Claude 검색 (해곰의 'ai' 검색과 같은 도구) ----------
let claudeModel = null;
async function claude(key, query) {
  const today = new Date().toISOString().slice(0, 10);
  const body = (model) => ({
    model,
    max_tokens: 700,
    tools: [{ type: "web_search_20250305", name: "web_search", max_uses: 2 }],
    messages: [
      {
        role: "user",
        content: `오늘은 ${today} 이에요. 한국의 작은 사무실 직원이 물었어요: "${query}"\n웹에서 찾아보고 한국어로 4문장 안에 답해 주세요. 모르면 모른다고 하세요.`,
      },
    ],
  });
  const call = (model) =>
    fetchJson("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: { "x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json" },
      body: JSON.stringify(body(model)),
    });
  let data;
  for (const model of claudeModel ? [claudeModel] : CLAUDE_MODELS) {
    try {
      data = await call(model);
      claudeModel = model;
      break;
    } catch (err) {
      if (err.status !== 404 || model === CLAUDE_MODELS[CLAUDE_MODELS.length - 1]) throw err;
    }
  }
  const answer = [];
  const sources = [];
  for (const block of data.content || []) {
    if (block.type === "text") {
      answer.push(block.text);
      for (const c of block.citations || []) if (c.url && !sources.some((s) => s.url === c.url)) sources.push({ title: plain(c.title), url: c.url });
    }
    if (block.type === "web_search_tool_result" && Array.isArray(block.content)) {
      for (const r of block.content) if (r.url && !sources.some((s) => s.url === r.url)) sources.push({ title: plain(r.title), url: r.url, unused: true });
    }
  }
  const u = data.usage || {};
  const searches = (u.server_tool_use && u.server_tool_use.web_search_requests) || 0;
  const costUsd = ((u.input_tokens || 0) * CLAUDE_PRICE.in + (u.output_tokens || 0) * CLAUDE_PRICE.out) / 1e6 + searches * CLAUDE_PRICE.perSearch;
  return {
    model: claudeModel,
    answer: answer.join("").trim(),
    results: sources.filter((s) => !s.unused).concat(sources.filter((s) => s.unused)).slice(0, 8),
    tokens: { in: u.input_tokens || 0, out: u.output_tokens || 0, searches },
    costUsd: Math.round(costUsd * 10000) / 10000,
  };
}

// ---------- 실행 ----------
async function main() {
  console.log("검색 비교 — 키는 화면에 보이지 않고, 어디에도 저장되지 않아요. 없으면 그냥 Enter.\n");
  const keys = {
    kakao: await askHidden("다음(카카오) REST API 키: "),
    tavily: await askHidden("Tavily 키 (tvly-…): "),
    claude: await askHidden("Claude API 키 (sk-ant-…): "),
  };
  rl.close();
  const runners = { kakao, tavily, claude };
  const active = Object.keys(runners).filter((k) => keys[k]);
  if (!active.length) {
    console.log("키를 하나도 넣지 않아서 그만둘게요.");
    return;
  }
  console.log(`\n${active.join(" · ")} 로 ${QUESTIONS.length}개 질문을 물어볼게요.\n`);

  const rows = [];
  for (const [i, item] of QUESTIONS.entries()) {
    const row = { n: i + 1, question: item.q, kind: item.kind };
    await Promise.all(active.map(async (name) => (row[name] = await timed(() => runners[name](keys[name], item.q)))));
    rows.push(row);
    const mark = active.map((n) => `${n} ${row[n].ok ? `${(row[n].results || []).length}건 ${(row[n].ms / 1000).toFixed(1)}초` : `실패(${clip(row[n].error, 60)})`}`);
    console.log(`${String(i + 1).padStart(2)}. ${item.q}\n    ${mark.join(" | ")}`);
    // 첫 질문에서 모두 실패한 서비스는 키가 틀린 것 — 나머지는 건너뛴다
    if (i === 0) for (const n of [...active]) if (!row[n].ok && [400, 401, 403].includes(Number(String(row[n].error).slice(0, 3)))) active.splice(active.indexOf(n), 1);
  }

  const summary = {};
  for (const name of Object.keys(runners).filter((k) => keys[k])) {
    const got = rows.map((r) => r[name]).filter(Boolean);
    const ok = got.filter((r) => r.ok);
    summary[name] = {
      ok: ok.length,
      failed: got.length - ok.length,
      avgSeconds: ok.length ? Math.round(ok.reduce((s, r) => s + r.ms, 0) / ok.length / 100) / 10 : null,
      totalUsd: Math.round(ok.reduce((s, r) => s + (r.costUsd || 0), 0) * 1000) / 1000,
      ...(name === "claude" && claudeModel ? { model: claudeModel } : {}),
    };
  }

  const stamp = new Date().toISOString().slice(0, 16).replace(/[T:]/g, "-");
  const dir = path.join(__dirname, "..", "..", "bench-results");
  fs.mkdirSync(dir, { recursive: true });
  const base = path.join(dir, `search-${stamp}`);
  fs.writeFileSync(`${base}.json`, JSON.stringify({ ranAt: new Date().toISOString(), limit: LIMIT, summary, rows }, null, 2));

  const md = [`# 검색 비교 ${stamp}`, "", "| 서비스 | 성공 | 실패 | 평균 시간 | 20개 비용 |", "|---|---|---|---|---|"];
  for (const [n, s] of Object.entries(summary)) md.push(`| ${n}${s.model ? ` (${s.model})` : ""} | ${s.ok} | ${s.failed} | ${s.avgSeconds ?? "-"}초 | $${s.totalUsd} |`);
  for (const r of rows) {
    md.push("", `## ${r.n}. ${r.question} _(${r.kind})_`);
    for (const n of Object.keys(summary)) {
      const x = r[n];
      if (!x) continue;
      md.push("", `**${n}** ${x.ok ? `${(x.ms / 1000).toFixed(1)}초` : `실패: ${x.error}`}`);
      if (x.answer) md.push("", `> ${x.answer.replace(/\n+/g, " ")}`);
      for (const res of x.results || []) md.push(`- ${res.kind ? `[${res.kind}] ` : ""}${res.title}${res.date ? ` (${res.date})` : ""} — ${res.url}${res.snippet ? `\n  ${res.snippet}` : ""}`);
    }
  }
  fs.writeFileSync(`${base}.md`, md.join("\n") + "\n");

  console.log("\n요약");
  for (const [n, s] of Object.entries(summary)) console.log(`  ${n}: 성공 ${s.ok} · 실패 ${s.failed} · 평균 ${s.avgSeconds ?? "-"}초 · $${s.totalUsd}`);
  console.log(`\n결과: ${path.relative(process.cwd(), base)}.json / .md`);
  console.log("Claude 에게 '다 돌렸어' 라고 말해 주세요.");
}

main().catch((err) => {
  console.error("멈췄어요:", err.message);
  process.exitCode = 1;
});
