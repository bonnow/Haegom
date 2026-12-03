// ==========================================
// 인증 설정 저장소 (PostgreSQL app_documents 'auth')
// - IdP(OIDC/SAML) 목록, 로컬 관리자 계정, 세션 정책
// - 읽기는 캐시에서 동기로, 쓰기는 updateAuthConfig(fn) 으로 잠금 후 저장
// ==========================================
const crypto = require("crypto");
const documents = require("../db/documents");
const envelope = require("../security/envelope");
const { encryptSecret, decryptSecret, isEncrypted } = require("../lib/secrets");
const mfa = require("./mfa");
const external = require("./external");
const accounts = require("./accounts");

// 문서 안의 민감한 필드: 로컬 관리자 이메일(PII)과 OIDC client secret 은 암호화해서 저장하고,
// 읽을 때 복호화한 사본을 돌려준다 (코드의 나머지는 평문 값으로 동작)
const EMAIL_CONTEXT = "auth.localadmins.email";
const MFA_CONTEXT = "auth.localadmins.mfa";

function decryptSensitive(config) {
  for (const admin of config.localAdmins || []) {
    if (admin.email) admin.email = envelope.open(admin.email, EMAIL_CONTEXT);
    if (admin.mfa && admin.mfa.secret) admin.mfa = { ...admin.mfa, secret: envelope.open(admin.mfa.secret, MFA_CONTEXT) };
  }
  for (const provider of config.providers || []) {
    if (provider.oidc && provider.oidc.clientSecret) provider.oidc.clientSecret = decryptSecret(provider.oidc.clientSecret);
  }
  return config;
}

function encryptSensitive(config) {
  for (const admin of config.localAdmins || []) {
    if (admin.email) admin.email = envelope.seal(EMAIL_CONTEXT, admin.email);
    if (admin.mfa && admin.mfa.secret) admin.mfa = { ...admin.mfa, secret: envelope.seal(MFA_CONTEXT, admin.mfa.secret) };
  }
  for (const provider of config.providers || []) {
    if (provider.oidc && provider.oidc.clientSecret) provider.oidc.clientSecret = encryptSecret(provider.oidc.clientSecret);
  }
  return config;
}

/** 평문으로 남아 있거나 교체된 키로 암호화된 민감 필드가 있는지 (백그라운드 작업용) */
function needsSensitiveMigration() {
  const raw = documents.get(DOC_KEY, null);
  if (!raw) return false;
  const stale = (v) => Boolean(v) && (!isEncrypted(v) || envelope.needsRewrap(v));
  return (
    (raw.localAdmins || []).some((a) => stale(a.email) || (a.mfa && stale(a.mfa.secret))) ||
    (raw.providers || []).some((p) => p.oidc && stale(p.oidc.clientSecret))
  );
}

async function migrateSensitiveFields() {
  await updateAuthConfig(() => undefined, "security-maintenance");
}

const DOC_KEY = "auth";

const PROVIDER_TYPES = ["oidc", "saml"];
const PROVIDER_ID_RE = /^[a-z0-9][a-z0-9-]{1,39}$/;

const DEFAULT_CLAIMS = {
  oidc: { username: "preferred_username", email: "email", displayName: "name", groups: "groups" },
  saml: { username: "", email: "email", displayName: "displayName", groups: "groups" },
};

function defaultAuthConfig() {
  return {
    publicBaseUrl: process.env.PUBLIC_BASE_URL || "http://localhost:5173",
    sessionTtlMinutes: 480,
    // 외부(고객사) 사용자는 더 짧게 — 인터넷에서 들어오는 세션이다
    externalSessionTtlMinutes: 60,
    localLoginEnabled: true,
    // 2단계 인증 정책 — 로컬 로그인과 SSO 로그인을 따로 설정한다 (auth/mfa.js)
    mfa: mfa.defaultPolicy(),
    // 해곰 계정 전부 (주인 · 관리자 · 직원). 이름은 예전 것이다 — auth/accounts.js
    localAdmins: [],
    // 아직 쓰지 않은 초대 · 비밀번호 재설정 링크 (값은 없고 해시만)
    invites: [],
    providers: [],
  };
}

function readAuthConfig() {
  const config = decryptSensitive({ ...defaultAuthConfig(), ...documents.get(DOC_KEY, {}) });
  config.mfa = mfa.normalizeStoredPolicy(config.mfa);
  accounts.normalizeRanks(config);
  return config;
}

/**
 * 잠금 후 수정. fn(config) 가 config 를 바꾸고(검증 실패 시 throw) 원하는 값을 반환
 * @returns {Promise<{ config, result }>}
 */
async function updateAuthConfig(fn, updatedBy) {
  let saved;
  const result = await documents.mutate(
    DOC_KEY,
    async (draft) => {
      const config = decryptSensitive({ ...defaultAuthConfig(), ...structuredClone(draft) });
      config.mfa = mfa.normalizeStoredPolicy(config.mfa);
      accounts.normalizeRanks(config);
      accounts.pruneInvites(config);
      const value = await fn(config);
      accounts.normalizeRanks(config);
      saved = structuredClone(config);
      Object.keys(draft).forEach((k) => delete draft[k]);
      Object.assign(draft, encryptSensitive(structuredClone(config)));
      return value;
    },
    { fallback: {}, updatedBy: updatedBy || null }
  );
  return { config: saved, result };
}

// ------------------------------------------
// 초기 설정 토큰 (Jenkins initialAdminPassword 방식)
// 로컬 관리자가 없을 때만 존재하며, 서버 콘솔에 출력된다.
// ------------------------------------------
let setupToken = null;

function isSetupRequired() {
  return readAuthConfig().localAdmins.length === 0;
}

function ensureSetupToken() {
  if (!isSetupRequired()) {
    setupToken = null;
    return null;
  }
  if (!setupToken) {
    setupToken = process.env.HAEGOM_SETUP_TOKEN || crypto.randomBytes(12).toString("base64url");
    console.log("------------------------------------------");
    console.log("🔐 [Haegom] 초기 관리자 계정이 없습니다.");
    console.log(`   브라우저에서 /setup 으로 접속해 아래 설정 코드를 입력하세요.`);
    console.log(`   설정 코드: ${setupToken}`);
    console.log("------------------------------------------");
  }
  return setupToken;
}

function verifySetupToken(candidate) {
  const expected = ensureSetupToken();
  if (!expected || typeof candidate !== "string") return false;
  const a = Buffer.from(candidate.trim());
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function clearSetupToken() {
  setupToken = null;
}

// ------------------------------------------
// Provider 정규화 / 검증
// ------------------------------------------
class ValidationError extends Error {
  constructor(message) {
    super(message);
    this.status = 400;
  }
}

// 로컬 계정 이메일 (선택) — 연동 시스템에서 본인 레코드를 찾을 때 쓴다
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
function normalizeEmail(value, { required = false } = {}) {
  const email = String(value || "").trim().toLowerCase();
  if (!email) {
    if (required) throw new ValidationError("이메일 주소를 입력해 주세요");
    return "";
  }
  if (email.length > 254 || !EMAIL_RE.test(email)) throw new ValidationError("올바른 이메일 주소를 입력해 주세요 (예: someone@company.com)");
  return email;
}

function str(value) {
  return typeof value === "string" ? value.trim() : "";
}

function requireHttpUrl(value, label) {
  const raw = str(value);
  let url;
  try {
    url = new URL(raw);
  } catch (e) {
    throw new ValidationError(`${label} 은(는) 올바른 주소여야 해요`);
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new ValidationError(`${label} 은(는) http:// 또는 https:// 로 시작해야 해요`);
  }
  return raw.replace(/\/+$/, "");
}

function toStringList(value) {
  if (Array.isArray(value)) return value.map(str).filter(Boolean);
  return str(value).split(/[,\n]/).map((s) => s.trim()).filter(Boolean);
}

function slugify(name) {
  const slug = str(name).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
  return slug.length >= 2 ? slug : "idp-" + crypto.randomBytes(3).toString("hex");
}

function normalizeProvider(input, existing) {
  const body = input || {};
  const type = existing ? existing.type : str(body.type);
  if (!PROVIDER_TYPES.includes(type)) throw new ValidationError("type 은 'oidc' 또는 'saml' 이어야 해요");

  const name = str(body.name);
  if (!name) throw new ValidationError("이름을 입력해 주세요");

  const id = existing ? existing.id : str(body.id) || slugify(name);
  if (!PROVIDER_ID_RE.test(id)) {
    throw new ValidationError("ID 는 영어 소문자, 숫자, 하이픈으로 2~40자여야 해요");
  }

  const claimsIn = body.claims || {};
  const claims = {};
  for (const key of Object.keys(DEFAULT_CLAIMS[type])) {
    claims[key] = claimsIn[key] !== undefined ? str(claimsIn[key]) : DEFAULT_CLAIMS[type][key];
  }

  const provider = {
    id,
    type,
    name,
    enabled: body.enabled !== false,
    claims,
    roleMapping: { adminGroups: toStringList(body.roleMapping && body.roleMapping.adminGroups) },
    // IdP 에 2단계 인증을 요구할지 / 무엇을 MFA 로 인정할지
    mfa: mfa.normalizeProviderMfa(body.mfa, type),
    // 이 IdP 로 들어오는 사람 중 누가 외부(고객사)인가 (auth/external.js)
    external: external.normalizeExternal(body.external !== undefined ? body.external : existing && existing.external),
  };

  if (type === "oidc") {
    const o = body.oidc || {};
    const prev = (existing && existing.oidc) || {};
    const clientId = str(o.clientId);
    if (!clientId) throw new ValidationError("OIDC client ID 를 입력해 주세요");
    provider.oidc = {
      issuer: requireHttpUrl(o.issuer, "OIDC issuer URL"),
      clientId,
      // 빈 값이면 기존 시크릿 유지 (GET 응답에서는 시크릿을 내려주지 않기 때문)
      clientSecret: str(o.clientSecret) || prev.clientSecret || "",
      scopes: str(o.scopes) || "openid profile email",
      allowInsecureRequests: o.allowInsecureRequests === true,
    };
    // 운영에서는 IdP 와의 통신도 반드시 TLS
    if (process.env.NODE_ENV === "production" && (provider.oidc.allowInsecureRequests || provider.oidc.issuer.startsWith("http://"))) {
      throw new ValidationError("운영 환경에서는 OIDC issuer 가 https:// 여야 해요 (로그인 시스템에 일반 HTTP 로 연결할 수 없어요)");
    }
    if (!provider.oidc.scopes.split(/\s+/).includes("openid")) {
      throw new ValidationError("OIDC scopes 에 'openid' 가 있어야 해요");
    }
  } else {
    const s = body.saml || {};
    const idpCert = str(s.idpCert);
    if (!idpCert) throw new ValidationError("SAML IdP 서명 인증서를 넣어 주세요");
    provider.saml = {
      entryPoint: requireHttpUrl(s.entryPoint, "SAML IdP SSO URL"),
      idpCert,
      spEntityId: str(s.spEntityId),
      identifierFormat: str(s.identifierFormat) || "urn:oasis:names:tc:SAML:1.1:nameid-format:unspecified",
      // 서명 검증은 끌 수 없다. 이것을 끄면 누구나 임의의 NameID·groups 로 관리자 세션을 만들 수 있다
      // (ACS 는 서명으로 검증되기 때문에 CSRF 예외다). IdP 가 안 붙는다고 여기를 끄는 일을 막는다.
      wantAssertionsSigned: true,
      // Response 봉투 서명은 IdP 마다 달라서 선택이지만, 켜는 쪽이 재사용 공격을 막는다
      wantAuthnResponseSigned: s.wantAuthnResponseSigned !== false,
    };
  }
  return provider;
}

function providerEndpoints(provider, publicBaseUrl) {
  const base = publicBaseUrl.replace(/\/+$/, "");
  const endpoints = { loginUrl: `${base}/api/auth/sso/${provider.id}/login` };
  if (provider.type === "oidc") {
    endpoints.redirectUri = `${base}/api/auth/oidc/${provider.id}/callback`;
    endpoints.postLogoutRedirectUri = `${base}/login`;
  } else {
    endpoints.acsUrl = `${base}/api/auth/saml/${provider.id}/acs`;
    endpoints.metadataUrl = `${base}/api/auth/saml/${provider.id}/metadata`;
    endpoints.spEntityId = (provider.saml && provider.saml.spEntityId) || endpoints.metadataUrl;
  }
  return endpoints;
}

// 관리자 화면용: 시크릿 제거 + 콜백 URL 정보 포함
function toAdminView(provider, publicBaseUrl) {
  const view = structuredClone(provider);
  if (view.oidc) {
    view.oidc.hasClientSecret = Boolean(view.oidc.clientSecret);
    view.oidc.clientSecret = "";
  }
  view.endpoints = providerEndpoints(provider, publicBaseUrl);
  return view;
}

module.exports = {
  needsSensitiveMigration,
  migrateSensitiveFields,
  normalizeEmail,
  DEFAULT_CLAIMS,
  ValidationError,
  readAuthConfig,
  updateAuthConfig,
  isSetupRequired,
  ensureSetupToken,
  verifySetupToken,
  clearSetupToken,
  normalizeProvider,
  providerEndpoints,
  toAdminView,
  requireHttpUrl,
  str,
};
