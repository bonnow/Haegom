// ==========================================
// 사람 관리 API: /api/admin/people/*  (주인 · 관리자)
//   초대 링크 만들기, 역할 바꾸기, 잠그기, 내보내기(퇴사), 비밀번호 재설정 링크, 2단계 인증 초기화,
//   사무실 밖에서도 쓰기 (사람마다 — 주인만. 해곰 Pro 의 단계가 이 사람 수를 센다: auth/outsideSeats.js).
//   누가 누구를 다룰 수 있는지는 auth/accounts.js 의 canManage / canInvite 가 정한다.
//   여기서 볼 수 있는 것은 이름 · 메일 · 역할 · 상태뿐이다. 대화와 개인 정보는 이 API 로 나가지 않는다.
// ==========================================
const express = require("express");
const store = require("./store");
const mfa = require("./mfa");
const qr = require("./qr");
const accounts = require("./accounts");
const securityAudit = require("../security/audit");
const outsideSeats = require("./outsideSeats");
const devices = require("./devices");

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
    // 사무실 밖에서 들어올 수 있는가 · 주인은 언제나(끌 수 없다) · 밖에서 들어오려다 막혀서 켜 달라고 한 사람
    outside: accounts.outsideAllowed(account),
    outsideFixed: account.rank === "owner",
    outsideRequested: Boolean(account.outsideRequestedAt) && !accounts.outsideAllowed(account) && !account.disabled,
    // 등록한 기기 (auth/devices.js) — 몇 대인지와, 밖에서 새 기기로 들어오려다 막혀서 등록을 요청했는지. 어떤 기기인지는 본인만 본다
    devices: devices.alive(account).length,
    deviceRequested: Boolean(account.deviceRequestedAt) && !account.disabled,
    self: req.user.authType === "local" && req.user.username === account.username,
    canManage: accounts.canManage(actorRank(req), account.rank),
  };
}

function listView(config, req) {
  const rank = actorRank(req);
  const now = Date.now();
  return {
    me: { rank, canInviteAdmin: accounts.canInvite(rank, "admin"), canSetOutside: rank === "owner" && req.user.authType === "local" },
    outside: outsideSeats.view(config),
    // 밖에서 쓰기가 켜져 있으면 등록한 기기만 들어온다 — 화면이 그 규칙과 기기 단추를 보여 준다
    devices: { active: devices.active(), max: devices.MAX_DEVICES, days: devices.IDLE_DAYS },
    canMail: Boolean(mailTool(req.user)),
    localLoginEnabled: config.localLoginEnabled !== false,
    mfa: { mode: config.mfa.local.mode },
    people: config.localAdmins.map((a) => personView(a, config, req)),
    invites: (config.invites || [])
      .filter((i) => Date.parse(i.expiresAt) > now && i.kind !== "device")
      .map((i) => ({ ...accounts.inviteView(i), canManage: i.kind === "invite" ? accounts.canInvite(rank, i.rank) : true })),
  };
}

/**
 * 링크를 어느 주소로 만들까.
 * 1. "사무실 밖에서도 쓰기" 가 켜져 있으면 밖 주소(회사.haegom.com)로 — 어디서든 열리고, 그 링크를 연 기기가 등록된다 (auth/devices.js).
 * 2. 설정을 이 PC 에서(localhost) 보고 있으면 그 주소는 다른 기기에서 안 열린다 —
 *    "사무실 다른 기기에서도 쓰기" 가 켜져 있으면 그 주소로 만든다.
 */
function linkFor(req, token, path = `/invite/${token}`) {
  const host = String(req.hostname || "").toLowerCase();
  const isThisPc = host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "[::1]";
  let base = `${req.protocol}://${req.get("host")}`;
  let reach = isThisPc ? "this_pc" : "address";
  const outsideUrl = devices.outsideUrl();
  if (outsideUrl) {
    base = outsideUrl;
    reach = "outside";
  } else if (isThisPc) {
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

// ------------------------------------------
// 메일로 보내기 — 초대 · 기기 등록 링크를, 만드는 사람의 메일(내 계정에서 연결한 것)로 보낸다. 해곰에는 따로 메일 서버가 없다.
//   글은 여기 정해 둔 문구이고 빈칸만 코드가 채운다 (AI 가 쓰지 않는다). 받는 사람은 그 사람의 주소 하나.
//   이 PC 에서만 열리는 링크(localhost)는 보내지 않는다 — 받은 사람이 열 수 없다.
// ------------------------------------------
function mailTool(user) {
  try {
    const toolsLib = require("../integrations/tools");
    const entry = Object.values(toolsLib.buildToolset(user).byName).find((e) => e.action && e.action.name === "send_mail");
    return entry ? { toolsLib, entry } : null;
  } catch (e) {
    return null;
  }
}

const WHERE = {
  outside: "· 이 링크를 연 기기가 등록돼요. 앞으로 해곰을 쓸 휴대폰이나 PC 에서 열어 주세요. 사무실 밖에서는 등록한 기기에서만 들어올 수 있어요.",
  office: "· 사무실 와이파이 · 랜에 연결된 기기에서 열려요.",
};

function inviteMail({ inviter, displayName, link, reach }) {
  const lines = [
    `안녕하세요${displayName ? `, ${displayName} 님` : ""}.`,
    "",
    `${inviter} 님이 해곰에 초대했어요. 해곰은 사무실에서 같이 쓰는 AI 비서예요.`,
    "아래 링크를 열어 이름과 비밀번호를 정하면 바로 쓸 수 있어요.",
    "",
    link,
    "",
    "· 링크는 7일 동안, 한 번만 쓸 수 있어요.",
    ...(WHERE[reach] ? [WHERE[reach]] : []),
    "· 초대받은 적이 없다면 이 메일은 지우셔도 돼요.",
  ];
  return { subject: `[해곰] ${inviter} 님이 해곰에 초대했어요`, body: lines.join("\n") };
}

function deviceMail({ inviter, displayName, link }) {
  const lines = [
    `안녕하세요${displayName ? `, ${displayName} 님` : ""}.`,
    "",
    `${inviter} 님이 해곰에 새 기기를 등록할 링크를 보냈어요.`,
    "해곰을 쓸 휴대폰이나 PC 에서 아래 링크를 열면 그 기기가 등록돼요. 그다음부터 그 기기에서는 비밀번호만 넣으면 돼요.",
    "",
    link,
    "",
    "· 링크는 24시간 동안, 한 번만 쓸 수 있어요.",
    `· 한 사람에 ${devices.MAX_DEVICES}대까지 등록할 수 있고, ${devices.IDLE_DAYS}일 동안 안 쓰면 등록이 풀려요.`,
    "· 요청한 적이 없다면 이 메일은 지우고 관리자에게 알려 주세요.",
  ];
  return { subject: "[해곰] 기기 등록 링크예요", body: lines.join("\n") };
}

async function sendLinkMail(req, to, mail, reach) {
  if (reach === "this_pc") return { sent: false, reason: "이 링크는 이 컴퓨터에서만 열려서 메일로 보내지 않았어요." };
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(String(to || ""))) return { sent: false, reason: "이 사람의 메일 주소를 몰라서 보내지 못했어요." };
  const tool = mailTool(req.user);
  if (!tool) return { sent: false, reason: "내 계정에 메일이 연결되어 있지 않아서 보내지 못했어요." };
  try {
    const sent = await tool.toolsLib.execute(tool.entry, { to, ...mail }, { user: req.user, source: "invite", confirmed: true });
    return sent.ok ? { sent: true } : { sent: false, reason: `메일을 보내지 못했어요: ${sent.error || "알 수 없는 문제"}` };
  } catch (err) {
    return { sent: false, reason: `메일을 보내지 못했어요: ${err.message || "알 수 없는 문제"}` };
  }
}
const inviterName = (req) => req.user.displayName || req.user.username;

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
  const link = linkFor(req, result.token);
  // 초대 메일 — 화면에서 "초대 메일도 보내기" 를 켰을 때만. 못 보내도 초대는 만들어져 있고, 링크는 화면에 그대로 나온다
  const mail = body.sendMail === true ? await sendLinkMail(req, email, inviteMail({ inviter: inviterName(req), displayName, link: link.link, reach: link.reach }), link.reach) : null;
  if (mail && mail.sent) audit(req, "people.invite.mailed", { username: email });
  res.status(201).json({ ...listView(config, req), created: { ...accounts.inviteView(result.invite), ...link, mail } });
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

// 기기 등록 링크 (auth/devices.js) — 휴대폰을 바꿨거나, 밖에서 새 기기로 들어오려다 막힌 사람에게 보낸다. 24시간, 한 번.
//   링크를 연 기기가 그 사람의 기기로 등록된다. 링크만으로 들어올 수는 없다 (비밀번호로 로그인해야 한다).
router.post("/:username/device-link", async (req, res) => {
  const body = req.body || {};
  const base = devices.outsideUrl();
  if (!base) throw fail(409, "사무실 밖에서도 쓰기가 켜져 있을 때만 기기를 등록해요.");
  const { config, result } = await store.updateAuthConfig((config) => {
    const target = loadTarget(config, req);
    if (!isSelf(req, target) && !accounts.canManage(actorRank(req), target.rank)) throw fail(403, "이 사람의 기기는 주인만 등록해 줄 수 있어요");
    if (target.disabled) throw fail(400, "잠근 계정이에요. 먼저 잠금을 풀어 주세요.");
    if (devices.alive(target).length >= devices.MAX_DEVICES) throw fail(409, `이 사람은 이미 기기 ${devices.MAX_DEVICES}대를 등록했어요. 본인이 내 계정에서 안 쓰는 기기를 끊거나, 아래에서 모두 끊은 뒤 다시 해 주세요.`);
    delete target.deviceRequestedAt; // 요청에 답했다
    const made = accounts.createInvite(config, { kind: "device", username: target.username, createdBy: req.user.username, ttlMs: devices.ADMIN_LINK_TTL_MS });
    return { ...made, email: target.email || target.username, displayName: target.displayName || "" };
  }, req.user.username);
  audit(req, "people.deviceLink.created", { username: result.invite.username });
  const link = linkFor(req, result.token, `/device/${result.token}`);
  const mail = body.sendMail === true ? await sendLinkMail(req, result.email, deviceMail({ inviter: inviterName(req), displayName: result.displayName, link: link.link }), link.reach) : null;
  res.status(201).json({ ...listView(config, req), created: { ...accounts.inviteView(result.invite), ...link, mail } });
});

// 기기 모두 끊기 — 휴대폰을 잃어버렸을 때. 열려 있는 화면도 모두 닫는다
router.delete("/:username/devices", async (req, res) => {
  const { config, result } = await store.updateAuthConfig((config) => {
    const target = loadTarget(config, req);
    if (!isSelf(req, target) && !accounts.canManage(actorRank(req), target.rank)) throw fail(403, "이 사람의 기기는 주인만 끊을 수 있어요");
    const count = devices.alive(target).length;
    target.devices = [];
    delete target.deviceRequestedAt;
    target.sessionsValidFrom = new Date().toISOString();
    return { username: target.username, count };
  }, req.user.username);
  audit(req, "people.devices.cleared", result);
  res.json(listView(config, req));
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
        // 잠근 사람은 밖에서 쓰는 사람 수에서 빠진다. 풀 때는 주인이 다시 켜 준다 (자리가 있는지 그때 본다)
        delete target.outside;
        delete target.outsideRequestedAt;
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
  if (changes.disabled) await outsideSeats.sync(req.user.username);
  res.json(listView(store.readAuthConfig(), req));
});

// 사무실 밖에서도 쓰기 — 사람마다 켜고 끈다 (주인만)
//   자리가 없으면 409 code "upgrade_needed" 와 needs(어느 단계로 · 얼마)를 돌려준다.
//   주인이 확인 카드에서 누르면 upgradeTo 에 그 단계를 적어 다시 온다 — 그때 단계가 오르고 차액이 결제된다.
router.put("/:username/outside", async (req, res) => {
  const body = req.body || {};
  const enabled = body.enabled === true;
  if (actorRank(req) !== "owner" || req.user.authType !== "local") throw fail(403, "밖에서 쓸 사람은 주인만 정할 수 있어요");
  const outside = require("../system/outsideAccess");
  if (!outside.seatLimited()) throw fail(409, "지금은 사람마다 따로 켜지 않아도 돼요.");
  const before = store.readAuthConfig();
  const target = loadTarget(before, req);
  if (target.rank === "owner") throw fail(400, "주인은 언제나 밖에서 쓸 수 있어요");
  if (enabled && target.disabled) throw fail(400, "잠근 계정이에요. 먼저 잠금을 풀어 주세요.");
  if (enabled === (target.outside === true)) return res.json(listView(before, req));

  let upgraded = null;
  if (enabled) {
    const upgradeTo = typeof body.upgradeTo === "string" ? body.upgradeTo.slice(0, 40) : null;
    const tierBefore = (outside.status().billing || {}).tier;
    try {
      const billing = await outside.setSeats(accounts.outsideCount(before) + 1, { upgradeTo });
      if (upgradeTo && billing.tier && (!tierBefore || tierBefore.id !== billing.tier.id)) upgraded = billing.tier.id;
    } catch (err) {
      if (err.code === "upgrade_needed" && err.needs) {
        return res.status(409).json({ code: "upgrade_needed", error: err.message, needs: err.needs, person: target.displayName || target.username });
      }
      if (err.code === "payment_failed") audit(req, "people.outside.payment_failed", { username: target.username });
      return res.status(err.code === "payment_failed" ? 402 : err.status && err.status < 500 ? err.status : 409).json({ code: err.code || "error", error: err.message });
    }
  }
  const { config } = await store.updateAuthConfig((config) => {
    const account = loadTarget(config, req);
    if (enabled) account.outside = true;
    else delete account.outside;
    delete account.outsideRequestedAt;
    // 끄면 밖에서 열어 둔 화면도 다음 요청에서 닫힌다 (attachUser 가 요청마다 다시 본다)
  }, req.user.username);
  if (!enabled) await outsideSeats.sync(req.user.username);
  audit(req, "people.outside.changed", { username: target.username, enabled, ...(upgraded ? { upgradedTo: upgraded } : {}) });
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
  // 그 사람의 챙김 장부도 지운다 (메일에서 찾은 것이라 본인만 봐야 한다)
  await require("../agent/ledger").removeOf(result.username).catch(() => {});
  // 저장한 작업 — 개인 것만 지운다 (모두에게 적용으로 올린 것은 회사 것이라 남는다)
  await require("../agent/actions").removeAllOf(result.username).catch(() => {});
  // 그 사람이 적어 둔 내 프로필도 지운다
  await require("../agent/profile").removeOf(result.username).catch(() => {});
  // 해곰이 그 사람에 대해 기억해 둔 것도 지운다
  await require("../agent/memory").removeAllOf(result.username).catch(() => {});
  await outsideSeats.sync(req.user.username);
  audit(req, "people.removed", { username: result.username, rank: result.rank, conversations });
  res.json({ ...listView(config, req), removed: { username: result.username, conversations } });
});

module.exports = router;
module.exports.internals = { linkFor, actorRank };
