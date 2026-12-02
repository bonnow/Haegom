// ==========================================
// 신원 해석 — 이 호출을 "누구로" 할 것인가
//
//   원칙(docs/permissions.md): 각 시스템의 권한은 그 시스템이 판단한다.
//   Haegom 은 판단하지 않고 사용자의 신원을 전달한다.
//
//   연동마다 인증 모드를 고른다:
//     service      통합 계정 — 원본 ACL 이 적용되지 않는다 (공개 정보 전용)
//     impersonate  인스턴스 측 helper 가 사용자를 대행해 조회 (ServiceNow)
//     user_oauth   사용자별 OAuth 연결 (4단계)
//     obo          IdP 토큰 교환 (5단계)
//
//   자격이 없으면 무엇을 할지도 연동별로 정한다 (whenNoDelegated):
//     hide     도구를 숨기고 "계정을 연결하세요" — 통합 계정 데이터는 나가지 않는다 (기본)
//     service  통합 계정으로 읽는다 — 모두가 볼 수 있는 것만 다루는 연동에서만
// ==========================================
const { getConnector } = require("./connectors");

const MODES = ["service", "impersonate", "user_oauth", "obo"];
const FALLBACKS = ["hide", "service"];

const MODE_LABELS = {
  service: "Integration account",
  impersonate: "On behalf of the person (instance helper)",
  user_oauth: "Each person connects their own account",
  obo: "Exchange the sign-in token",
};

function supportedModes(type) {
  try {
    return getConnector(type).authModes || ["service"];
  } catch {
    return ["service"];
  }
}

/** 저장된 값이 이 커넥터가 못 하는 모드면 service 로 (커넥터에서 모드를 뺀 경우) */
function modeOf(integration) {
  const supported = supportedModes(integration.type);
  const mode = integration.authMode || "service";
  return supported.includes(mode) ? mode : "service";
}

function fallbackOf(integration) {
  return integration.whenNoDelegated === "service" ? "service" : "hide";
}

function serviceIdentity() {
  return { kind: "service", actor: "integration account", delegated: false };
}

/**
 * 이번 호출에 쓸 신원.
 * @returns {{ ok: true, identity: object } | { ok: false, reason: string, message: string }}
 */
function resolve(integration, user) {
  const mode = modeOf(integration);
  if (mode === "service") return { ok: true, identity: serviceIdentity() };

  if (mode === "impersonate") {
    const email = (user && user.email) || "";
    if (!email) {
      return {
        ok: false,
        reason: "no_email",
        message:
          `${integration.name} answers as the person who asked, so it needs your email address. ` +
          "An administrator can add it in Authentication › Local administrators, or it comes from your IdP when you sign in with SSO.",
      };
    }
    if (!String((integration.config && integration.config.helperPath) || "").trim()) {
      return {
        ok: false,
        reason: "helper_missing",
        message: `${integration.name} is set to answer as each person, but the Haegom helper is not installed on the instance. An administrator can finish it in Integrations.`,
      };
    }
    return { ok: true, identity: { kind: "impersonate", subject: email, actor: email, delegated: true } };
  }

  // 4·5단계에서 채운다 — 그 전까지는 위임 자격이 없는 것과 같게 다룬다
  return {
    ok: false,
    reason: "not_connected",
    message: `Connect your ${integration.name} account to see your own data here.`,
  };
}

/**
 * 이 사람에게 이 연동을 쓸 수 있는가 (도구 목록을 만들 때 — DB 를 치지 않는다)
 * hide 인데 자격이 없으면 도구 자체를 주지 않는다: 통합 계정 데이터가 새는 경로를 아예 없앤다.
 */
function usable(integration, user) {
  if (resolve(integration, user).ok) return true;
  return fallbackOf(integration) === "service";
}

/** 실제로 쓸 신원 + 왜 그렇게 됐는지 (기록·오류 메시지용) */
function forCall(integration, user) {
  const decision = resolve(integration, user);
  if (decision.ok) return { identity: decision.identity };
  if (fallbackOf(integration) === "service") {
    return { identity: { ...serviceIdentity(), fallbackFrom: modeOf(integration) } };
  }
  return { denied: decision };
}

/** 관리자 화면용 */
function describe(integration) {
  const mode = modeOf(integration);
  return {
    mode,
    modeLabel: MODE_LABELS[mode],
    supported: supportedModes(integration.type).map((value) => ({ value, label: MODE_LABELS[value] })),
    whenNoDelegated: fallbackOf(integration),
    // 원본 시스템의 권한을 확인하지 않는 상태인가 — 화면에서 분명히 경고한다
    enforcesSourcePermissions: mode !== "service",
  };
}

module.exports = { MODES, FALLBACKS, MODE_LABELS, modeOf, fallbackOf, resolve, usable, forCall, describe, supportedModes };
