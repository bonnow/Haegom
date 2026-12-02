// IdP 편집 폼 <-> API payload 변환 도우미

export const DEFAULT_CLAIMS = {
  oidc: { username: 'preferred_username', email: 'email', displayName: 'name', groups: 'groups' },
  saml: { username: '', email: 'email', displayName: 'displayName', groups: 'groups' },
};

// Microsoft Entra ID / ADFS 가 SAML 응답에 넣는 기본 클레임 이름
export const MICROSOFT_SAML_CLAIMS = {
  username: 'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/name',
  email: 'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/emailaddress',
  displayName: 'http://schemas.microsoft.com/identity/claims/displayname',
  groups: 'http://schemas.microsoft.com/ws/2008/06/identity/claims/groups',
};

export const NAMEID_FORMATS = [
  { value: 'urn:oasis:names:tc:SAML:1.1:nameid-format:unspecified', label: '지정 안 함' },
  { value: 'urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress', label: '이메일 주소' },
  { value: 'urn:oasis:names:tc:SAML:2.0:nameid-format:persistent', label: '고정' },
  { value: 'urn:oasis:names:tc:SAML:2.0:nameid-format:transient', label: '임시' },
];

export function slugify(name) {
  const slug = (name || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return slug.length >= 2 ? slug : '';
}

export function providerToForm(provider) {
  if (!provider) {
    return {
      type: 'oidc',
      id: '',
      name: '',
      enabled: true,
      issuer: '',
      clientId: '',
      clientSecret: '',
      hasClientSecret: false,
      scopes: 'openid profile email',
      allowInsecureRequests: false,
      entryPoint: '',
      idpCert: '',
      spEntityId: '',
      identifierFormat: NAMEID_FORMATS[0].value,
      wantAssertionsSigned: true,
      wantAuthnResponseSigned: false,
      claims: { ...DEFAULT_CLAIMS.oidc },
      adminGroups: '',
      externalMode: 'employees',
      employeeGroups: '',
      guestClaim: '',
      guestValues: '',
      employeeDomains: '',
      mfaMode: 'inherit',
      mfaAcrValues: '',
      mfaAcceptedAcr: '',
      mfaAcceptedAmr: '',
      mfaAuthnContext: '',
    };
  }
  const oidc = provider.oidc || {};
  const saml = provider.saml || {};
  return {
    type: provider.type,
    id: provider.id,
    name: provider.name,
    enabled: provider.enabled,
    issuer: oidc.issuer || '',
    clientId: oidc.clientId || '',
    clientSecret: '',
    hasClientSecret: Boolean(oidc.hasClientSecret),
    scopes: oidc.scopes || 'openid profile email',
    allowInsecureRequests: Boolean(oidc.allowInsecureRequests),
    entryPoint: saml.entryPoint || '',
    idpCert: saml.idpCert || '',
    spEntityId: saml.spEntityId || '',
    identifierFormat: saml.identifierFormat || NAMEID_FORMATS[0].value,
    wantAssertionsSigned: saml.wantAssertionsSigned !== false,
    wantAuthnResponseSigned: Boolean(saml.wantAuthnResponseSigned),
    claims: { ...DEFAULT_CLAIMS[provider.type], ...(provider.claims || {}) },
    adminGroups: ((provider.roleMapping && provider.roleMapping.adminGroups) || []).join(', '),
    externalMode: (provider.external && provider.external.mode) || 'employees',
    employeeGroups: ((provider.external && provider.external.employeeGroups) || []).join(', '),
    guestClaim: (provider.external && provider.external.guestClaim) || '',
    guestValues: ((provider.external && provider.external.guestValues) || []).join(', '),
    employeeDomains: ((provider.external && provider.external.employeeDomains) || []).join(', '),
    mfaMode: (provider.mfa && provider.mfa.mode) || 'inherit',
    mfaAcrValues: (provider.mfa && provider.mfa.acrValues) || '',
    mfaAcceptedAcr: ((provider.mfa && provider.mfa.acceptedAcr) || []).join(', '),
    mfaAcceptedAmr: ((provider.mfa && provider.mfa.acceptedAmr) || []).join(', '),
    mfaAuthnContext: ((provider.mfa && provider.mfa.authnContext) || []).join('\n'),
  };
}

export function formToPayload(form) {
  const payload = {
    type: form.type,
    name: form.name,
    enabled: form.enabled,
    claims: form.claims,
    roleMapping: { adminGroups: form.adminGroups },
    external: {
      mode: form.externalMode,
      employeeGroups: form.employeeGroups,
      guestClaim: form.guestClaim,
      guestValues: form.guestValues,
      employeeDomains: form.employeeDomains,
    },
    mfa: {
      mode: form.mfaMode,
      acceptedAcr: form.mfaAcceptedAcr,
      acceptedAmr: form.mfaAcceptedAmr,
      ...(form.type === 'oidc' ? { acrValues: form.mfaAcrValues } : { authnContext: form.mfaAuthnContext }),
    },
  };
  if (form.id) payload.id = form.id;
  if (form.type === 'oidc') {
    payload.oidc = {
      issuer: form.issuer,
      clientId: form.clientId,
      clientSecret: form.clientSecret,
      scopes: form.scopes,
      allowInsecureRequests: form.allowInsecureRequests,
    };
  } else {
    payload.saml = {
      entryPoint: form.entryPoint,
      idpCert: form.idpCert,
      spEntityId: form.spEntityId,
      identifierFormat: form.identifierFormat,
      wantAssertionsSigned: form.wantAssertionsSigned,
      wantAuthnResponseSigned: form.wantAuthnResponseSigned,
    };
  }
  return payload;
}

// 서버 store.providerEndpoints 와 같은 규칙
export function computeEndpoints(type, id, spEntityId, publicBaseUrl) {
  const base = (publicBaseUrl || window.location.origin).replace(/\/+$/, '');
  const safeId = id || '{id}';
  if (type === 'oidc') {
    return {
      redirectUri: `${base}/api/auth/oidc/${safeId}/callback`,
      postLogoutRedirectUri: `${base}/login`,
    };
  }
  const metadataUrl = `${base}/api/auth/saml/${safeId}/metadata`;
  return {
    acsUrl: `${base}/api/auth/saml/${safeId}/acs`,
    metadataUrl,
    spEntityId: spEntityId || metadataUrl,
  };
}
