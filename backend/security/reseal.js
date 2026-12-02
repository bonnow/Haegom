// ==========================================
// 무결성 재봉인 — 보호 대상 설정과 표식의 MAC 을 지금 키로 다시 계산한다
//
//   ⚠️ 이 명령은 "지금 DB 에 들어 있는 값이 정당하다" 고 선언하는 것이다.
//      누군가 DB 를 손댄 상황이라면 그 변경까지 인정해 버린다.
//      그래서 --yes 를 명시해야 실행되고, 하기 전에 무엇을 바꾸는지 먼저 보여 준다.
//
//   언제 쓰나: 키나 서명 방식이 바뀌어 MAC 만 어긋났고, 값은 손대지 않은 것이 확실할 때.
//
//   실행:  node security/reseal.js            (무엇을 할지 보기만 한다)
//          node security/reseal.js --yes      (실제로 다시 봉인한다)
// ==========================================
require("dotenv").config();
const os = require("os");
const db = require("../db");
const keyring = require("./keyring");
const integrity = require("./integrity");
const audit = require("./audit");

const APPLY = process.argv.includes("--yes");

(async function main() {
  await db.init({ migrateSchema: false, attempts: 1 });
  await keyring.init(db, { allowGenerate: false });

  console.log(`\n=== 무결성 재봉인 ${APPLY ? "(실행)" : "(미리보기 — 아무것도 바꾸지 않습니다)"} ===`);
  console.log(`KEK ${keyring.status().kekId} · integrity 키 ${keyring.activeKey("integrity").id}\n`);

  // 키가 언제 만들어졌는지 — 원인 파악용
  const { rows: keys } = await db.query("SELECT id, purpose, version, status, created_at FROM crypto_keys ORDER BY purpose, version");
  console.log("crypto_keys");
  for (const k of keys) {
    const at = k.created_at instanceof Date ? k.created_at.toISOString() : k.created_at;
    console.log(`  ${k.id.padEnd(14)} ${k.status.padEnd(8)} 생성 ${at}`);
  }

  // ---------- 문서 ----------
  const { rows: docs } = await db.query("SELECT key, value, mac FROM app_documents ORDER BY key");
  const targets = docs.filter((d) => integrity.isProtected(d.key));
  console.log("\n보호 대상 문서");
  const toFix = [];
  for (const row of targets) {
    const ok = integrity.verifyDocument(row.key, row.value, row.mac);
    console.log(`  ${row.key.padEnd(16)} ${ok ? "✅ 이미 정상 (건드리지 않음)" : "⚠️  MAC 불일치 → 다시 봉인 대상"}`);
    if (!ok) toFix.push(row);
  }

  // ---------- 표식 ----------
  const { rows: markers } = await db.query("SELECT value FROM app_meta WHERE key = $1", [integrity.MARKER_KEY]);
  const marker = markers.length ? markers[0].value || {} : null;
  const markerOk = marker ? integrity.verifyRecord(marker.mac, "marker", marker.sealedAt || "") : false;
  console.log(`\n표식 ${integrity.MARKER_KEY}`);
  console.log(`  ${marker ? (markerOk ? "✅ 이미 정상" : "⚠️  MAC 불일치 → 다시 봉인 대상") : "없음 → 새로 만듭니다"}`);

  if (!toFix.length && markerOk) {
    console.log("\n고칠 것이 없습니다.\n");
    await db.close().catch(() => {});
    return;
  }

  if (!APPLY) {
    console.log(`\n${toFix.length}개 문서${markerOk ? "" : " + 표식"} 을 다시 봉인합니다.`);
    console.log("값은 그대로 두고 MAC 만 지금 키로 다시 계산합니다.");
    console.log("\n실제로 하려면:  node security/reseal.js --yes\n");
    await db.close().catch(() => {});
    return;
  }

  const actor = `cli:${os.userInfo().username}`;
  await db.tx(async (client) => {
    for (const row of toFix) {
      await client.query("UPDATE app_documents SET mac = $2 WHERE key = $1", [row.key, integrity.macDocument(row.key, row.value)]);
      console.log(`  다시 봉인함: ${row.key}`);
    }
    if (!markerOk) {
      const sealedAt = (marker && marker.sealedAt) || new Date().toISOString();
      const value = { sealedAt, kekId: keyring.status().kekId, mac: integrity.macRecord("marker", sealedAt) };
      await client.query(
        `INSERT INTO app_meta (key, value, updated_at) VALUES ($1, $2::jsonb, now())
         ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
        [integrity.MARKER_KEY, JSON.stringify(value)]
      );
      console.log("  다시 봉인함: 표식");
    }
  });

  await audit
    .record({ event: "security.integrity.resealed", actor, ip: null, detail: { documents: toFix.map((r) => r.key), marker: !markerOk } })
    .catch(() => {});

  console.log("\n끝났습니다. 서버를 다시 띄워 보세요.\n");
  await db.close().catch(() => {});
})().catch((err) => {
  console.error("\n재봉인 실패:", err.message);
  process.exit(1);
});
