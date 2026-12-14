// AI 요금을 원으로 보여 줄 때 쓰는 환율 (1달러 = 몇 원).
//   AI 회사는 달러로 청구한다. 사장님은 원으로 봐야 감이 온다.
//   환율은 자동으로 가져오지 않고 주인이 고친다 — 기본값은 2026-12 의 대략적인 값이다.
const KEY = "app.aiCost";
const DEFAULT_RATE = 1350;

async function get({ documents = require("../db/documents") } = {}) {
  try {
    const saved = await documents.get(KEY, { krwPerUsd: DEFAULT_RATE });
    const rate = Number(saved && saved.krwPerUsd);
    return rate >= 500 && rate <= 5000 ? rate : DEFAULT_RATE;
  } catch {
    return DEFAULT_RATE;
  }
}

async function set(value, updatedBy, { documents = require("../db/documents") } = {}) {
  const rate = Math.round(Number(value));
  if (!(rate >= 500 && rate <= 5000)) {
    const err = new Error("환율은 500 에서 5000 사이의 숫자로 넣어 주세요 (예: 1350).");
    err.status = 400;
    throw err;
  }
  await documents.mutate(
    KEY,
    (draft) => {
      draft.krwPerUsd = rate;
    },
    { fallback: { krwPerUsd: DEFAULT_RATE }, updatedBy }
  );
  return rate;
}

module.exports = { get, set, DEFAULT_RATE };
