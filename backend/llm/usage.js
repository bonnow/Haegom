// ==========================================
// 모델별 사용량 집계 (PostgreSQL llm_usage_daily)
// 일자(서버 로컬 날짜) × 모델 × 용도 단위로 요청 수, 오류, 토큰, 예상 비용(USD), 응답 시간을 누적
// 메모리에 모았다가 몇 초마다 DB 에 더한다 (여러 서버가 동시에 써도 합산됨). 보관 기간은 관리자 > Data & Storage
// ==========================================
const db = require("../db");

const FLUSH_INTERVAL_MS = 5000;

const dateFormat = new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit" });
function localDate(date = new Date()) {
  return dateFormat.format(date);
}

// 오늘이 이번 달 며칠째인지 · 이번 달이 며칠까지인지 (사무실 날짜 기준)
function dayOfMonth(date = new Date()) {
  return Number(localDate(date).slice(8, 10)) || 1;
}
function daysInMonth(date = new Date()) {
  const [y, m] = localDate(date).split("-").map(Number);
  return new Date(y, m, 0).getDate();
}

let pending = new Map(); // "day|modelId|purpose" → 증가분
let timer = null;
let flushing = null;

function emptyRow() {
  return { requests: 0, errors: 0, promptTokens: 0, completionTokens: 0, latencyMsTotal: 0, fallbacks: 0, costUsd: 0, pricedRequests: 0 };
}

function addInto(target, row) {
  for (const key of Object.keys(target)) target[key] += row[key] || 0;
}

async function writeRows(rows) {
  for (const [key, row] of rows) {
    const [day, modelId, purpose] = key.split("|");
    await db.query(
      `INSERT INTO llm_usage_daily AS u (day, model_id, purpose, requests, errors, prompt_tokens, completion_tokens, latency_ms_total, fallbacks, cost_usd, priced_requests)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
       ON CONFLICT (day, model_id, purpose) DO UPDATE SET
         requests = u.requests + EXCLUDED.requests,
         errors = u.errors + EXCLUDED.errors,
         prompt_tokens = u.prompt_tokens + EXCLUDED.prompt_tokens,
         completion_tokens = u.completion_tokens + EXCLUDED.completion_tokens,
         latency_ms_total = u.latency_ms_total + EXCLUDED.latency_ms_total,
         fallbacks = u.fallbacks + EXCLUDED.fallbacks,
         cost_usd = u.cost_usd + EXCLUDED.cost_usd,
         priced_requests = u.priced_requests + EXCLUDED.priced_requests`,
      [day, modelId, purpose, row.requests, row.errors, row.promptTokens, row.completionTokens, row.latencyMsTotal, row.fallbacks, row.costUsd, row.pricedRequests]
    );
  }
}

// 모은 증가분을 DB 에 반영. 실패하면 다음에 다시 시도
function flush() {
  // 진행 중인 저장이 있으면 기다린 뒤 다시 비운다 (종료 시 마지막 몫이 사라지지 않게)
  if (flushing) return flushing.then(() => (pending.size ? flush() : undefined));
  if (!pending.size) return Promise.resolve();
  const batch = pending;
  pending = new Map();
  const rows = [...batch.entries()];
  flushing = (async () => {
    const written = new Set();
    try {
      for (const entry of rows) {
        await writeRows([entry]);
        written.add(entry[0]);
      }
    } catch (err) {
      console.warn("[Haegom][llm] 사용량 저장 실패 — 다음에 다시 시도합니다:", err.message);
      for (const [key, row] of rows) {
        if (written.has(key)) continue;
        const target = pending.get(key) || emptyRow();
        addInto(target, row);
        pending.set(key, target);
      }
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

function record({ modelId, purpose, ok, promptTokens = 0, completionTokens = 0, costUsd = null, latencyMs = 0, fallback = false }) {
  const key = `${localDate()}|${modelId}|${purpose}`;
  const row = pending.get(key) || emptyRow();
  row.requests += 1;
  if (typeof costUsd === "number" && Number.isFinite(costUsd)) {
    row.costUsd += costUsd;
    row.pricedRequests += 1;
  }
  if (!ok) row.errors += 1;
  if (fallback) row.fallbacks += 1;
  row.promptTokens += promptTokens || 0;
  row.completionTokens += completionTokens || 0;
  row.latencyMsTotal += latencyMs || 0;
  pending.set(key, row);
}

async function load(fromDate, toDate) {
  await flush();
  const { rows } = await db.query(
    `SELECT to_char(day, 'YYYY-MM-DD') AS day, model_id, purpose, requests, errors, prompt_tokens, completion_tokens, latency_ms_total, fallbacks, cost_usd, priced_requests
     FROM llm_usage_daily WHERE day BETWEEN $1 AND $2`,
    [fromDate, toDate]
  );
  const data = { days: {} };
  for (const r of rows) {
    const bucket = (data.days[r.day] = data.days[r.day] || {});
    bucket[`${r.model_id}|${r.purpose}`] = {
      requests: Number(r.requests),
      errors: Number(r.errors),
      promptTokens: Number(r.prompt_tokens),
      completionTokens: Number(r.completion_tokens),
      latencyMsTotal: Number(r.latency_ms_total),
      fallbacks: Number(r.fallbacks),
      costUsd: Number(r.cost_usd),
      pricedRequests: Number(r.priced_requests),
    };
  }
  return data;
}

/**
 * @param days 최근 N일 (오늘 포함)
 * @param modelNames { [modelId]: displayName } — 삭제된 모델도 id 로 표시
 * @param modelInfo  { [modelId]: { priced, provider, external } } — 화면 표시용 (선택)
 */
async function summarize(days, modelNames = {}, modelInfo = {}) {
  const dates = [];
  for (let i = days - 1; i >= 0; i--) dates.push(localDate(new Date(Date.now() - i * 24 * 3600 * 1000)));
  const data = await load(dates[0], dates[dates.length - 1]);

  const daily = [];
  const byModel = new Map();
  const FIELDS = ["requests", "errors", "promptTokens", "completionTokens", "latencyMsTotal", "fallbacks", "costUsd", "pricedRequests"];
  const totals = Object.fromEntries(FIELDS.map((f) => [f, 0]));

  for (const date of dates) {
    const bucket = data.days[date] || {};
    const day = { date, requests: 0, errors: 0, promptTokens: 0, completionTokens: 0, costUsd: 0 };
    for (const [key, row] of Object.entries(bucket)) {
      const [modelId, purpose] = key.split("|");
      day.requests += row.requests;
      day.errors += row.errors;
      day.promptTokens += row.promptTokens;
      day.completionTokens += row.completionTokens;
      day.costUsd += row.costUsd || 0;
      for (const field of FIELDS) totals[field] += row[field] || 0;

      const model = byModel.get(modelId) || {
        modelId,
        displayName: modelNames[modelId] || modelId,
        ...(modelInfo[modelId] || { priced: false, provider: null, external: null }),
        ...Object.fromEntries(FIELDS.map((f) => [f, 0])),
        byPurpose: {},
      };
      for (const field of FIELDS) model[field] += row[field] || 0;
      model.byPurpose[purpose] = (model.byPurpose[purpose] || 0) + row.requests;
      byModel.set(modelId, model);
    }
    daily.push(day);
  }

  const round = (usd) => Math.round(usd * 1e6) / 1e6;
  for (const day of daily) day.costUsd = round(day.costUsd);
  const finish = ({ latencyMsTotal, ...rest }) => ({
    ...rest,
    costUsd: round(rest.costUsd),
    avgLatencyMs: rest.requests ? Math.round(latencyMsTotal / rest.requests) : 0,
  });

  return {
    from: dates[0],
    to: dates[dates.length - 1],
    daily,
    models: [...byModel.values()].map(finish).sort((a, b) => b.requests - a.requests),
    totals: finish(totals),
  };
}

module.exports = { record, summarize, flush, start, localDate, dayOfMonth, daysInMonth };
