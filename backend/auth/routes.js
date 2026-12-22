// ==========================================
// 공개 인증 API: /api/auth/*
// ==========================================
const express = require("express");
const store = require("./store");
const oidc = require("./oidc");
const saml = require("./saml");
const mfa = require("./mfa");
const totp = require("./totp");
const accounts = require("./accounts");
const devices = require("./devices");
const qr = require("./qr");
const { hashPassword, verifyPassword, getDummyHash, validatePasswordStrength } = require("./password");
const { buildSsoUser, buildLocalAdminUser, sanitizeReturnTo, toPublicUser } = require("./identity");
const { requireAuth } = require("./middleware");
const { SESSION_COOKIE_NAME } = require("./session");
const securityAudit = require("../security/audit");
const loginThrottle = require("../security/loginThrottle");
const { rateLimit } = require("../security/httpGuards");

const router = express.Router();
const OIDC_FLOW_TTL_MS = 10 * 60 * 1000;
const USERNAME_RE = /^[a-zA-Z0-9._@-]{3,64}$/;
const MFA_ISSUER = "Haegom";

// 보안 감사 로그(해시 체인, DB) + stdout 한 줄
function audit(event, detail, req) {
  const { username, ip, ...rest } = detail || {};
  const outcome = /denied|failed|locked/.test(event) ? "denied" : "ok";
  securityAudit.record({ event: `auth.${event}`, outcome, actor: username || null, ip: ip || (req && req.ip) || null, detail: rest }).catch(() => {});
}

// 로그인·설정 코드 입력은 IP 당 분당 20번까지 (서버별) — 계정 잠금은 DB 로 서버 간 공유
const authLimiter = rateLimit({ name: "sign-in", windowMs: 60 * 1000, max: 20 });

function findEnabledProvider(config, id) {
  return config.providers.find((p) => p.id === id && p.enabled) || null;
}

function findLocalAdmin(config, username) {
  const name = String(username || "").toLowerCase();
  return config.localAdmins.find((a) => a.username.toLowerCase() === name) || null;
}

// 세션 고정(fixation) 공격 방지를 위해 로그인 시 세션 ID 재발급
function establishSession(req, user, extras) {
  const config = store.readAuthConfig();
  const ttlMinutes = user.kind === "external" ? config.externalSessionTtlMinutes || 60 : config.sessionTtlMinutes || 480;
  const ttlMs = ttlMinutes * 60 * 1000;
  return new Promise((resolve, reject) => {
    req.session.regenerate((err) => {
      if (err) return reject(err);
      req.session.user = user;
      Object.assign(req.session, extras || {});
      req.session.cookie.maxAge = ttlMs;
      req.session.save((saveErr) => (saveErr ? reject(saveErr) : resolve()));
    });
  });
}

/**
 * 밖 주소로 로그인을 마친 브라우저를 그 사람의 기기로 적어 둔다 (auth/devices.js).
 *   이미 등록된 기기면 마지막으로 쓴 때만 고친다 (반나절에 한 번). 5대가 차서 못 넣어도 로그인은 그대로 된다.
 */
async function keepDevice(req, res, username, via) {
  if (!req.haegomOutside || !devices.active()) return;
  const account = findLocalAdmin(store.readAuthConfig(), username);
  if (!account) return;
  const known = devices.match(req, account);
  if (known && !devices.stale(known)) return;
  let value = null;
  await store
    .updateAuthConfig((draft) => {
      const me = findLocalAdmin(draft, username);
      if (me) value = devices.register(me, req, { via }).value;
    }, username)
    .catch(() => {});
  if (value) devices.setCookie(res, value);
}

// 비밀번호는 맞았지만 아직 2단계가 남은 상태. 이 세션에는 user 가 없으므로 어떤 API 도 열리지 않는다.
function startMfaPending(req, pending) {
  return new Promise((resolve, reject) => {
    req.session.regenerate((err) => {
      if (err) return reject(err);
      req.session.mfaPending = { ...pending, createdAt: Date.now() };
      req.session.cookie.maxAge = mfa.PENDING_TTL_MS;
      req.session.save((saveErr) => (saveErr ? reject(saveErr) : resolve()));
    });
  });
}

function readMfaPending(req, step) {
  const pending = req.session && req.session.mfaPending;
  if (!pending) return null;
  if (Date.now() - pending.createdAt > mfa.PENDING_TTL_MS) return null;
  if (step && pending.step !== step) return null;
  return pending;
}

/**
 * 사무실 밖에서 회사 계정(SSO)으로 들어오는 것을 막아야 하는가.
 *   해곰 Pro 의 단계는 "밖에서도 쓰기" 를 켠 해곰 계정 수를 센다. 회사 계정은 사람마다 켤 수 없어서, 단계가 있는 동안에는 밖에서 받지 않는다.
 */
function outsideSsoBlocked(req) {
  return Boolean(req.haegomOutside) && require("../system/outsideAccess").seatLimited();
}

function redirectWithError(res, code) {
  res.redirect(`/login?error=${encodeURIComponent(code)}`);
}

// 세션 변경(예: 사용한 OIDC flow 제거)을 확실히 저장한 뒤 에러 화면으로 이동
function saveAndRedirectWithError(req, res, code) {
  req.session.save(() => redirectWithError(res, code));
}

// 인증 앱 등록에 필요한 것들 (시크릿은 아직 DB 에 저장하지 않고 세션에만 둔다)
function buildEnrollment(account) {
  const secret = totp.generateSecret();
  const otpauthUrl = totp.buildOtpauthUrl({ secret, account, issuer: MFA_ISSUER });
  return {
    secret,
    otpauthUrl,
    qrSvg: qr.toSvg(otpauthUrl),
    issuer: MFA_ISSUER,
    account,
    digits: totp.DIGITS,
    period: totp.PERIOD_SECONDS,
    algorithm: totp.ALGORITHM.toUpperCase(),
  };
}

// ------------------------------------------
// 로그인 화면 초기 정보
// ------------------------------------------
router.get("/providers", (req, res) => {
  const config = store.readAuthConfig();
  const setupRequired = config.localAdmins.length === 0;
  if (setupRequired) store.ensureSetupToken();
  res.json({
    setupRequired,
    localLoginEnabled: config.localLoginEnabled || setupRequired,
    providers: config.providers.filter((p) => p.enabled).map((p) => ({ id: p.id, name: p.name, type: p.type })),
  });
});

router.get("/me", requireAuth, (req, res) => {
  res.json({ user: toPublicUser(req.user) });
});

// ------------------------------------------
// 최초 설치: 로컬 관리자 생성 (설정 코드 필요)
// ------------------------------------------
router.post("/setup", authLimiter, async (req, res, next) => {
  try {
    const body = req.body || {};
    if (!store.isSetupRequired()) return res.status(409).json({ error: "처음 설정은 이미 끝났어요" });
    if (!store.verifySetupToken(body.setupToken)) {
      audit("setup.denied", { ip: req.ip });
      return res.status(403).json({ error: "설정 코드가 맞지 않아요. 서버 화면에서 확인해 주세요." });
    }
    const username = store.str(body.username);
    if (!USERNAME_RE.test(username)) {
      return res.status(400).json({ error: "아이디는 3~64자여야 해요 (영문, 숫자, . _ @ -)" });
    }
    const weak = validatePasswordStrength(body.password);
    if (weak) return res.status(400).json({ error: weak });

    let email;
    try {
      email = store.normalizeEmail(body.email);
    } catch (err) {
      return res.status(400).json({ error: err.message });
    }
    const admin = {
      username,
      displayName: store.str(body.displayName) || username,
      email,
      // 처음 만든 계정이 주인이다
      rank: "owner",
      passwordHash: await hashPassword(body.password),
      createdAt: new Date().toISOString(),
    };
    // 잠금 안에서 한 번 더 확인 (동시에 두 번 설정하는 경우 방지)
    await store.updateAuthConfig((config) => {
      if (config.localAdmins.length > 0) throw Object.assign(new Error("처음 설정은 이미 끝났어요"), { status: 409 });
      config.localAdmins.push(admin);
    }, username);
    store.clearSetupToken();
    audit("setup.completed", { username, ip: req.ip });

    const user = buildLocalAdminUser(admin);
    await establishSession(req, user);
    res.json({ user: toPublicUser(user) });
  } catch (e) {
    next(e);
  }
});

// ------------------------------------------
// 로컬 관리자 로그인 (break-glass)
//   1단계: 아이디 + 비밀번호  →  2단계가 필요하면 mfaRequired 응답
//   2단계: /local/mfa/verify (등록된 계정) 또는 /local/mfa/enroll (필수인데 아직 등록 전)
// ------------------------------------------
router.post("/local/login", authLimiter, async (req, res, next) => {
  try {
    const body = req.body || {};
    const config = store.readAuthConfig();
    if (!config.localLoginEnabled) return res.status(403).json({ error: "관리자 계정 로그인이 꺼져 있어요" });

    const username = store.str(body.username).slice(0, 128);
    if (await loginThrottle.isLocked(req.ip, username)) {
      audit("local.login.locked", { username, ip: req.ip }, req);
      return res.status(429).json({ error: "여러 번 틀렸어요. 잠시 뒤에 다시 해 보세요." });
    }

    const admin = findLocalAdmin(config, username);
    const ok = admin
      ? await verifyPassword(String(body.password || ""), admin.passwordHash)
      : (await verifyPassword(String(body.password || ""), await getDummyHash()), false);

    if (!ok) {
      const count = await loginThrottle.recordFailure(req.ip, username);
      audit("local.login.failed", { username, ip: req.ip, count }, req);
      return res.status(401).json({ error: "아이디나 비밀번호가 맞지 않아요" });
    }

    // 비밀번호가 맞은 뒤에만 알려 준다 (계정이 있는지 떠보는 데 쓰이지 않게)
    if (admin.disabled) {
      audit("local.login.denied", { username: admin.username, ip: req.ip, reason: "disabled" }, req);
      return res.status(403).json({ error: "이 계정은 잠겨 있어요. 회사 관리자에게 문의해 주세요." });
    }

    // 사무실 밖에서는 주인이 "밖에서도 쓰기" 를 켜 준 사람만 들어온다 (해곰 Pro 의 단계가 이 사람 수를 센다).
    //   켜 달라는 요청을 남겨 둔다 — 주인이 설정 › 직원에서 본다.
    if (req.haegomOutside && !accounts.outsideAllowed(admin) && require("../system/outsideAccess").seatLimited()) {
      if (!admin.outsideRequestedAt) {
        await store
          .updateAuthConfig((draft) => {
            const me = accounts.findAccount(draft, admin.username);
            if (me && !me.outsideRequestedAt) me.outsideRequestedAt = new Date().toISOString();
          }, admin.username)
          .catch(() => {});
      }
      audit("local.login.denied", { username: admin.username, ip: req.ip, reason: "outside_not_allowed" }, req);
      return res.status(403).json({
        code: "outside_not_allowed",
        error: "사무실 밖에서 쓰려면 주인님이 켜 줘야 해요. 주인님께 요청을 남겨 뒀어요.",
      });
    }

    const step = mfa.localNextStep(admin, config.mfa);
    // 사무실 밖(회사.haegom.com)에서는 등록한 기기만 들어온다 (auth/devices.js). 인증 앱을 쓰는 사람은 6자리로도 들어온다.
    //   밖에서 새 기기를 그냥 받으면, 비밀번호만 훔친 사람이 들어온다. 등록해 달라는 요청을 남겨 둔다 — 관리자가 설정 › 구성원에서 본다.
    if (req.haegomOutside && step !== "verify" && !devices.match(req, admin)) {
      if (!admin.deviceRequestedAt) {
        await store
          .updateAuthConfig((draft) => {
            const me = accounts.findAccount(draft, admin.username);
            if (me && !me.deviceRequestedAt) me.deviceRequestedAt = new Date().toISOString();
          }, admin.username)
          .catch(() => {});
      }
      audit("local.login.denied", { username: admin.username, ip: req.ip, reason: "outside_unknown_device" }, req);
      return res.status(403).json({
        code: "device_needed_outside",
        error: "이 기기는 아직 등록되지 않았어요. 사무실 밖에서는 등록한 기기에서만 들어올 수 있어요.",
        hint: "관리자에게 기기 등록을 요청해 뒀어요. 관리자가 보내 주는 등록 링크를 이 기기에서 열면 돼요. 이미 들어와 있는 다른 기기가 있으면 내 계정 › 내 기기에서 직접 추가할 수도 있어요.",
      });
    }
    if (step !== "none") {
      await startMfaPending(req, { username: admin.username, step });
      audit("local.login.mfa.pending", { username: admin.username, ip: req.ip, step });
      return res.json({
        mfaRequired: true,
        step,
        username: admin.username,
        recoveryAvailable: step === "verify" && ((admin.mfa && admin.mfa.recoveryCodes) || []).some((c) => !c.usedAt),
      });
    }

    await loginThrottle.clear(req.ip, username);
    const user = buildLocalAdminUser(admin);
    await establishSession(req, user);
    await keepDevice(req, res, admin.username, "login");
    audit("local.login.ok", { username: admin.username, ip: req.ip });
    res.json({ user: toPublicUser(user) });
  } catch (e) {
    next(e);
  }
});

// 2단계: 인증 앱 코드 또는 복구 코드
router.post("/local/mfa/verify", authLimiter, async (req, res, next) => {
  try {
    const pending = readMfaPending(req, "verify");
    if (!pending) return res.status(410).json({ error: "로그인 시간이 지났어요. 처음부터 다시 해 주세요.", code: "mfa_expired" });

    if (await loginThrottle.isLocked(req.ip, pending.username)) {
      audit("local.mfa.locked", { username: pending.username, ip: req.ip }, req);
      return res.status(429).json({ error: "여러 번 틀렸어요. 잠시 뒤에 다시 해 보세요." });
    }

    const config = store.readAuthConfig();
    const admin = findLocalAdmin(config, pending.username);
    if (!admin || !mfa.isEnrolled(admin)) return res.status(410).json({ error: "로그인 시간이 지났어요. 처음부터 다시 해 주세요.", code: "mfa_expired" });

    const input = String((req.body || {}).code || "");
    const step = totp.verifyCode(admin.mfa.secret, input);
    // RFC 6238 §5.2 — 이미 쓴 타임스텝은 물론 그보다 이전 코드도 인정하지 않는다 (재생 공격 방지)
    const lastUsed = typeof admin.mfa.lastUsedStep === "number" ? admin.mfa.lastUsedStep : -Infinity;
    let method = null;

    if (step !== null && step > lastUsed) {
      method = "totp";
    } else if (step === null && totp.findRecoveryCode(admin.mfa.recoveryCodes, input) !== -1) {
      method = "recovery";
    }

    if (!method) {
      const count = await loginThrottle.recordFailure(req.ip, pending.username);
      audit("local.mfa.failed", { username: pending.username, ip: req.ip, count, reused: step !== null }, req);
      return res.status(401).json({ error: step !== null ? "That code was already used. Wait for the next one." : "Invalid code" });
    }

    // 같은 코드 재사용 차단 / 복구 코드 1회용 처리
    let remaining = null;
    await store.updateAuthConfig((draft) => {
      const target = findLocalAdmin(draft, pending.username);
      if (!target || !target.mfa) return;
      if (method === "totp") {
        target.mfa.lastUsedStep = step;
      } else {
        const index = totp.findRecoveryCode(target.mfa.recoveryCodes, input);
        if (index === -1) throw Object.assign(new Error("코드가 맞지 않아요"), { status: 401 });
        target.mfa.recoveryCodes[index].usedAt = new Date().toISOString();
        remaining = target.mfa.recoveryCodes.filter((c) => !c.usedAt).length;
      }
    }, pending.username);

    await loginThrottle.clear(req.ip, pending.username);
    const user = buildLocalAdminUser(admin);
    user.mfa = { verified: true, method };
    await establishSession(req, user);
    await keepDevice(req, res, admin.username, "mfa"); // 인증 앱을 통과한 기기는 등록해 둔다
    audit(method === "recovery" ? "local.mfa.recovery.used" : "local.mfa.ok", { username: admin.username, ip: req.ip, remaining });
    res.json({ user: toPublicUser(user), method, recoveryCodesRemaining: remaining });
  } catch (e) {
    next(e);
  }
});

// 2단계(등록): MFA 가 필수인데 아직 인증 앱을 등록하지 않은 계정
router.get("/local/mfa/enroll", authLimiter, (req, res) => {
  const pending = readMfaPending(req, "enroll");
  if (!pending) return res.status(410).json({ error: "로그인 시간이 지났어요. 처음부터 다시 해 주세요.", code: "mfa_expired" });

  const enrollment = buildEnrollment(pending.username);
  req.session.mfaPending = { ...pending, secret: enrollment.secret };
  // 인증 앱에 손으로 넣을 수 있게 시크릿도 함께 준다 (아직 DB 에 저장되지 않은 값)
  req.session.save(() => res.json(enrollment));
});

router.post("/local/mfa/enroll", authLimiter, async (req, res, next) => {
  try {
    const pending = readMfaPending(req, "enroll");
    if (!pending || !pending.secret) return res.status(410).json({ error: "로그인 시간이 지났어요. 처음부터 다시 해 주세요.", code: "mfa_expired" });

    const step = totp.verifyCode(pending.secret, (req.body || {}).code);
    if (step === null) {
      const count = await loginThrottle.recordFailure(req.ip, pending.username);
      audit("local.mfa.enroll.failed", { username: pending.username, ip: req.ip, count }, req);
      return res.status(401).json({ error: "코드가 맞지 않아요. 휴대폰 시간을 확인하고 다음 코드를 입력해 주세요." });
    }

    const { codes, hashes } = totp.generateRecoveryCodes();
    await store.updateAuthConfig((draft) => {
      const target = findLocalAdmin(draft, pending.username);
      if (!target) throw Object.assign(new Error("관리자 계정을 찾을 수 없어요"), { status: 404 });
      target.mfa = { secret: pending.secret, enrolledAt: new Date().toISOString(), lastUsedStep: step, recoveryCodes: hashes };
    }, pending.username);

    await loginThrottle.clear(req.ip, pending.username);
    const admin = findLocalAdmin(store.readAuthConfig(), pending.username);
    const user = buildLocalAdminUser(admin);
    user.mfa = { verified: true, method: "totp" };
    await establishSession(req, user);
    await keepDevice(req, res, admin.username, "mfa");
    audit("local.mfa.enrolled", { username: admin.username, ip: req.ip });
    res.json({ user: toPublicUser(user), recoveryCodes: codes });
  } catch (e) {
    next(e);
  }
});

// 로그인 중단 (2단계 화면에서 "취소")
router.post("/local/mfa/cancel", (req, res) => {
  if (!req.session || !req.session.mfaPending) return res.json({ success: true });
  req.session.destroy(() => {
    res.clearCookie(SESSION_COOKIE_NAME, { httpOnly: true, sameSite: "lax" });
    res.json({ success: true });
  });
});

// ------------------------------------------
// 본인 2단계 인증 관리 (로그인한 로컬 계정)
//   시크릿은 관리자에게도 보이지 않는다 — 본인만 등록·해제할 수 있다.
// ------------------------------------------
function requireLocalAccount(req, res, next) {
  if (!req.user) return res.status(401).json({ error: "unauthenticated" });
  if (req.user.authType !== "local") {
    return res.status(400).json({ error: "여기는 해곰 계정용이에요. 회사 계정(SSO)은 회사 로그인 시스템에서 바꿔요." });
  }
  next();
}

router.get("/mfa/status", requireAuth, requireLocalAccount, (req, res) => {
  const config = store.readAuthConfig();
  const admin = findLocalAdmin(config, req.user.username);
  res.json({ ...mfa.localStatus(admin, config.mfa), verifiedThisSession: Boolean(req.user.mfa && req.user.mfa.verified) });
});

router.post("/mfa/enroll/start", authLimiter, requireAuth, requireLocalAccount, (req, res) => {
  const config = store.readAuthConfig();
  const admin = findLocalAdmin(config, req.user.username);
  if (mfa.isEnrolled(admin)) return res.status(409).json({ error: "이 계정은 2단계 인증이 이미 켜져 있어요" });

  const enrollment = buildEnrollment(req.user.username);
  req.session.mfaEnroll = { secret: enrollment.secret, createdAt: Date.now() };
  req.session.save(() => res.json(enrollment));
});

router.post("/mfa/enroll/confirm", authLimiter, requireAuth, requireLocalAccount, async (req, res, next) => {
  try {
    const enroll = req.session.mfaEnroll;
    if (!enroll || Date.now() - enroll.createdAt > mfa.PENDING_TTL_MS) {
      return res.status(410).json({ error: "설정 시간이 지났어요. 처음부터 다시 해 주세요.", code: "enroll_expired" });
    }
    const step = totp.verifyCode(enroll.secret, (req.body || {}).code);
    if (step === null) {
      audit("local.mfa.enroll.failed", { username: req.user.username, ip: req.ip }, req);
      return res.status(401).json({ error: "코드가 맞지 않아요. 휴대폰 시간을 확인하고 다음 코드를 입력해 주세요." });
    }

    const { codes, hashes } = totp.generateRecoveryCodes();
    await store.updateAuthConfig((draft) => {
      const target = findLocalAdmin(draft, req.user.username);
      if (!target) throw Object.assign(new Error("관리자 계정을 찾을 수 없어요"), { status: 404 });
      if (mfa.isEnrolled(target)) throw Object.assign(new Error("이 계정은 2단계 인증이 이미 켜져 있어요"), { status: 409 });
      target.mfa = { secret: enroll.secret, enrolledAt: new Date().toISOString(), lastUsedStep: step, recoveryCodes: hashes };
    }, req.user.username);

    delete req.session.mfaEnroll;
    req.user.mfa = { verified: true, method: "totp" };
    if (req.session.user) req.session.user.mfa = { verified: true, method: "totp" };
    audit("local.mfa.enrolled", { username: req.user.username, ip: req.ip });

    const config = store.readAuthConfig();
    req.session.save(() => res.json({ ...mfa.localStatus(findLocalAdmin(config, req.user.username), config.mfa), recoveryCodes: codes }));
  } catch (e) {
    next(e);
  }
});

// 복구 코드 재발급 — 현재 인증 앱 코드를 확인한다 (이전 복구 코드는 모두 무효)
router.post("/mfa/recovery-codes", authLimiter, requireAuth, requireLocalAccount, async (req, res, next) => {
  try {
    const config = store.readAuthConfig();
    const admin = findLocalAdmin(config, req.user.username);
    if (!mfa.isEnrolled(admin)) return res.status(409).json({ error: "이 계정은 2단계 인증이 꺼져 있어요" });
    if (totp.verifyCode(admin.mfa.secret, (req.body || {}).code) === null) {
      audit("local.mfa.failed", { username: req.user.username, ip: req.ip, action: "recovery-codes" }, req);
      return res.status(401).json({ error: "코드가 맞지 않아요" });
    }

    const { codes, hashes } = totp.generateRecoveryCodes();
    await store.updateAuthConfig((draft) => {
      const target = findLocalAdmin(draft, req.user.username);
      if (!target || !target.mfa) throw Object.assign(new Error("이 계정은 2단계 인증이 꺼져 있어요"), { status: 409 });
      target.mfa.recoveryCodes = hashes;
    }, req.user.username);
    audit("local.mfa.recovery.regenerated", { username: req.user.username, ip: req.ip });

    const after = store.readAuthConfig();
    res.json({ ...mfa.localStatus(findLocalAdmin(after, req.user.username), after.mfa), recoveryCodes: codes });
  } catch (e) {
    next(e);
  }
});

// 본인 해제 — 정책이 "필수" 면 끌 수 없다
router.post("/mfa/disable", authLimiter, requireAuth, requireLocalAccount, async (req, res, next) => {
  try {
    const config = store.readAuthConfig();
    const admin = findLocalAdmin(config, req.user.username);
    if (!mfa.isEnrolled(admin)) return res.status(409).json({ error: "2단계 인증이 이미 꺼져 있어요" });
    if (mfa.localRequired(config.mfa)) {
      return res.status(403).json({ error: "정책상 2단계 인증이 필수라 끌 수 없어요" });
    }
    if (!(await verifyPassword(String((req.body || {}).password || ""), admin.passwordHash))) {
      audit("local.mfa.disable.failed", { username: req.user.username, ip: req.ip }, req);
      return res.status(401).json({ error: "비밀번호가 맞지 않아요" });
    }
    if (totp.verifyCode(admin.mfa.secret, (req.body || {}).code) === null) {
      audit("local.mfa.disable.failed", { username: req.user.username, ip: req.ip }, req);
      return res.status(401).json({ error: "코드가 맞지 않아요" });
    }

    await store.updateAuthConfig((draft) => {
      const target = findLocalAdmin(draft, req.user.username);
      if (target) delete target.mfa;
    }, req.user.username);

    req.user.mfa = { verified: false, method: null };
    if (req.session.user) req.session.user.mfa = { verified: false, method: null };
    audit("local.mfa.disabled", { username: req.user.username, ip: req.ip });

    const after = store.readAuthConfig();
    req.session.save(() => res.json(mfa.localStatus(findLocalAdmin(after, req.user.username), after.mfa)));
  } catch (e) {
    next(e);
  }
});

// ------------------------------------------
// 초대 · 비밀번호 재설정 링크 (로그인하지 않은 사람이 연다)
//   링크는 한 번만 쓸 수 있고, 값은 서버에 해시로만 있다 (auth/accounts.js).
//   없는 링크 · 지난 링크 · 이미 쓴 링크는 구별하지 않고 같은 답을 준다.
// ------------------------------------------
const INVITE_GONE = { error: "이 링크는 쓸 수 없어요. 이미 썼거나 기간이 지났어요. 회사 관리자에게 새 링크를 부탁해 주세요.", code: "invite_gone" };

router.get("/invite/:token", authLimiter, (req, res) => {
  const config = store.readAuthConfig();
  const invite = accounts.findInviteByToken(config, req.params.token);
  if (!invite || invite.kind === "device" || !config.localLoginEnabled) return res.status(404).json(INVITE_GONE);
  const account = accounts.findAccount(config, invite.username);
  if (invite.kind === "reset" && (!account || account.disabled)) return res.status(404).json(INVITE_GONE);
  if (invite.kind === "invite" && account) return res.status(404).json(INVITE_GONE);
  const inviter = accounts.findAccount(config, invite.createdBy);
  res.json({
    kind: invite.kind,
    username: invite.username,
    displayName: invite.kind === "reset" ? account.displayName || "" : invite.displayName || "",
    rank: invite.kind === "invite" ? invite.rank : account.rank,
    invitedBy: inviter ? inviter.displayName || inviter.username : "",
    expiresAt: invite.expiresAt,
    // 밖 주소로 연 링크면 이 기기가 등록된다 — 화면이 미리 알려 준다
    registersDevice: Boolean(req.haegomOutside && devices.active()),
  });
});

router.post("/invite/:token", authLimiter, async (req, res, next) => {
  try {
    const body = req.body || {};
    const current = store.readAuthConfig();
    const found = accounts.findInviteByToken(current, req.params.token);
    if (!current.localLoginEnabled || !found || found.kind === "device") return res.status(404).json(INVITE_GONE);
    let deviceValue = null;

    const weak = validatePasswordStrength(body.password);
    if (weak) return res.status(400).json({ error: weak });
    const displayName = store.str(body.displayName).slice(0, 80);
    const passwordHash = await hashPassword(body.password);

    // 잠금 안에서 다시 찾고, 쓰는 순간 지운다 (같은 링크를 두 번 쓰지 못하게)
    const { result } = await store.updateAuthConfig((config) => {
      const invite = accounts.findInviteByToken(config, req.params.token);
      if (!invite) throw Object.assign(new Error(INVITE_GONE.error), { status: 404 });
      const existing = accounts.findAccount(config, invite.username);
      let account;
      if (invite.kind === "invite") {
        if (existing) throw Object.assign(new Error(INVITE_GONE.error), { status: 404 });
        account = {
          username: invite.username,
          displayName: displayName || invite.displayName || invite.username,
          email: /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(invite.username) ? invite.username.toLowerCase() : "",
          rank: invite.rank === "admin" ? "admin" : "member",
          passwordHash,
          createdAt: new Date().toISOString(),
          invitedBy: invite.createdBy || "",
        };
        config.localAdmins.push(account);
      } else {
        if (!existing || existing.disabled) throw Object.assign(new Error(INVITE_GONE.error), { status: 404 });
        account = existing;
        account.passwordHash = passwordHash;
        // 비밀번호를 다시 정한 이유는 대개 "잊었다" 또는 "누가 아는 것 같다" 이다 — 열려 있는 세션을 끊는다
        account.sessionsValidFrom = new Date().toISOString();
      }
      config.invites = config.invites.filter((i) => i.id !== invite.id);
      // 밖 주소로 링크를 연 기기는 그 사람의 기기로 등록한다 — 관리자가 그 사람에게 보낸 링크다 (auth/devices.js)
      if (req.haegomOutside && devices.active()) {
        try {
          deviceValue = devices.register(account, req, { via: invite.kind }).value;
        } catch (err) {
          if (!(err instanceof devices.DeviceError)) throw err; // 5대가 찼다 — 비밀번호는 바꾸고, 기기는 본인이 정리한다
        }
      }
      return { username: account.username, kind: invite.kind };
    }, "invite");
    if (deviceValue) devices.setCookie(res, deviceValue);
    // 새로 들어온 사람: 해곰 Pro 단계에 자리가 남아 있으면 밖에서도 쓰게 바로 켠다 (auth/outsideSeats.js)
    if (result.kind === "invite") {
      const auto = await require("./outsideSeats").autoAllow(result.username);
      if (auto.allowed) audit("people.outside.auto", { username: result.username });
    }

    const config = store.readAuthConfig();
    const account = accounts.findAccount(config, result.username);
    audit(result.kind === "invite" ? "invite.accepted" : "password.reset", { username: account.username, ip: req.ip, rank: account.rank });
    await loginThrottle.clear(req.ip, account.username);

    const step = mfa.localNextStep(account, config.mfa);
    if (step !== "none") {
      await startMfaPending(req, { username: account.username, step });
      return res.json({
        mfaRequired: true,
        step,
        username: account.username,
        recoveryAvailable: step === "verify" && ((account.mfa && account.mfa.recoveryCodes) || []).some((c) => !c.usedAt),
      });
    }
    const user = buildLocalAdminUser(account);
    await establishSession(req, user);
    res.json({ user: toPublicUser(user) });
  } catch (e) {
    if (e.status === 404) return res.status(404).json(INVITE_GONE);
    next(e);
  }
});

// ------------------------------------------
// 등록한 기기 (auth/devices.js) — 사무실 밖에서는 등록한 기기만 들어온다
//   GET    /devices            내 기기 목록
//   DELETE /devices/:id        기기 하나 끊기
//   POST   /devices/link       새 기기를 등록할 링크 · QR (10분, 한 번)
//   GET    /device/:token      링크가 살아 있는지 (로그인 없이)
//   POST   /device/:token      이 링크를 연 기기를 등록한다 (로그인 없이, 밖 주소에서만)
//     링크만으로 들어올 수는 없다 — 등록한 뒤에도 비밀번호로 로그인해야 한다.
// ------------------------------------------
const DEVICE_GONE = { error: "이 링크는 쓸 수 없어요. 이미 썼거나 시간이 지났어요. 새 링크를 만들어 주세요.", code: "device_link_gone" };

function devicesView(req) {
  const account = findLocalAdmin(store.readAuthConfig(), req.user.username);
  return { active: devices.active(), outsideUrl: devices.outsideUrl(), max: devices.MAX_DEVICES, days: devices.IDLE_DAYS, devices: account ? devices.view(account, req) : [] };
}

router.get("/devices", requireAuth, requireLocalAccount, (req, res) => res.json(devicesView(req)));

router.delete("/devices/:id", authLimiter, requireAuth, requireLocalAccount, async (req, res, next) => {
  try {
    let removed = false;
    await store.updateAuthConfig((draft) => {
      const me = findLocalAdmin(draft, req.user.username);
      if (me) removed = devices.remove(me, String(req.params.id));
    }, req.user.username);
    if (removed) audit("device.removed", { username: req.user.username, ip: req.ip });
    res.json(devicesView(req));
  } catch (e) {
    next(e);
  }
});

router.post("/devices/link", authLimiter, requireAuth, requireLocalAccount, async (req, res, next) => {
  try {
    const base = devices.outsideUrl();
    if (!base) return res.status(409).json({ error: "사무실 밖에서도 쓰기가 켜져 있을 때만 기기를 등록해요." });
    const { result } = await store.updateAuthConfig((draft) => {
      const me = findLocalAdmin(draft, req.user.username);
      if (!me) throw Object.assign(new Error("계정을 찾을 수 없어요"), { status: 404 });
      if (devices.alive(me).length >= devices.MAX_DEVICES) throw new devices.DeviceError(`기기는 ${devices.MAX_DEVICES}대까지 등록할 수 있어요. 안 쓰는 기기를 끊은 뒤 다시 해 주세요.`, "device_limit");
      return accounts.createInvite(draft, { kind: "device", username: me.username, createdBy: me.username, ttlMs: devices.SELF_LINK_TTL_MS });
    }, req.user.username);
    const link = `${base}/device/${result.token}`;
    let image = null;
    try {
      image = qr.toDataUrl(link, { moduleSize: 6, margin: 3 });
    } catch {
      image = null;
    }
    audit("device.link.created", { username: req.user.username, ip: req.ip, by: "self" });
    res.status(201).json({ link, qr: image, expiresAt: result.invite.expiresAt });
  } catch (e) {
    if (e instanceof devices.DeviceError) return res.status(409).json({ error: e.message, code: e.code });
    next(e);
  }
});

router.get("/device/:token", authLimiter, (req, res) => {
  const config = store.readAuthConfig();
  const invite = accounts.findInviteByToken(config, req.params.token);
  const account = invite && invite.kind === "device" ? accounts.findAccount(config, invite.username) : null;
  if (!account || account.disabled || !devices.active()) return res.status(404).json(DEVICE_GONE);
  res.json({ displayName: account.displayName || account.username, outside: Boolean(req.haegomOutside), outsideUrl: devices.outsideUrl(), label: devices.labelOf(req), expiresAt: invite.expiresAt });
});

router.post("/device/:token", authLimiter, async (req, res, next) => {
  try {
    if (!devices.active()) return res.status(404).json(DEVICE_GONE);
    // 쿠키는 주소마다 따로다 — 사무실 안 주소에서 등록해도 밖에서는 안 보인다
    if (!req.haegomOutside) return res.status(400).json({ error: "이 링크는 사무실 밖 주소에서 열어야 해요.", code: "device_wrong_address", outsideUrl: devices.outsideUrl() });
    let value = null;
    const { result } = await store.updateAuthConfig((draft) => {
      const invite = accounts.findInviteByToken(draft, req.params.token);
      const account = invite && invite.kind === "device" ? accounts.findAccount(draft, invite.username) : null;
      if (!account || account.disabled) throw Object.assign(new Error(DEVICE_GONE.error), { status: 404 });
      const made = devices.register(account, req, { via: invite.createdBy && invite.createdBy.toLowerCase() !== account.username.toLowerCase() ? "admin" : "link" });
      value = made.value;
      draft.invites = draft.invites.filter((i) => i.id !== invite.id);
      return { username: account.username, label: made.device.label };
    }, "device");
    devices.setCookie(res, value);
    audit("device.registered", { username: result.username, ip: req.ip, label: result.label });
    res.json({ registered: true, username: result.username, label: result.label });
  } catch (e) {
    if (e instanceof devices.DeviceError) return res.status(409).json({ error: e.message, code: e.code });
    if (e.status === 404) return res.status(404).json(DEVICE_GONE);
    next(e);
  }
});

// ------------------------------------------
// 본인 비밀번호 바꾸기 (지금 비밀번호를 알아야 한다)
//   다른 기기에 열려 있는 세션은 끊고, 지금 이 세션만 남긴다.
// ------------------------------------------
router.post("/password", authLimiter, requireAuth, requireLocalAccount, async (req, res, next) => {
  try {
    const body = req.body || {};
    const account = accounts.findAccount(store.readAuthConfig(), req.user.username);
    if (!account) return res.status(401).json({ error: "unauthenticated" });
    if (await loginThrottle.isLocked(req.ip, account.username)) {
      return res.status(429).json({ error: "여러 번 틀렸어요. 잠시 뒤에 다시 해 보세요." });
    }
    if (!(await verifyPassword(String(body.currentPassword || ""), account.passwordHash))) {
      const count = await loginThrottle.recordFailure(req.ip, account.username);
      audit("password.change.failed", { username: account.username, ip: req.ip, count }, req);
      return res.status(401).json({ error: "지금 비밀번호가 맞지 않아요" });
    }
    const weak = validatePasswordStrength(body.newPassword);
    if (weak) return res.status(400).json({ error: weak });
    if (body.newPassword === body.currentPassword) return res.status(400).json({ error: "지금 비밀번호와 다른 것으로 정해 주세요" });

    const passwordHash = await hashPassword(body.newPassword);
    const validFrom = Date.now();
    await store.updateAuthConfig((config) => {
      const target = accounts.findAccount(config, req.user.username);
      if (!target) throw Object.assign(new Error("계정을 찾을 수 없어요"), { status: 404 });
      target.passwordHash = passwordHash;
      target.sessionsValidFrom = new Date(validFrom).toISOString();
    }, req.user.username);

    req.session.user.loginAt = validFrom;
    audit("password.changed", { username: req.user.username, ip: req.ip });
    req.session.save(() => res.json({ success: true }));
  } catch (e) {
    next(e);
  }
});

// ------------------------------------------
// SSO 시작: IdP로 리다이렉트
// ------------------------------------------
router.get("/sso/:id/login", async (req, res) => {
  const config = store.readAuthConfig();
  const provider = findEnabledProvider(config, req.params.id);
  if (!provider) return redirectWithError(res, "sso_provider_not_found");

  const returnTo = sanitizeReturnTo(req.query.returnTo);
  const endpoints = store.providerEndpoints(provider, config.publicBaseUrl);

  try {
    if (provider.type === "oidc") {
      const { url, flow } = await oidc.startOidcLogin(provider, endpoints.redirectUri, {
        acrValues: mfa.oidcAcrValues(provider, config.mfa),
      });
      req.session.oidcFlow = { ...flow, returnTo };
      return req.session.save((err) => {
        if (err) return redirectWithError(res, "sso_failed");
        res.redirect(url);
      });
    }
    const url = await saml.startSamlLogin(provider, config.publicBaseUrl, returnTo, mfa.samlAuthnContext(provider, config.mfa));
    res.redirect(url);
  } catch (e) {
    console.error(`[Haegom][auth] SSO 시작 실패 (${provider.id}):`, e.message);
    redirectWithError(res, "sso_unavailable");
  }
});

// IdP 가 MFA 를 수행했는지 확인하고, 필수인데 아니면 로그인을 막는다
function applySsoMfa(provider, config, user, evidence) {
  const result = mfa.evaluateSso(provider, config.mfa, user.role, evidence, user.kind);
  user.mfa = { verified: result.satisfied, method: result.satisfied ? "idp" : null };
  return result;
}

// ------------------------------------------
// OIDC 콜백
// ------------------------------------------
router.get("/oidc/:id/callback", async (req, res) => {
  const config = store.readAuthConfig();
  const provider = findEnabledProvider(config, req.params.id);
  if (!provider || provider.type !== "oidc") return redirectWithError(res, "sso_provider_not_found");

  const flow = req.session.oidcFlow;
  delete req.session.oidcFlow;

  if (req.query.error) {
    audit("oidc.login.denied", { provider: provider.id, error: String(req.query.error) });
    return saveAndRedirectWithError(req, res, "sso_denied");
  }
  if (!flow || flow.providerId !== provider.id || Date.now() - flow.createdAt > OIDC_FLOW_TTL_MS) {
    return saveAndRedirectWithError(req, res, "sso_session_expired");
  }

  try {
    const endpoints = store.providerEndpoints(provider, config.publicBaseUrl);
    const query = req.originalUrl.includes("?") ? req.originalUrl.slice(req.originalUrl.indexOf("?")) : "";
    const { claims, idToken, acr, amr } = await oidc.finishOidcLogin(provider, endpoints.redirectUri, query, flow);
    const user = buildSsoUser(provider, claims.sub, (name) => claims[name]);

    const check = applySsoMfa(provider, config, user, { acr, amr });
    if (!check.ok) {
      audit("oidc.mfa.denied", { provider: provider.id, username: user.username, ip: req.ip, ...check.evidence }, req);
      return saveAndRedirectWithError(req, res, "mfa_required");
    }

    if (outsideSsoBlocked(req)) {
      audit("oidc.login.denied", { provider: provider.id, username: user.username, ip: req.ip, reason: "outside_not_allowed" }, req);
      return saveAndRedirectWithError(req, res, "outside_not_allowed");
    }
    await establishSession(req, user, { idToken });
    audit("oidc.login.ok", { provider: provider.id, username: user.username, role: user.role, kind: user.kind, externalReasons: user.externalReasons, mfa: check.satisfied, ip: req.ip });
    res.redirect(flow.returnTo || "/");
  } catch (e) {
    console.error(`[Haegom][auth] OIDC 콜백 처리 실패 (${provider.id}):`, e.message);
    audit("oidc.login.failed", { provider: provider.id, ip: req.ip, reason: e.message }, req);
    saveAndRedirectWithError(req, res, "sso_failed");
  }
});

// ------------------------------------------
// SAML ACS (IdP가 HTTP-POST로 응답 전달)
// ------------------------------------------
router.post("/saml/:id/acs", express.urlencoded({ extended: false, limit: "2mb" }), async (req, res) => {
  const config = store.readAuthConfig();
  const provider = findEnabledProvider(config, req.params.id);
  if (!provider || provider.type !== "saml") return redirectWithError(res, "sso_provider_not_found");

  try {
    const authnContext = mfa.samlAuthnContext(provider, config.mfa);
    const result = await saml.finishSamlLogin(provider, config.publicBaseUrl, req.body || {}, authnContext);
    if (!result) return res.redirect("/login");

    const user = buildSsoUser(provider, result.subject, result.getAttr);
    const check = applySsoMfa(provider, config, user, { authnContextClassRef: result.authnContextClassRef });
    if (!check.ok) {
      audit("saml.mfa.denied", { provider: provider.id, username: user.username, ip: req.ip, ...check.evidence }, req);
      return redirectWithError(res, "mfa_required");
    }

    if (outsideSsoBlocked(req)) {
      audit("saml.login.denied", { provider: provider.id, username: user.username, ip: req.ip, reason: "outside_not_allowed" }, req);
      return redirectWithError(res, "outside_not_allowed");
    }
    await establishSession(req, user);
    audit("saml.login.ok", { provider: provider.id, username: user.username, role: user.role, kind: user.kind, externalReasons: user.externalReasons, mfa: check.satisfied, ip: req.ip });
    res.redirect(sanitizeReturnTo(req.body && req.body.RelayState));
  } catch (e) {
    console.error(`[Haegom][auth] SAML 응답 검증 실패 (${provider.id}):`, e.message);
    audit("saml.login.failed", { provider: provider.id, ip: req.ip, reason: e.message }, req);
    redirectWithError(res, "sso_failed");
  }
});

router.get("/saml/:id/metadata", (req, res) => {
  const config = store.readAuthConfig();
  const provider = config.providers.find((p) => p.id === req.params.id && p.type === "saml");
  if (!provider) return res.status(404).send("Not found");
  try {
    // 로그인에 쓰는 것과 같은 설정으로 생성해야 SAML 인스턴스 캐시(InResponseTo 검증)가 유지된다
    res.type("application/xml").send(saml.generateSpMetadata(provider, config.publicBaseUrl, mfa.samlAuthnContext(provider, config.mfa)));
  } catch (e) {
    res.status(500).send("Failed to generate metadata");
  }
});

// ------------------------------------------
// 로그아웃
// ------------------------------------------
router.post("/logout", async (req, res) => {
  const user = req.session && req.session.user;
  const idToken = req.session && req.session.idToken;
  let redirectTo = "/login";

  if (user && user.authType === "oidc") {
    const config = store.readAuthConfig();
    const provider = config.providers.find((p) => p.id === user.providerId);
    if (provider) {
      const endpoints = store.providerEndpoints(provider, config.publicBaseUrl);
      redirectTo = (await oidc.buildOidcLogoutUrl(provider, idToken, endpoints.postLogoutRedirectUri)) || redirectTo;
    }
  }
  if (user) audit("logout", { username: user.username, provider: user.providerId });

  req.session.destroy(() => {
    res.clearCookie(SESSION_COOKIE_NAME, { httpOnly: true, sameSite: "lax" });
    res.json({ redirectTo });
  });
});

module.exports = router;
