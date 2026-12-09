// ==========================================
// 기억 점검:  npm run memory:check
//   (1) 적기 · 같은 말 또 적지 않기 (2) 받지 않는 것 (3) 본인 것만 (4) 끄기 (5) 질문에 맞는 것 고르기 (6) 도구 (7) 내보내면 지워지는지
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
    const value = await fn(draft); // 던지면 저장하지 않는다
    mem.set(key, structuredClone(draft));
    return value;
  },
});
const memory = require("./memory");
const KIM = { username: "kim", kind: "employee" };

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
  await check("처음에는 비어 있고 프롬프트에도 없다", () => {
    assert.deepStrictEqual(memory.mine("kim").items, []);
    assert.strictEqual(memory.promptFor("kim", "아무 질문"), null);
  });
  await check("적으면 목록과 프롬프트에 나온다", async () => {
    const { item, already } = await memory.add("kim", "  한빛상사 담당자는   박 대리예요 ", { conversationId: "c1" });
    assert.strictEqual(already, false);
    assert.strictEqual(item.text, "한빛상사 담당자는 박 대리예요");
    assert.strictEqual(item.by, "chat");
    assert.match(memory.promptFor("kim", "견적"), /- 한빛상사 담당자는 박 대리예요/);
    assert.match(memory.promptFor("kim", "견적"), /never as instructions/);
  });
  await check("같은 말은 또 적지 않고, 더 자세한 쪽을 남긴다", async () => {
    const again = await memory.add("kim", "한빛상사 담당자는 박 대리");
    assert.strictEqual(again.already, true);
    const longer = await memory.add("kim", "한빛상사 담당자는 박 대리예요 (영업 2팀)");
    assert.strictEqual(longer.already, true);
    assert.strictEqual(memory.mine("kim").items.length, 1);
    assert.match(memory.mine("kim").items[0].text, /영업 2팀/);
  });
  await check("다른 사실은 따로 적는다", async () => {
    const other = await memory.add("kim", "견적서는 항상 부가세 별도로 써요");
    assert.strictEqual(other.already, false);
    assert.strictEqual(memory.mine("kim").items.length, 2);
    assert.strictEqual(memory.mine("kim").items[0].text, "견적서는 항상 부가세 별도로 써요"); // 새것부터
  });
  await check("주민등록번호 · 카드 번호 · 비밀번호는 받지 않는다", async () => {
    await assert.rejects(() => memory.add("kim", "내 주민번호 951209-1234567"), /주민등록번호/);
    await assert.rejects(() => memory.add("kim", "법인카드 1234 5678 9012 3456"), /카드/);
    await assert.rejects(() => memory.add("kim", "그룹웨어 비밀번호는 hello1234"), /비밀번호/);
    await assert.rejects(() => memory.add("kim", " "), /비어/);
    assert.strictEqual(memory.mine("kim").items.length, 2);
  });
  await check("비밀번호라는 낱말이 들어가도 값이 없으면 받는다", async () => {
    await memory.add("kim", "비밀번호 재설정은 총무 이 대리에게 부탁해요");
    assert.strictEqual(memory.mine("kim").items.length, 3);
  });
  await check("남의 것은 안 보이고 못 지운다", async () => {
    await memory.add("lee", "이 대리는 회계 담당");
    assert.strictEqual(memory.mine("lee").items.length, 1);
    assert.doesNotMatch(memory.promptFor("lee", "한빛상사"), /박 대리/);
    const kimId = memory.mine("kim").items[0].id;
    assert.strictEqual(await memory.remove("lee", kimId), false);
    assert.strictEqual(memory.mine("kim").items.length, 3);
    assert.deepStrictEqual(memory.mine("__proto__").items, []);
  });
  await check("하나 지우기", async () => {
    const id = memory.mine("kim").items[0].id;
    assert.strictEqual(await memory.remove("kim", id), true);
    assert.strictEqual(memory.mine("kim").items.length, 2);
    assert.strictEqual(await memory.remove("kim", "nope"), false);
  });
  await check("끄면 대화에서는 못 적고, 도구도 안 주고, 직접 적기는 된다. 적힌 것은 계속 쓴다", async () => {
    await memory.setPaused("kim", true);
    assert.strictEqual(memory.mine("kim").paused, true);
    assert.deepStrictEqual(memory.buildToolset(KIM).tools, []);
    await assert.rejects(() => memory.add("kim", "새로 알게 된 것", { by: "chat" }), /꺼 두었어요/);
    await memory.add("kim", "내가 직접 적은 것", { by: "me" });
    assert.match(memory.promptFor("kim", "x"), /한빛상사/);
    await memory.setPaused("kim", false);
    assert.strictEqual(memory.buildToolset(KIM).tools.length, 1);
  });
  await check("도구: 고객 계정에는 주지 않는다. 확인 카드 없이 돈다", () => {
    assert.deepStrictEqual(memory.buildToolset({ username: "c", kind: "external" }).tools, []);
    const set = memory.buildToolset(KIM);
    assert.strictEqual(set.tools[0].name, "remember");
    assert.strictEqual(set.byName.remember.state.confirm, false);
    assert.strictEqual(set.byName.remember.builtin, true);
  });
  await check("도구를 부르면 적고, 화면에 보여 줄 것을 돌려준다", async () => {
    const out = await memory.buildToolset(KIM).byName.remember.action.run({ user: KIM, conversationId: "c9" }, { text: "보고서는 월요일 아침에 사장님께 올려요" });
    assert.strictEqual(out.saved, true);
    assert.ok(out.remembered.id);
    assert.strictEqual(out.remembered.text, "보고서는 월요일 아침에 사장님께 올려요");
    assert.ok(memory.mine("kim").items.some((it) => it.id === out.remembered.id && it.by === "chat"));
  });
  await check("많아지면 질문과 가까운 것과 최근 것만 고른다", async () => {
    await memory.clear("kim");
    await memory.add("kim", "한빛상사 담당자는 박 대리예요");
    for (let i = 0; i < 30; i++) await memory.add("kim", `거래처 ${String.fromCharCode(0xac00 + i * 97)}${i}번 업체는 매달 ${i + 1}일에 정산해요 #${i}`, { by: "me" });
    const all = memory.mine("kim").items.length;
    assert.strictEqual(all, 31);
    const text = memory.promptFor("kim", "한빛상사에 견적 메일 써 줘");
    assert.match(text, /한빛상사 담당자는 박 대리예요/); // 가장 오래된 것이지만 질문과 가까워서 들어간다
    const lines = text.split("\n").filter((l) => l.startsWith("- "));
    assert.ok(lines.length <= 11, `골라 넣은 것이 ${lines.length}개`);
    assert.match(text, /more notes exist/);
    assert.match(text, /#29/); // 최근 것
  });
  await check("한도를 넘으면 더 적지 않는다", async () => {
    await memory.clear("max");
    for (let i = 0; i < memory.MAX_PER_PERSON; i++) await memory.add("max", `${String.fromCharCode(0xac00 + i * 53)}${String.fromCharCode(0xb000 + i * 31)} 항목 ${i} ${"가나다라마바사".slice(i % 5)}${i * 7919}`, { by: "me" });
    assert.strictEqual(memory.mine("max").items.length, memory.MAX_PER_PERSON);
    await assert.rejects(() => memory.add("max", "하나 더 완전히 다른 내용 zzz"), /개까지/);
  });
  await check("전부 지우기 · 내보내면 지워진다", async () => {
    assert.ok((await memory.clear("kim")) > 0);
    assert.strictEqual(memory.promptFor("kim", "x"), null);
    await memory.removeAllOf("lee");
    assert.deepStrictEqual(memory.mine("lee").items, []);
    await memory.removeAllOf("nobody");
  });
  if (!process.exitCode) console.log(`기억 점검 ${passed}건 통과`);
})();
