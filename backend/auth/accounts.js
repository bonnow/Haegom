// ==========================================
// 해곰 계정 (아이디 · 비밀번호로 들어오는 사람들)
//   역할은 셋이다: 주인(owner) · 관리자(admin) · 직원(member)
//   - 주인은 한 명. 관리자를 정하고, 누구든 내보낼 수 있다.
//   - 관리자는 직원을 초대하고 내보낸다. 주인과 다른 관리자는 건드리지 못한다.
//   - 직원은 설정 화면에 들어가지 못한다.
//   저장 위치는 예전과 같은 auth 문서의 localAdmins 배열이다 (이름은 예전 것 — 지금은 직원도 여기 있다).
//   초대와 비밀번호 재설정은 한 번만 쓰는 링크로 한다. 링크의 값은 저장하지 않고 해시만 둔다.
// ==========================================
const crypto = require("crypto");

const RANKS = ["owner", "admin", "member"];
const RANK_LABELS = { owner: "주인", admin: "관리자", member: "직원" };
const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const RESET_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_PENDING_INVITES = 200;

/** 역할이 없는 예전 계정에 역할을 채운다: 처음 만든 계정이 주인, 나머지는 관리자. 주인은 항상 한 명 */
function normalizeRanks(config) {
  const accounts = config.localAdmins || [];
  let ownerSeen = false;
  for (const account of accounts) {
    if (!RANKS.includes(account.rank)) account.rank = null;
    if (account.rank === "owner") {
      if (ownerSeen) account.rank = "admin";
      ownerSeen = true;
    }
  }
  if (!ownerSeen && accounts.length > 0) {
    const first = accounts.find((a) => a.rank === null) || accounts[0];
    first.rank = "owner";
  }
  for (const account of accounts) if (account.rank === null) account.rank = "admin";
  if (!Array.isArray(config.invites)) config.invites = [];
  return config;
}

function findAccount(config, username) {
  const name = String(username || "").toLowerCase();
  return (config.localAdmins || []).find((a) => a.username.toLowerCase() === name) || null;
}

/** 설정 화면(/api/admin/*)에 들어갈 수 있는 역할인가 */
function roleFor(rank) {
  return rank === "member" ? "user" : "admin";
}

/** actor 가 target 을 잠그거나 내보내거나 비밀번호를 다시 정하게 할 수 있는가 */
function canManage(actorRank, targetRank) {
  if (actorRank === "owner") return targetRank !== "owner";
  if (actorRank === "admin") return targetRank === "member";
  return false;
}

/** actor 가 이 역할로 사람을 초대할 수 있는가 */
function canInvite(actorRank, rank) {
  if (actorRank === "owner") return rank === "admin" || rank === "member";
  if (actorRank === "admin") return rank === "member";
  return false;
}

/**
 * 사무실 밖(회사.haegom.com)에서 들어올 수 있는 사람인가 — 해곰 Pro 의 단계가 이 수를 센다 (2026-12-15 결정).
 *   주인은 언제나. 나머지는 주인이 "밖에서도 쓰기" 를 켜 준 사람만. 잠근 계정은 세지 않는다.
 */
function outsideAllowed(account) {
  return Boolean(account) && !account.disabled && (account.rank === "owner" || account.outside === true);
}
function outsideCount(config) {
  return (config.localAdmins || []).filter(outsideAllowed).length;
}

function hashToken(token) {
  return crypto.createHash("sha256").update(String(token)).digest("hex");
}

function newToken() {
  return crypto.randomBytes(32).toString("base64url");
}

/** 기간이 지난 링크를 지운다 (문서를 고칠 때마다 부른다) */
function pruneInvites(config, now = Date.now()) {
  config.invites = (config.invites || []).filter((i) => Date.parse(i.expiresAt) > now);
  return config.invites;
}

/** 링크의 값으로 아직 쓸 수 있는 초대를 찾는다 */
function findInviteByToken(config, token, now = Date.now()) {
  if (typeof token !== "string" || token.length < 20 || token.length > 100) return null;
  const hash = hashToken(token);
  const invite = (config.invites || []).find((i) => i.tokenHash === hash);
  if (!invite || Date.parse(invite.expiresAt) <= now) return null;
  return invite;
}

/**
 * 초대(kind "invite") · 비밀번호 재설정(kind "reset") · 기기 등록(kind "device", auth/devices.js) 링크를 하나 만든다.
 * 같은 사람에게 가는 같은 종류의 예전 링크는 지운다 — 살아 있는 링크는 언제나 하나다.
 * @returns {{ invite, token }} token 은 이 순간에만 알 수 있다
 */
function createInvite(config, { kind, username, rank, displayName, createdBy, ttlMs }, now = Date.now()) {
  pruneInvites(config, now);
  const name = String(username).toLowerCase();
  config.invites = config.invites.filter((i) => !(i.kind === kind && i.username.toLowerCase() === name));
  if (config.invites.length >= MAX_PENDING_INVITES) {
    throw Object.assign(new Error("아직 쓰지 않은 초대가 너무 많아요. 예전 초대를 지운 뒤 다시 해 주세요."), { status: 400 });
  }
  const token = newToken();
  const invite = {
    id: crypto.randomBytes(8).toString("hex"),
    kind,
    tokenHash: hashToken(token),
    username: String(username),
    rank: kind === "invite" ? rank : undefined,
    displayName: displayName || "",
    createdBy: createdBy || "",
    createdAt: new Date(now).toISOString(),
    expiresAt: new Date(now + (ttlMs || (kind === "reset" ? RESET_TTL_MS : INVITE_TTL_MS))).toISOString(),
  };
  config.invites.push(invite);
  return { invite, token };
}

/** 화면에 보여 줄 초대 (링크의 값과 해시는 주지 않는다) */
function inviteView(invite) {
  return {
    id: invite.id,
    kind: invite.kind,
    username: invite.username,
    rank: invite.rank || null,
    displayName: invite.displayName || "",
    createdBy: invite.createdBy || "",
    createdAt: invite.createdAt,
    expiresAt: invite.expiresAt,
  };
}

module.exports = {
  RANKS,
  RANK_LABELS,
  INVITE_TTL_MS,
  RESET_TTL_MS,
  normalizeRanks,
  findAccount,
  roleFor,
  canManage,
  canInvite,
  outsideAllowed,
  outsideCount,
  hashToken,
  pruneInvites,
  findInviteByToken,
  createInvite,
  inviteView,
};
