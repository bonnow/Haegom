// ==========================================
// 보관 정책 · 정리 작업 — 데이터가 끝없이 늘지 않게
//   대화(포털):  마지막 대화 후 activeDays(기본 90일) 지나면 요약 + 임베딩만 남기고 원문 삭제
//               summaryDays(기본 365일) 지나면 요약도 삭제
//               사용자당 maxConversationsPerUser(기본 300개)를 넘으면 오래된 것부터 삭제
//   관리자 테스트 대화: playgroundDays(기본 7일) 후 삭제
//   도구 실행 기록: toolActivityDays(기본 90일) · 모델 사용량: usageDays(기본 400일) · 만료된 로그인 세션
//   DB 크기가 storageWarningGb 를 넘으면 관리자 화면에 경고
// 1시간마다 실행 (여러 서버 중 한 곳에서만: advisory lock). 요약은 한 번에 최대 50개, 최대 4분
// ==========================================
const db = require("./index");
const documents = require("./documents");
const fc = require("../security/fieldCrypto");

const POLICY_KEY = "retention";
const LAST_RUN_KEY = "retention.last_run";
const LOCK_RETENTION = 7310003;
const RUN_INTERVAL_MS = 60 * 60 * 1000;
const FIRST_RUN_DELAY_MS = 2 * 60 * 1000;
const SUMMARY_BATCH = 50;
const TIME_BUDGET_MS = 4 * 60 * 1000;
const EXTRACTIVE_GRACE_DAYS = 3;

const DEFAULT_POLICY = {
  chats: { activeDays: 90, summaryDays: 365, maxConversationsPerUser: 300 },
  playgroundDays: 7,
  toolActivityDays: 90,
  usageDays: 400,
  auditDays: 365,
  storageWarningGb: 20,
};

const LIMITS = {
  activeDays: [1, 3650],
  summaryDays: [1, 3650],
  maxConversationsPerUser: [10, 10000],
  playgroundDays: [1, 365],
  toolActivityDays: [7, 3650],
  usageDays: [30, 3650],
  auditDays: [180, 3650],
  storageWarningGb: [1, 100000],
};

class PolicyError extends Error {
  constructor(message) {
    super(message);
    this.status = 400;
  }
}

let timer = null;
let firstTimer = null;
let nextRunAt = null;
let running = null;

function getPolicy() {
  const stored = documents.get(POLICY_KEY, {});
  return {
    ...DEFAULT_POLICY,
    ...stored,
    chats: { ...DEFAULT_POLICY.chats, ...(stored.chats || {}) },
  };
}

function bounded(value, key, label) {
  const n = Number(value);
  const [min, max] = LIMITS[key];
  if (!Number.isInteger(n) || n < min || n > max) throw new PolicyError(`${label} 은(는) ${min} 에서 ${max.toLocaleString("en")} 사이의 정수여야 해요`);
  return n;
}

function normalizePolicy(input, current) {
  const body = input || {};
  const chatsIn = body.chats || {};
  const next = {
    chats: {
      activeDays: chatsIn.activeDays !== undefined ? bounded(chatsIn.activeDays, "activeDays", "Keep full conversations (days)") : current.chats.activeDays,
      summaryDays: chatsIn.summaryDays !== undefined ? bounded(chatsIn.summaryDays, "summaryDays", "Keep summaries (days)") : current.chats.summaryDays,
      maxConversationsPerUser:
        chatsIn.maxConversationsPerUser !== undefined
          ? bounded(chatsIn.maxConversationsPerUser, "maxConversationsPerUser", "Conversations per person")
          : current.chats.maxConversationsPerUser,
    },
    playgroundDays: body.playgroundDays !== undefined ? bounded(body.playgroundDays, "playgroundDays", "Admin test conversations (days)") : current.playgroundDays,
    toolActivityDays: body.toolActivityDays !== undefined ? bounded(body.toolActivityDays, "toolActivityDays", "Tool activity (days)") : current.toolActivityDays,
    usageDays: body.usageDays !== undefined ? bounded(body.usageDays, "usageDays", "Model usage statistics (days)") : current.usageDays,
    auditDays: body.auditDays !== undefined ? bounded(body.auditDays, "auditDays", "Security audit log (days)") : current.auditDays,
    storageWarningGb: body.storageWarningGb !== undefined ? bounded(body.storageWarningGb, "storageWarningGb", "Storage warning (GB)") : current.storageWarningGb,
  };
  if (next.chats.summaryDays < next.chats.activeDays) {
    throw new PolicyError("요약은 대화 전체 보관 기간 이상 보관해야 해요");
  }
  return next;
}

async function updatePolicy(input, updatedBy) {
  const next = normalizePolicy(input, getPolicy());
  await documents.set(POLICY_KEY, next, { updatedBy });
  return next;
}

// ------------------------------------------
// 정리 단계
// ------------------------------------------
const NOT_BUSY = "(busy_until IS NULL OR busy_until < now())";

async function summarizeExpired(policy, report, deadline) {
  // 요약 모듈은 LLM 게이트웨이를 쓰므로 필요할 때 불러온다 (순환 참조 방지)
  const { summarizeConversation } = require("../agent/summarize");
  const { rows } = await db.query(
    `SELECT id, message_count, updated_at < now() - make_interval(days => $2) AS past_grace
     FROM conversations
     WHERE source = 'portal' AND status = 'active' AND updated_at < now() - make_interval(days => $1) AND ${NOT_BUSY}
     ORDER BY updated_at LIMIT $3`,
    [policy.chats.activeDays, policy.chats.activeDays + EXTRACTIVE_GRACE_DAYS, SUMMARY_BATCH]
  );
  for (const row of rows) {
    if (Date.now() > deadline) {
      report.notes.push("Time budget reached — the rest continues in the next run");
      break;
    }
    try {
      if (row.message_count === 0) {
        const { rowCount } = await db.query(`DELETE FROM conversations WHERE id = $1 AND ${NOT_BUSY}`, [row.id]);
        report.deletedEmpty += rowCount;
        continue;
      }
      let result;
      try {
        result = await summarizeConversation(row.id, { allowExtractive: row.past_grace });
      } catch (err) {
        report.summaryErrors += 1;
        if (report.summaryErrors <= 3) report.notes.push(`Summary will be retried later (${err.message})`);
        continue;
      }
      if (!result) continue;
      const vector = result.embedding && db.status().hasVector;
      const updated = await db.tx(async (client) => {
        const { rowCount } = await client.query(
          `UPDATE conversations SET status = 'summarized', summary = $2, summarized_at = now(), pending = NULL, embedding_model = $3
             ${vector ? ", summary_embedding = $4::real[]::vector" : ""}
           WHERE id = $1 AND status = 'active' AND ${NOT_BUSY}`,
          vector
            ? [row.id, fc.sealText("conversations.summary", result.summary), result.embeddingModel, result.embedding]
            : [row.id, fc.sealText("conversations.summary", result.summary), null]
        );
        if (rowCount) await client.query("DELETE FROM conversation_messages WHERE conversation_id = $1", [row.id]);
        return rowCount;
      });
      if (updated) {
        report.summarized += 1;
        if (result.method === "extractive") report.summaryFallbacks += 1;
      }
    } catch (err) {
      report.summaryErrors += 1;
      if (report.summaryErrors <= 3) report.notes.push(`Could not archive a conversation (${err.message})`);
    }
  }
}

async function deleteInBatches(sql, params, deadline) {
  let total = 0;
  for (;;) {
    const { rowCount } = await db.query(sql, params);
    total += rowCount;
    if (rowCount < 10000 || Date.now() > deadline) return total;
  }
}

async function runSteps(policy, report) {
  const deadline = Date.now() + TIME_BUDGET_MS;

  await summarizeExpired(policy, report, deadline);

  report.deletedSummaries = (
    await db.query(
      `DELETE FROM conversations WHERE source = 'portal' AND status = 'summarized' AND updated_at < now() - make_interval(days => $1) AND ${NOT_BUSY}`,
      [policy.chats.summaryDays]
    )
  ).rowCount;

  report.deletedOverLimit = (
    await db.query(
      `DELETE FROM conversations WHERE id IN (
         SELECT id FROM (
           SELECT id, row_number() OVER (PARTITION BY user_id ORDER BY updated_at DESC) AS rn
           FROM conversations WHERE source = 'portal'
         ) ranked WHERE rn > $1
       ) AND ${NOT_BUSY}`,
      [policy.chats.maxConversationsPerUser]
    )
  ).rowCount;

  report.deletedPlayground = (
    await db.query(`DELETE FROM conversations WHERE source = 'playground' AND updated_at < now() - make_interval(days => $1) AND ${NOT_BUSY}`, [
      policy.playgroundDays,
    ])
  ).rowCount;

  // 만들어졌지만 첫 메시지가 저장되지 않은 대화 (모델 오류 등)
  report.deletedEmpty += (
    await db.query(`DELETE FROM conversations WHERE message_count = 0 AND status = 'active' AND created_at < now() - interval '1 day' AND ${NOT_BUSY}`)
  ).rowCount;

  report.deletedActivity = await deleteInBatches(
    "DELETE FROM tool_activity WHERE id IN (SELECT id FROM tool_activity WHERE at < now() - make_interval(days => $1) LIMIT 10000)",
    [policy.toolActivityDays],
    deadline + 60 * 1000
  );

  report.deletedUsageRows = (await db.query("DELETE FROM llm_usage_daily WHERE day < current_date - $1::int", [policy.usageDays])).rowCount;
  // 답의 품질 기록: 숫자는 사용량 통계와 같은 기간, 본인이 보내 준 질문 · 답의 내용은 90일
  report.quality = await require("../agent/quality").purge({ days: policy.usageDays, contentDays: 90 }).catch((err) => ({ error: err.message }));
  report.deletedSessions = (await db.query("DELETE FROM user_sessions WHERE expires_at < now()")).rowCount;
  report.deletedAudit = await require("../security/audit").purgeOlderThan(policy.auditDays);
  await require("../security/loginThrottle").purge();

  const { rows } = await db.query("SELECT pg_database_size(current_database())::bigint AS bytes");
  report.databaseBytes = Number(rows[0].bytes);
  report.storageWarning = report.databaseBytes > policy.storageWarningGb * 1024 ** 3;
  if (report.storageWarning) {
    console.warn(`[Haegom][retention] ⚠️ 데이터베이스 크기 ${(report.databaseBytes / 1024 ** 3).toFixed(1)} GB — 경고 기준 ${policy.storageWarningGb} GB 초과`);
  }
}

/**
 * 정리 작업 실행
 * @returns 결과, 다른 서버에서 이미 실행 중이면 { skipped: true }
 */
async function runCleanup({ trigger = "schedule", by = null } = {}) {
  if (running) return running;
  running = (async () => {
    const policy = getPolicy();
    const report = {
      trigger,
      by,
      startedAt: new Date().toISOString(),
      finishedAt: null,
      summarized: 0,
      summaryFallbacks: 0,
      summaryErrors: 0,
      deletedSummaries: 0,
      deletedOverLimit: 0,
      deletedPlayground: 0,
      deletedEmpty: 0,
      deletedActivity: 0,
      deletedUsageRows: 0,
      deletedSessions: 0,
      deletedAudit: 0,
      databaseBytes: null,
      storageWarning: false,
      notes: [],
      ok: true,
    };
    const outcome = await db.withAdvisoryLock(
      LOCK_RETENTION,
      async () => {
        try {
          await runSteps(policy, report);
        } catch (err) {
          report.ok = false;
          report.notes.push(err.message);
          console.error("[Haegom][retention] 정리 작업 실패:", err.message);
        }
        report.finishedAt = new Date().toISOString();
        await db.query(
          "INSERT INTO app_meta (key, value, updated_at) VALUES ($1, $2::jsonb, now()) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()",
          [LAST_RUN_KEY, JSON.stringify(report)]
        );
        const removed = report.deletedSummaries + report.deletedOverLimit + report.deletedPlayground + report.deletedEmpty + report.deletedActivity + report.deletedUsageRows;
        if (report.summarized || removed || report.summaryErrors) {
          console.log(
            `[Haegom][retention] 요약 ${report.summarized}건, 삭제 대화 ${report.deletedSummaries + report.deletedOverLimit + report.deletedPlayground + report.deletedEmpty}건, 실행 기록 ${report.deletedActivity}건, 사용량 ${report.deletedUsageRows}행`
          );
        }
        return report;
      },
      { wait: false }
    );
    return outcome || { skipped: true };
  })().finally(() => {
    running = null;
  });
  return running;
}

async function getLastRun() {
  const { rows } = await db.query("SELECT value FROM app_meta WHERE key = $1", [LAST_RUN_KEY]);
  return rows.length ? rows[0].value : null;
}

// ------------------------------------------
// 저장 공간
// ------------------------------------------
const CATEGORIES = [
  { key: "conversations", label: "대화", tables: ["conversations", "conversation_messages"] },
  { key: "activity", label: "동작 활동 기록", tables: ["tool_activity"] },
  { key: "usage", label: "모델 사용 통계", tables: ["llm_usage_daily"] },
  { key: "sessions", label: "로그인 세션", tables: ["user_sessions"] },
  { key: "security", label: "보안 (키, 감사 기록, 토큰)", tables: ["security_audit_log", "crypto_keys", "api_tokens", "auth_login_failures"] },
  { key: "vectors", label: "티켓 도우미 지식 자료", tables: ["vector_items"] },
  { key: "settings", label: "설정과 위젯", tables: ["app_documents", "custom_widget_files", "user_widget_layouts", "user_quick_links", "app_meta", "schema_migrations"] },
];

async function getStorage() {
  const tables = CATEGORIES.flatMap((c) => c.tables);
  const [size, rel, conv, other] = await Promise.all([
    db.query("SELECT pg_database_size(current_database())::bigint AS bytes"),
    db.query(
      `SELECT c.relname, pg_total_relation_size(c.oid)::bigint AS bytes, greatest(c.reltuples, 0)::bigint AS estimate
       FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = current_schema() AND c.relkind = 'r' AND c.relname = ANY($1::text[])`,
      [tables]
    ),
    db.query(
      `SELECT
         count(*) FILTER (WHERE source = 'portal' AND status = 'active')::int AS active,
         count(*) FILTER (WHERE source = 'portal' AND status = 'summarized')::int AS summarized,
         count(*) FILTER (WHERE source = 'playground')::int AS playground,
         count(DISTINCT user_id) FILTER (WHERE source = 'portal')::int AS people,
         min(updated_at) FILTER (WHERE source = 'portal' AND status = 'active') AS oldest_active,
         min(updated_at) FILTER (WHERE source = 'portal' AND status = 'summarized') AS oldest_summary
       FROM conversations`
    ),
    db.query(
      `SELECT
         (SELECT min(at) FROM tool_activity) AS oldest_activity,
         (SELECT min(day)::text FROM llm_usage_daily) AS oldest_usage,
         (SELECT count(*)::int FROM user_sessions WHERE expires_at > now()) AS active_sessions`
    ),
  ]);
  const byTable = Object.fromEntries(rel.rows.map((r) => [r.relname, { bytes: Number(r.bytes), estimate: Number(r.estimate) }]));
  const c = conv.rows[0];
  const o = other.rows[0];
  const categories = CATEGORIES.map((cat) => ({
    key: cat.key,
    label: cat.label,
    bytes: cat.tables.reduce((sum, t) => sum + ((byTable[t] && byTable[t].bytes) || 0), 0),
  }));
  const find = (key) => categories.find((x) => x.key === key);
  Object.assign(find("conversations"), {
    active: c.active,
    summarized: c.summarized,
    playground: c.playground,
    people: c.people,
    messagesEstimate: (byTable.conversation_messages && byTable.conversation_messages.estimate) || 0,
    oldestActive: c.oldest_active,
    oldestSummary: c.oldest_summary,
  });
  Object.assign(find("activity"), { rowsEstimate: (byTable.tool_activity && byTable.tool_activity.estimate) || 0, oldest: o.oldest_activity });
  Object.assign(find("usage"), { rowsEstimate: (byTable.llm_usage_daily && byTable.llm_usage_daily.estimate) || 0, oldest: o.oldest_usage });
  Object.assign(find("sessions"), { active: o.active_sessions });
  const policy = getPolicy();
  const databaseBytes = Number(size.rows[0].bytes);
  return {
    databaseBytes,
    warningBytes: policy.storageWarningGb * 1024 ** 3,
    overWarning: databaseBytes > policy.storageWarningGb * 1024 ** 3,
    categories,
  };
}

function start() {
  if (timer) return;
  const schedule = () => {
    nextRunAt = new Date(Date.now() + RUN_INTERVAL_MS).toISOString();
  };
  firstTimer = setTimeout(() => {
    runCleanup().catch((err) => console.error("[Haegom][retention] 정리 작업 실패:", err.message));
    schedule();
  }, FIRST_RUN_DELAY_MS);
  nextRunAt = new Date(Date.now() + FIRST_RUN_DELAY_MS).toISOString();
  timer = setInterval(() => {
    runCleanup().catch((err) => console.error("[Haegom][retention] 정리 작업 실패:", err.message));
    schedule();
  }, RUN_INTERVAL_MS);
  if (timer.unref) timer.unref();
  if (firstTimer.unref) firstTimer.unref();
}

function stop() {
  if (timer) clearInterval(timer);
  if (firstTimer) clearTimeout(firstTimer);
  timer = null;
  firstTimer = null;
}

function getNextRunAt() {
  return nextRunAt;
}

module.exports = { DEFAULT_POLICY, LIMITS, PolicyError, getPolicy, updatePolicy, runCleanup, getLastRun, getStorage, start, stop, getNextRunAt };
