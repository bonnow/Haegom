// ==========================================
// 임시 대화 점검:  npm run temp:check
//   임시 대화는 DB 를 한 번도 건드리지 않아야 한다 — 가짜 DB 는 불리기만 해도 실패한다.
//   (1) 만들기 · 잇기 · 저장 (2) 남의 것 (3) 잠금 (4) 지우기 · 오래되면 사라지기 · 개수 한도
// ==========================================
const assert = require("assert");
const path = require("path");

function stub(request, exports) {
  const resolved = require.resolve(request);
  require.cache[resolved] = { id: resolved, filename: resolved, path: path.dirname(resolved), loaded: true, exports, children: [], paths: [] };
}
let dbCalls = 0;
const touched = () => {
  dbCalls += 1;
  throw new Error("임시 대화가 DB 를 건드렸다");
};
stub("../db", { query: touched, tx: touched });
stub("../security/fieldCrypto", new Proxy({ userKey: (user) => `key:${user.id}`, COLUMNS: {} }, { get: (t, k) => (k in t ? t[k] : typeof k === "string" && k === k.toUpperCase() ? {} : touched) }));

const conversations = require("./conversations");
const { tempStore, sweepTemporary, TEMP_IDLE_MS, TEMP_MAX_PER_PERSON } = conversations.temporaryInternals;
const KIM = { id: "local:kim", username: "kim" };
const LEE = { id: "local:lee", username: "lee" };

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
  let id;
  await check("만들면 임시 표시가 붙고 DB 는 안 건드린다", async () => {
    const c = await conversations.create(KIM, "portal", { temporary: true });
    id = c.id;
    assert.strictEqual(c.temporary, true);
    assert.ok(conversations.isTemporary(id));
    assert.strictEqual(conversations.isTemporary("a".repeat(24)), false);
    conversations.append(c, { role: "user", content: "이건 남기지 마" });
    conversations.append(c, { role: "assistant", content: "네" }, { steps: [] });
    await conversations.persist(c);
    assert.strictEqual(c.unsaved.length, 0);
    assert.strictEqual(c.messageCount, 2);
    await conversations.renew(c);
  });
  await check("처리 중에는 다시 못 연다 (잠금)", async () => {
    await assert.rejects(() => conversations.open(id, KIM, "portal"), /Still working/);
  });
  await check("풀면 이어서 열리고 앞의 말이 남아 있다", async () => {
    await conversations.release(tempStore.get(id).conversation);
    const again = await conversations.open(id, KIM, "portal");
    assert.strictEqual(again.temporary, true);
    assert.deepStrictEqual(again.messages.map((m) => m.content), ["이건 남기지 마", "네"]);
    await conversations.release(again);
  });
  await check("남은 못 열고 못 지운다", async () => {
    assert.strictEqual(await conversations.open(id, LEE, "portal"), null);
    assert.strictEqual(await conversations.remove(id, LEE, "portal"), false);
    assert.strictEqual(await conversations.open(id, KIM, "slack"), null);
    assert.ok(tempStore.has(id));
  });
  await check("본인이 지우면 바로 없어진다", async () => {
    assert.strictEqual(await conversations.remove(id, KIM, "portal"), true);
    assert.strictEqual(await conversations.open(id, KIM, "portal"), null);
  });
  await check("오래 쉬면 사라진다", async () => {
    const c = await conversations.create(KIM, "portal", { temporary: true });
    await conversations.release(c);
    sweepTemporary(Date.now() + TEMP_IDLE_MS + 1000);
    assert.strictEqual(tempStore.has(c.id), false);
  });
  await check("한 사람이 여러 개 열면 오래된 것부터 버린다", async () => {
    const made = [];
    for (let i = 0; i < TEMP_MAX_PER_PERSON + 2; i++) {
      const c = await conversations.create(KIM, "portal", { temporary: true });
      tempStore.get(c.id).usedAt += i; // 만든 순서대로
      made.push(c.id);
    }
    const mine = [...tempStore.values()].filter((e) => e.owner === tempStore.get(made[made.length - 1]).owner);
    assert.strictEqual(mine.length, TEMP_MAX_PER_PERSON);
    assert.strictEqual(tempStore.has(made[0]), false);
    assert.ok(tempStore.has(made[made.length - 1]));
  });
  await check("여기까지 DB 는 한 번도 불리지 않았다", () => assert.strictEqual(dbCalls, 0));
  if (!process.exitCode) console.log(`임시 대화 점검 ${passed}건 통과`);
})();
