// ==========================================
// Scheduled flows — the ones nobody asks for
//   A flow whose definition.trigger.mode is "schedule" runs on its own: look something up,
//   then tell the people it concerns with a notify step.
//
//   · Only published flows are scheduled.
//   · Several app servers share one schedule — each firing takes a PostgreSQL advisory lock,
//     so exactly one server runs it (the same pattern as the sync jobs in server.js).
//   · There is no signed-in person, so the run has no {{user.…}} and no confirmation card
//     (the publish check refuses a scheduled flow that has one).
// ==========================================
const crypto = require("crypto");
const cron = require("node-cron");
const db = require("../db");
const store = require("./store");
const executor = require("./executor");
const { TIME_ZONE } = executor;
const runs = require("./runs");

// 정의가 바뀌었는지 이 주기로 확인해 크론을 다시 짠다 (LISTEN/NOTIFY 로 캐시는 이미 갱신된다)
const REFRESH_MS = 60 * 1000;
// 한 번 돌 때 서로 다른 서버가 겹쳐 돌지 않도록 잡는 잠금의 기준값
const LOCK_NAMESPACE = 0x5f1e0000;

let tasks = new Map(); // flow id -> { task, fingerprint }
let refreshTimer = null;

/** flow id 마다 고정된 advisory lock 키 */
function lockKey(flowId) {
  const digest = crypto.createHash("sha256").update(flowId).digest();
  return LOCK_NAMESPACE + (digest.readUInt16BE(0) << 8) + digest[2];
}

/** trigger → cron 식 (서버 시간 기준) */
function cronExpression(trigger) {
  const minute = Number(trigger.atMinute) || 0;
  const hour = Number(trigger.atHour) || 0;
  switch (trigger.every) {
    case "hour":
      return `${minute} * * * *`;
    case "weekday":
      return `${minute} ${hour} * * 1-5`;
    case "week":
      return `${minute} ${hour} * * ${Number(trigger.weekday) || 0}`;
    default:
      return `${minute} ${hour} * * *`;
  }
}

/** 사람이 읽는 설명 — 관리자 화면과 로그용 */
function describe(trigger) {
  if (!trigger || trigger.mode !== "schedule") return "When a person asks";
  const at = `${String(trigger.atHour).padStart(2, "0")}:${String(trigger.atMinute).padStart(2, "0")}`;
  const days = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
  switch (trigger.every) {
    case "hour":
      return `Every hour at :${String(trigger.atMinute).padStart(2, "0")}`;
    case "weekday":
      return `Every weekday at ${at}`;
    case "week":
      return `Every ${days[trigger.weekday] || "Monday"} at ${at}`;
    default:
      return `Every day at ${at}`;
  }
}

function scheduledFlows() {
  return store
    .list()
    .filter((flow) => flow.status === "published" && flow.definition && flow.definition.trigger && flow.definition.trigger.mode === "schedule");
}

async function runOnce(flowId) {
  const flow = store.get(flowId);
  if (!flow || flow.status !== "published") return null;
  // 연결이 없거나, 쓰는 모듈을 꺼 둔 flow 는 돌리지 않는다 — 매번 실패 기록만 쌓인다
  if (!store.actionsAvailable(flow)) return null;

  return db.withAdvisoryLock(
    lockKey(flowId),
    async () => {
      const started = Date.now();
      try {
        const outcome = await executor.start(flowId, {}, { user: null, source: "schedule", conversationId: null });
        const sent = (outcome.steps || []).reduce((total, step) => total + (step.sent || 0), 0);
        if (outcome.status === "confirm") {
          // 예약 실행에는 승인할 사람이 없다 — 여기서 멈추면 run 은 영원히 대기 상태로 남는다.
          // 조용히 "성공" 으로 넘기지 않고 실패로 기록한다.
          console.warn(
            `[Haegom][flows] scheduled "${flow.label}" stopped: it reached an action that asks before running, ` +
              `and a scheduled run has nobody to ask. Turn "ask first" off for that action, or take the flow off the schedule.`
          );
          await runs
            .save(outcome.runId, {
              status: "error",
              error: "A scheduled run reached an action that asks before running, and there is nobody to ask.",
              state: {},
              stepLog: outcome.steps || [],
              finished: true,
            })
            .catch(() => {});
        } else if (outcome.status === "error") {
          console.warn(`[Haegom][flows] scheduled "${flow.label}" failed: ${outcome.error}`);
        } else {
          console.log(`[Haegom][flows] scheduled "${flow.label}" ran in ${Date.now() - started} ms${sent ? ` — ${sent} message(s) sent` : ""}`);
        }
        return outcome;
      } catch (err) {
        console.warn(`[Haegom][flows] scheduled "${flow.label}" failed: ${err.message}`);
        return null;
      }
    },
    { wait: false }
  );
}

/** 지금 정의대로 크론을 다시 짠다 (바뀐 것만 갈아끼운다) */
function refresh() {
  let flows;
  try {
    flows = scheduledFlows();
  } catch (err) {
    return; // 아직 캐시가 준비되지 않았다
  }

  const wanted = new Map();
  for (const flow of flows) {
    const expression = cronExpression(flow.definition.trigger);
    if (!cron.validate(expression)) {
      console.warn(`[Haegom][flows] "${flow.label}": that schedule is not usable (${expression})`);
      continue;
    }
    wanted.set(flow.id, { expression, fingerprint: `${expression}|${flow.version}` });
  }

  // 없어졌거나 바뀐 것은 멈춘다
  for (const [id, current] of tasks) {
    const next = wanted.get(id);
    if (!next || next.fingerprint !== current.fingerprint) {
      current.task.stop();
      tasks.delete(id);
    }
  }

  // 새로 생겼거나 바뀐 것은 다시 건다
  for (const [id, next] of wanted) {
    if (tasks.has(id)) continue;
    // 시각대를 명시한다 — {{now.*}} 와 같은 기준이어야 "매일 08시" 가 같은 날짜를 가리킨다
    const task = cron.schedule(
      next.expression,
      () => {
        runOnce(id).catch((err) => console.warn(`[Haegom][flows] scheduled run failed: ${err.message}`));
      },
      { timezone: TIME_ZONE }
    );
    tasks.set(id, { task, fingerprint: next.fingerprint });
  }
}

function start() {
  refresh();
  if (!refreshTimer) {
    refreshTimer = setInterval(refresh, REFRESH_MS);
    refreshTimer.unref();
  }
  const count = tasks.size;
  if (count) console.log(`[Haegom][flows] ⏰ ${count} scheduled flow${count === 1 ? "" : "s"}`);
}

function stop() {
  if (refreshTimer) clearInterval(refreshTimer);
  refreshTimer = null;
  for (const { task } of tasks.values()) task.stop();
  tasks = new Map();
}

/** 관리자가 "지금 한 번 돌려보기" 를 눌렀을 때 */
function runNow(flowId) {
  return runOnce(flowId);
}

module.exports = { start, stop, refresh, runNow, describe, cronExpression, scheduledFlows };
