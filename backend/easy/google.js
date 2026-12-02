// ==========================================
// "Google 로 로그인" — Gmail · 캘린더를 버튼 한 번으로 연결 (/api/admin/easy/google/*)
//   GET /status    연결할 수 있는 상태인지, 이미 연결했는지
//   GET /start     Google 동의 화면으로 보낸다 (state + PKCE 를 세션에 적어 둔다)
//   GET /callback  Google 이 돌려보낸 code 를 토큰으로 바꾸고, 연결(integration)을 만들거나 고친다
//
//   OAuth 앱 정보는 환경 변수 GOOGLE_OAUTH_CLIENT_ID / GOOGLE_OAUTH_CLIENT_SECRET.
//   Google 에 등록할 리디렉션 주소: <Public base URL>/api/admin/easy/google/callback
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

const AUTH_URL = process.env.GOOGLE_AUTH_URL || "https://accounts.google.com/o/oauth2/v2/auth";
const GMAIL_BASE = (process.env.GOOGLE_GMAIL_BASE || "https://gmail.googleapis.com").replace(/\/+$/, "");
const FLOW_TTL_MS = 10 * 60 * 1000;

function record(req, event, detail, outcome = "ok") {
  return audit.record({ event, req, outcome, detail: detail || {} }).catch(() => {});
}

function redirectUri() {
  const base = String(authStore.readAuthConfig().publicBaseUrl || "").replace(/\/+$/, "");
  return `${base}/api/admin/easy/google/callback`;
}

// 돌아갈 곳: 같은 사이트 안의 경로만 (열린 리디렉션 방지)
function safeReturnTo(value) {
  const v = typeof value === "string" ? value : "";
  if (!v.startsWith("/") || v.startsWith("//") || v.startsWith("/\\") || /[\r\n]/.test(v) || v.length > 300) return "/admin/easy/tools";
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

function createRouter() {
  const router = express.Router();

  router.get("/status", (req, res) => {
    const existing = mine(req.user);
    res.json({
      configured: Boolean(google.oauth.client()),
      connected: existing ? { id: existing.id, email: existing.config.email, enabled: existing.enabled !== false } : null,
    });
  });

  router.get("/start", (req, res) => {
    const returnTo = safeReturnTo(req.query.returnTo);
    const client = google.oauth.client();
    if (!client) return res.redirect(withParam(returnTo, "connect_error", "not_configured"));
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
      const saved = existing ? await integrationStore.updateIntegration(existing.id, input) : await integrationStore.createIntegration({ ...input, id: "google" });
      google._internals.tokenCache.clear();
      record(req, "easy.google.connect", { id: saved.id, email });
      res.redirect(withParam(returnTo, "connected", "google"));
    } catch (err) {
      console.warn("[Haegom][easy] Google 연결 실패:", err.message);
      fail("google", String(err.message || "").slice(0, 120));
    }
  });

  return router;
}

module.exports = { createRouter, _internals: { safeReturnTo, redirectUri } };
