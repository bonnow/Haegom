// ==========================================
// 무결성 진단 — "설정의 무결성 검증 실패" 가 날 때 무엇이 어긋났는지 정확히 짚는다
//   값·키는 찍지 않는다. 어떤 방식으로 계산해야 맞는지만 본다.
//   실행: node security/integrityDoctor.js   (backend 폴더에서)
// ==========================================
require("dotenv").config();
const db = require("../db");
const keyring = require("./keyring");
const integrity = require("./integrity");
const primitives = require("./primitives");

function digestOf(fn, key, parts) {
  try {
    return primitives.b64u(fn(key, ...parts));
  } catch (err) {
    return `(계산 실패: ${err.message})`;
  }
}

function report(label, storedMac, parts) {
  console.log(`\n${label}`);
  if (typeof storedMac !== "string" || !storedMac) {
    console.log("  저장된 MAC 이 없습니다");
    return;
  }
  const bits = storedMac.split(":");
  const version = bits[0];
  const keyId = bits[1];
  const stored = bits.slice(2).join(":");
  console.log(`  저장된 MAC   형식=${version}  키=${keyId}  길이=${stored.length}`);

  let entry = null;
  try {
    entry = keyring.keyById(keyId);
    console.log(`  키 조회      OK (purpose=${entry.purpose}, ${entry.key.length}바이트)`);
  } catch (err) {
    console.log(`  키 조회      ❌ ${err.message}`);
    console.log("  → 이 MAC 을 만든 키가 지금 이 서버에 없습니다. 값이 아니라 키 문제입니다.");
    return;
  }

  const computed = digestOf(primitives.hmac, entry.key, parts);
  console.log(`  다시 계산한 값  ${computed === stored ? "✅ 일치" : "❌ 불일치"}`);
  if (computed !== stored) {
    console.log("  → 저장된 MAC 과 다시 계산한 값이 다릅니다 — 값이 바뀌었거나 계산식이 달라진 것입니다");
    console.log("     (누군가 DB 에서 직접 고쳤거나, MAC 을 갱신하지 않고 값만 쓴 코드가 있었습니다).");
  }
}

(async function main() {
  console.log("\n=== 무결성 진단 ===");
  await db.init({ migrateSchema: false, attempts: 1 });
  await keyring.init(db, { allowGenerate: false });

  const status = keyring.status();
  console.log(`\nKEK  id=${status.kekId}  출처=${status.kekSource && status.kekSource.type}`);
  console.log(`키   ${Object.entries(status.purposes).map(([p, v]) => `${p}=v${v.activeVersion}`).join("  ")}`);

  const { rows: markers } = await db.query("SELECT value FROM app_meta WHERE key = 'security.integrity'");
  if (markers.length) {
    const m = markers[0].value || {};
    report(`표식 security.integrity  (sealedAt=${m.sealedAt})`, m.mac, ["marker", m.sealedAt || ""]);
  } else {
    console.log("\n표식 security.integrity 가 없습니다");
  }

  const { rows: docs } = await db.query("SELECT key, value, mac, updated_at, updated_by FROM app_documents ORDER BY key");
  for (const row of docs) {
    if (!integrity.isProtected(row.key)) continue;
    const when = row.updated_at instanceof Date ? row.updated_at.toISOString() : row.updated_at;
    report(`문서 ${row.key}  (마지막 수정 ${when}, by ${row.updated_by || "?"})`, row.mac, [
      "doc",
      row.key,
      primitives.canonicalJson(row.value),
    ]);
  }

  // ---------- 감사 로그로 키가 언제부터 달라졌는지 본다 ----------
  // 감사 행은 같은 integrity 키로 계속 쓰인다. 오래된 행과 최근 행을 나눠 보면
  // "키가 처음부터 달랐는지" 와 "중간에 바뀌었는지" 가 갈린다.
  console.log("\n감사 로그 (같은 키로 서명됨)");
  const fieldCrypto = require("./fieldCrypto");
  const iso = (v) => (v instanceof Date ? v.toISOString() : String(v));
  const macOfRow = (r) => [
    "audit",
    r.prev_mac || "",
    iso(r.at),
    r.event,
    r.outcome,
    r.actor || "",
    r.ip || "",
    r.detail || "",
    r.node || "",
  ];
  for (const [label, sql] of [
    ["가장 오래된 행", "SELECT * FROM security_audit_log ORDER BY id ASC LIMIT 1"],
    ["중간쯤 행", "SELECT * FROM security_audit_log ORDER BY id ASC OFFSET (SELECT count(*)/2 FROM security_audit_log) LIMIT 1"],
    ["가장 최근 행", "SELECT * FROM security_audit_log ORDER BY id DESC LIMIT 1"],
  ]) {
    const { rows } = await db.query(sql);
    if (!rows.length) {
      console.log(`  ${label.padEnd(14)} (없음)`);
      continue;
    }
    const r = rows[0];
    const ok = integrity.verifyRecord(r.mac, ...macOfRow(r));
    const fmt = typeof r.mac === "string" ? r.mac.slice(0, 3) : "?";
    console.log(`  ${label.padEnd(14)} id=${r.id} ${iso(r.at).slice(0, 19)} 형식=${fmt} 검증=${ok ? "✅" : "❌"} (${r.event})`);
  }
  console.log("  → 전부 ✅ 면 키는 멀쩡합니다. 전부 ❌ 면 키가 봉인 당시와 다릅니다.");
  console.log("     오래된 것만 ❌ 면 중간에 키가 새로 만들어진 것입니다.");

  console.log("\n읽는 법");
  console.log("  · 전부 ✅ → 정상입니다");
  console.log("  · ❌ 가 있으면 그 문서의 값이 MAC 을 만든 이후에 바뀐 것입니다 (또는 계산식이 달라진 것)\n");
  await db.close().catch(() => {});
  process.exit(0);
})().catch((err) => {
  console.error("\n진단 실패:", err.message);
  process.exit(1);
});
