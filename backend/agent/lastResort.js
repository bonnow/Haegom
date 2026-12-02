// ==========================================
// 마지막 수단 — 모델이 끝내 한 글자도 안 내놨을 때
//
//   사내 모델은 가끔 그냥 아무것도 안 쓴다 (템플릿 문제, 도구 문법 강제, 재적재 직후 …).
//   그렇다고 도구는 멀쩡히 돌았는데 사람에게 "모델이 답을 못 했습니다" 만 주는 것은
//   우리가 가진 답을 버리는 것이다. 여기서 모델 없이 답을 만든다.
//
//   ⚠️ 도구 결과의 원문을 화면으로 흘리지 않는다 (integrations/present.js 의 원칙).
//      쓸 수 있는 것은 구조적인 사실뿐이다 — 무엇을 조회했고, 몇 건이었고, 무엇이 실패했는지.
//      레코드의 내용은 커넥터가 "보여도 된다" 고 선언한 카드로만 나간다.
// ==========================================

// 목록을 담는 흔한 키 — 몇 건이었는지만 세는 데 쓴다
const LIST_KEYS = [
  "tickets",
  "changes",
  "issues",
  "approvals",
  "articles",
  "items",
  "assets",
  "members",
  "authors",
  "cases",
  "events",
  "pages",
  "groups",
  "relatedIncidents",
];

/** 결과에서 "몇 건" 만 꺼낸다 (내용은 보지 않는다) */
function countOf(result) {
  if (!result || typeof result !== "object") return null;
  if (Number.isInteger(result.count)) return result.count;
  for (const key of LIST_KEYS) {
    if (Array.isArray(result[key])) return result[key].length;
  }
  return null;
}

function plural(n, one, many) {
  return `${n} ${n === 1 ? one : many}`;
}

/**
 * 이번 턴에 실제로 일어난 일을 사람 말로.
 * @returns {string|null} 할 말이 없으면 null (그때는 호출한 쪽이 안내 문구를 쓴다)
 */
function fromTurn(turn, { hasCards = false } = {}) {
  const steps = (turn.steps || []).filter((step) => step.tool && (step.ok !== undefined || step.executed));
  if (!steps.length) return null;

  const done = steps.filter((step) => step.ok);
  const failed = steps.filter((step) => step.ok === false && step.error);
  if (!done.length && !failed.length) return null;

  const lines = [];
  const empties = [];
  const found = [];

  for (const step of done) {
    const label = step.label || step.action || step.tool;
    const count = countOf(step.result);
    if (count === 0) empties.push(label);
    else if (count === null) found.push(`${label} — done`);
    else found.push(`${label} — ${plural(count, "result", "results")}`);
  }

  if (empties.length && !found.length && !failed.length) {
    // 가장 흔한 경우: 조회는 잘 됐는데 해당하는 것이 없다. 이것 자체가 답이다.
    lines.push(
      empties.length === 1
        ? `I looked (${empties[0]}) and there is nothing matching what you asked for.`
        : `I looked in ${empties.length} places and none of them had anything matching what you asked for.`
    );
  } else {
    lines.push("I couldn't put this into words, so here is what I actually did:");
    for (const line of found) lines.push(`- ${line}`);
    for (const label of empties) lines.push(`- ${label} — nothing matched`);
    for (const step of failed) lines.push(`- ${step.label || step.tool} — didn't work: ${step.error}`);
    if (hasCards) lines.push("", "The records themselves are in the cards above.");
  }

  lines.push("", "Ask me again and I'll try to write it up properly.");
  return lines.join("\n");
}

module.exports = { fromTurn, countOf };
