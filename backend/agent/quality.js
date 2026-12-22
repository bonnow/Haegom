// ==========================================
// 답의 품질 기록 (PostgreSQL turn_quality) — 2026-12-22
//   해곰이 잘 쓰이고 있는지, 어디서 틀리는지를 보려고 답 하나마다 한 줄을 남긴다.
//
//   남기는 것 — 내용 없는 숫자와 표시뿐
//     누가 · 언제 · 어느 두뇌가 답했는지(이 PC / 바깥) · 걸린 시간 · 도구 호출과 실패 수 ·
//     지어낸 답을 막았는지 · 바깥 AI 로 넘겼는지 · 사람이 두뇌를 골랐는지 · 오류
//   남기지 않는 것 — 질문과 답의 내용
//     단 하나의 예외: 사람이 "별로예요" 를 누르고 "이 대화를 개선용으로 보내기" 를 직접 고른 답.
//     그때만 그 질문과 답을 같이 남긴다 (화면이 보여 주던 글을 그대로 받는다).
//
//   관리자는 여전히 남의 대화를 열어 볼 수 없다. 여기서 보이는 것은 숫자와, 본인이 보내기로 한 답뿐이다.
// ==========================================
const crypto = require("crypto");

const MAX_TEXT = 4000;
const MAX_REASON = 500;

// 테스트가 바꿔 끼울 수 있게 늦게 부른다
const deps = {
  db: () => require("../db"),
  fc: () => require("../security/fieldCrypto"),
  answeredBy: (modelId) => require("../llm/router").answeredBy(modelId),
};

const C = { user: "turn_quality.user_name", reason: "turn_quality.reason", question: "turn_quality.question", answer: "turn_quality.answer", error: "turn_quality.error" };

/** 이번 답에서 무엇이 있었는지 — 내용 없이 */
function signalsOf(turn, context, { error = null } = {}) {
  const steps = Array.isArray(turn.steps) ? turn.steps : [];
  const who = turn.answeredModelId ? deps.answeredBy(turn.answeredModelId) : null;
  // 지어낸 답을 막은 까닭: 바깥 AI 로 넘겼으면 그 까닭, 넘길 곳이 없어 정직한 말로 바꿨으면 그 까닭
  const guard = turn.guardHandoff || turn.fabricationBlocked || null;
  return {
    modelName: who ? String(who.name || "").slice(0, 120) : null,
    place: who ? (who.where === "external" ? "outside" : "local") : null,
    seconds: Math.max(0, Math.round((Date.now() - (turn.startedAt || Date.now())) / 100) / 10),
    toolCalls: steps.length,
    toolFailures: steps.filter((s) => s.ok === false && !s.declined).length,
    guard: guard ? String(guard).slice(0, 40) : null,
    handedOver: Boolean(turn.guardHandoff) || Boolean(who && turn.route && turn.route.first && turn.route.first.modelId !== who.modelId),
    picked: Boolean(context && context.pick),
    corrections: Array.isArray(turn.correctionKinds) ? turn.correctionKinds.length : 0,
    empty: Boolean(turn.lastResort),
    error: error ? String(error).slice(0, 300) : null,
  };
}

/**
 * 답 하나를 기록하고 그 이름표(turnId)를 돌려준다 — 화면의 "좋아요 / 별로예요" 가 이 이름표로 찾아온다.
 * 저장은 기다리지 않는다. 저장이 안 돼도 답은 그대로 나간다.
 */
function record(turn, context, options = {}) {
  try {
    if (!context || !context.user || !context.user.username) return null;
    if (context.source === "playground") return null; // 관리자의 시험 대화는 세지 않는다
    if (context.unattended) return null; // 반복 작업이 혼자 돈 것은 사람이 물어본 것이 아니다
    if (turn.qualityId) return turn.qualityId;
    const id = crypto.randomUUID();
    turn.qualityId = id;
    const s = signalsOf(turn, context, options);
    const fc = deps.fc();
    deps
      .db()
      .query(
        `INSERT INTO turn_quality (id, user_key, user_name, source, model_name, place, seconds, tool_calls, tool_failures, guard, handed_over, picked, corrections, empty, error)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
        [id, fc.userKey(context.user), fc.sealText(C.user, context.user.displayName || context.user.username), context.source || "portal", s.modelName, s.place, s.seconds, s.toolCalls, s.toolFailures, s.guard, s.handedOver, s.picked, s.corrections, s.empty, s.error ? fc.sealText(C.error, s.error) : null]
      )
      .catch((err) => console.warn("[Haegom][quality] 기록하지 못했어요:", err.message));
    return id;
  } catch (err) {
    console.warn("[Haegom][quality] 기록하지 못했어요:", err.message);
    return null;
  }
}

function clip(value, max) {
  const s = String(value || "").trim();
  return s.length > max ? `${s.slice(0, max)}…` : s;
}

/**
 * 좋아요 / 별로예요. 본인의 답에만 남길 수 있다.
 *   rating: "up" | "down" | null(취소)
 *   share 가 true 이고 별로예요일 때만 질문과 답을 같이 남긴다. 그 밖에는 남아 있던 것도 지운다.
 */
async function rate(user, { turnId, rating, reason = "", share = false, question = "", answer = "" }) {
  if (!/^[0-9a-f-]{36}$/i.test(String(turnId || ""))) throw Object.assign(new Error("어느 답인지 알 수 없어요."), { status: 400 });
  const value = rating === "up" ? 1 : rating === "down" ? -1 : rating === null ? null : undefined;
  if (value === undefined) throw Object.assign(new Error("좋아요 또는 별로예요 중에 골라 주세요."), { status: 400 });
  const fc = deps.fc();
  const keep = value === -1 && share === true;
  const res = await deps.db().query(
    `UPDATE turn_quality SET rating = $3, reason = $4, shared = $5, question = $6, answer = $7, rated_at = now()
     WHERE id = $1 AND user_key = $2`,
    [
      turnId,
      fc.userKey(user),
      value,
      value === -1 && reason ? fc.sealText(C.reason, clip(reason, MAX_REASON)) : null,
      keep,
      keep ? fc.sealText(C.question, clip(question, MAX_TEXT)) : null,
      keep ? fc.sealText(C.answer, clip(answer, MAX_TEXT)) : null,
    ]
  );
  if (!res.rowCount) throw Object.assign(new Error("이 답은 더 이상 평가할 수 없어요."), { status: 404 });
  return { turnId, rating: rating || null, shared: keep };
}

const num = (v) => Number(v) || 0;
const share = (part, whole) => (whole > 0 ? Math.round((part / whole) * 100) : 0);

/** 설정 › 사람 › 사용 현황 — 사람별 숫자, 전체 품질 신호, 본인이 보내기로 한 "별로예요" */
async function report({ days = 14 } = {}) {
  const span = Math.min(90, Math.max(1, Math.round(Number(days) || 14)));
  const db = deps.db();
  const fc = deps.fc();
  const since = [span];
  const WHERE = "at >= now() - make_interval(days => $1)";

  const total = (
    await db.query(
      `SELECT count(*) AS turns,
              count(*) FILTER (WHERE place = 'outside') AS outside,
              count(*) FILTER (WHERE guard IS NOT NULL) AS guarded,
              count(*) FILTER (WHERE handed_over) AS handed,
              count(*) FILTER (WHERE error IS NOT NULL) AS errors,
              count(*) FILTER (WHERE empty) AS empties,
              count(*) FILTER (WHERE tool_failures > 0) AS tool_failed,
              count(*) FILTER (WHERE picked) AS picked,
              count(*) FILTER (WHERE rating = 1) AS up,
              count(*) FILTER (WHERE rating = -1) AS down,
              percentile_cont(0.5) WITHIN GROUP (ORDER BY seconds) AS median,
              percentile_cont(0.9) WITHIN GROUP (ORDER BY seconds) AS slow
       FROM turn_quality WHERE ${WHERE}`,
      since
    )
  ).rows[0];

  const peopleRows = (
    await db.query(
      `SELECT user_key,
              (array_agg(user_name ORDER BY at DESC))[1] AS user_name,
              count(*) AS turns,
              count(DISTINCT (at AT TIME ZONE 'Asia/Seoul')::date) AS days,
              max(at) AS last_at,
              count(*) FILTER (WHERE rating = 1) AS up,
              count(*) FILTER (WHERE rating = -1) AS down
       FROM turn_quality WHERE ${WHERE} GROUP BY user_key ORDER BY count(*) DESC LIMIT 200`,
      since
    )
  ).rows;

  const daily = (
    await db.query(
      `SELECT to_char((at AT TIME ZONE 'Asia/Seoul')::date, 'YYYY-MM-DD') AS day, count(*) AS turns, count(DISTINCT user_key) AS people
       FROM turn_quality WHERE ${WHERE} GROUP BY 1 ORDER BY 1`,
      since
    )
  ).rows;

  const models = (
    await db.query(
      `SELECT coalesce(model_name, '답하지 못함') AS name, place, count(*) AS turns,
              count(*) FILTER (WHERE rating = -1) AS down, count(*) FILTER (WHERE guard IS NOT NULL) AS guarded,
              percentile_cont(0.5) WITHIN GROUP (ORDER BY seconds) AS median
       FROM turn_quality WHERE ${WHERE} GROUP BY 1, 2 ORDER BY count(*) DESC LIMIT 20`,
      since
    )
  ).rows;

  const downs = (
    await db.query(
      `SELECT id, at, user_name, model_name, place, seconds, guard, handed_over, tool_failures, shared, reason, question, answer
       FROM turn_quality WHERE ${WHERE} AND rating = -1 ORDER BY rated_at DESC NULLS LAST LIMIT 100`,
      since
    )
  ).rows;

  const turns = num(total.turns);
  return {
    days: span,
    total: {
      turns,
      people: peopleRows.length,
      outsideShare: share(num(total.outside), turns),
      guarded: num(total.guarded),
      handedOver: num(total.handed),
      errors: num(total.errors),
      empties: num(total.empties),
      toolFailed: num(total.tool_failed),
      picked: num(total.picked),
      up: num(total.up),
      down: num(total.down),
      medianSeconds: Math.round(num(total.median) * 10) / 10,
      slowSeconds: Math.round(num(total.slow) * 10) / 10,
    },
    people: peopleRows.map((r) => ({
      name: fc.openTextSafe(C.user, r.user_name) || "알 수 없음",
      turns: num(r.turns),
      days: num(r.days),
      lastAt: r.last_at instanceof Date ? r.last_at.toISOString() : r.last_at,
      up: num(r.up),
      down: num(r.down),
    })),
    daily: daily.map((r) => ({ day: r.day, turns: num(r.turns), people: num(r.people) })),
    models: models.map((r) => ({ name: r.name, place: r.place, turns: num(r.turns), down: num(r.down), guarded: num(r.guarded), medianSeconds: Math.round(num(r.median) * 10) / 10 })),
    // 별로예요 — 까닭은 항상, 질문과 답은 본인이 보내기로 한 것만
    downs: downs.map((r) => ({
      id: r.id,
      at: r.at instanceof Date ? r.at.toISOString() : r.at,
      name: fc.openTextSafe(C.user, r.user_name) || "알 수 없음",
      model: r.model_name,
      place: r.place,
      seconds: Math.round(num(r.seconds) * 10) / 10,
      guard: r.guard,
      handedOver: r.handed_over === true,
      toolFailures: num(r.tool_failures),
      reason: r.reason ? fc.openTextSafe(C.reason, r.reason) : "",
      shared: r.shared === true,
      ...(r.shared === true ? { question: fc.openTextSafe(C.question, r.question) || "", answer: fc.openTextSafe(C.answer, r.answer) || "" } : {}),
    })),
  };
}

/** 보관 정리 (db/retention.js) — 숫자는 400일, 보내 준 질문과 답은 90일 뒤에 내용만 지운다 */
async function purge({ days = 400, contentDays = 90 } = {}) {
  const db = deps.db();
  const cleared = (await db.query("UPDATE turn_quality SET question = NULL, answer = NULL, shared = false WHERE shared AND at < now() - make_interval(days => $1)", [contentDays])).rowCount;
  const removed = (await db.query("DELETE FROM turn_quality WHERE at < now() - make_interval(days => $1)", [days])).rowCount;
  return { cleared, removed };
}

module.exports = { record, rate, report, purge, internals: { signalsOf, deps } };
