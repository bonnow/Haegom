// 새 버전 알리기 점검:  node system/updatesCheck.js   (GitHub 은 대역)
const assert = require("assert");
const updates = require("./updates");
const { parse, compare, tidy, deps } = updates._internals;

let doc = null;
deps.documents = () => ({ get: () => doc, set: async (key, value) => void (doc = value) });
let now = Date.parse("2026-12-22T00:00:00Z");
deps.now = () => now;
deps.platform = () => "darwin";
let github = [];
deps.fetchReleases = async (repo) => {
  assert.strictEqual(repo, updates.info().repo);
  if (github instanceof Error) throw github;
  return github;
};
const CURRENT = updates.info().version;
const [M, m, p] = parse(CURRENT);
const NEXT = `${M}.${m}.${p + 1}`;
const NEXT2 = `${M}.${m + 1}.0`;
const release = (version, extra = {}) => ({ tag_name: `v${version}`, name: `해곰 ${version}`, published_at: "2026-12-20T00:00:00Z", body: `- ${version} 에서 바뀐 것`, html_url: `https://github.com/bonnow/Haegom/releases/tag/v${version}`, assets: [], ...extra });

let passed = 0;
async function check(name, fn) {
  await fn();
  passed++;
  console.log(`  ✓ ${name}`);
}

(async () => {
  await check("버전 비교: v 가 붙어도, 자리가 모자라도, 꼬리가 있어도", async () => {
    assert.ok(compare("v1.10.0", "1.9.9") > 0);
    assert.ok(compare("1.2", "1.2.0") === 0);
    assert.ok(compare("2.0.0-beta", "1.9.0") > 0);
    assert.strictEqual(compare("이상한 것", "1.0.0"), 0);
    assert.strictEqual(parse("abc"), null);
  });

  await check("처음에는 확인한 적이 없고, 최신으로 본다 (알리지 않는다)", async () => {
    const s = updates.status();
    assert.deepStrictEqual([s.current, s.upToDate, s.notify, s.checkedAt, s.auto], [CURRENT, true, false, null, true]);
  });

  await check("새 버전이 있으면 알린다 — 새것부터, 설명과 이 PC 에 맞는 설치 파일까지", async () => {
    github = [
      release(CURRENT),
      release(NEXT, { body: "- 캘린더에 Google 일정이 같이 보여요\r\n- 답이 쓰는 대로 나와요" }),
      release(NEXT2, { assets: [{ name: "Haegom-setup.exe", browser_download_url: "https://github.com/bonnow/Haegom/releases/download/x/Haegom-setup.exe", size: 5 }, { name: "Haegom.dmg", browser_download_url: "https://github.com/bonnow/Haegom/releases/download/x/Haegom.dmg", size: 9 }] }),
      release("99.0.0", { draft: true }),
      release("98.0.0", { prerelease: true }),
      { tag_name: "nightly", body: "x" },
    ];
    const s = await updates.check();
    assert.strictEqual(s.upToDate, false);
    assert.strictEqual(s.latest, NEXT2);
    assert.deepStrictEqual(s.releases.map((r) => r.version), [NEXT2, NEXT], "지금 버전과 초안 · 시험판은 빠진다");
    assert.strictEqual(s.releases[1].notes, "- 캘린더에 Google 일정이 같이 보여요\n- 답이 쓰는 대로 나와요");
    assert.strictEqual(s.download.name, "Haegom.dmg");
    assert.strictEqual(s.notify, true);
    assert.ok(s.checkedAt);
  });

  await check("나중에 알려 주기: 그날까지는 알리지 않고, 지나면 다시 알린다", async () => {
    let s = await updates.choose({ snoozeDays: 7 });
    assert.strictEqual(s.notify, false);
    assert.ok(s.snoozeUntil);
    now += 8 * 24 * 60 * 60 * 1000;
    s = updates.status();
    assert.strictEqual(s.notify, true);
    assert.strictEqual(s.snoozeUntil, null);
    await assert.rejects(() => updates.choose({ snoozeDays: 400 }), (err) => err.status === 400);
  });

  await check("이 버전 건너뛰기: 그 버전은 알리지 않지만, 더 새 버전이 나오면 다시 알린다", async () => {
    let s = await updates.choose({ skip: true });
    assert.deepStrictEqual([s.skipped, s.notify, s.upToDate], [true, false, false], "건너뛰어도 새 버전이 있다는 것은 화면에 보인다");
    github = [...github, release(`${M + 1}.0.0`)];
    s = await updates.check();
    assert.deepStrictEqual([s.latest, s.skipped, s.notify], [`${M + 1}.0.0`, false, true]);
  });

  await check("확인하지 못하면 까닭을 적고, 받아 둔 목록은 그대로 둔다", async () => {
    github = Object.assign(new Error("Could not reach GitHub"), { status: 0 });
    let s = await updates.check();
    assert.strictEqual(s.problem, "unreachable");
    assert.strictEqual(s.latest, `${M + 1}.0.0`);
    github = Object.assign(new Error("GitHub releases failed (404)"), { status: 404 });
    s = await updates.check();
    assert.strictEqual(s.problem, "not_found");
    github = [];
    s = await updates.check();
    assert.deepStrictEqual([s.problem, s.upToDate], [null, true]);
  });

  await check("끄면 켜 둔 것이 아니다 / 설치 파일은 github.com 의 것만", async () => {
    assert.strictEqual((await updates.choose({ auto: false })).auto, false);
    const t = tidy([release("5.0.0", { assets: [{ name: "Haegom.dmg", browser_download_url: "https://evil.example/Haegom.dmg" }] })], "darwin");
    assert.strictEqual(t[0].download, null);
    assert.strictEqual(tidy([release("5.0.0", { html_url: "https://evil.example/x" })], "darwin")[0].url, "");
  });

  console.log(`\n새 버전 알리기 점검 ${passed}건 통과`);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
