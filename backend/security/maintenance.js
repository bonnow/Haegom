// ==========================================
// 암호화 상태 맞추기 (백그라운드, 여러 서버 중 한 곳에서만: advisory lock)
//   1) 설정 문서의 시크릿: 평문·이전 형식(enc:v1)·교체된 키 → 현재 data 키로 다시 암호화
//   2) 사용자 ID 컬럼: 원래 ID → 검색용 HMAC (blind index)
//   3) 컬럼 암호화: 정책에서 켠 컬럼은 암호화, 끈 컬럼은 복호화, 교체된 키로 된 값은 다시 암호화
//   행마다 "읽은 값과 같을 때만" 바꾼다 → 동시에 앱이 쓴 값을 덮어쓰지 않음
// 실행: 서버 시작 1분 후, 6시간마다, 관리자가 정책을 바꾸거나 키를 교체했을 때
// ==========================================
const db = require("../db");
const documents = require("../db/documents");
const catalog = require("./catalog");
const fieldCrypto = require("./fieldCrypto");
const envelope = require("./envelope");
const keyring = require("./keyring");
const { encryptSecret, rewrapDeep, isEncrypted } = require("../lib/secrets");

const LOCK = 7310020;
const BATCH = 500;
const STATUS_KEY = "security.maintenance";
const INTERVAL_MS = 6 * 60 * 60 * 1000;
const FIRST_DELAY_MS = 60 * 1000;
const TIME_BUDGET_MS = 10 * 60 * 1000;

let timer = null;
let firstTimer = null;
let running = null;
let rerunRequested = false;

const ident = (name) => {
  if (!/^[a-z_][a-z0-9_]*$/.test(name)) throw new Error(`Bad identifier ${name}`);
  return `"${name}"`;
};

// ------------------------------------------
// 1) 설정 문서 시크릿
// ------------------------------------------
function needsWork(node, plaintextSecretPaths) {
  let found = false;
  const walk = (value) => {
    if (found || !value || typeof value !== "object") return;
    for (const v of Object.values(value)) {
      if (typeof v === "string" && envelope.needsRewrap(v)) {
        found = true;
        return;
      }
      if (v && typeof v === "object") walk(v);
    }
  };
  walk(node);
  return found || plaintextSecretPaths(node).length > 0;
}

const DOCUMENT_RULES = {
  "llm.registry": (doc) => {
    const out = [];
    for (const c of (doc && doc.connections) || []) {
      if (c.apiKey && !isEncrypted(c.apiKey)) out.push([c, "apiKey"]);
      if (c.tlsClientKey && !isEncrypted(c.tlsClientKey)) out.push([c, "tlsClientKey"]);
    }
    return out;
  },
  integrations: (doc) => {
    const out = [];
    for (const i of (doc && doc.integrations) || []) {
      for (const [k, v] of Object.entries(i.secrets || {})) if (v && !isEncrypted(v)) out.push([i.secrets, k]);
    }
    return out;
  },
  auth: (doc) => {
    const out = [];
    for (const p of (doc && doc.providers) || []) if (p.oidc && p.oidc.clientSecret && !isEncrypted(p.oidc.clientSecret)) out.push([p.oidc, "clientSecret"]);
    return out;
  },
};

async function documentSecrets(report) {
  for (const [key, plaintextPaths] of Object.entries(DOCUMENT_RULES)) {
    let current;
    try {
      current = documents.get(key, null);
    } catch (err) {
      report.notes.push(`${key}: ${err.message}`);
      continue;
    }
    if (!current) continue;
    if (key === "auth") {
      // 이메일 암호화 등은 auth/store 가 저장할 때 처리 → 필요할 때만 한 번 저장
      const { needsSensitiveMigration, migrateSensitiveFields } = require("../auth/store");
      if (needsSensitiveMigration()) {
        await migrateSensitiveFields();
        report.documents.push(key);
      }
    }
    if (!needsWork(documents.get(key, null), plaintextPaths)) continue;
    await documents.mutate(
      key,
      (draft) => {
        for (const [holder, field] of plaintextPaths(draft)) holder[field] = encryptSecret(holder[field]);
        rewrapDeep(draft);
      },
      { updatedBy: "security-maintenance" }
    );
    if (!report.documents.includes(key)) report.documents.push(key);
  }
}

// ------------------------------------------
// 2) 사용자 ID → HMAC
// ------------------------------------------
async function hashUserIds(report, deadline) {
  const jobs = [
    { table: "conversations", pk: "id", map: (v) => fieldCrypto.userKey(v) },
    { table: "skill_runs", pk: "id", map: (v) => fieldCrypto.legacyUsernameKey(v) },
  ];
  for (const job of jobs) {
    for (;;) {
      const { rows } = await db.query(`SELECT ${ident(job.pk)} AS pk, user_id FROM ${ident(job.table)} WHERE user_id IS NOT NULL AND user_id NOT LIKE 'u1.%' LIMIT ${BATCH}`);
      let updated = 0;
      for (const r of rows) {
        const { rowCount } = await db.query(`UPDATE ${ident(job.table)} SET user_id = $1 WHERE ${ident(job.pk)} = $2 AND user_id = $3`, [job.map(r.user_id), r.pk, r.user_id]);
        updated += rowCount;
      }
      report.hashed += updated;
      if (rows.length < BATCH || updated === 0 || Date.now() > deadline) break;
    }
  }
  // 위젯 배치·퀵 링크는 user_id 가 기본키 — 새 키로 이미 저장된 행이 있으면 옛 행은 버린다
  for (const table of ["user_widget_layouts", "user_quick_links"]) {
    const { rows } = await db.query(`SELECT user_id FROM ${ident(table)} WHERE user_id NOT LIKE 'u1.%'`);
    for (const r of rows) {
      const next = fieldCrypto.userKey(r.user_id);
      await db.tx(async (client) => {
        const { rowCount } = await client.query(
          `UPDATE ${ident(table)} SET user_id = $1 WHERE user_id = $2 AND NOT EXISTS (SELECT 1 FROM ${ident(table)} WHERE user_id = $1)`,
          [next, r.user_id]
        );
        if (!rowCount) await client.query(`DELETE FROM ${ident(table)} WHERE user_id = $1`, [r.user_id]);
        report.hashed += 1;
      });
    }
  }
}

// ------------------------------------------
// 3) 컬럼 암호화 / 복호화 / 키 교체 반영
// ------------------------------------------
function conditionFor(col, want, activePrefix) {
  const c = ident(col.column);
  const textOf = col.kind === "json" ? `(CASE WHEN jsonb_typeof(${c}) = 'string' THEN ${c} #>> '{}' ELSE NULL END)` : c;
  if (want) {
    // 암호화돼 있지 않거나, 현재 키가 아닌 키로 암호화된 값 (빈 문자열은 암호화하지 않음)
    const notEmpty = col.kind === "json" ? "TRUE" : `${c} <> ''`;
    return `${c} IS NOT NULL AND ${notEmpty} AND (${textOf} IS NULL OR ${textOf} NOT LIKE '${activePrefix}%')`;
  }
  return `${c} IS NOT NULL AND ${textOf} LIKE 'enc:%'`;
}

async function syncColumn(col, report, deadline) {
  const want = fieldCrypto.isEnabled(col.id);
  const activePrefix = `enc:v2:${keyring.activeKey("data").id}:${col.id}:`;
  const where = conditionFor(col, want, activePrefix);
  const c = ident(col.column);
  const pk = ident(col.pk);
  let changed = 0;
  let lastPk = null;
  for (;;) {
    const params = [];
    let cursor = "";
    if (lastPk !== null) {
      params.push(lastPk);
      cursor = `AND ${pk} > $1`;
    }
    const { rows } = await db.query(`SELECT ${pk} AS pk, ${c} AS value FROM ${ident(col.table)} WHERE ${where} ${cursor} ORDER BY ${pk} LIMIT ${BATCH}`, params);
    for (const r of rows) {
      lastPk = r.pk;
      const binding = col.binding ? String(r.pk) : undefined;
      let plain;
      try {
        plain = col.kind === "json" ? fieldCrypto.openJson(col.id, r.value, { binding }) : fieldCrypto.openText(col.id, r.value, { binding });
      } catch (err) {
        report.errors += 1;
        if (report.errors <= 5) report.notes.push(`${col.id} row ${r.pk}: ${err.message}`);
        continue;
      }
      let next;
      if (col.kind === "json") {
        next = want ? JSON.stringify(envelope.seal(col.id, JSON.stringify(plain), { binding })) : JSON.stringify(plain);
      } else {
        next = want ? envelope.seal(col.id, String(plain), { binding }) : plain;
      }
      const compare = col.kind === "json" ? `${c} = $3::jsonb` : `${c} = $3`;
      const { rowCount } = await db.query(`UPDATE ${ident(col.table)} SET ${c} = $1${col.kind === "json" ? "::jsonb" : ""} WHERE ${pk} = $2 AND ${compare}`, [
        next,
        r.pk,
        col.kind === "json" ? JSON.stringify(r.value) : r.value,
      ]);
      changed += rowCount;
    }
    if (rows.length < BATCH) break;
    if (Date.now() > deadline) {
      report.notes.push(`Time budget reached at ${col.id} — continues in the next run`);
      report.incomplete = true;
      break;
    }
  }
  if (changed) report.columns[col.id] = { changed, direction: want ? "encrypted" : "decrypted" };
}

async function run({ trigger = "schedule" } = {}) {
  if (running) {
    rerunRequested = true;
    return running;
  }
  running = (async () => {
    const report = { trigger, startedAt: new Date().toISOString(), finishedAt: null, documents: [], hashed: 0, columns: {}, errors: 0, notes: [], incomplete: false, ok: true };
    const outcome = await db.withAdvisoryLock(
      LOCK,
      async () => {
        const deadline = Date.now() + TIME_BUDGET_MS;
        try {
          await documentSecrets(report);
          await hashUserIds(report, deadline);
          for (const col of catalog.COLUMNS) {
            if (col.hash || col.immutable) continue;
            if (Date.now() > deadline) {
              report.incomplete = true;
              break;
            }
            await syncColumn(col, report, deadline);
          }
        } catch (err) {
          report.ok = false;
          report.notes.push(err.message);
          console.error("[Haegom][security] 암호화 정리 작업 실패:", err.message);
        }
        report.finishedAt = new Date().toISOString();
        await db.query(
          "INSERT INTO app_meta (key, value, updated_at) VALUES ($1, $2::jsonb, now()) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()",
          [STATUS_KEY, JSON.stringify(report)]
        );
        const total = Object.values(report.columns).reduce((n, c) => n + c.changed, 0);
        if (total || report.hashed || report.documents.length) {
          console.log(`[Haegom][security] 암호화 정리: 컬럼 값 ${total}개, 사용자 ID ${report.hashed}개, 설정 문서 ${report.documents.join(", ") || "없음"}`);
        }
        return report;
      },
      { wait: false }
    );
    return outcome || { skipped: true };
  })().finally(() => {
    running = null;
    if (rerunRequested) {
      rerunRequested = false;
      setTimeout(() => run({ trigger: "rerun" }).catch(() => {}), 1000).unref();
    }
  });
  return running;
}

/** 관리자 화면: 컬럼별 암호화 비율 (큰 테이블에서는 시간이 걸릴 수 있어 5초 제한) */
async function columnStatus() {
  const result = {};
  const activeId = keyring.activeKey("data").id;
  for (const col of catalog.COLUMNS) {
    const c = ident(col.column);
    const textOf = col.kind === "json" ? `(CASE WHEN jsonb_typeof(${c}) = 'string' THEN ${c} #>> '{}' ELSE NULL END)` : c;
    const encryptedCond = col.hash ? `${c} LIKE 'u1.%'` : `${textOf} LIKE 'enc:%'`;
    const currentCond = col.hash ? `${c} LIKE 'u1.%'` : `${textOf} LIKE 'enc:v2:${activeId}:%'`;
    const nonEmpty = col.kind === "json" || col.hash ? `${c} IS NOT NULL` : `${c} IS NOT NULL AND ${c} <> ''`;
    try {
      const { rows } = await db.tx(async (client) => {
        await client.query("SET LOCAL statement_timeout = '5s'");
        return client.query(
          `SELECT count(*) FILTER (WHERE ${nonEmpty})::bigint AS total,
                  count(*) FILTER (WHERE ${nonEmpty} AND ${encryptedCond})::bigint AS encrypted,
                  count(*) FILTER (WHERE ${nonEmpty} AND ${currentCond})::bigint AS current_key
           FROM ${ident(col.table)}`
        );
      });
      result[col.id] = { total: Number(rows[0].total), encrypted: Number(rows[0].encrypted), currentKey: Number(rows[0].current_key) };
    } catch (err) {
      result[col.id] = { error: err.message };
    }
  }
  return result;
}

async function lastReport() {
  const { rows } = await db.query("SELECT value FROM app_meta WHERE key = $1", [STATUS_KEY]);
  return rows.length ? rows[0].value : null;
}

function start() {
  if (timer) return;
  firstTimer = setTimeout(() => run({ trigger: "startup" }).catch((err) => console.error("[Haegom][security]", err.message)), FIRST_DELAY_MS);
  timer = setInterval(() => run().catch((err) => console.error("[Haegom][security]", err.message)), INTERVAL_MS);
  if (timer.unref) timer.unref();
  if (firstTimer.unref) firstTimer.unref();
}

function stop() {
  if (timer) clearInterval(timer);
  if (firstTimer) clearTimeout(firstTimer);
  timer = null;
  firstTimer = null;
}

function isRunning() {
  return Boolean(running);
}

module.exports = { run, start, stop, columnStatus, lastReport, isRunning };
