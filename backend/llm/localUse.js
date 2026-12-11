// 이 PC 를 어떻게 쓰는가 — 이 PC 의 AI(모델)를 메모리에 얼마나 오래 둘지 정한다.
//
//   엔진(Ollama)은 5분 안 쓰면 모델을 내린다. 그러면 다음 첫 질문은 모델을 다시 올리는 시간만큼 느리다.
//   사용자는 "메모리 유지 시간" 을 모른다 → 숫자 대신 "이 PC 를 어떻게 쓰나요?" 하나만 묻는다.
//     dedicated  해곰 전용    → 계속 올려 둔다. 켤 때 미리 올린다
//     shared     다른 일도    → 30분 (기본)
//     saver      메모리 아낌  → 5분
//   세부 설정(AI Models)에서 모델마다 정한 유지 시간이 있으면 그 값이 먼저다.
const registry = require("./registry");
const { getProvider } = require("./providers");

const KEY = "app.localAi";
const USES = {
  dedicated: { keepAlive: "-1", label: "해곰 전용" },
  shared: { keepAlive: "30m", label: "다른 일도 같이" },
  saver: { keepAlive: "5m", label: "메모리 아끼기" },
};
const DEFAULT_USE = "shared";

let current = DEFAULT_USE;

const use = () => current;
const keepAlive = () => USES[current].keepAlive;

/** 이 PC 의 엔진으로 도는 모델 중 지금 일을 맡은 것 (답 · 작업 반장) */
function localModelsInUse() {
  if (!registry.registryExists()) return [];
  const data = registry.readRegistry();
  // 답하는 모델 하나와 작업 반장만 — 예비 모델이나 다른 일의 모델까지 올리면 작은 PC 에서는 서로 밀어낸다.
  //   반장을 마지막에 둔다: 메모리가 모자라 하나만 남는다면, 질문마다 가장 먼저 불리는 반장이 남아야 한다
  const ids = new Set();
  const chat = data.routes && data.routes.chat;
  if (chat && chat.modelId) ids.add(chat.modelId);
  try {
    const head = require("./planner").available();
    if (head && head.modelId) {
      ids.delete(head.modelId);
      ids.add(head.modelId);
    }
  } catch {
    // 반장이 없다
  }
  const out = [];
  for (const id of ids) {
    const model = data.models.find((m) => m.id === id);
    const connection = model && data.connections.find((c) => c.id === model.connectionId);
    if (!model || !connection || connection.type !== "ollama" || registry.isExternal(connection)) continue;
    // 검색용(임베딩) 모델은 작고 금방 올라온다 — 미리 올리지 않는다
    if (model.kind === "embedding" || /embed/i.test(model.model)) continue;
    if (!out.some((o) => o.model.model === model.model && o.connection.id === connection.id)) out.push({ model, connection });
  }
  return out;
}

/** 지금 메모리에 올라와 있는 모델 */
async function loaded() {
  const seen = new Map();
  for (const { connection } of localModelsInUse()) {
    if (seen.has(connection.id)) continue;
    const provider = getProvider(connection.type);
    seen.set(connection.id, provider.listRunning ? await provider.listRunning(registry.toRuntimeConnection(connection)) : []);
  }
  return [...seen.values()].flat();
}

/** 쓰는 모델을 미리 올려 둔다. 실패해도 조용히 넘어간다 — 첫 질문이 느릴 뿐이다 */
async function warm({ onlyLoaded = false } = {}) {
  const done = [];
  // 전용이 아닐 때는 이미 올라와 있는 것의 시간만 다시 잰다 (없던 것을 새로 올리지 않는다)
  const up = onlyLoaded ? (await loaded().catch(() => [])).map((r) => r.name) : null;
  for (const { model, connection } of localModelsInUse()) {
    if (up && !up.includes(model.model) && !up.includes(`${model.model}:latest`)) continue;
    const provider = getProvider(connection.type);
    if (!provider.preload) continue;
    try {
      await provider.preload(registry.toRuntimeConnection(connection), model, keepAlive());
      done.push(model.model);
    } catch (err) {
      console.warn(`[Haegom][local] ${model.model} 을 미리 올리지 못했어요:`, err.message);
    }
  }
  if (done.length) console.log(`[Haegom][local] 미리 올려 뒀어요: ${done.join(", ")} (${USES[current].label})`);
  return done;
}

async function status() {
  const models = localModelsInUse().map((m) => m.model.model);
  const running = models.length ? await loaded().catch(() => []) : [];
  return {
    use: current,
    models: models.map((name) => {
      const hit = running.find((r) => r.name === name || r.name === `${name}:latest`);
      return { name, loaded: Boolean(hit), ...(hit && hit.sizeBytes ? { gb: Math.round((hit.sizeBytes / 1e9) * 10) / 10 } : {}) };
    }),
  };
}

async function set(next, { documents = require("../db/documents"), updatedBy } = {}) {
  if (!USES[next]) {
    const err = new Error("고를 수 있는 것은 해곰 전용, 다른 일도 같이, 메모리 아끼기예요.");
    err.status = 400;
    throw err;
  }
  await documents.mutate(
    KEY,
    (draft) => {
      draft.use = next;
    },
    { fallback: { use: DEFAULT_USE }, updatedBy }
  );
  current = next;
  // 새 유지 시간을 바로 적용한다 — 엔진은 요청이 올 때의 값으로 시간을 다시 잰다 (전용이면 지금 올리고, 아끼기면 5분 뒤 내려간다)
  warm({ onlyLoaded: next !== "dedicated" }).catch(() => {});
  return current;
}

async function start({ documents = require("../db/documents") } = {}) {
  try {
    const saved = await documents.get(KEY, { use: DEFAULT_USE });
    if (saved && USES[saved.use]) current = saved.use;
  } catch {
    current = DEFAULT_USE;
  }
  if (current === "dedicated") warm().catch(() => {});
}

module.exports = { USES, use, keepAlive, set, start, status, warm, localModelsInUse, _reset: () => (current = DEFAULT_USE) };
