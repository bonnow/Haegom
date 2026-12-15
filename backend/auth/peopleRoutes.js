// ==========================================
// 사람 관리 API: /api/admin/people/*  (주인 · 관리자)
//   초대 링크 만들기, 역할 바꾸기, 잠그기, 내보내기(퇴사), 비밀번호 재설정 링크, 2단계 인증 초기화.
//   누가 누구를 다룰 수 있는지는 auth/accounts.js 의 canManage / canInvite 가 정한다.
//   여기서 볼 수 있는 것은 이름 · 메일 · 역할 · 상태뿐이다. 대화와 개인 정보는 이 API 로 나가지 않는다.
// ==========================================
const express = require("express");
const store = require("./store");
const mfa = require("./mfa");
const qr = require("./qr");
const accounts = require("./accounts");
const securityAudit = require("../security/audit");

const router = express.Router();

function audit(req, event, detail) {
  securityAudit.record({ event, req, detail: detail || {} }).catch(() => {});
}

function fail(status, message) {
  return Object.assign(new Error(message), { status });
}

/** 설정 화면에 들어온 사람의 해곰 역할. 회사 계정(SSO)으로 들어온 관리자는 "관리자" 로 본다 */
function actorRank(req) {
  if (req.user.authType === "local") return req.user.rank || "admin";
  return "admin";
}

function personView(account, config, req) {
  return {
    username: account.username,
    displayName: account.displayName || account.username,
    email: account.email || "",
    rank: account.rank,
    disabled: Boolean(account.disabled),
    createdAt: account.createdAt || null,
    mfaEnrolled: mfa.isEnrolled(account),
    self: req.user.authType === "local" && req.user.username === account.username,
    canManage: accounts.canManage(actorRank(req), account.rank),
  };
}

function listView(config, req) {
  const rank = actorRank(req);
  const now = Date.now();
  return {
    me: { rank, canInviteAdmin: accounts.canInvite(rank, "admin") },
    localLoginEnabled: config.localLoginEnabled !== false,
    mfa: { mode: config.mfa.local.mode },
    people: config.localAdmins.map((a) => personView(a, config, req)),
    invites: (config.invites || [])
      .filter((i) => Date.parse(i.expiresAt) > now)
      .map((i) => ({ ...accounts.inviteView(i), canManage: i.kind === "invite" ? accounts.canInvite(rank, i.rank) : true })),
  };
}

/**
 * 링크를 어느 주소로 만들까.
 * 설정을 이 PC 에서(localhost) 보고 있으면 그 주소는 다른 기기에서 안 열린다 —
 * "사무실 다른 기기에서도 쓰기" 가 켜져 있으면 그 주소로 만든다.
 */
function linkFor(req, token) {
  const path = `/invite/${token}`;
  const host = String(req.hostname || "").toLowerCase();
  const isThisPc = host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "[::1]";
  let base = `${req.protocol}://${req.get("host")}`;
  let reach = isThisPc ? "this_pc" : "address";
  if (isThisPc) {
    try {
      const lan = require("../system/lanAccess").status();
      if (lan.enabled && lan.addresses && lan.addresses[0]) {
        base = lan.addresses[0].url;
        reach = "office";
      }
    } catch (e) {
      // 사무실 안 접속을 쓸 수 없는 설치 — 지금 주소 그대로
    }
  }
  const link = base + path;
  let image = null;
  try {
    image = qr.toDataUrl(link, { moduleSize: 6, margin: 3 });
  } catch (e) {
    image = null;
  }
  return { link, qr: image, reach };
}

router.get("/", (req, res) => {
  res.json(listView(store.readAuthConfig(), req));
});

// ------------------------------------------
// 초대
// ------------------------------------------
router.post("/invites", async (req, res) => {
  const body = req.body || {};
  const email = store.normalizeEmail(body.email, { required: true });
  const rank = body.rank === "admin" ? "admin" : "member";
  const displayName = store.str(body.displayName).slice(0, 80);
  if (!accounts.canInvite(actorRank(req), rank)) throw fail(403, "관리자는 주인만 초대할 수 있어요");

  const { config, result } = await store.updateAuthConfig((config) => {
    if (config.localLoginEnabled === false) throw fail(400, "해곰 계정 로그인이 꺼져 있어서 초대할 수 없어요. 세부 설정에서 켜 주세요.");
    if (accounts.findAccount(config, email)) throw fail(409, "이 메일 주소는 이미 들어와 있어요");
    return accounts.createInvite(config, { kind: "invite", username: email, rank, displayName, createdBy: req.user.username });
  }, req.user.username);

  audit(req, "people.invited", { username: email, rank });
  res.status(201).json({ ...listView(config, req), created: { ...accounts.inviteView(result.invite), ...linkFor(req, result.token) } });
});

router.delete("/invites/:id", async (req, res) => {
  const { config, result } = await store.updateAuthConfig((config) => {
    const invite = (config.invites || []).find((i) => i.id === req.params.id);
    if (!invite) throw fail(404, "초대를 찾을 수 없어요");
    if (invite.kind === "invite" && !accounts.canInvite(actorRank(req), invite.rank)) throw fail(403, "이 초대는 주인만 지울 수 있어요");
    config.invites = config.invites.filter((i) => i.id !== invite.id);
    return invite;
  }, req.user.username);
  audit(req, "people.invite.revoked", { username: result.username, kind: result.kind });
  res.json(listView(config, req));
});

// ------------------------------------------
// 계정 하나
// ------------------------------------------
function loadTarget(config, req) {
  const target = accounts.findAccount(config, req.params.username);
  if (!target) throw fail(404, "그 사람을 찾을 수 없어요");
  return target;
}

function isSelf(req, target) {
  return req.user.authType === "local" && req.user.username.toLowerCase() === target.username.toLowerCase();
}

// 비밀번호를 잊었을 때 — 관리자는 비밀번호를 정해 주지 않고, 본인이 새로 정하는 링크만 만든다
router.post("/:username/reset-link", async (req, res) => {
  const { config, result } = await store.updateAuthConfig((config) => {
    const target = loadTarget(config, req);
    if (!isSelf(req, target) && !accounts.canManage(actorRank(req), target.rank)) throw fail(403, "이 사람의 비밀번호는 주인만 다시 정하게 할 수 있어요");
    if (target.disabled) throw fail(400, "잠근 계정이에요. 먼저 잠금을 풀어 주세요.");
    return accounts.createInvite(config, { kind: "reset", username: target.username, createdBy: req.user.username });
  }, req.user.username);
  audit(req, "people.resetLink.created", { username: result.invite.username });
  res.status(201).json({ ...listView(config, req), created: { ...accounts.inviteView(result.invite), ...linkFor(req, result.token) } });
});

// 역할 바꾸기 · 잠그기 · 이름 고치기
router.put("/:username", async (req, res) => {
  const body = req.body || {};
  const changes = {};
  const { config } = await store.updateAuthConfig((config) => {
    const target = loadTarget(config, req);
    const rank = actorRank(req);
    if (isSelf(req, target)) throw fail(400, "자기 계정의 역할과 잠금은 스스로 바꿀 수 없어요");
    if (!accounts.canManage(rank, target.rank)) throw fail(403, "이 사람은 주인만 바꿀 수 있어요");

    if (body.rank !== undefined && body.rank !== target.rank) {
      if (body.rank !== "admin" && body.rank !== "member") throw fail(400, "역할은 관리자 또는 직원이어야 해요");
      if (rank !== "owner") throw fail(403, "역할은 주인만 바꿀 수 있어요");
      target.rank = body.rank;
      changes.rank = body.rank;
      // 역할이 내려가면 열려 있는 설정 화면도 바로 닫힌다 (attachUser 가 요청마다 역할을 다시 읽는다)
    }
    if (body.disabled !== undefined && Boolean(body.disabled) !== Boolean(target.disabled)) {
      if (body.disabled) {
        target.disabled = true;
        target.disabledAt = new Date().toISOString();
        target.sessionsValidFrom = target.disabledAt;
        // 잠근 사람에게 나가 있던 비밀번호 재설정 링크도 없앤다
        config.invites = config.invites.filter((i) => i.username.toLowerCase() !== target.username.toLowerCase());
      } else {
        delete target.disabled;
        delete target.disabledAt;
      }
      changes.disabled = Boolean(body.disabled);
    }
    if (body.displayName !== undefined) {
      const name = store.str(body.displayName).slice(0, 80);
      if (name && name !== target.displayName) {
        target.displayName = name;
        changes.displayName = true;
      }
    }
  }, req.user.username);
  if (Object.keys(changes).length) audit(req, "people.updated", { username: req.params.username, ...changes });
  res.json(listView(config, req));
});

// 2단계 인증 초기화 — 휴대폰을 잃어버린 사람을 위해. 비밀 값은 볼 수 없고 지울 수만 있다
router.delete("/:username/mfa", async (req, res) => {
  const { config } = await store.updateAuthConfig((config) => {
    const target = loadTarget(config, req);
    if (!accounts.canManage(actorRank(req), target.rank)) throw fail(403, "이 사람은 주인만 바꿀 수 있어요");
    if (!mfa.isEnrolled(target)) throw fail(409, "이 사람은 2단계 인증을 쓰고 있지 않아요");
    delete target.mfa;
    target.sessionsValidFrom = new Date().toISOString();
  }, req.user.username);
  audit(req, "people.mfaReset", { username: req.params.username });
  res.json(listView(config, req));
});

// 내보내기 (퇴사) — 계정과 그 사람의 대화를 지운다. 되돌릴 수 없다
router.delete("/:username", async (req, res) => {
  const { config, result } = await store.updateAuthConfig((config) => {
    const target = loadTarget(config, req);
    if (isSelf(req, target)) throw fail(400, "자기 계정은 스스로 지울 수 없어요");
    if (!accounts.canManage(actorRank(req), target.rank)) throw fail(403, "이 사람은 주인만 내보낼 수 있어요");
    config.localAdmins = config.localAdmins.filter((a) => a !== target);
    config.invites = config.invites.filter((i) => i.username.toLowerCase() !== target.username.toLowerCase());
    return { username: target.username, rank: target.rank };
  }, req.user.username);

  // 그 사람의 대화는 아무도 열어 볼 수 없으므로 계정과 함께 지운다. 실패해도 계정은 이미 닫혔다
  let conversations = null;
  try {
    conversations = await require("../agent/conversations").removeAll({ id: `local:${result.username}`, username: result.username });
  } catch (e) {
    console.warn("[Haegom][people] 내보낸 사람의 대화를 지우지 못했어요:", e.message);
  }
  // 그 사람이 등록해 둔 반복 작업도 지운다 — 나간 사람 이름으로 메일이 계속 나가면 안 된다
  await require("../agent/routines").removeAllOf(result.username).catch(() => {});
  // 그 사람이 연결해 둔 메일 (로그인 토큰) 도 지운다
  await require("../easy/google").removeOf(result.username).catch(() => {});
  await require("../easy/mail").removeOf(result.username).catch(() => {});
  // 그 사람의 "내 일정" 도 지운다 (공용 일정에 넣은 것은 회사 것이라 남긴다)
  await require("../agent/calendar").removeAllOf(result.username).catch(() => {});
  await require("../agent/proactive").removeOf(result.username).catch(() => {});
  // 저장한 작업 — 개인 것만 지운다 (모두에게 적용으로 올린 것은 회사 것이라 남는다)
  await require("../agent/actions").removeAllOf(result.username).catch(() => {});
  // 그 사람이 적어 둔 내 프로필도 지운다
  await require("../agent/profile").removeOf(result.username).catch(() => {});
  // 해곰이 그 사람에 대해 기억해 둔 것도 지운다
  await require("../agent/memory").removeAllOf(result.username).catch(() => {});
  audit(req, "people.removed", { username: result.username, rank: result.rank, conversations });
  res.json({ ...listView(config, req), removed: { username: result.username, conversations } });
});

module.exports = router;
module.exports.internals = { linkFor, actorRank };
