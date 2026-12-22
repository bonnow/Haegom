// ==========================================
// 진행 알림 — 답을 만드는 동안 지금 무엇을 하는지, 그리고 쓰는 대로의 글자를 화면으로 보낸다
//   한 번의 답(요청)에 통 하나. 깊은 곳(AI 호출 · 도구)에서 인자로 넘겨받지 않고도 쓸 수 있게
//   비동기 문맥(AsyncLocalStorage)에 둔다 — lib/stop.js 와 같은 방식.
//
//   emit(event)  화면으로 보낸다. 듣는 곳이 없으면 아무 일도 없다 (예전 방식의 요청 · 반복 작업 · 점검)
//     { type: "stage", kind: "plan" | "think" | "tool" | "write", label }   지금 하는 일
//     { type: "delta", text }                                              쓰는 대로의 글자
//     { type: "reset" }                                                    지금까지 보여 준 글자를 지운다 (다시 쓴다)
//   note(key, value) / noted(key)  이번 답 안에서만 통하는 쪽지 (예: 검색한 AI 가 답까지 쓰게 하라)
// ==========================================
const { AsyncLocalStorage } = require("async_hooks");

const storage = new AsyncLocalStorage();

// 글자는 처음 몇 자를 모았다가 내보낸다 — AI 가 답 대신 표시("[[NEED_TOOLS]]")만 쓰고 끝나는 일이 있는데,
// 그 표시가 화면에 번쩍였다 지워지면 안 된다. 실행기가 그런 답을 보면 reset 을 보내고, 모아 둔 것은 그대로 버려진다.
const HOLD = 24;
const HOLD_MAX = 80;

/** emit: (event) => void 또는 null */
const run = (emit, fn) => storage.run({ emit: typeof emit === "function" ? emit : null, notes: new Map(), streamed: false, held: "" }, fn);
const store = () => storage.getStore() || null;

function emit(event) {
  const s = store();
  if (!s || !s.emit) return;
  try {
    if (event.type === "delta") {
      const text = String(event.text || "");
      if (!text) return;
      if (!s.streamed) {
        s.held += text;
        const marker = s.held.trimStart().startsWith("[[");
        if (s.held.length < HOLD || (marker && s.held.length < HOLD_MAX)) return;
        s.streamed = true;
        s.emit({ type: "delta", text: s.held });
        s.held = "";
        return;
      }
      s.emit({ type: "delta", text });
      return;
    }
    if (event.type === "reset") {
      s.held = "";
      if (!s.streamed) return; // 보여 준 글자가 없으면 지울 것도 없다
      s.streamed = false;
    }
    s.emit(event);
  } catch {
    /* 화면이 떠났다 — 답은 계속 만든다 */
  }
}

/** 듣는 화면이 있나 (없으면 굳이 스트리밍으로 부르지 않는다). HAEGOM_STREAM=0 이면 글자를 쓰는 대로 받지 않는다 */
const listening = () => Boolean(store() && store().emit) && process.env.HAEGOM_STREAM !== "0";
const note = (key, value) => {
  const s = store();
  if (s) s.notes.set(key, value);
};
const noted = (key) => {
  const s = store();
  return s ? s.notes.get(key) : undefined;
};

module.exports = { run, emit, listening, note, noted };
