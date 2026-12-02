// ==========================================
// 현재 실행 중인 연동 호출의 TLS 설정을 커넥터 코드 수정 없이 HTTP 도우미까지 전달 (AsyncLocalStorage)
// ==========================================
const { AsyncLocalStorage } = require("async_hooks");

const storage = new AsyncLocalStorage();

function run(context, fn) {
  return storage.run(context || {}, fn);
}

function current() {
  return storage.getStore() || {};
}

module.exports = { run, current };
