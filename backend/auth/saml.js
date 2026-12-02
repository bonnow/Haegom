// ==========================================
// SAML 2.0 (SP-initiated, HTTP-POST binding) — @node-saml/node-saml
// ADFS, Entra ID(SAML), Okta, 국내 SSO 솔루션(SAML 지원 시) 대응
// ==========================================
const crypto = require("crypto");
const { SAML } = require("@node-saml/node-saml");
const { providerEndpoints } = require("./store");

// InResponseTo 검증용 요청 ID 캐시가 SAML 인스턴스에 있으므로 provider별로 인스턴스를 재사용해야 한다.
const samlCache = new Map();

/**
 * @param authnContext 비어 있지 않으면 AuthnRequest 에 RequestedAuthnContext 로 넣어 IdP 에 MFA 를 요구한다.
 */
function getSaml(provider, publicBaseUrl, authnContext) {
  const endpoints = providerEndpoints(provider, publicBaseUrl);
  const requested = Array.isArray(authnContext) ? authnContext.filter(Boolean) : [];
  const fingerprint = JSON.stringify([provider.saml, endpoints.acsUrl, endpoints.spEntityId, requested]);
  const cached = samlCache.get(provider.id);
  if (cached && cached.fingerprint === fingerprint) return cached.saml;

  const saml = new SAML({
    callbackUrl: endpoints.acsUrl,
    entryPoint: provider.saml.entryPoint,
    issuer: endpoints.spEntityId,
    audience: endpoints.spEntityId,
    idpCert: provider.saml.idpCert,
    identifierFormat: provider.saml.identifierFormat,
    wantAssertionsSigned: provider.saml.wantAssertionsSigned,
    wantAuthnResponseSigned: provider.saml.wantAuthnResponseSigned,
    acceptedClockSkewMs: 60 * 1000,
    // "always" 로 두면 요청 ID 캐시가 이 프로세스 안에만 있어서(samlCache) 다중 노드나 재시작 직후
    // 정상 로그인이 깨진다. 그래서 여기는 "ifPresent" 로 두고, 재사용 공격은
    // Response 봉투 서명(wantAuthnResponseSigned, 기본 켜짐)으로 막는다 —
    // 봉투가 서명돼 있으면 InResponseTo 를 떼어낸 재전송이 서명 검증에서 걸린다.
    // 다중 노드에서 "always" 를 쓰려면 요청 ID 캐시를 DB 로 옮겨야 한다.
    validateInResponseTo: "ifPresent",
    requestIdExpirationPeriodMs: 10 * 60 * 1000,
    // 기본값은 요구하지 않는다 (Windows 통합인증 IdP 가 PasswordProtectedTransport 요구로 실패하는 것을 방지).
    // MFA 정책이 켜진 provider 만 아래 목록을 요구한다.
    disableRequestedAuthnContext: requested.length === 0,
    authnContext: requested.length > 0 ? requested : undefined,
    racComparison: "exact",
  });
  samlCache.set(provider.id, { fingerprint, saml });
  return saml;
}

function invalidateSaml(providerId) {
  samlCache.delete(providerId);
}

async function startSamlLogin(provider, publicBaseUrl, returnTo, authnContext) {
  return getSaml(provider, publicBaseUrl, authnContext).getAuthorizeUrlAsync(returnTo, undefined, {});
}

// 파싱된 assertion 어디에 있든 AuthnContextClassRef 값을 모은다 (IdP 마다 구조가 조금씩 다르다)
function collectAuthnContextClassRef(node, found = [], depth = 0) {
  if (!node || typeof node !== "object" || depth > 8) return found;
  for (const [key, value] of Object.entries(node)) {
    if (key === "AuthnContextClassRef") {
      for (const entry of Array.isArray(value) ? value : [value]) {
        const text = typeof entry === "string" ? entry : entry && (entry._ || entry["#text"]);
        if (text) found.push(String(text).trim());
      }
    } else if (value && typeof value === "object") {
      collectAuthnContextClassRef(value, found, depth + 1);
    }
  }
  return found;
}

async function finishSamlLogin(provider, publicBaseUrl, body, authnContext) {
  const { profile, loggedOut } = await getSaml(provider, publicBaseUrl, authnContext).validatePostResponseAsync(body);
  if (loggedOut || !profile) return null;
  const attributes = profile.attributes || {};
  const getAttr = (name) => (attributes[name] !== undefined ? attributes[name] : profile[name]);

  let authnContextClassRef = [];
  try {
    authnContextClassRef = collectAuthnContextClassRef(typeof profile.getAssertion === "function" ? profile.getAssertion() : null);
  } catch (e) {
    // 인증 강도를 못 읽으면 MFA 미확인으로 처리된다 (필수 설정이면 로그인 거부)
  }
  return { subject: profile.nameID, getAttr, authnContextClassRef };
}

function generateSpMetadata(provider, publicBaseUrl, authnContext) {
  return getSaml(provider, publicBaseUrl, authnContext).generateServiceProviderMetadata(null, null);
}

function toPem(cert) {
  const trimmed = cert.trim();
  if (trimmed.includes("BEGIN CERTIFICATE")) return trimmed;
  const body = trimmed.replace(/\s+/g, "").match(/.{1,64}/g) || [];
  return `-----BEGIN CERTIFICATE-----\n${body.join("\n")}\n-----END CERTIFICATE-----`;
}

function testSamlProvider(provider, publicBaseUrl, authnContext) {
  let x509;
  try {
    x509 = new crypto.X509Certificate(toPem(provider.saml.idpCert));
  } catch (e) {
    const err = new Error("IdP 인증서를 읽지 못했어요. 서명 인증서를 PEM(또는 base64)으로 붙여 넣어 주세요.");
    err.status = 400;
    throw err;
  }
  // 설정 조합 자체가 유효한지 확인 (필수값 누락 시 생성자에서 예외)
  invalidateSaml(provider.id);
  getSaml(provider, publicBaseUrl, authnContext);
  invalidateSaml(provider.id);

  const validTo = new Date(x509.validTo);
  return {
    subject: x509.subject,
    issuer: x509.issuer,
    validFrom: new Date(x509.validFrom).toISOString(),
    validTo: validTo.toISOString(),
    expired: validTo.getTime() < Date.now(),
    fingerprint256: x509.fingerprint256,
  };
}

module.exports = { startSamlLogin, finishSamlLogin, generateSpMetadata, testSamlProvider, invalidateSaml };
