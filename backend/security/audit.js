// ==========================================
// 보안 감사 로그 (security_audit_log)
//   - 로그인·설정 변경·키 교체·토큰 발급 등 보안 이벤트를 남긴다
//   - 해시 체인: 각 행의 MAC = HMAC(integrity 키, 앞 행 MAC + 이 행 내용) → 중간 행 삭제·수정이 드러난다
//   - DB 트리거로 UPDATE/DELETE 금지 (보관 기간이 지난 행만 정리 작업이 삭제)
//   - 행위자·IP·상세는 암호화 (catalog: security_audit_log.*)
//   - 같은 내용을 JSON 한 줄로 stdout 에도 출력 → SIEM/syslog 수집기가 가져가면 DB 가 통째로 지워져도 기록이 남는다
// ==========================================
const os = require("os");
const db = require("../db");
const fieldCrypto = require("./fieldCrypto");
const integrity = require("./integrity");

const LOCK_AUDIT = 7310201;
const NODE = process.env.HAEGOM_NODE_NAME || os.hostname();

function detailText(detail) {
  if (detail === undefined || detail === null) return null;
  try {
    const s = JSON.stringify(detail);
    return s.length > 4000 ? `${s.slice(0, 4000)}…` : s;
  } catch {
    return String(detail).slice(0, 4000);
  }
}

function macOf(row) {
  return integrity.macRecord("audit", row.prev_mac || "", row.at, row.event, row.outcome, row.actor || "", row.ip || "", row.detail || "", row.node || "");
}

/**
 * @param {{ event: string, outcome?: 'ok'|'denied'|'failed', actor?: string, ip?: string, detail?: any, req?: import('express').Request }} entry
 */
async function record(entry) {
  const req = entry.req;
  const actor = entry.actor !== undefined ? entry.actor : req && req.user ? req.user.username : null;
  const ip = entry.ip !== undefined ? entry.ip : req ? req.ip : null;
  const outcome = entry.outcome || "ok";
  const at = new Date().toISOString();
  const detail = detailText(entry.detail);

  // SIEM 용 한 줄 (상세 내용은 제외 — 개인정보·설정값이 섞일 수 있음)
  console.log(`[Haegom][audit] ${JSON.stringify({ at, event: entry.event, outcome, actor, ip, node: NODE })}`);

  try {
    return await db.tx(async (client) => {
      await client.query("SELECT pg_advisory_xact_lock($1)", [LOCK_AUDIT]);
      const { rows } = await client.query("SELECT mac FROM security_audit_log ORDER BY id DESC LIMIT 1");
      const row = {
        at,
        event: String(entry.event).slice(0, 100),
        outcome,
        actor: actor ? fieldCrypto.sealText("security_audit_log.actor", actor) : null,
        ip: ip ? fieldCrypto.sealText("security_audit_log.ip", ip) : null,
        detail: detail ? fieldCrypto.sealText("security_audit_log.detail", detail) : null,
        node: NODE,
        prev_mac: rows.length ? rows[0].mac : null,
      };
      row.mac = macOf(row);
      const { rows: inserted } = await client.query(
        `INSERT INTO security_audit_log (at, event, outcome, actor, ip, detail, node, prev_mac, mac)
         VALUES ($1::timestamptz, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id`,
        [row.at, row.event, row.outcome, row.actor, row.ip, row.detail, row.node, row.prev_mac, row.mac]
      );
      await writeAnchor(client, String(inserted[0].id), row.mac, row.at);
      return inserted[0].id;
    });
  } catch (err) {
    console.error(`[Haegom][audit] 감사 로그 저장 실패 (${entry.event}):`, err.message);
    return null;
  }
}

function toEntry(r, verified) {
  const safeOpen = (id, value) => {
    try {
      return fieldCrypto.openText(id, value);
    } catch {
      return "(could not decrypt)";
    }
  };
  let detail = r.detail ? safeOpen("security_audit_log.detail", r.detail) : null;
  try {
    detail = detail ? JSON.parse(detail) : null;
  } catch {
    // 문자열 그대로
  }
  return {
    id: String(r.id),
    at: r.at instanceof Date ? r.at.toISOString() : r.at,
    event: r.event,
    outcome: r.outcome,
    actor: r.actor ? safeOpen("security_audit_log.actor", r.actor) : null,
    ip: r.ip ? safeOpen("security_audit_log.ip", r.ip) : null,
    detail,
    node: r.node,
    verified,
  };
}

/**
 * 최근 기록 + 체인 검증
 * 가장 오래된 행부터 limit 개를 이어서 확인: MAC 이 맞는지, prev_mac 이 바로 앞 행의 MAC 인지
 */
async function recent({ limit = 200, event } = {}) {
  const params = [];
  let where = "";
  if (event) {
    params.push(event);
    where = `WHERE event = $${params.length}`;
  }
  params.push(Math.min(Math.max(Number(limit) || 200, 1), 1000));
  const { rows } = await db.query(`SELECT * FROM security_audit_log ${where} ORDER BY id DESC LIMIT $${params.length}`, params);
  const chain = event ? null : await verifyChain({ limit: Math.max(rows.length + 1, 2000) });
  const broken = new Set(chain ? chain.brokenIds : []);
  return {
    entries: rows.map((r) => toEntry(r, event ? integrity.verifyRecord(r.mac, "audit", r.prev_mac || "", isoOf(r.at), r.event, r.outcome, r.actor || "", r.ip || "", r.detail || "", r.node || "") : !broken.has(String(r.id)))),
    chain,
  };
}

function isoOf(value) {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

// ------------------------------------------
// 체인의 머리 고정점
//   행마다 앞 행의 MAC 을 물고 있지만, **끝에서부터** 지우면 남은 연결은 여전히 맞아떨어진다.
//   그래서 "지금 머리가 무엇인지" 를 표에 적어 두고 그 자체를 MAC 으로 봉인한다.
//   보관 기간 정리는 오래된 행만 지우므로 머리를 건드리지 않는다 — 앵커도 그대로 맞는다.
// ------------------------------------------
const ANCHOR_KEY = "security.audit.anchor";

async function writeAnchor(client, lastId, lastMac, at) {
  const value = { lastId, lastMac, at };
  value.mac = integrity.macRecord("audit-anchor", value.lastId, value.lastMac, value.at);
  await client.query(
    `INSERT INTO app_meta (key, value, updated_at) VALUES ($1, $2::jsonb, now())
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
    [ANCHOR_KEY, JSON.stringify(value)]
  );
}

/** @returns {Promise<{ present: boolean, ok: boolean, reason: string|null, lastId: string|null }>} */
async function readAnchor() {
  const { rows } = await db.query("SELECT value FROM app_meta WHERE key = $1", [ANCHOR_KEY]);
  if (!rows.length) return { present: false, ok: true, reason: null, lastId: null };
  const value = rows[0].value || {};
  const ok = integrity.verifyRecord(value.mac, "audit-anchor", value.lastId || "", value.lastMac || "", value.at || "");
  return { present: true, ok, reason: ok ? null : "The anchor itself has been tampered with", lastId: value.lastId || null, lastMac: value.lastMac || null };
}

async function verifyChain({ limit = 5000 } = {}) {
  const { rows } = await db.query("SELECT * FROM (SELECT * FROM security_audit_log ORDER BY id DESC LIMIT $1) t ORDER BY id", [limit]);
  const brokenIds = [];
  let prevMac = null;
  rows.forEach((r, index) => {
    const macOk = integrity.verifyRecord(r.mac, "audit", r.prev_mac || "", isoOf(r.at), r.event, r.outcome, r.actor || "", r.ip || "", r.detail || "", r.node || "");
    // 첫 행은 앞 행이 범위 밖이라 연결은 확인할 수 없다
    const linkOk = index === 0 || r.prev_mac === prevMac;
    if (!macOk || !linkOk) brokenIds.push(String(r.id));
    prevMac = r.mac;
  });
  const lastId = rows.length ? String(rows[rows.length - 1].id) : null;
  const lastMac = rows.length ? rows[rows.length - 1].mac : null;

  // 머리가 앵커와 다르면 끝에서 잘려 나갔다는 뜻이다 (연결만 보면 멀쩡해 보인다)
  const anchor = await readAnchor();
  let truncated = null;
  if (anchor.present && !anchor.ok) truncated = anchor.reason;
  else if (anchor.present && anchor.lastMac && anchor.lastMac !== lastMac) {
    truncated = `The newest entry should be #${anchor.lastId} but the table ends at ${lastId || "nothing"} — entries have been removed from the end.`;
  }

  return {
    checked: rows.length,
    ok: brokenIds.length === 0 && !truncated,
    brokenIds,
    truncated,
    anchored: anchor.present,
    firstId: rows.length ? String(rows[0].id) : null,
    lastId,
  };
}

/** 보관 기간이 지난 행 삭제 (트리거가 180일 미만은 거부) */
async function purgeOlderThan(days) {
  const keep = Math.max(180, Number(days) || 365);
  // SECURITY DEFINER 함수 — 앱 계정은 감사 로그를 직접 지울 권한이 없어도 된다
  const { rows } = await db.query("SELECT haegom_purge_audit($1) AS removed", [keep]);
  return Number(rows[0].removed);
}

module.exports = { record, recent, verifyChain, purgeOlderThan, readAnchor };
