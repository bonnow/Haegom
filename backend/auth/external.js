// ==========================================
// 외부 사용자(고객사 담당자) 판정 — "이 회사 사람이 아닌 사용자" 라는 하드 경계
//
//   Haegom 은 지금까지 역할이 admin / user 둘뿐이고 나머지는 IdP 그룹으로 좁혔다.
//   고객사 사람을 그룹 하나로 취급하면 언젠가 그룹 설정 실수로 내부 도구가 열린다.
//   그래서 로그인 시점에 세션에 kind (employee | external) 를 박고, 이것은 관리자가
//   그룹 설정으로 풀 수 없다: 외부면 역할은 항상 user, 도구는 external 표시가 있는 것만,
//   포털 콘텐츠·위젯·flow 는 아예 주지 않는다 (integrations/tools.js · widgets · skills).
//
//   provider 마다 external.mode:
//     employees  이 IdP 로 들어오는 사람은 모두 직원 (기본)
//     mixed      직원과 게스트가 같은 IdP 를 쓴다 (Entra ID B2B 게스트 초대 방식) — 아래 규칙으로 가른다
//     external   이 IdP 로 들어오는 사람은 모두 외부 (고객사 IdP 를 따로 연동한 경우)
//
//   mixed 의 규칙 — 하나라도 "외부" 라고 하면 외부다 (실패는 덜 보이는 쪽으로):
//     · employeeGroups   직원 그룹. 적어 두면 여기에 속하지 않는 사람은 외부
//                        ("게스트 그룹에 속하면 외부" 가 아니다 — 게스트를 그룹에 넣는 걸 깜빡하면
//                          직원 취급이 되는 쪽이 아니라, 직원을 깜빡하면 외부 취급이 되는 쪽으로 틀려야 한다)
//     · guestClaim       게스트임을 알리는 클레임과 값. Entra ID: 선택 클레임 acct (1 = 게스트), 또는 idp
//     · employeeDomains  직원 이메일 도메인. 적어 두면 다른 도메인은 외부
// ==========================================

const MODES = ["employees", "mixed", "external"];
const KINDS = ["employee", "external"];

function str(value) {
  return typeof value === "string" ? value.trim() : "";
}

function toList(value, { lower = false, max = 100 } = {}) {
  const list = Array.isArray(value) ? value : String(value || "").split(/[,\n;]+/);
  return list
    .map((v) => str(String(v)))
    .filter(Boolean)
    .map((v) => (lower ? v.toLowerCase() : v))
    .slice(0, max);
}

class ExternalConfigError extends Error {
  constructor(message) {
    super(message);
    this.status = 400;
  }
}

/** provider.external 정규화 (auth/store.js normalizeProvider 가 부른다) */
function normalizeExternal(input) {
  const body = input && typeof input === "object" ? input : {};
  const mode = MODES.includes(body.mode) ? body.mode : "employees";
  const external = {
    mode,
    employeeGroups: toList(body.employeeGroups, { max: 50 }),
    guestClaim: str(body.guestClaim).slice(0, 80),
    guestValues: toList(body.guestValues, { max: 20 }),
    employeeDomains: toList(body.employeeDomains, { lower: true, max: 50 }).map((d) => d.replace(/^@/, "")),
  };
  if (mode === "mixed") {
    if (external.guestClaim && !external.guestValues.length) external.guestValues = ["1", "true", "guest"];
    const hasRule = external.employeeGroups.length || external.guestClaim || external.employeeDomains.length;
    // 규칙이 하나도 없으면 전원이 직원이 된다 — 그것을 "mixed" 라고 부르게 두지 않는다
    if (!hasRule) {
      throw new ExternalConfigError(
        "게스트와 직원을 구분하려면 규칙을 하나 이상 정하세요: 직원 그룹, 게스트 claim, 직원 이메일 도메인"
      );
    }
  }
  return external;
}

/**
 * 로그인한 사람이 직원인가 외부인가
 * @param provider  provider 설정 (external 포함)
 * @param claims    { email, groups, get(claimName) }
 * @returns {{ kind: "employee"|"external", reasons: string[] }}
 */
function decide(provider, claims) {
  const external = (provider && provider.external) || { mode: "employees" };
  if (external.mode === "external") return { kind: "external", reasons: ["provider:external"] };
  if (external.mode !== "mixed") return { kind: "employee", reasons: [] };

  const reasons = [];
  const groups = ((claims && claims.groups) || []).map((g) => String(g).toLowerCase());
  if (external.employeeGroups.length) {
    const wanted = external.employeeGroups.map((g) => g.toLowerCase());
    if (!groups.some((g) => wanted.includes(g))) reasons.push("not-in-employee-groups");
  }
  if (external.guestClaim) {
    const raw = claims && typeof claims.get === "function" ? claims.get(external.guestClaim) : undefined;
    const values = (Array.isArray(raw) ? raw : raw === undefined || raw === null ? [] : [raw]).map((v) => String(v).trim().toLowerCase());
    const guestValues = external.guestValues.map((v) => v.toLowerCase());
    if (values.some((v) => guestValues.includes(v))) reasons.push(`guest-claim:${external.guestClaim}`);
  }
  if (external.employeeDomains.length) {
    const email = str(claims && claims.email).toLowerCase();
    const domain = email.includes("@") ? email.slice(email.lastIndexOf("@") + 1) : "";
    if (!domain || !external.employeeDomains.includes(domain)) reasons.push("email-domain");
  }
  return { kind: reasons.length ? "external" : "employee", reasons };
}

function isExternal(user) {
  return Boolean(user && user.kind === "external");
}

/** 세션에 kind 가 없으면(이 기능 전에 만든 세션) 직원이다 — 그때는 직원만 로그인할 수 있었다 */
function kindOf(user) {
  return user && KINDS.includes(user.kind) ? user.kind : "employee";
}

module.exports = { MODES, KINDS, normalizeExternal, decide, isExternal, kindOf, ExternalConfigError };
