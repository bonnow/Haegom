// ==========================================
// 도구 실행 기록 (PostgreSQL tool_activity)
// 누가 / 언제 / 어느 연동의 어떤 동작을 / 확인 여부 / 결과
// 인자는 앞부분만 남기고 결과 본문은 저장하지 않는다. 보관 기간은 관리자 > Data & Storage (기본 90일)
// 요청을 늦추지 않도록 메모리에 모았다가 몇 초마다 한꺼번에 저장
// ==========================================
const db = require("../db");
const fc = require("../security/fieldCrypto");

const FLUSH_INTERVAL_MS = 2000;
const MAX_BUFFER = 5000;

let buffer = [];
let timer = null;
let flushing = null;

function preview(value, max = 300) {
  let s;
  try {
    s = typeof value === "string" ? value : JSON.stringify(value);
  } catch {
    s = String(value);
  }
  s = s || "";
  return s.length > max ? `${s.slice(0, max)}…` : s;
}

function record(entry) {
  buffer.push({
    at: new Date(),
    source: entry.source || "portal",
    conversationId: entry.conversationId || null,
    user: entry.user || null,
    userName: entry.userName || null,
    integrationId: entry.integrationId || null,
    integrationName: entry.integrationName || null,
    integrationType: entry.integrationType || null,
    action: entry.action || null,
    actionLabel: entry.actionLabel || null,
    risk: entry.risk || null,
    skillId: entry.skillId || null,
    skillRunId: entry.skillRunId || null,
    confirmed: typeof entry.confirmed === "boolean" ? entry.confirmed : null,
    ok: Boolean(entry.ok),
    error: entry.error ? String(entry.error).slice(0, 2000) : null,
    latencyMs: Math.round(Number(entry.latencyMs) || 0),
    arguments: preview(entry.arguments),
    identity: entry.identity ? String(entry.identity).slice(0, 60) : null,
  });
  // DB 가 오래 멈춰도 메모리가 무한히 늘지 않게
  if (buffer.length > MAX_BUFFER) buffer.splice(0, buffer.length - MAX_BUFFER);
}

async function insertRows(rows) {
  const columns = 19;
  const values = [];
  const placeholders = rows.map((r, i) => {
    // 누가 실행했는지·인자·오류는 암호화 정책에 따라 암호화 (security/catalog.js)
    values.push(
      r.at,
      r.source,
      r.conversationId,
      fc.sealText("tool_activity.user_name", r.user),
      fc.sealText("tool_activity.user_display_name", r.userName),
      r.integrationId,
      r.integrationName,
      r.integrationType,
      r.action,
      r.actionLabel,
      r.risk,
      r.skillId,
      r.skillRunId,
      r.confirmed,
      r.ok,
      fc.sealText("tool_activity.error", r.error),
      r.latencyMs,
      fc.sealText("tool_activity.arguments", r.arguments),
      r.identity
    );
    return `(${Array.from({ length: columns }, (_, c) => `$${i * columns + c + 1}`).join(", ")})`;
  });
  await db.query(
    `INSERT INTO tool_activity (at, source, conversation_id, user_name, user_display_name, integration_id, integration_name, integration_type, action, action_label, risk, skill_id, skill_run_id, confirmed, ok, error, latency_ms, arguments, identity)
     VALUES ${placeholders.join(", ")}`,
    values
  );
}

function flush() {
  // 진행 중인 저장이 있으면 그것을 기다린 뒤 다시 한 번 비운다.
  // 예전에는 진행 중인 약속을 그대로 돌려줘서, 종료 시 그 배치 뒤에 쌓인 것이 그대로 사라졌다.
  if (flushing) return flushing.then(() => (buffer.length ? flush() : undefined));
  if (!buffer.length) return Promise.resolve();
  const rows = buffer;
  buffer = [];
  flushing = (async () => {
    try {
      for (let i = 0; i < rows.length; i += 200) await insertRows(rows.slice(i, i + 200));
    } catch (err) {
      console.warn("[Haegom][integrations] 실행 기록 저장 실패 — 다음에 다시 시도합니다:", err.message);
      buffer = rows.concat(buffer).slice(-MAX_BUFFER);
    } finally {
      flushing = null;
    }
  })();
  return flushing;
}

function start() {
  if (timer) return;
  timer = setInterval(() => flush(), FLUSH_INTERVAL_MS);
  if (timer.unref) timer.unref();
}

function toEntry(r) {
  return {
    id: String(r.id),
    at: r.at instanceof Date ? r.at.toISOString() : r.at,
    source: r.source,
    conversationId: r.conversation_id,
    user: fc.openTextSafe("tool_activity.user_name", r.user_name),
    userName: fc.openTextSafe("tool_activity.user_display_name", r.user_display_name),
    integrationId: r.integration_id,
    integrationName: r.integration_name,
    integrationType: r.integration_type,
    action: r.action,
    actionLabel: r.action_label,
    risk: r.risk,
    skillId: r.skill_id || undefined,
    skillRunId: r.skill_run_id || undefined,
    confirmed: r.confirmed,
    identity: r.identity || null,
    ok: r.ok,
    error: r.error ? fc.openTextSafe("tool_activity.error", r.error) : undefined,
    latencyMs: r.latency_ms,
    arguments: fc.openTextSafe("tool_activity.arguments", r.arguments),
  };
}

async function recent({ limit = 200, integrationId, outcome, skillId, skillRunId } = {}) {
  await flush();
  const where = [];
  const params = [];
  if (integrationId) {
    params.push(integrationId);
    where.push(`integration_id = $${params.length}`);
  }
  if (skillId) {
    params.push(skillId);
    where.push(`skill_id = $${params.length}`);
  }
  if (skillRunId) {
    params.push(skillRunId);
    where.push(`skill_run_id = $${params.length}`);
  }
  if (outcome === "error") where.push("ok = false");
  if (outcome === "write") where.push("risk = 'write'");
  params.push(limit);
  const { rows } = await db.query(
    `SELECT * FROM tool_activity ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY at DESC, id DESC LIMIT $${params.length}`,
    params
  );
  return rows.map(toEntry);
}

async function stats(sinceMs = 7 * 24 * 3600 * 1000) {
  await flush();
  const { rows } = await db.query(
    `SELECT integration_id, count(*)::int AS calls, count(*) FILTER (WHERE NOT ok)::int AS errors, max(at) AS last_at
     FROM tool_activity WHERE at >= $1 GROUP BY integration_id`,
    [new Date(Date.now() - sinceMs)]
  );
  const byIntegration = {};
  for (const r of rows) {
    byIntegration[r.integration_id] = { calls: r.calls, errors: r.errors, lastAt: r.last_at instanceof Date ? r.last_at.toISOString() : r.last_at };
  }
  return byIntegration;
}

module.exports = { record, recent, stats, flush, start, preview };
