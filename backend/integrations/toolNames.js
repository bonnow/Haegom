// 도구 이름 규칙 한 군데 (tools.js 와 present.js 가 같이 쓴다 — 순환 require 를 피하려고 분리)
function toolName(integration, action) {
  return `${integration.id.replace(/[^a-zA-Z0-9]/g, "_")}__${action.name}`.slice(0, 64);
}

module.exports = { toolName };
