// ==========================================
// IdP 클레임/속성 → 포털 사용자 세션 객체 변환 + 역할 매핑
// ==========================================

const MAX_GROUPS = 200;
const external = require("./external");
const accounts = require("./accounts");

function firstScalar(value) {
  if (Array.isArray(value)) return value.length > 0 ? firstScalar(value[0]) : "";
  if (value === undefined || value === null) return "";
  return String(value);
}

function toList(value) {
  if (value === undefined || value === null || value === "") return [];
  const list = Array.isArray(value) ? value : [value];
  return list.map((v) => String(v)).filter(Boolean).slice(0, MAX_GROUPS);
}

function resolveRole(groups, roleMapping) {
  const adminGroups = ((roleMapping && roleMapping.adminGroups) || []).map((g) => g.toLowerCase());
  if (adminGroups.length === 0) return "user";
  const hasAdmin = groups.some((g) => adminGroups.includes(g.toLowerCase()));
  return hasAdmin ? "admin" : "user";
}

/**
 * @param provider auth.json의 provider 설정
 * @param subject  IdP 기준 고유 식별자 (OIDC sub / SAML NameID)
 * @param getAttr  (claimName) => value
 */
function buildSsoUser(provider, subject, getAttr) {
  const claims = provider.claims || {};
  const pick = (name) => (name ? firstScalar(getAttr(name)) : "");
  const email = pick(claims.email);
  const username = pick(claims.username) || email || String(subject);
  const groups = claims.groups ? toList(getAttr(claims.groups)) : [];
  // 직원인가 외부(고객사)인가 — 외부면 관리자 그룹에 들어 있어도 역할은 user 다 (auth/external.js)
  const who = external.decide(provider, { email, groups, get: getAttr });

  return {
    id: `${provider.id}:${subject}`,
    username,
    displayName: pick(claims.displayName) || username,
    email,
    groups,
    kind: who.kind,
    externalReasons: who.reasons,
    role: who.kind === "external" ? "user" : resolveRole(groups, provider.roleMapping),
    authType: provider.type,
    providerId: provider.id,
    providerName: provider.name,
    // IdP 응답을 검증한 뒤 auth/routes.js 에서 채운다 (auth/mfa.js)
    mfa: { verified: false, method: null },
    loginAt: Date.now(),
  };
}

function buildLocalAdminUser(admin) {
  return {
    id: `local:${admin.username}`,
    username: admin.username,
    displayName: admin.displayName || admin.username,
    // 연동 시스템(ServiceNow 등)은 이 이메일로 사용자를 찾는다. 없으면 아이디가 이메일 모양일 때 그것을 쓴다
    email: admin.email || (/^[^@\s]+@[^@\s]+$/.test(admin.username) ? admin.username : ""),
    groups: [],
    kind: "employee",
    // role 은 설정 화면에 들어갈 수 있는지(admin / user), rank 는 해곰 계정의 역할(owner / admin / member)
    role: accounts.roleFor(admin.rank),
    rank: accounts.RANKS.includes(admin.rank) ? admin.rank : "admin",
    authType: "local",
    providerId: "local",
    providerName: "해곰 계정",
    mfa: { verified: false, method: null },
    loginAt: Date.now(),
  };
}

// 오픈 리다이렉트 방지: 같은 오리진의 상대 경로만 허용
function sanitizeReturnTo(value) {
  if (typeof value !== "string" || value.length === 0 || value.length > 2048) return "/";
  if (!value.startsWith("/") || value.startsWith("//") || value.startsWith("/\\")) return "/";
  if (/[\u0000-\u001f\u007f]/.test(value)) return "/";
  if (value.startsWith("/login") || value.startsWith("/setup")) return "/";
  return value;
}

function toPublicUser(user) {
  if (!user) return null;
  const { id, username, displayName, email, groups, role, rank, authType, providerId, providerName, loginAt, mfa } = user;
  return { id, username, displayName, email, groups, role, rank: rank || null, kind: external.kindOf(user), authType, providerId, providerName, loginAt, mfa: mfa || { verified: false, method: null } };
}

module.exports = { buildSsoUser, buildLocalAdminUser, resolveRole, sanitizeReturnTo, toPublicUser, firstScalar, toList };
