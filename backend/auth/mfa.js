// ==========================================
// MFA(2단계 인증) 정책
//   - 로컬 관리자 로그인: Haegom 이 직접 TOTP + 복구 코드로 확인
//   - SSO 로그인: IdP 에게 MFA 를 요구하고(acr_values / RequestedAuthnContext)
//                 응답의 acr·amr·AuthnContextClassRef 로 실제 수행 여부를 검증
//   정책은 두 경로를 완전히 따로 켜고 끈다.
// ==========================================

const LOCAL_MODES = ["off", "optional", "required"];
// SSO 는 IdP 가 수행하므로 "선택" 대신 "요구만(request)" 과 "필수(required)" 로 나눈다
const SSO_MODES = ["off", "request", "required"];
const APPLIES_TO = ["all", "admins"];
// 외부(고객사) 사용자: 기본은 provider 모드와 무관하게 필수 — 인터넷에서 들어오는 계정이다
const EXTERNAL_MODES = ["required", "inherit"];
const PROVIDER_MODES = ["inherit", ...SSO_MODES];

// 등록 중이거나 코드 입력 중인 로그인이 방치되지 않도록
const PENDING_TTL_MS = 5 * 60 * 1000;

// ------------------------------------------
// IdP 가 "2단계 인증을 했다" 고 알리는 값들
// ------------------------------------------

// OIDC 에 보낼 기본 acr_values (IdP 마다 다르므로 관리자 화면에서 바꿀 수 있다)
const DEFAULT_OIDC_ACR_VALUES = "mfa";

// RFC 8176 인증 방법 참조값 중 "소유/생체 기반 두 번째 요소" 에 해당하는 것들
const DEFAULT_ACCEPTED_AMR = [
  "mfa", // 여러 요소를 사용했음 (Entra ID 등)
  "otp",
  "hwk", // 하드웨어 키
  "swk", // 소프트웨어 키
  "sc", // 스마트카드
  "pop",
  "face",
  "fpt",
  "iris",
  "retina",
  "vbm",
  "mca", // 다중 채널 인증
  "ngcmfa", // Entra ID: 방금 수행한 MFA
];

// 자주 쓰이는 acr / AuthnContextClassRef 값
const DEFAULT_ACCEPTED_ACR = [
  "mfa",
  "http://schemas.microsoft.com/claims/multipleauthn",
  "urn:oasis:names:tc:SAML:2.0:ac:classes:MultiFactorAuthentication",
  "urn:oasis:names:tc:SAML:2.0:ac:classes:MultiFactorAuthenticationContract",
  "urn:okta:loa:2fa:any",
  "urn:microsoft:policies:mfa",
  "phr", // phishing-resistant
  "phrh",
];

const DEFAULT_SAML_AUTHN_CONTEXT = ["urn:oasis:names:tc:SAML:2.0:ac:classes:MultiFactorAuthentication"];

// 목록에 없어도 이름만 봐도 MFA 인 값들 (IdP 마다 표기가 제각각이라 보조로 둔다)
const MFA_HINT_RE = /(multifactor|multipleauthn|multi-factor|\bmfa\b|2fa|twofactor|two-factor|strongauth)/i;

function badRequest(message) {
  return Object.assign(new Error(message), { status: 400 });
}

function str(value) {
  return typeof value === "string" ? value.trim() : "";
}

function toList(value, { max = 40, lower = false } = {}) {
  const raw = Array.isArray(value) ? value.flat(2) : String(value === undefined || value === null ? "" : value).split(/[\s,]+/);
  const list = raw.map((item) => str(item)).filter(Boolean).slice(0, max);
  return lower ? list.map((item) => item.toLowerCase()) : list;
}

// ------------------------------------------
// 정책 기본값 / 정규화
// ------------------------------------------
function defaultPolicy() {
  return {
    local: { mode: "off" },
    sso: { mode: "off", appliesTo: "all", external: "required" },
  };
}

/** DB 에 저장된 값(부분적일 수 있음)을 항상 완전한 형태로 */
function normalizeStoredPolicy(stored) {
  const base = defaultPolicy();
  const value = stored && typeof stored === "object" ? stored : {};
  const local = value.local || {};
  const sso = value.sso || {};
  return {
    local: { mode: LOCAL_MODES.includes(local.mode) ? local.mode : base.local.mode },
    sso: {
      mode: SSO_MODES.includes(sso.mode) ? sso.mode : base.sso.mode,
      appliesTo: APPLIES_TO.includes(sso.appliesTo) ? sso.appliesTo : base.sso.appliesTo,
      external: EXTERNAL_MODES.includes(sso.external) ? sso.external : base.sso.external,
    },
  };
}

/** 관리자 화면에서 들어온 값 검증 (일부 필드만 보내도 됨) */
function normalizePolicyInput(input, existing) {
  const current = normalizeStoredPolicy(existing);
  const body = input && typeof input === "object" ? input : {};
  const next = normalizeStoredPolicy(current);

  if (body.local && body.local.mode !== undefined) {
    if (!LOCAL_MODES.includes(body.local.mode)) throw badRequest("관리자 계정 2단계 인증은 'off', 'optional', 'required' 중 하나여야 해요");
    next.local.mode = body.local.mode;
  }
  if (body.sso) {
    if (body.sso.mode !== undefined) {
      if (!SSO_MODES.includes(body.sso.mode)) throw badRequest("SSO 2단계 인증은 'off', 'request', 'required' 중 하나여야 해요");
      next.sso.mode = body.sso.mode;
    }
    if (body.sso.appliesTo !== undefined) {
      if (!APPLIES_TO.includes(body.sso.appliesTo)) throw badRequest("SSO 2단계 인증 대상은 'all' 또는 'admins' 여야 해요");
      next.sso.appliesTo = body.sso.appliesTo;
    }
    if (body.sso.external !== undefined) {
      if (!EXTERNAL_MODES.includes(body.sso.external)) throw badRequest("외부 사람의 SSO 2단계 인증은 'required' 또는 'inherit' 여야 해요");
      next.sso.external = body.sso.external;
    }
  }
  return next;
}

/** provider 별 MFA 설정 (IdP 마다 acr/AuthnContext 표기가 달라서 따로 둔다) */
function normalizeProviderMfa(input, type) {
  const body = input && typeof input === "object" ? input : {};
  const mode = PROVIDER_MODES.includes(body.mode) ? body.mode : "inherit";
  const mfa = {
    mode,
    acceptedAcr: toList(body.acceptedAcr),
    acceptedAmr: toList(body.acceptedAmr, { lower: true }),
  };
  if (type === "oidc") {
    mfa.acrValues = str(body.acrValues);
  } else {
    mfa.authnContext = toList(body.authnContext);
  }
  return mfa;
}

// ------------------------------------------
// 판정
// ------------------------------------------
/** provider 에 실제로 적용되는 SSO MFA 모드 */
function providerMode(provider, policy) {
  const configured = (provider && provider.mfa && provider.mfa.mode) || "inherit";
  const resolved = configured === "inherit" ? normalizeStoredPolicy(policy).sso.mode : configured;
  return SSO_MODES.includes(resolved) ? resolved : "off";
}

/** 이 provider 로 외부(고객사) 사람이 들어올 수 있고, 그들에게 MFA 가 필수인가 */
function externalMfaRequired(provider, policy) {
  const mode = (provider && provider.external && provider.external.mode) || "employees";
  return mode !== "employees" && normalizeStoredPolicy(policy).sso.external === "required";
}

/** 로그인 시작 단계에서 IdP 에 MFA 를 요구할지 (역할·직원 여부를 아직 모르므로 모드만 본다) */
function shouldRequestSsoMfa(provider, policy) {
  // 외부 사람이 올 수 있는 provider 는 직원 정책이 off 여도 요구한다 — 누가 올지 모르는 시점이라서
  return providerMode(provider, policy) !== "off" || externalMfaRequired(provider, policy);
}

/** 이 사용자에게 MFA 가 반드시 확인돼야 하는지 (역할별 적용 범위 + 외부 사용자 반영) */
function ssoMfaRequiredFor(provider, policy, role, kind) {
  if (kind === "external" && externalMfaRequired(provider, policy)) return true;
  if (providerMode(provider, policy) !== "required") return false;
  const appliesTo = normalizeStoredPolicy(policy).sso.appliesTo;
  return appliesTo === "all" || role === "admin";
}

/** IdP 에 보낼 acr_values (OIDC) */
function oidcAcrValues(provider, policy) {
  if (!shouldRequestSsoMfa(provider, policy)) return "";
  const configured = str(provider.mfa && provider.mfa.acrValues);
  return configured || DEFAULT_OIDC_ACR_VALUES;
}

/** AuthnRequest 에 넣을 RequestedAuthnContext (SAML). 빈 배열이면 요구하지 않는다 */
function samlAuthnContext(provider, policy) {
  if (!shouldRequestSsoMfa(provider, policy)) return [];
  const configured = (provider.mfa && provider.mfa.authnContext) || [];
  return configured.length > 0 ? configured : DEFAULT_SAML_AUTHN_CONTEXT.slice();
}

// 관리자가 목록을 직접 적었으면 그 목록만 인정한다 (이름만 보고 넘겨짚지 않는다).
// 비워 두면 기본 목록 + 이름 추정(multifactor/mfa 등)까지 인정한다.
function acceptedAcr(provider) {
  const configured = (provider.mfa && provider.mfa.acceptedAcr) || [];
  return configured.length > 0 ? { list: configured, strict: true } : { list: DEFAULT_ACCEPTED_ACR, strict: false };
}

function acceptedAmr(provider) {
  const configured = (provider.mfa && provider.mfa.acceptedAmr) || [];
  return configured.length > 0 ? { list: configured, strict: true } : { list: DEFAULT_ACCEPTED_AMR, strict: false };
}

function matches(values, accepted) {
  const list = toList(values, { lower: true, max: 60 });
  const allow = accepted.list.map((v) => v.toLowerCase());
  return list.some((value) => allow.includes(value) || (!accepted.strict && MFA_HINT_RE.test(value)));
}

/**
 * IdP 응답이 2단계 인증을 증명하는지
 * @param evidence { acr, amr, authnContextClassRef }
 * @returns { satisfied, required, ok, evidence }
 */
function evaluateSso(provider, policy, role, evidence, kind = "employee") {
  // acr(OIDC) 와 AuthnContextClassRef(SAML) 는 같은 뜻이므로 함께 본다 (문자열·배열 모두 받는다)
  const acrValues = [...toList(evidence && evidence.acr), ...toList(evidence && evidence.authnContextClassRef)];
  const satisfied = matches(acrValues, acceptedAcr(provider)) || matches(evidence && evidence.amr, acceptedAmr(provider));
  const required = ssoMfaRequiredFor(provider, policy, role, kind);
  return {
    satisfied,
    required,
    ok: satisfied || !required,
    evidence: {
      acr: toList(evidence && evidence.acr, { max: 10 }).join(" ") || null,
      amr: toList(evidence && evidence.amr, { max: 10 }),
      authnContextClassRef: toList(evidence && evidence.authnContextClassRef, { max: 10 }).join(" ") || null,
    },
  };
}

// ------------------------------------------
// 로컬 계정
// ------------------------------------------
function isEnrolled(admin) {
  return Boolean(admin && admin.mfa && admin.mfa.secret);
}

/** 로컬 계정 로그인 시 필요한 다음 단계: "none" | "verify" | "enroll" */
function localNextStep(admin, policy) {
  const mode = normalizeStoredPolicy(policy).local.mode;
  // 이미 등록한 사람은 정책을 끄더라도 계속 요구한다 (본인이 직접 해제해야 함)
  if (isEnrolled(admin)) return "verify";
  return mode === "required" ? "enroll" : "none";
}

function localRequired(policy) {
  return normalizeStoredPolicy(policy).local.mode === "required";
}

/** 관리자 화면·본인 화면에 보여줄 상태 */
function localStatus(admin, policy) {
  const enrolled = isEnrolled(admin);
  const codes = (admin && admin.mfa && admin.mfa.recoveryCodes) || [];
  return {
    enrolled,
    enrolledAt: (enrolled && admin.mfa.enrolledAt) || null,
    required: localRequired(policy),
    mode: normalizeStoredPolicy(policy).local.mode,
    recoveryCodesRemaining: codes.filter((c) => !c.usedAt).length,
    recoveryCodesTotal: codes.length,
  };
}

module.exports = {
  LOCAL_MODES,
  SSO_MODES,
  APPLIES_TO,
  PROVIDER_MODES,
  PENDING_TTL_MS,
  DEFAULT_OIDC_ACR_VALUES,
  DEFAULT_ACCEPTED_ACR,
  DEFAULT_ACCEPTED_AMR,
  DEFAULT_SAML_AUTHN_CONTEXT,
  defaultPolicy,
  normalizeStoredPolicy,
  normalizePolicyInput,
  normalizeProviderMfa,
  providerMode,
  shouldRequestSsoMfa,
  ssoMfaRequiredFor,
  oidcAcrValues,
  samlAuthnContext,
  evaluateSso,
  isEnrolled,
  localNextStep,
  localRequired,
  localStatus,
};
