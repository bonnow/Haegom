// ==========================================
// 멈춤 — 사람이 "멈추기" 를 누르면 지금 하던 답을 그만둔다
//   한 번의 답(요청)에 신호 하나. 그 답을 만드는 동안 부르는 모든 곳이 이 신호를 본다:
//   - 바깥으로 나가는 AI 호출(llm/providers/http.js)은 신호가 오면 바로 끊는다
//   - 실행기(agent/runner.js)는 AI 를 부르기 전과 도구를 실행하기 전에 확인한다 → 멈춘 뒤에는 아무것도 더 실행하지 않는다
//   신호는 인자로 넘기지 않고 비동기 문맥(AsyncLocalStorage)에 둔다 — 깊은 곳까지 손대지 않아도 된다.
// ==========================================
const { AsyncLocalStorage } = require("async_hooks");

const storage = new AsyncLocalStorage();

class StoppedError extends Error {
  constructor() {
    super("stopped by the person");
    this.stopped = true;
  }
}

/** 이 신호 아래에서 fn 을 돌린다 */
const run = (signal, fn) => storage.run(signal || null, fn);
/** 지금 답에 걸린 신호 (없으면 null) */
const current = () => storage.getStore() || null;
/** 멈추라고 했나 */
const asked = () => Boolean(current() && current().aborted);
/** 멈추라고 했으면 여기서 그만둔다 */
function check() {
  if (asked()) throw new StoppedError();
}

module.exports = { run, current, asked, check, StoppedError };
