// ==========================================
// 서명(MAC) 고정 벡터 점검 — DB 없이 돈다
//
//   여기 있는 기대값들은 **이미 저장된 데이터와 맞물려 있다.**
//   hmac 의 계산 방식을 한 바이트라도 바꾸면 이 시험이 먼저 터진다.
//   실제로 2026-09-21 에 그 일이 있었다: 부분 구분자 0x1f 를 빈 문자열로 잘못 옮겨 적는 바람에
//   감사 로그 체인·설정 무결성·서비스 토큰·블라인드 색인이 한꺼번에 깨졌고 서버가 뜨지 않았다.
//   KEK 식별자만은 부분이 하나라 멀쩡했고, 그래서 한동안 원인이 가려졌다.
//   → 그래서 단일 부분과 여러 부분을 **둘 다** 고정해 둔다.
//
//   실행: npm run crypto:check
// ==========================================
const assert = require("assert");
const crypto = require("crypto");
const path = require("path");

function stub(request, exports) {
  const resolved = require.resolve(request);
  require.cache[resolved] = { id: resolved, filename: resolved, path: path.dirname(resolved), loaded: true, exports, children: [], paths: [] };
}

const KEY = crypto.createHash("sha256").update("haegom-crypto-check").digest();
const ENTRY = { id: "integrity.1", key: KEY, purpose: "integrity" };
stub("./keyring", {
  activeKey: () => ENTRY,
  keyById: (id) => {
    if (id !== "integrity.1") throw new Error("no such key");
    return ENTRY;
  },
});

const primitives = require("./primitives");
const integrity = require("./integrity");

let failed = 0;
function check(name, fn) {
  try {
    fn();
    console.log("  ✅", name);
  } catch (err) {
    failed += 1;
    console.log("  ❌", name, "→", err.message);
  }
}

console.log("\n서명(MAC) 고정 벡터 점검\n");

// ------------------------------------------
// 1. 계산식 자체 — 바뀌면 저장된 데이터가 전부 어긋난다
// ------------------------------------------
check("부분이 하나일 때 (KEK 식별자가 쓰는 경로)", () => {
  assert.strictEqual(
    primitives.hmac(KEY, "haegom/kek-id").toString("hex"),
    "fe265819dc620d38fb6921467be005858fd4419a55e9e98dbacba0a194e5f12a"
  );
});

check("부분이 여럿일 때 (감사 로그·무결성·토큰이 쓰는 경로)", () => {
  assert.strictEqual(
    primitives.hmac(KEY, "audit", "prev", "2026-09-21T00:00:00.000Z", "login").toString("hex"),
    "d0d4b3330132290f74c6ea0ed1a97778576350a405fd471a56aea5655f182d88"
  );
});

check("부분 경계가 실제로 구분된다", () => {
  // 구분자가 없으면 "ab"+"c" 와 "a"+"bc" 가 같은 값이 된다 — 그래서는 안 된다
  assert.ok(!primitives.hmac(KEY, "ab", "c").equals(primitives.hmac(KEY, "a", "bc")));
  assert.ok(!primitives.hmac(KEY, "alice", "10.0.0.1").equals(primitives.hmac(KEY, "alic", "e10.0.0.1")));
  assert.ok(!primitives.hmac(KEY, "a").equals(primitives.hmac(KEY, "a", "")));
});

check("같은 입력이면 같은 값", () => {
  assert.ok(primitives.hmac(KEY, "one", "two").equals(primitives.hmac(KEY, "one", "two")));
});

// ------------------------------------------
// 2. 저장돼서 다시 대조되는 값들
// ------------------------------------------
const STABLE = Buffer.alloc(32, 0x5a);

check("KEK 식별자 계산 (바뀌면 서버가 뜨지 않는다)", () => {
  assert.strictEqual(primitives.hmac(STABLE, "haegom/kek-id").toString("hex").slice(0, 16), "a6c03bcc9f5add8c");
  const src = require("fs").readFileSync(path.join(__dirname, "keyring.js"), "utf8");
  assert.match(src, /hmac\(kek, "haegom\/kek-id"\)/, "keyring 이 다른 함수를 쓰고 있다");
});

check("블라인드 색인 계산 (바뀌면 조회가 조용히 빈다)", () => {
  assert.strictEqual(
    primitives.hmac(STABLE, "users.email", "alice@example.com").toString("base64url").slice(0, 32),
    "rA6YjNl9CF5qDnn6jgiX0pVATFq3HQtc"
  );
  const src = require("fs").readFileSync(path.join(__dirname, "fieldCrypto.js"), "utf8");
  assert.match(src, /hmac\(key, namespace, String\(value\)\)/, "fieldCrypto 가 다른 함수를 쓰고 있다");
});

// ------------------------------------------
// 3. 무결성 MAC 형식
// ------------------------------------------
check("무결성 MAC 은 m1 형식이고 스스로 검증된다", () => {
  const mac = integrity.macRecord("audit", "prev", "2026-09-21T00:00:00.000Z", "login");
  assert.ok(mac.startsWith("m1:"), mac);
  assert.ok(integrity.verifyRecord(mac, "audit", "prev", "2026-09-21T00:00:00.000Z", "login"));
});

check("내용이 다르면 검증 실패", () => {
  const mac = integrity.macRecord("audit", "prev", "2026-09-21T00:00:00.000Z", "login");
  assert.ok(!integrity.verifyRecord(mac, "audit", "prev", "2026-09-21T00:00:00.000Z", "logout"));
  assert.ok(!integrity.verifyRecord(mac, "audit", "alic", "e10.0.0.1"));
});

check("문서 MAC 도 왕복한다", () => {
  const value = { b: 2, a: [1, "x"], nested: { z: null } };
  const mac = integrity.macDocument("auth", value);
  assert.ok(integrity.verifyDocument("auth", value, mac));
  assert.ok(!integrity.verifyDocument("auth", { ...value, b: 3 }, mac));
});

check("모르는 형식의 MAC 은 거절", () => {
  assert.ok(!integrity.verifyRecord("m9:integrity.1:abc", "audit", "x"));
  assert.ok(!integrity.verifyRecord("", "audit", "x"));
  assert.ok(!integrity.verifyRecord(null, "audit", "x"));
});

console.log(failed === 0 ? "\n모두 통과 ✅" : `\n실패 ${failed}건 ❌`);
process.exit(failed === 0 ? 0 : 1);
