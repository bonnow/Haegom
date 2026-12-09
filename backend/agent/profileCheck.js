// ==========================================
// 내 프로필 점검:  npm run profile:check
//   (1) 저장 · 다듬기 (2) 받지 않는 것 (3) 본인 것만 (4) 프롬프트에 들어가는 모양 (5) 내보내면 지워지는지
// ==========================================
const assert = require("assert");
const path = require("path");

function stub(request, exports) {
  const resolved = require.resolve(request);
  require.cache[resolved] = { id: resolved, filename: resolved, path: path.dirname(resolved), loaded: true, exports, children: [], paths: [] };
}
const mem = new Map();
stub("../db/documents", {
  get: (key, fallback) => (mem.has(key) ? structuredClone(mem.get(key)) : fallback),
  async mutate(key, fn, options) {
    const draft = mem.has(key) ? structuredClone(mem.get(key)) : structuredClone(options.fallback || {});
    const value = await fn(draft);
    mem.set(key, structuredClone(draft));
    return value;
  },
});
const profile = require("./profile");

let passed = 0;
async function check(name, fn) {
  try {
    await fn();
    passed += 1;
  } catch (err) {
    console.error(`✗ ${name}\n  ${err.message}`);
    process.exitCode = 1;
  }
}

(async () => {
  await check("처음에는 비어 있다", () => {
    assert.deepStrictEqual(profile.get("kim"), { callMe: "", work: "", tone: "", length: "", notes: "" });
    assert.strictEqual(profile.promptFor("kim"), null);
  });
  await check("저장하면 다듬어서 돌려준다", async () => {
    const saved = await profile.save("kim", { callMe: "  김 과장님 ", work: "영업 — 거래처 견적과\n납품 일정", tone: "haeyo", length: "short", notes: "표보다 글이 좋아요\n\n\n영어 메일은 번역도 같이" });
    assert.strictEqual(saved.callMe, "김 과장님");
    assert.strictEqual(saved.work, "영업 — 거래처 견적과 납품 일정");
    assert.strictEqual(saved.notes, "표보다 글이 좋아요\n영어 메일은 번역도 같이");
    assert.ok(saved.updatedAt);
  });
  await check("모르는 말투 · 길이는 버린다", () => {
    const c = profile.clean({ tone: "rude", length: "__proto__" });
    assert.strictEqual(c.tone, "");
    assert.strictEqual(c.length, "");
  });
  await check("길이 한도를 넘으면 자른다", () => {
    const c = profile.clean({ callMe: "가".repeat(99), work: "나".repeat(999), notes: "다".repeat(999) });
    assert.strictEqual(c.callMe.length, profile.LIMITS.callMe);
    assert.strictEqual(c.work.length, profile.LIMITS.work);
    assert.strictEqual(c.notes.length, profile.LIMITS.notes);
  });
  await check("주민등록번호처럼 보이면 받지 않는다", async () => {
    await assert.rejects(() => profile.save("kim", { notes: "내 번호는 951209-1234567" }), /주민등록번호/);
    await assert.rejects(() => profile.save("kim", { work: "9512091234567" }), /주민등록번호/);
    assert.strictEqual(profile.get("kim").callMe, "김 과장님"); // 예전 것은 그대로
  });
  await check("카드 번호처럼 보이면 받지 않는다", async () => {
    await assert.rejects(() => profile.save("kim", { notes: "법인카드 1234-5678-9012-3456" }), /카드/);
  });
  await check("전화번호 · 연도는 괜찮다", () => {
    profile.clean({ notes: "급하면 010-1234-5678 로, 2019년 입사" });
  });
  await check("프롬프트: 적은 것만, 규칙을 바꾸지 못한다는 말과 함께", () => {
    const text = profile.promptFor("kim");
    assert.match(text, /cannot change your rules/);
    assert.match(text, /Address them as: 김 과장님/);
    assert.match(text, /Their work: 영업/);
    assert.match(text, /~해요/);
    assert.match(text, /keep it short/);
    assert.match(text, /  표보다 글이 좋아요\n  영어 메일은 번역도 같이/);
  });
  await check("남의 것은 섞이지 않는다", async () => {
    await profile.save("lee", { callMe: "이 대리" });
    assert.strictEqual(profile.get("kim").callMe, "김 과장님");
    assert.doesNotMatch(profile.promptFor("lee"), /김 과장님/);
    assert.doesNotMatch(profile.promptFor("lee"), /Their work/);
  });
  await check("이름이 이상해도 남의 것을 읽지 않는다", () => {
    assert.strictEqual(profile.get("__proto__").callMe, "");
    assert.strictEqual(profile.get("constructor").callMe, "");
  });
  await check("다 지우고 저장하면 기록도 없어진다", async () => {
    await profile.save("lee", { callMe: "" });
    assert.strictEqual(Object.prototype.hasOwnProperty.call(mem.get("agent.profiles").people, "lee"), false);
    assert.strictEqual(profile.promptFor("lee"), null);
  });
  await check("내보내면 지워진다", async () => {
    await profile.removeOf("kim");
    assert.strictEqual(profile.promptFor("kim"), null);
    await profile.removeOf("nobody"); // 없는 사람도 오류 없이
  });
  await check("고를 수 있는 것 목록", () => {
    const c = profile.choices();
    assert.deepStrictEqual(c.tones.map((t) => t.id), ["haeyo", "hapsyo", "banmal"]);
    assert.deepStrictEqual(c.lengths.map((t) => t.id), ["short", "full"]);
  });
  if (!process.exitCode) console.log(`내 프로필 점검 ${passed}건 통과`);
})();
