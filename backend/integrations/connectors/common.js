// 커넥터 공통 도우미
const { ConnectorError } = require("../http");

// 요청한 임직원의 이메일 (SSO 클레임). 없으면 "내 것" 조회를 할 수 없다
function requireEmail(user) {
  const email = (user && (user.email || (/@/.test(user.username || "") ? user.username : ""))) || "";
  if (!email) {
    throw new ConnectorError(
      "Your account has no email address, so Haegom can't find your records in this system. An administrator can add one under Authentication (SSO) → Local administrators, or map the email claim from your identity provider."
    );
  }
  return email;
}

// 짧은 캐시 (사용자 ID 조회 등)
function createCache(ttlMs, max = 500) {
  const map = new Map();
  return {
    get(key) {
      const hit = map.get(key);
      if (!hit) return undefined;
      if (hit.expires < Date.now()) {
        map.delete(key);
        return undefined;
      }
      return hit.value;
    },
    set(key, value) {
      map.set(key, { value, expires: Date.now() + ttlMs });
      while (map.size > max) map.delete(map.keys().next().value);
    },
    clear() {
      map.clear();
    },
  };
}

function limitArg(value, fallback, max) {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1) return fallback;
  return Math.min(n, max);
}

module.exports = { requireEmail, createCache, limitArg };
