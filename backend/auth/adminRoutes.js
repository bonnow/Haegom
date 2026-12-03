// ==========================================
// 관리자 인증 설정 API: /api/admin/auth/*  (admin 역할 필요)
// ==========================================
const express = require("express");
const store = require("./store");
const oidc = require("./oidc");
const saml = require("./saml");
const mfa = require("./mfa");
const accounts = require("./accounts");
const { requireOwner } = require("./middleware");
const { hashPassword, validatePasswordStrength } = require("./password");

const router = express.Router();
const USERNAME_RE = /^[a-zA-Z0-9._@-]{3,64}$/;

const securityAudit = require("../security/audit");

function audit(req, event, detail) {
  securityAudit.record({ event, req, detail: detail || {} }).catch(() => {});
}

function settingsView(config) {
  return {
    publicBaseUrl: config.publicBaseUrl,
    sessionTtlMinutes: config.sessionTtlMinutes,
    externalSessionTtlMinutes: config.externalSessionTtlMinutes,
    localLoginEnabled: config.localLoginEnabled,
    mfa: config.mfa,
    // 화면에서 "비워두면 이 값이 쓰인다" 고 안내하기 위한 기본값
    mfaDefaults: {
      oidcAcrValues: mfa.DEFAULT_OIDC_ACR_VALUES,
      acceptedAcr: mfa.DEFAULT_ACCEPTED_ACR,
      acceptedAmr: mfa.DEFAULT_ACCEPTED_AMR,
      samlAuthnContext: mfa.DEFAULT_SAML_AUTHN_CONTEXT,
    },
    providers: config.providers.map((p) => store.toAdminView(p, config.publicBaseUrl)),
    // 이 화면은 설정을 바꿀 수 있는 사람(주인 · 관리자)만 보여 준다. 직원은 쉬운 설정 › 직원 에서 다룬다
    localAdmins: config.localAdmins.filter((admin) => admin.rank !== "member").map((admin) => ({
      username: admin.username,
      rank: admin.rank,
      displayName: admin.displayName,
      email: admin.email || "",
      createdAt: admin.createdAt,
      // 시크릿·복구 코드는 관리자에게도 내려보내지 않는다 (상태만)
      mfa: mfa.localStatus(admin, config.mfa),
    })),
  };
}

// 로컬 로그인을 끈 상태에서 활성 SSO가 하나도 없으면 아무도 로그인할 수 없게 된다.
function assertNotLockedOut(config) {
  if (!config.localLoginEnabled && !config.providers.some((p) => p.enabled)) {
    throw new store.ValidationError(
      "관리자 계정 로그인을 끈 상태에서는 켜진 SSO 로그인 방식이 하나 이상 있어야 해요"
    );
  }
}

function invalidateCaches(providerId) {
  oidc.invalidateOidcConfiguration(providerId);
  saml.invalidateSaml(providerId);
}

router.get("/settings", (req, res) => {
  res.json(settingsView(store.readAuthConfig()));
});

router.put("/settings", async (req, res) => {
  const body = req.body || {};
  const { config } = await store.updateAuthConfig((config) => {
    if (body.publicBaseUrl !== undefined) {
      config.publicBaseUrl = store.requireHttpUrl(body.publicBaseUrl, "Public base URL");
    }
    if (body.sessionTtlMinutes !== undefined) {
      const ttl = Number(body.sessionTtlMinutes);
      if (!Number.isInteger(ttl) || ttl < 15 || ttl > 10080) {
        throw new store.ValidationError("로그인 유지 시간은 15분에서 10080분 사이여야 해요");
      }
      config.sessionTtlMinutes = ttl;
    }
    if (body.externalSessionTtlMinutes !== undefined) {
      const ttl = Number(body.externalSessionTtlMinutes);
      if (!Number.isInteger(ttl) || ttl < 15 || ttl > 1440) {
        throw new store.ValidationError("외부 사람의 로그인 유지 시간은 15분에서 1440분 사이여야 해요");
      }
      config.externalSessionTtlMinutes = ttl;
    }
    if (body.localLoginEnabled !== undefined) {
      config.localLoginEnabled = body.localLoginEnabled === true;
    }
    assertNotLockedOut(config);
  }, req.user.username);

  config.providers.forEach((p) => invalidateCaches(p.id));
  audit(req, "auth.settings.updated", {
    publicBaseUrl: config.publicBaseUrl,
    sessionTtlMinutes: config.sessionTtlMinutes,
    externalSessionTtlMinutes: config.externalSessionTtlMinutes,
    localLoginEnabled: config.localLoginEnabled,
  });
  res.json(settingsView(config));
});

// ------------------------------------------
// 2단계 인증 정책 (로컬 / SSO 따로)
// ------------------------------------------
router.put("/mfa", async (req, res) => {
  const { config } = await store.updateAuthConfig((config) => {
    config.mfa = mfa.normalizePolicyInput(req.body, config.mfa);
  }, req.user.username);

  // SSO 설정이 바뀌면 AuthnRequest 내용(RequestedAuthnContext)이 달라지므로 캐시를 버린다
  config.providers.forEach((p) => invalidateCaches(p.id));
  audit(req, "auth.mfa.policy.updated", { local: config.mfa.local.mode, sso: config.mfa.sso.mode, appliesTo: config.mfa.sso.appliesTo });
  res.json(settingsView(config));
});

// ------------------------------------------
// IdP CRUD
// ------------------------------------------
router.post("/providers", async (req, res) => {
  const { config, result: provider } = await store.updateAuthConfig((config) => {
    const provider = store.normalizeProvider(req.body);
    if (config.providers.some((p) => p.id === provider.id)) {
      throw new store.ValidationError(`로그인 방식 ID '${provider.id}' 은(는) 이미 있어요`);
    }
    config.providers.push(provider);
    return provider;
  }, req.user.username);
  audit(req, "auth.provider.created", { id: provider.id, type: provider.type, mfa: provider.mfa.mode });
  res.status(201).json(store.toAdminView(provider, config.publicBaseUrl));
});

router.put("/providers/:id", async (req, res) => {
  if (!store.readAuthConfig().providers.some((p) => p.id === req.params.id)) return res.status(404).json({ error: "로그인 방식을 찾을 수 없어요" });
  const { config, result: provider } = await store.updateAuthConfig((config) => {
    const index = config.providers.findIndex((p) => p.id === req.params.id);
    if (index === -1) throw Object.assign(new Error("로그인 방식을 찾을 수 없어요"), { status: 404 });
    const provider = store.normalizeProvider(req.body, config.providers[index]);
    config.providers[index] = provider;
    assertNotLockedOut(config);
    return provider;
  }, req.user.username);
  invalidateCaches(provider.id);
  audit(req, "auth.provider.updated", { id: provider.id, enabled: provider.enabled, mfa: provider.mfa.mode });
  res.json(store.toAdminView(provider, config.publicBaseUrl));
});

router.delete("/providers/:id", async (req, res) => {
  if (!store.readAuthConfig().providers.some((p) => p.id === req.params.id)) return res.status(404).json({ error: "로그인 방식을 찾을 수 없어요" });
  await store.updateAuthConfig((config) => {
    const before = config.providers.length;
    config.providers = config.providers.filter((p) => p.id !== req.params.id);
    if (config.providers.length === before) throw Object.assign(new Error("로그인 방식을 찾을 수 없어요"), { status: 404 });
    assertNotLockedOut(config);
  }, req.user.username);
  invalidateCaches(req.params.id);
  audit(req, "auth.provider.deleted", { id: req.params.id });
  res.json({ success: true });
});

// 저장 전 폼 값으로 연결 테스트 (기존 provider 수정 중이면 저장된 시크릿을 이어서 사용)
router.post("/providers/test", async (req, res) => {
  const body = req.body || {};
  const config = store.readAuthConfig();
  const existing = body.id ? config.providers.find((p) => p.id === body.id) : undefined;
  const draft = store.normalizeProvider({ ...body, id: body.id || "connection-test" }, existing);
  const probe = { ...draft, id: `test-${draft.id}` };

  try {
    if (probe.type === "oidc") {
      const result = await oidc.testOidcProvider(probe);
      return res.json({ ok: true, type: "oidc", result, mfa: { acrValues: mfa.oidcAcrValues(probe, config.mfa) || null } });
    }
    const authnContext = mfa.samlAuthnContext(probe, config.mfa);
    const result = saml.testSamlProvider(probe, config.publicBaseUrl, authnContext);
    return res.json({ ok: true, type: "saml", result, mfa: { authnContext } });
  } catch (e) {
    // Node fetch 는 "fetch failed" 만 주므로 원인(ENOTFOUND, 인증서 오류 등)을 덧붙인다
    const cause = e.cause ? e.cause.code || e.cause.message : "";
    const message = e.message === "fetch failed" && cause ? `Could not reach the issuer (${cause})` : e.message;
    return res.status(e.status || 502).json({ ok: false, error: message || "Connection test failed" });
  }
});

// ------------------------------------------
// 로컬 관리자 계정 (break-glass)
// ------------------------------------------
router.post("/local-admins", requireOwner, async (req, res) => {
  const body = req.body || {};
  const username = store.str(body.username);
  if (!USERNAME_RE.test(username)) {
    throw new store.ValidationError("아이디는 3~64자여야 해요 (영문, 숫자, . _ @ -)");
  }
  const weak = validatePasswordStrength(body.password);
  if (weak) throw new store.ValidationError(weak);
  const email = store.normalizeEmail(body.email);

  const passwordHash = await hashPassword(body.password);
  const { config } = await store.updateAuthConfig((config) => {
    if (config.localAdmins.some((a) => a.username.toLowerCase() === username.toLowerCase())) {
      throw new store.ValidationError(`관리자 계정 '${username}' 은(는) 이미 있어요`);
    }
    config.localAdmins.push({
      username,
      displayName: store.str(body.displayName) || username,
      email,
      rank: "admin",
      passwordHash,
      createdAt: new Date().toISOString(),
    });
  }, req.user.username);
  audit(req, "auth.localAdmin.created", { username });
  res.status(201).json(settingsView(config));
});

// 이름·이메일 수정 (비밀번호는 여기서 바꾸지 않는다)
router.put("/local-admins/:username", async (req, res) => {
  const body = req.body || {};
  const email = store.normalizeEmail(body.email);
  const displayName = store.str(body.displayName);
  const { config } = await store.updateAuthConfig((config) => {
    const admin = config.localAdmins.find((a) => a.username === req.params.username);
    if (!admin) throw Object.assign(new Error("관리자 계정을 찾을 수 없어요"), { status: 404 });
    if (admin.username !== req.user.username && !accounts.canManage(req.user.rank, admin.rank)) {
      throw Object.assign(new Error("이 계정은 주인만 바꿀 수 있어요"), { status: 403 });
    }
    admin.email = email;
    if (displayName) admin.displayName = displayName;
  }, req.user.username);
  audit(req, "auth.localAdmin.updated", { username: req.params.username, email });
  res.json(settingsView(config));
});

// 2단계 인증 초기화 — 인증 앱을 잃어버린 사람을 위해. 관리자는 시크릿을 볼 수 없고 지울 수만 있다.
// 정책이 "필수" 면 그 사람은 다음 로그인에서 다시 등록해야 한다.
router.delete("/local-admins/:username/mfa", async (req, res) => {
  const current = store.readAuthConfig();
  const target = current.localAdmins.find((a) => a.username === req.params.username);
  if (!target) return res.status(404).json({ error: "관리자 계정을 찾을 수 없어요" });
  if (!accounts.canManage(req.user.rank, target.rank)) return res.status(403).json({ error: "이 계정은 주인만 바꿀 수 있어요" });
  if (!mfa.isEnrolled(target)) return res.status(409).json({ error: "이 계정은 2단계 인증이 이미 꺼져 있어요" });

  const { config } = await store.updateAuthConfig((config) => {
    const admin = config.localAdmins.find((a) => a.username === req.params.username);
    if (!admin) throw Object.assign(new Error("관리자 계정을 찾을 수 없어요"), { status: 404 });
    delete admin.mfa;
    // 2단계 인증을 초기화한 이유는 대개 "그 계정을 누가 쓰고 있는지 모르겠다" 이다.
    // 그러면 이미 열려 있는 세션도 끊어야 의미가 있다 (attachUser 가 이 시각을 본다).
    admin.sessionsValidFrom = new Date().toISOString();
  }, req.user.username);
  audit(req, "auth.localAdmin.mfaReset", { username: req.params.username });
  res.json(settingsView(config));
});

router.delete("/local-admins/:username", requireOwner, async (req, res) => {
  const doomed = store.readAuthConfig().localAdmins.find((a) => a.username === req.params.username);
  if (!doomed) return res.status(404).json({ error: "관리자 계정을 찾을 수 없어요" });
  if (doomed.rank === "owner") return res.status(400).json({ error: "주인 계정은 지울 수 없어요" });
  const { config } = await store.updateAuthConfig((config) => {
    if (config.localAdmins.length <= 1) {
      throw new store.ValidationError("관리자 계정은 하나 이상 남아 있어야 해요");
    }
    const before = config.localAdmins.length;
    config.localAdmins = config.localAdmins.filter((a) => a.username !== req.params.username);
    if (config.localAdmins.length === before) throw Object.assign(new Error("관리자 계정을 찾을 수 없어요"), { status: 404 });
  }, req.user.username);
  audit(req, "auth.localAdmin.deleted", { username: req.params.username });
  res.json(settingsView(config));
});

module.exports = router;
