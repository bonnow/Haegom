// ==========================================
// "Google 로 로그인" — Gmail · 캘린더를 버튼 한 번으로 연결
//   사람마다 자기 것을 연결한다 (2026-12-10): /api/account/google/*  — 직원 누구나, 내 계정 화면에서
//   처음 켜기 화면은 예전 주소를 그대로 쓴다:  /api/admin/easy/google/status · /start
//   GET /status    연결할 수 있는 상태인지, 이미 연결했는지
//   GET /start     Google 동의 화면으로 보낸다 (state + PKCE 를 세션에 적어 둔다)
//   GET /callback  Google 이 돌려보낸 code 를 토큰으로 바꾸고, 내 연결(integration)을 만들거나 고친다
//   DELETE /       내 연결을 끊는다
//
//   OAuth 앱 정보는 환경 변수 GOOGLE_OAUTH_CLIENT_ID / GOOGLE_OAUTH_CLIENT_SECRET.
//   Google 에 등록할 리디렉션 주소는 하나다: <Public base URL>/api/account/google/callback
//   (Google 은 http 주소를 localhost / 127.0.0.1 에만 허용한다 — 다른 PC·휴대폰에서 접속해 연결하려면 https 가 필요하다)
// ==========================================
const crypto = require("crypto");
const express = require("express");
const audit = require("../security/audit");
const authStore = require("../auth/store");
const integrationStore = require("../integrations/store");
const { callJson } = require("../integrations/http");
const outboundContext = require("../security/outboundContext");
const google = require("../integrations/connectors/google");
const mailSetup = require("./mailSetup");

const AUTH_URL = process.env.GOOGLE_AUTH_URL || "https://accounts.google.com/o/oauth2/v2/auth";
const GMAIL_BASE = (process.env.GOOGLE_GMAIL_BASE || "https://gmail.googleapis.com").replace(/\/+$/, "");
const FLOW_TTL_MS = 10 * 60 * 1000;
const CALLBACK_PATH = "/api/account/google/callback";

function record(req, event, detail, outcome = "ok") {
  return audit.record({ event, req, outcome, detail: detail || {} }).catch(() => {});
}

function redirectUri() {
  const base = String(authStore.readAuthConfig().publicBaseUrl || "").replace(/\/+$/, "");
  return `${base}${CALLBACK_PATH}`;
}

// 지금 보고 있는 주소에서 연결할 수 있나 — Google 은 등록해 둔 주소로만 돌려보낸다.
// 사무실의 다른 기기(http://192.168.x.x:4747)에서 누르면 Google 이 "이 PC 의 주소" 로 돌려보내서 그 기기에서는 길을 잃는다.
function canConnectHere(req) {
  try {
    const base = new URL(authStore.readAuthConfig().publicBaseUrl);
    const here = String(req.hostname || "").toLowerCase();
    const local = (h) => h === "localhost" || h === "127.0.0.1" || h === "[::1]" || h === "::1";
    return here === base.hostname.toLowerCase() || (local(here) && local(base.hostname.toLowerCase()));
  } catch {
    return false;
  }
}

// 돌아갈 곳: 같은 사이트 안의 경로만 (열린 리디렉션 방지)
function safeReturnTo(value) {
  const v = typeof value === "string" ? value : "";
  if (!v.startsWith("/") || v.startsWith("//") || v.startsWith("/\\") || /[\r\n]/.test(v) || v.length > 300) return "/account";
  return v;
}

function withParam(path, key, value) {
  return `${path}${path.includes("?") ? "&" : "?"}${key}=${encodeURIComponent(value)}`;
}

function mine(user) {
  return integrationStore.listIntegrations().find((i) => i.type === "google" && i.config && i.config.ownerUsername === user.username) || null;
}

function sameText(a, b) {
  const x = Buffer.from(String(a || ""));
  const y = Buffer.from(String(b || ""));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

// Google 이 돌려준 오류를 까닭별로 나눈다 (화면의 문구는 frontend/src/portal/MailCard.jsx 의 ERRORS)
//   api_off   Google Cloud 프로젝트에서 Gmail API 를 켜지 않았다
//   client    클라이언트 ID · 보안 비밀이 맞지 않는다
//   redirect  돌아올 주소가 Google 에 등록한 것과 다르다
//   grant     받은 코드를 쓸 수 없다 (이미 썼거나 시간이 지났다) — 다시 누르면 된다
//   blocked   이 PC 의 나가는 주소 정책이 Google 을 막았다
function whyFailed(err) {
  const text = String((err && err.message) || "");
  if (/has not been used in project|is disabled|accessNotConfigured|SERVICE_DISABLED|API has not been (used|enabled)/i.test(text)) return "api_off";
  if (/invalid_client|unauthorized_client|client secret|deleted_client/i.test(text)) return "client";
  if (/redirect_uri_mismatch|redirect_uri/i.test(text)) return "redirect";
  if (/invalid_grant/i.test(text)) return "grant";
  if (/not allowed|allowlist|허용 목록|차단|blocked by/i.test(text)) return "blocked";
  return "google";
}

function createRouter() {
  const router = express.Router();

  router.get("/status", (req, res) => {
    const existing = mine(req.user);
    res.json({
      configured: Boolean(google.oauth.client()),
      // 이 기기에서 바로 연결할 수 있는지 (아니면 해곰이 깔린 PC 에서 하라고 안내한다)
      here: canConnectHere(req),
      // 회사가 다른 방식을 골랐으면 버튼을 보여 주지 않는다
      allowed: !["company_mail", "other_workspace"].includes(mailSetup.googleProblem("") || ""),
      connected: existing ? { id: existing.id, email: existing.config.email, enabled: existing.enabled !== false } : null,
    });
  });

  router.get("/start", (req, res) => {
    const returnTo = safeReturnTo(req.query.returnTo);
    const client = google.oauth.client();
    if (!client) return res.redirect(withParam(returnTo, "connect_error", "not_configured"));
    if (!canConnectHere(req)) return res.redirect(withParam(returnTo, "connect_error", "other_device"));
    const state = crypto.randomBytes(24).toString("base64url");
    const verifier = crypto.randomBytes(48).toString("base64url");
    req.session.googleFlow = { state, verifier, returnTo, createdAt: Date.now() };
    const params = new URLSearchParams({
      client_id: client.id,
      redirect_uri: redirectUri(),
      response_type: "code",
      scope: google.oauth.scopes.join(" "),
      // refresh token 을 받으려면 offline + consent (이미 동의한 계정은 consent 없이는 다시 주지 않는다)
      access_type: "offline",
      prompt: "consent",
      include_granted_scopes: "true",
      state,
      code_challenge: crypto.createHash("sha256").update(verifier).digest("base64url"),
      code_challenge_method: "S256",
    });
    req.session.save(() => res.redirect(`${AUTH_URL}?${params.toString()}`));
  });

  router.get("/callback", async (req, res) => {
    const flow = req.session.googleFlow;
    delete req.session.googleFlow;
    const returnTo = safeReturnTo(flow && flow.returnTo);
    const fail = (code, detail) => {
      record(req, "easy.google.connect", { error: code, detail: detail || "" }, "error");
      res.redirect(withParam(returnTo, "connect_error", code));
    };
    if (!flow || Date.now() - flow.createdAt > FLOW_TTL_MS) return fail("expired");
    if (!sameText(req.query.state, flow.state)) return fail("state");
    if (req.query.error) return fail(req.query.error === "access_denied" ? "denied" : "google", String(req.query.error).slice(0, 80));
    const code = typeof req.query.code === "string" ? req.query.code : "";
    const client = google.oauth.client();
    if (!code || !client) return fail("google");

    try {
      const { tokens, email } = await outboundContext.run({}, async () => {
        const { data } = await callJson(google.oauth.tokenUrl, {
          method: "POST",
          form: { client_id: client.id, client_secret: client.secret, code, code_verifier: flow.verifier, grant_type: "authorization_code", redirect_uri: redirectUri() },
          label: "Google",
          action: "sign-in",
        });
        const profile = await callJson(`${GMAIL_BASE}/gmail/v1/users/me/profile`, { headers: { Authorization: `Bearer ${data.access_token}` }, label: "Google", action: "profile" });
        return { tokens: data, email: profile.data && profile.data.emailAddress };
      });
      if (!email) return fail("google", "이메일 없음");
      // 회사가 정한 방식과 맞는지 — 회사 도메인의 계정만, 또는 회사가 다른 방식을 골랐으면 받지 않는다
      const problem = mailSetup.googleProblem(email);
      if (problem) return fail(problem, email.split("@")[1] || "");
      // 필요한 권한을 다 받았는지 — 동의 화면에서 체크를 빼면 일부만 온다
      const granted = String(tokens.scope || "").split(/\s+/);
      const missing = google.oauth.scopes.filter((s) => s.startsWith("https://") && !granted.includes(s));
      if (missing.length) return fail("scope", missing.join(" "));

      const existing = mine(req.user);
      // 이미 연결한 계정에 다시 동의하면 Google 이 refresh token 을 안 줄 때가 있다 — 그때는 쓰던 것을 그대로 둔다
      if (!tokens.refresh_token && !existing) return fail("no_refresh");
      const input = {
        type: "google",
        name: `Google (${email})`,
        enabled: true,
        config: { email, ownerUsername: req.user.username },
        secrets: tokens.refresh_token ? { refreshToken: tokens.refresh_token } : {},
      };
      // 사람마다 하나씩 — 이름표에 누구 것인지 넣어 둔다 (관리자의 연결 목록에서 구분된다)
      const saved = existing ? await integrationStore.updateIntegration(existing.id, input) : await integrationStore.createIntegration({ ...input, id: `google-${req.user.username}` });
      google._internals.tokenCache.clear();
      record(req, "easy.google.connect", { id: saved.id, email });
      res.redirect(withParam(returnTo, "connected", "google"));
    } catch (err) {
      console.warn("[Haegom][easy] Google 연결 실패:", err.message);
      // "잠시 뒤에 다시" 로 뭉뚱그리면 고칠 수 없다 — 우리 쪽 설정이 틀린 것은 무엇이 틀렸는지 말한다
      fail(whyFailed(err), String(err.message || "").slice(0, 200));
    }
  });

  // 내 연결 끊기 — 저장해 둔 로그인 토큰도 같이 지워진다
  router.delete("/", async (req, res) => {
    const existing = mine(req.user);
    if (!existing) return res.json({ success: true });
    try {
      await integrationStore.deleteIntegration(existing.id);
      google._internals.tokenCache.clear();
      record(req, "easy.google.disconnect", { id: existing.id });
      res.json({ success: true });
    } catch (err) {
      res.status(500).json({ error: "연결을 끊지 못했어요" });
    }
  });

  return router;
}

// 내보낼 때 — 그 사람의 Google 연결을 지운다
async function removeOf(username) {
  for (const i of integrationStore.listIntegrations()) {
    if (i.type === "google" && i.config && i.config.ownerUsername === username) await integrationStore.deleteIntegration(i.id);
  }
  google._internals.tokenCache.clear();
}

module.exports = { whyFailed, createRouter, removeOf, CALLBACK_PATH, _internals: { safeReturnTo, redirectUri, canConnectHere } };
