// ==========================================
// Skill run state (PostgreSQL skill_runs)
// A run paused on a confirmation card keeps its state here, so it survives a server restart
// ==========================================
const crypto = require("crypto");
const db = require("../db");
const fc = require("../security/fieldCrypto");

const MAX_STATE_BYTES = 256 * 1024;

function newId() {
  return `run_${crypto.randomBytes(9).toString("hex")}`;
}

function clipValue(value) {
  const json = JSON.stringify(value === undefined ? null : value);
  if (json.length <= MAX_STATE_BYTES) return value === undefined ? null : value;
  return { truncated: true, note: "The run state was too large and was dropped" };
}

// jsonb 파라미터 — 암호화 정책에 따라 암호문(JSON 문자열) 또는 JSON
function clip(value, column) {
  const v = clipValue(value);
  return v === null ? "null" : fc.sealJson(column, v);
}

async function create({ id, skill, user, conversationId, source, inputs }) {
  await db.query(
    `INSERT INTO skill_runs (id, skill_id, skill_label, version, user_id, user_name, conversation_id, source, status, inputs, state, step_log)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'running',$9::jsonb,'{}'::jsonb,'[]'::jsonb)`,
    [
      id,
      skill.id,
      skill.label,
      skill.version,
      user ? fc.userKey(user) : null,
      user ? fc.sealText("skill_runs.user_name", user.displayName) : null,
      conversationId || null,
      source || "portal",
      clip(inputs, "skill_runs.inputs"),
    ]
  );
}

async function save(id, { status, currentStep, state, stepLog, error, finished }) {
  await db.query(
    `UPDATE skill_runs SET status=$2, current_step=$3, state=$4::jsonb, step_log=$5::jsonb, error=$6, finished_at=$7 WHERE id=$1`,
    [
      id,
      status,
      currentStep || null,
      clip(state || {}, "skill_runs.state"),
      clip(stepLog || [], "skill_runs.step_log"),
      error ? fc.sealText("skill_runs.error", String(error).slice(0, 2000)) : null,
      finished ? new Date() : null,
    ]
  );
}

async function load(id) {
  const { rows } = await db.query("SELECT * FROM skill_runs WHERE id = $1", [id]);
  if (!rows.length) return null;
  const r = rows[0];
  return {
    id: r.id,
    skillId: r.skill_id,
    skillLabel: r.skill_label,
    version: r.version,
    userId: r.user_id,
    conversationId: r.conversation_id,
    source: r.source,
    status: r.status,
    currentStep: r.current_step,
    inputs: fc.openJson("skill_runs.inputs", r.inputs) || {},
    state: fc.openJson("skill_runs.state", r.state) || {},
    stepLog: fc.openJson("skill_runs.step_log", r.step_log) || [],
    error: r.error ? fc.openTextSafe("skill_runs.error", r.error) : r.error,
    startedAt: r.started_at instanceof Date ? r.started_at.toISOString() : r.started_at,
    finishedAt: r.finished_at instanceof Date ? r.finished_at.toISOString() : r.finished_at,
  };
}

async function recent({ skillId, limit = 100 } = {}) {
  const params = [];
  const where = [];
  if (skillId) {
    params.push(skillId);
    where.push(`skill_id = $${params.length}`);
  }
  params.push(Math.min(Math.max(Number(limit) || 100, 1), 500));
  const { rows } = await db.query(
    `SELECT id, skill_id, skill_label, version, user_name, source, status, current_step, error, started_at, finished_at, step_log
     FROM skill_runs ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY started_at DESC LIMIT $${params.length}`,
    params
  );
  return rows.map((r) => ({
    id: r.id,
    skillId: r.skill_id,
    skillLabel: r.skill_label,
    version: r.version,
    userName: fc.openTextSafe("skill_runs.user_name", r.user_name),
    source: r.source,
    status: r.status,
    currentStep: r.current_step,
    error: r.error ? fc.openTextSafe("skill_runs.error", r.error) : undefined,
    startedAt: r.started_at instanceof Date ? r.started_at.toISOString() : r.started_at,
    finishedAt: r.finished_at instanceof Date ? r.finished_at.toISOString() : r.finished_at,
    steps: (fc.openJsonSafe("skill_runs.step_log", r.step_log, []) || []).map((s) => ({ id: s.id, type: s.type, ok: s.ok, latencyMs: s.latencyMs, error: s.error })),
  }));
}

/** Drop run records past the retention window (called from the skills module on a timer) */
async function purgeOlderThan(days) {
  const { rowCount } = await db.query("DELETE FROM skill_runs WHERE started_at < now() - ($1 || ' days')::interval", [String(Math.max(1, Number(days) || 90))]);
  return rowCount;
}

module.exports = { newId, create, save, load, recent, purgeOlderThan };
