// ==========================================
// 보안 정책 (설정 문서 'security.policy' — 무결성 MAC 으로 보호)
//   cors       ServiceNow 폼 등 다른 오리진의 브라우저에서 /api/assist 를 부를 때 허용할 오리진
//   transport  앱 서버 → AI 모델·연동 시스템 호출에 HTTPS(TLS 1.2+) 강제, 예외 호스트
//   egress     앱 서버가 접속할 수 있는 대상 제한 (allowlist) — 서버가 뚫려도 임의 외부로 데이터를 보내기 어렵게
// ==========================================
const documents = require("../db/documents");

const DOC_KEY = "security.policy";
const HOST_PATTERN_RE = /^(\*\.)?[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$|^\d{1,3}(\.\d{1,3}){3}(\/\d{1,2})?$|^\[?[0-9a-f:]+\]?$/i;

const DEFAULT_POLICY = {
  cors: { allowedOrigins: [] },
  transport: { requireHttps: true, allowHttpHosts: ["localhost", "127.0.0.1", "::1"] },
  egress: { mode: "open", allowedHosts: [] },
};

class PolicyError extends Error {
  constructor(message) {
    super(message);
    this.status = 400;
  }
}

function getPolicy() {
  const stored = documents.get(DOC_KEY, {}) || {};
  return {
    cors: { ...DEFAULT_POLICY.cors, ...(stored.cors || {}) },
    transport: { ...DEFAULT_POLICY.transport, ...(stored.transport || {}) },
    egress: { ...DEFAULT_POLICY.egress, ...(stored.egress || {}) },
  };
}

function list(value) {
  const items = Array.isArray(value) ? value : String(value || "").split(/[,\n]/);
  return [...new Set(items.map((v) => String(v).trim()).filter(Boolean))];
}

function normalizeOrigin(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new PolicyError(`'${value}' is not a valid origin (e.g. https://yourcompany.service-now.com)`);
  }
  if (url.protocol !== "https:" && !(url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname))) {
    throw new PolicyError(`Allowed origins must use https:// (${value})`);
  }
  if (url.pathname !== "/" || url.search || url.hash || url.username) throw new PolicyError(`An origin has no path, e.g. ${url.origin}`);
  return url.origin;
}

function normalizeHost(value) {
  const host = String(value).trim().toLowerCase();
  if (!HOST_PATTERN_RE.test(host) || host.length > 253) throw new PolicyError(`'${value}' is not a host name, *.domain pattern, IP address or CIDR range`);
  return host;
}

function normalizePolicy(input, current) {
  const body = input || {};
  const next = structuredClone(current);
  if (body.cors) {
    const origins = list(body.cors.allowedOrigins).map(normalizeOrigin);
    if (origins.length > 50) throw new PolicyError("Up to 50 allowed origins");
    next.cors.allowedOrigins = origins;
  }
  if (body.transport) {
    if (body.transport.requireHttps !== undefined) next.transport.requireHttps = body.transport.requireHttps === true;
    if (body.transport.allowHttpHosts !== undefined) {
      const hosts = list(body.transport.allowHttpHosts).map(normalizeHost);
      if (hosts.length > 50) throw new PolicyError("Up to 50 plain-HTTP exceptions");
      next.transport.allowHttpHosts = hosts;
    }
  }
  if (body.egress) {
    if (body.egress.mode !== undefined) {
      if (!["open", "allowlist"].includes(body.egress.mode)) throw new PolicyError("Outbound mode must be 'open' or 'allowlist'");
      next.egress.mode = body.egress.mode;
    }
    if (body.egress.allowedHosts !== undefined) {
      const hosts = list(body.egress.allowedHosts).map(normalizeHost);
      if (hosts.length > 200) throw new PolicyError("Up to 200 allowed destinations");
      next.egress.allowedHosts = hosts;
    }
    if (next.egress.mode === "allowlist" && next.egress.allowedHosts.length === 0) {
      throw new PolicyError("Add at least one allowed destination before switching to allowlist mode");
    }
  }
  return next;
}

async function updatePolicy(input, updatedBy) {
  let saved;
  await documents.mutate(
    DOC_KEY,
    (draft) => {
      const current = { ...DEFAULT_POLICY, ...draft, cors: { ...DEFAULT_POLICY.cors, ...(draft.cors || {}) }, transport: { ...DEFAULT_POLICY.transport, ...(draft.transport || {}) }, egress: { ...DEFAULT_POLICY.egress, ...(draft.egress || {}) } };
      saved = normalizePolicy(input, current);
      Object.keys(draft).forEach((k) => delete draft[k]);
      Object.assign(draft, saved);
    },
    { fallback: {}, updatedBy }
  );
  return saved;
}

module.exports = { DOC_KEY, DEFAULT_POLICY, PolicyError, getPolicy, updatePolicy, normalizeHost };
