// ==========================================
// OIDC (Authorization Code + PKCE) — openid-client v6
// Keycloak, Microsoft Entra ID, Okta, Google Workspace 등 표준 OIDC IdP 대응
// ==========================================

let clientModulePromise = null;
function loadClient() {
  // openid-client v6는 ESM 전용이라 CommonJS에서는 dynamic import 사용
  if (!clientModulePromise) clientModulePromise = import("openid-client");
  return clientModulePromise;
}

const configCache = new Map();

async function getOidcConfiguration(provider) {
  const client = await loadClient();
  const { issuer, clientId, clientSecret, allowInsecureRequests } = provider.oidc;
  const fingerprint = JSON.stringify([issuer, clientId, clientSecret, allowInsecureRequests]);

  const cached = configCache.get(provider.id);
  if (cached && cached.fingerprint === fingerprint) return cached.promise;

  const options = allowInsecureRequests ? { execute: [client.allowInsecureRequests] } : undefined;
  const clientAuth = clientSecret ? undefined : client.None();
  const promise = client.discovery(new URL(issuer), clientId, clientSecret || undefined, clientAuth, options);

  configCache.set(provider.id, { fingerprint, promise });
  promise.catch(() => configCache.delete(provider.id));
  return promise;
}

function invalidateOidcConfiguration(providerId) {
  configCache.delete(providerId);
}

/**
 * @param options.acrValues 비어 있지 않으면 IdP 에 해당 인증 강도(보통 MFA)를 요청한다.
 *        OIDC 규격상 acr_values 는 "요청"이므로, 실제 수행 여부는 콜백에서 acr/amr 로 검증한다.
 */
async function startOidcLogin(provider, redirectUri, options) {
  const client = await loadClient();
  const config = await getOidcConfiguration(provider);

  const codeVerifier = client.randomPKCECodeVerifier();
  const codeChallenge = await client.calculatePKCECodeChallenge(codeVerifier);
  const state = client.randomState();
  const nonce = client.randomNonce();

  const parameters = {
    redirect_uri: redirectUri,
    scope: provider.oidc.scopes,
    code_challenge: codeChallenge,
    code_challenge_method: "S256",
    state,
    nonce,
  };
  const acrValues = options && options.acrValues;
  if (acrValues) parameters.acr_values = acrValues;

  const url = client.buildAuthorizationUrl(config, parameters);

  return { url: url.href, flow: { providerId: provider.id, state, nonce, codeVerifier, createdAt: Date.now() } };
}

/**
 * @param callbackQuery 콜백 요청의 query string (예: "?code=...&state=...")
 */
async function finishOidcLogin(provider, redirectUri, callbackQuery, flow) {
  const client = await loadClient();
  const config = await getOidcConfiguration(provider);

  // 프록시 뒤에서도 등록된 redirect_uri와 정확히 일치하도록 URL을 재구성
  const currentUrl = new URL(redirectUri);
  currentUrl.search = callbackQuery;

  const tokens = await client.authorizationCodeGrant(config, currentUrl, {
    pkceCodeVerifier: flow.codeVerifier,
    expectedState: flow.state,
    expectedNonce: flow.nonce,
    idTokenExpected: true,
  });

  let claims = tokens.claims() || {};
  const groupsClaim = provider.claims && provider.claims.groups;
  const guestClaim = provider.external && provider.external.mode === "mixed" ? provider.external.guestClaim : "";
  const needsUserInfo =
    (groupsClaim && claims[groupsClaim] === undefined) ||
    (provider.claims.email && claims[provider.claims.email] === undefined) ||
    (guestClaim && claims[guestClaim] === undefined);

  // 그룹/이메일이 ID 토큰에 없으면 UserInfo 엔드포인트에서 보강
  if (needsUserInfo && tokens.access_token && config.serverMetadata().userinfo_endpoint) {
    try {
      const userInfo = await client.fetchUserInfo(config, tokens.access_token, claims.sub);
      claims = { ...userInfo, ...claims };
    } catch (e) {
      console.warn(`[Haegom][auth] UserInfo 조회 실패 (${provider.id}):`, e.message);
    }
  }

  // MFA 검증용 — acr/amr 은 ID 토큰의 값만 인정한다 (UserInfo 로 보강된 값은 인증 강도의 근거가 아니다)
  const idTokenClaims = tokens.claims() || {};
  return { claims, idToken: tokens.id_token, acr: idTokenClaims.acr, amr: idTokenClaims.amr };
}

async function buildOidcLogoutUrl(provider, idToken, postLogoutRedirectUri) {
  try {
    const client = await loadClient();
    const config = await getOidcConfiguration(provider);
    if (!config.serverMetadata().end_session_endpoint) return null;
    const params = { post_logout_redirect_uri: postLogoutRedirectUri };
    if (idToken) params.id_token_hint = idToken;
    return client.buildEndSessionUrl(config, params).href;
  } catch (e) {
    return null;
  }
}

async function testOidcProvider(provider) {
  invalidateOidcConfiguration(provider.id);
  const config = await getOidcConfiguration(provider);
  const meta = config.serverMetadata();
  invalidateOidcConfiguration(provider.id);
  return {
    issuer: meta.issuer,
    authorizationEndpoint: meta.authorization_endpoint,
    tokenEndpoint: meta.token_endpoint,
    userinfoEndpoint: meta.userinfo_endpoint || null,
    endSessionEndpoint: meta.end_session_endpoint || null,
    supportsPkceS256: (meta.code_challenge_methods_supported || []).includes("S256"),
  };
}

module.exports = { startOidcLogin, finishOidcLogin, buildOidcLogoutUrl, testOidcProvider, invalidateOidcConfiguration };
