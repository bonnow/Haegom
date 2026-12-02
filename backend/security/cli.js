#!/usr/bin/env node
// ==========================================
// 보안 운영 도구 (서버에서 실행 — KEK 에 접근할 수 있어야 한다)
//
//   node security/cli.js status                      키·무결성·감사 로그 상태
//   node security/cli.js verify                      보안 설정 문서·서비스 토큰·감사 로그 체인 검증 (변조된 내용 표시)
//   node security/cli.js reseal <documentKey>        검토 후 "정상 변경"으로 인정하고 MAC 을 다시 계산
//   node security/cli.js generate-kek <file>         새 KEK 파일 생성 (권한 600)
//   node security/cli.js rotate-kek <newKekFile>     모든 DEK 를 새 KEK 로 다시 감싸기 → 이후 모든 서버의 HAEGOM_KEK_FILE 을 새 파일로
// ==========================================
require("dotenv").config({ path: require("path").join(__dirname, "..", ".env"), quiet: true });
const fs = require("fs");
const crypto = require("crypto");
const db = require("../db");
const keyring = require("./keyring");
const integrity = require("./integrity");
const audit = require("./audit");

function mask(value) {
  if (Array.isArray(value)) return value.map(mask);
  if (!value || typeof value !== "object") return value;
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    if (typeof v === "string" && (v.startsWith("enc:") || /secret|password|passwordHash|apiKey|token|key$/i.test(k))) out[k] = v ? "••••" : v;
    else out[k] = mask(v);
  }
  return out;
}

async function withDb(fn) {
  await db.init({ migrateSchema: false, attempts: 2 });
  await keyring.init(db, { allowGenerate: false });
  try {
    return await fn();
  } finally {
    keyring.stop();
    await db.close();
  }
}

async function verify() {
  const { rows } = await db.query("SELECT key, value, version, updated_at, updated_by, mac FROM app_documents ORDER BY key");
  let problems = 0;
  console.log("\n보안 설정 문서");
  for (const row of rows) {
    if (!integrity.isProtected(row.key)) continue;
    const ok = integrity.verifyDocument(row.key, row.value, row.mac);
    console.log(`  ${ok ? "✅" : "🚨"} ${row.key} (version ${row.version}, ${row.updated_at.toISOString()}, by ${row.updated_by || "-"})`);
    if (!ok) {
      problems += 1;
      console.log("     현재 값 (시크릿 가림):");
      console.log(
        JSON.stringify(mask(row.value), null, 2)
          .split("\n")
          .map((l) => `       ${l}`)
          .join("\n")
      );
    }
  }
  const { rows: tokens } = await db.query("SELECT * FROM api_tokens ORDER BY created_at");
  console.log("\n서비스 토큰");
  for (const t of tokens) {
    const iso = (v) => (v ? new Date(v).toISOString() : "");
    const ok = integrity.verifyRecord(t.mac, "api_token", t.id, t.token_hash, (t.scopes || []).join(","), (t.allowed_cidrs || []).join(","), iso(t.expires_at), iso(t.revoked_at));
    if (!ok) problems += 1;
    console.log(`  ${ok ? "✅" : "🚨"} ${t.id} ${t.name} [${t.scopes.join(", ")}]${t.revoked_at ? " (revoked)" : ""}`);
  }
  const chain = await audit.verifyChain({ limit: 100000 });
  console.log(`\n감사 로그 체인: ${chain.ok ? "✅" : "🚨"} ${chain.checked}행 확인${chain.ok ? "" : ` — 문제 행: ${chain.brokenIds.slice(0, 20).join(", ")}`}`);
  if (!chain.ok) problems += 1;
  console.log(problems ? `\n🚨 문제 ${problems}건` : "\n✅ 문제 없음");
  return problems;
}

async function reseal(key) {
  if (!integrity.isProtected(key)) throw new Error(`${key} is not a protected document (${[...integrity.PROTECTED_KEYS].join(", ")})`);
  const { rows } = await db.query("SELECT value FROM app_documents WHERE key = $1", [key]);
  if (!rows.length) throw new Error(`${key} not found`);
  await db.query("UPDATE app_documents SET mac = $2 WHERE key = $1", [key, integrity.macDocument(key, rows[0].value)]);
  await db.query("SELECT pg_notify('haegom_documents', $1)", [key]);
  // 표식이 없거나 손상된 경우 함께 복구
  const sealedAt = new Date().toISOString();
  await db.query(
    "INSERT INTO app_meta (key, value, updated_at) VALUES ($1, $2::jsonb, now()) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()",
    [integrity.MARKER_KEY, JSON.stringify({ sealedAt, kekId: keyring.status().kekId, mac: integrity.macRecord("marker", sealedAt) })]
  );
  await audit.record({ event: "security.integrity.resealed", actor: `cli:${require("os").userInfo().username}`, ip: null, detail: { key } });
  console.log(`✅ ${key} 를 다시 봉인했습니다. 실행 중인 서버는 몇 초 안에 반영합니다.`);
}

function generateKek(file) {
  if (!file) throw new Error("Usage: generate-kek <file>");
  if (fs.existsSync(file)) throw new Error(`${file} already exists`);
  fs.writeFileSync(file, crypto.randomBytes(32).toString("base64"), { mode: 0o600, flag: "wx" });
  console.log(`✅ ${file} 생성 (권한 600). 모든 앱 서버에 같은 파일을 안전하게 배포하고 HAEGOM_KEK_FILE 로 지정하세요.`);
}

async function rotateKek(newFile) {
  if (!newFile) throw new Error("Usage: rotate-kek <newKekFile>");
  const text = fs.readFileSync(newFile, "utf8").trim();
  const newKek = Buffer.from(text, "base64");
  if (newKek.length !== 32) throw new Error("The new KEK must be 32 bytes, base64");
  const { rows } = await db.query("SELECT count(*)::int AS n FROM app_documents WHERE value::text LIKE '%enc:v1:%'");
  if (rows[0].n) throw new Error("Some secrets still use the previous format (enc:v1) — start the server once so they are re-encrypted, then rotate the KEK");
  const newId = await keyring.rewrapAll(db, newKek);
  await audit.record({ event: "security.kek.rotated", actor: `cli:${require("os").userInfo().username}`, ip: null, detail: { from: keyring.status().kekId, to: newId } });
  console.log(`✅ 모든 데이터 키를 새 KEK(${newId})로 다시 감쌌습니다.\n   → 모든 서버의 HAEGOM_KEK_FILE 을 ${newFile} 로 바꾸고 재시작하세요. 이전 KEK 는 확인 후 안전하게 폐기.`);
}

async function main() {
  const [command, arg] = process.argv.slice(2);
  switch (command) {
    case "generate-kek":
      return generateKek(arg);
    case "status":
      return withDb(async () => {
        console.log(JSON.stringify(keyring.status(), null, 2));
      });
    case "verify":
      return withDb(async () => {
        const problems = await verify();
        process.exitCode = problems ? 2 : 0;
      });
    case "reseal":
      if (!arg) throw new Error("Usage: reseal <documentKey>");
      return withDb(() => reseal(arg));
    case "rotate-kek":
      return withDb(() => rotateKek(arg));
    default:
      console.log(fs.readFileSync(__filename, "utf8").split("\n").slice(1, 11).join("\n"));
  }
}

main().catch((err) => {
  console.error(`🚨 ${err.message}`);
  process.exit(1);
});
