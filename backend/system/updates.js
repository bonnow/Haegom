// ==========================================
// 새 버전 알리기 (2026-12-22, 주인 결정)
//   · 해곰은 오픈소스다 — 새 버전은 GitHub 의 릴리스 목록에서 확인한다 (우리 서버를 거치지 않는다).
//   · **알려 주기만 한다.** 스스로 받아 설치하지 않는다. 언제 할지는 사람이 고른다:
//       지금 (설치 파일 받기) / 나중에 다시 알려 주기 / 이 버전은 건너뛰기
//   · 무엇이 바뀌었는지는 GitHub 에 가지 않고 이 화면에서 바로 읽는다 — 지금 버전보다 새 릴리스들의 설명을 그대로 보여 준다.
//     (그래서 릴리스 설명은 짧은 한국어 목록으로 쓴다: "- 캘린더에 Google 일정이 같이 보여요")
//   · 하루에 한 번 확인한다. 끌 수 있다. 나가는 것은 "릴리스 목록을 달라" 는 요청 하나뿐이고, 이 PC 의 정보는 보내지 않는다.
//
//   지금 버전: backend/version.json  { version, repo }   (설치본에도 같이 들어간다)
//   저장: 문서 system.updates  { auto, checkedAt, problem, releases[], skipped, snoozeUntil }
// ==========================================
const path = require("path");

const DOC = "system.updates";
const DAY = 24 * 60 * 60 * 1000;
const FIRST_CHECK_MS = 5 * 60 * 1000;
const MAX_NOTES = 4000;
const MAX_RELEASES = 10;

const deps = {
  documents: () => require("../db/documents"),
  // GitHub 은 공개 인터넷이다 — 나가는 주소 정책을 그대로 거친다
  fetchReleases: async (repo) => {
    const { callJson } = require("../integrations/http");
    const outboundContext = require("../security/outboundContext");
    const { data } = await outboundContext.run({ publicOnly: true }, () =>
      callJson(`https://api.github.com/repos/${repo}/releases`, { query: { per_page: 20 }, headers: { Accept: "application/vnd.github+json", "User-Agent": "Haegom" }, timeoutMs: 15000, label: "GitHub", action: "releases" })
    );
    return Array.isArray(data) ? data : [];
  },
  platform: () => process.platform,
  now: () => Date.now(),
};

function info() {
  try {
    const v = require(path.join(__dirname, "..", "version.json"));
    return { version: String(v.version || "0.0.0"), repo: /^[\w.-]+\/[\w.-]+$/.test(String(v.repo || "")) ? v.repo : "bonnow/Haegom" };
  } catch {
    return { version: "0.0.0", repo: "bonnow/Haegom" };
  }
}

/** "v1.2.3" · "1.2" → [1,2,3]. 숫자가 아닌 꼬리(-beta)는 버린다. 읽을 수 없으면 null */
function parse(version) {
  const m = /^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?/.exec(String(version || "").trim());
  return m ? [Number(m[1]), Number(m[2] || 0), Number(m[3] || 0)] : null;
}
/** a 가 b 보다 새 버전이면 양수 */
function compare(a, b) {
  const x = parse(a);
  const y = parse(b);
  if (!x || !y) return 0;
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i];
  return 0;
}

// 이 PC 에 맞는 설치 파일 (릴리스에 올려 둔 것 중에서)
function assetFor(assets, platform) {
  const want = platform === "darwin" ? /\.(dmg|pkg)$/i : platform === "win32" ? /\.(exe|msi)$/i : /\.(AppImage|deb|tar\.gz)$/i;
  const fits = (Array.isArray(assets) ? assets : []).filter((a) => a && want.test(String(a.name || "")) && /^https:\/\/github\.com\//.test(String(a.browser_download_url || "")));
  // 같은 파일이 버전 없는 이름(홈페이지용)으로도 붙어 있다 — 버전이 적힌 쪽을 먼저 고른다
  const hit = fits.find((a) => /\d+\.\d+/.test(String(a.name))) || fits[0];
  return hit ? { name: String(hit.name).slice(0, 120), url: hit.browser_download_url, size: Number(hit.size) || 0 } : null;
}

/** GitHub 릴리스 → 우리가 저장하는 모양. 초안과 시험판은 뺀다 */
function tidy(raw, platform) {
  return (Array.isArray(raw) ? raw : [])
    .filter((r) => r && !r.draft && !r.prerelease && parse(r.tag_name))
    .map((r) => ({
      version: parse(r.tag_name).join("."),
      name: String(r.name || r.tag_name || "").slice(0, 120),
      publishedAt: r.published_at || null,
      notes: String(r.body || "").replace(/\r\n/g, "\n").trim().slice(0, MAX_NOTES),
      url: /^https:\/\/github\.com\//.test(String(r.html_url || "")) ? r.html_url : "",
      download: assetFor(r.assets, platform),
    }))
    .sort((a, b) => compare(b.version, a.version))
    .slice(0, MAX_RELEASES);
}

const saved = () => deps.documents().get(DOC, null) || {};
const save = (change, updatedBy = null) => deps.documents().set(DOC, { ...saved(), ...change }, { updatedBy });

/** 화면이 보는 것 */
function status() {
  const { version, repo } = info();
  const doc = saved();
  const newer = (doc.releases || []).filter((r) => compare(r.version, version) > 0);
  const latest = newer[0] || null;
  const skipped = Boolean(latest && doc.skipped === latest.version);
  const snoozed = Boolean(latest && doc.snoozeUntil && new Date(doc.snoozeUntil).getTime() > deps.now());
  return {
    current: version,
    repo,
    auto: doc.auto !== false,
    checkedAt: doc.checkedAt || null,
    problem: doc.problem || null, // unreachable | not_found | null
    latest: latest ? latest.version : version,
    upToDate: !latest,
    // 지금 버전보다 새 것들 — 새것부터. 화면이 설명(notes)을 그대로 보여 준다
    releases: newer,
    download: latest ? latest.download : null,
    skipped,
    snoozeUntil: snoozed ? doc.snoozeUntil : null,
    // 홈 화면에 알릴 것인가: 새 버전이 있고, 건너뛰지도 미루지도 않았을 때
    notify: Boolean(latest) && !skipped && !snoozed,
  };
}

/** GitHub 에 물어본다. 안 되면 까닭만 적고 예전에 받아 둔 목록은 그대로 둔다 */
async function check({ updatedBy = null } = {}) {
  const { repo } = info();
  try {
    const releases = tidy(await deps.fetchReleases(repo), deps.platform());
    await save({ releases, checkedAt: new Date(deps.now()).toISOString(), problem: null }, updatedBy);
  } catch (err) {
    const notFound = Number(err && err.status) === 404;
    console.warn("[Haegom][updates] 새 버전을 확인하지 못했어요:", err.message);
    await save({ checkedAt: new Date(deps.now()).toISOString(), problem: notFound ? "not_found" : "unreachable" }, updatedBy);
  }
  return status();
}

/** 사람의 선택: 하루에 한 번 확인할지 / 이 버전 건너뛰기 / 며칠 뒤에 다시 알려 주기 */
async function choose({ auto, skip, snoozeDays } = {}, { updatedBy = null } = {}) {
  const change = {};
  if (typeof auto === "boolean") change.auto = auto;
  if (skip === true) {
    const s = status();
    if (!s.upToDate) change.skipped = s.latest;
  } else if (skip === false) change.skipped = null;
  if (snoozeDays !== undefined) {
    const days = Math.round(Number(snoozeDays));
    if (days === 0) change.snoozeUntil = null;
    else if (days >= 1 && days <= 30) change.snoozeUntil = new Date(deps.now() + days * DAY).toISOString();
    else throw Object.assign(new Error("1일에서 30일 사이로 골라 주세요."), { status: 400 });
  }
  if (Object.keys(change).length) await save(change, updatedBy);
  return status();
}

let timer = null;
function start() {
  if (timer) return;
  const tick = () => {
    const doc = saved();
    if (doc.auto === false) return;
    if (doc.checkedAt && deps.now() - new Date(doc.checkedAt).getTime() < DAY - 60 * 1000) return;
    check().catch(() => {});
  };
  const first = setTimeout(tick, FIRST_CHECK_MS);
  if (first.unref) first.unref();
  timer = setInterval(tick, 60 * 60 * 1000); // 한 시간마다 "하루가 지났나" 만 본다
  if (timer.unref) timer.unref();
}
function stop() {
  if (timer) clearInterval(timer);
  timer = null;
}

module.exports = { status, check, choose, start, stop, info, _internals: { parse, compare, tidy, assetFor, deps } };
