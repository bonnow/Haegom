// ==========================================
// KEK 진단 — "이 DB 를 만든 키와 다르다" 오류가 날 때 무엇이 어긋났는지 본다
//   키 자체는 절대 찍지 않는다. 식별자와 출처만 본다.
//   실행: node security/kekDoctor.js   (backend 폴더에서)
// ==========================================
require("dotenv").config();
const fs = require("fs");
const path = require("path");
const db = require("../db");
const primitives = require("./primitives");

const DATA_DIR = path.join(__dirname, "..", "data");

function decode(raw) {
  const text = raw.toString("utf8").trim();
  if (/^[A-Za-z0-9+/=]+$/.test(text) && text.length >= 40) {
    const buf = Buffer.from(text, "base64");
    if (buf.length === 32) return buf;
  }
  return raw.length === 32 ? raw : null;
}

function idsFor(key) {
  return { current: primitives.hmac(key, "haegom/kek-id").toString("hex").slice(0, 16) };
}

(async function main() {
  console.log("\n=== KEK 진단 ===\n");

  console.log("환경 변수");
  for (const name of ["HAEGOM_KEK_FILE", "HAEGOM_KEK_COMMAND", "HAEGOM_MASTER_KEY_FILE", "HAEGOM_MASTER_KEY"]) {
    const v = process.env[name];
    console.log(`  ${name.padEnd(22)} ${v ? (name.endsWith("KEY") ? "(설정됨)" : v) : "(없음)"}`);
  }

  console.log("\n후보 키 파일");
  const candidates = [
    process.env.HAEGOM_KEK_FILE && { label: "HAEGOM_KEK_FILE", file: process.env.HAEGOM_KEK_FILE },
    { label: "data/kek.key", file: path.join(DATA_DIR, "kek.key") },
    { label: "data/master.key (예전 이름)", file: process.env.HAEGOM_MASTER_KEY_FILE || path.join(DATA_DIR, "master.key") },
  ].filter(Boolean);

  for (const c of candidates) {
    let key = null;
    try {
      key = decode(fs.readFileSync(c.file));
    } catch (err) {
      console.log(`  ${c.label.padEnd(28)} 없음 (${err.code || err.message})`);
      continue;
    }
    if (!key) {
      console.log(`  ${c.label.padEnd(28)} 읽었지만 32바이트 키로 해석되지 않음`);
      continue;
    }
    const ids = idsFor(key);
    console.log(`  ${c.label.padEnd(28)} id=${ids.current}`);
  }

  console.log("\nDB 에 적힌 값");
  try {
    await db.init({ migrateSchema: false, attempts: 1 });
    const { rows } = await db.query("SELECT key, value FROM app_meta WHERE key IN ('security.kek','security.integrity') ORDER BY key");
    if (!rows.length) console.log("  app_meta 에 security.* 항목이 없음 (아직 초기화 전?)");
    for (const r of rows) {
      const v = r.value || {};
      console.log(`  ${r.key.padEnd(24)} ${JSON.stringify({ kekId: v.kekId, sealedAt: v.sealedAt })}`);
    }
    const { rows: keys } = await db.query("SELECT DISTINCT purpose, count(*)::int AS n FROM crypto_keys GROUP BY purpose ORDER BY purpose");
    console.log(`  crypto_keys              ${keys.map((k) => `${k.purpose}:${k.n}`).join(", ") || "(없음)"}`);
  } catch (err) {
    console.log(`  DB 를 읽지 못했습니다: ${err.message}`);
  }

  console.log("\n읽는 법");
  console.log("  · 위 후보 중 하나의 id 가 DB 의 kekId 와 같아야 합니다.");
  console.log("  · 같은 것이 하나도 없으면, 이 DB 를 만든 키 파일이 지금 없는 것입니다.");

  await db.close().catch(() => {});
  process.exit(0);
})().catch((err) => {
  console.error("진단 실패:", err.message);
  process.exit(1);
});
