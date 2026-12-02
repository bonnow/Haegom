import { useState } from 'react';
import { api, getErrorMessage } from '../../lib/api';
import CopyField from './CopyField';
import {
  DEFAULT_CLAIMS,
  MICROSOFT_SAML_CLAIMS,
  NAMEID_FORMATS,
  computeEndpoints,
  formToPayload,
  providerToForm,
  slugify,
} from './providerForm';

export function Toggle({ id, checked, onChange, label, description }) {
  return (
    <label className="adm-toggle" htmlFor={id}>
      <input id={id} type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span className="adm-toggle-track" aria-hidden="true">
        <span className="adm-toggle-thumb" />
      </span>
      <span className="adm-toggle-text">
        <span className="adm-toggle-label">{label}</span>
        {description && <span className="adm-help">{description}</span>}
      </span>
    </label>
  );
}

function Field({ id, label, help, children }) {
  return (
    <div className="adm-field">
      <label className="adm-label" htmlFor={id}>
        {label}
      </label>
      {children}
      {help && <p className="adm-help">{help}</p>}
    </div>
  );
}

// ==========================================
// IdP 추가/수정 폼 (OIDC / SAML)
// ==========================================
export default function ProviderEditor({ provider, publicBaseUrl, mfaPolicy, mfaDefaults, onSaved, onDeleted, onCancel }) {
  const isNew = !provider;
  const [form, setForm] = useState(() => providerToForm(provider));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [testState, setTestState] = useState({ status: 'idle' });
  const [confirmDelete, setConfirmDelete] = useState(false);

  const effectiveId = isNew ? form.id || slugify(form.name) : provider.id;
  const endpoints = computeEndpoints(form.type, effectiveId, form.spEntityId, publicBaseUrl);
  const globalSsoMode = (mfaPolicy && mfaPolicy.sso && mfaPolicy.sso.mode) || 'off';
  const effectiveMfaMode = form.mfaMode === 'inherit' ? globalSsoMode : form.mfaMode;

  function set(field, value) {
    setForm((prev) => ({ ...prev, [field]: value }));
  }

  function setClaim(field, value) {
    setForm((prev) => ({ ...prev, claims: { ...prev.claims, [field]: value } }));
  }

  function changeType(type) {
    setForm((prev) => ({ ...prev, type, claims: { ...DEFAULT_CLAIMS[type] } }));
    setTestState({ status: 'idle' });
  }

  async function handleSave(e) {
    e.preventDefault();
    setSaving(true);
    setError('');
    try {
      const payload = formToPayload(form);
      const res = isNew
        ? await api.post('/admin/auth/providers', payload)
        : await api.put(`/admin/auth/providers/${encodeURIComponent(provider.id)}`, payload);
      onSaved(res.data);
    } catch (err) {
      setError(getErrorMessage(err, '로그인 방식을 저장하지 못했어요.'));
      setSaving(false);
    }
  }

  async function handleTest() {
    setTestState({ status: 'running' });
    try {
      const payload = formToPayload(form);
      if (!isNew) payload.id = provider.id;
      const res = await api.post('/admin/auth/providers/test', payload);
      setTestState({ status: 'ok', type: res.data.type, result: res.data.result });
    } catch (err) {
      setTestState({ status: 'error', message: getErrorMessage(err, '연결 시험에 실패했어요.') });
    }
  }

  async function handleDelete() {
    if (!confirmDelete) {
      setConfirmDelete(true);
      return;
    }
    setSaving(true);
    try {
      await api.delete(`/admin/auth/providers/${encodeURIComponent(provider.id)}`);
      onDeleted(provider.id);
    } catch (err) {
      setError(getErrorMessage(err, '로그인 방식을 삭제하지 못했어요.'));
      setSaving(false);
      setConfirmDelete(false);
    }
  }

  return (
    <form className="adm-card adm-editor" onSubmit={handleSave}>
      <div className="adm-card-header">
        <div>
          <h3 className="adm-card-title">{isNew ? '로그인 시스템 추가' : `${provider.name} 수정`}</h3>
          <p className="adm-card-desc">
            {isNew
              ? '회사에서 이미 쓰는 로그인 시스템을 연결하면 직원이 회사 계정으로 로그인해요.'
              : `${provider.type === 'oidc' ? 'OpenID Connect' : 'SAML 2.0'} · ID: ${provider.id}`}
          </p>
        </div>
        <button type="button" className="adm-btn ghost" onClick={onCancel}>
          닫기
        </button>
      </div>

      {isNew && (
        <div className="adm-section">
          <span className="adm-section-title">방식</span>
          <div className="adm-segmented" role="radiogroup" aria-label="방식">
            <button
              type="button"
              role="radio"
              aria-checked={form.type === 'oidc'}
              className={form.type === 'oidc' ? 'adm-segment active' : 'adm-segment'}
              onClick={() => changeType('oidc')}
            >
              <strong>OpenID Connect</strong>
              <span>Keycloak, Microsoft Entra ID, Okta, Google</span>
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={form.type === 'saml'}
              className={form.type === 'saml' ? 'adm-segment active' : 'adm-segment'}
              onClick={() => changeType('saml')}
            >
              <strong>SAML 2.0</strong>
              <span>ADFS, Entra ID (SAML), legacy SSO suites</span>
            </button>
          </div>
        </div>
      )}

      <div className="adm-section">
        <span className="adm-section-title">기본 정보</span>
        <div className="adm-grid">
          <Field id="p-name" label="이름" help="로그인 버튼에 보여요. 예: “Acme SSO 계정으로 계속하기”.">
            <input id="p-name" className="adm-input" value={form.name} onChange={(e) => set('name', e.target.value)} required />
          </Field>
          <Field
            id="p-id"
            label="ID"
            help={isNew ? '콜백 주소에 쓰여요. 영어 소문자, 숫자, 하이픈. 나중에 바꿀 수 없어요.' : '바꿀 수 없어요.'}
          >
            <input
              id="p-id"
              className="adm-input mono"
              value={isNew ? form.id : provider.id}
              placeholder={slugify(form.name) || 'corp-sso'}
              onChange={(e) => set('id', e.target.value)}
              disabled={!isNew}
            />
          </Field>
        </div>
        <Toggle
          id="p-enabled"
          checked={form.enabled}
          onChange={(v) => set('enabled', v)}
          label="로그인 화면에 보이기"
          description="끄면 설정을 지우지 않고 숨길 수 있어요."
        />
      </div>

      <div className="adm-section">
        <span className="adm-section-title">연결</span>
        {form.type === 'oidc' ? (
          <>
            <Field
              id="p-issuer"
              label="Issuer 주소"
              help="Keycloak: https://sso.corp.com/realms/{realm} · Entra ID: https://login.microsoftonline.com/{tenant}/v2.0 · Okta: https://{org}.okta.com"
            >
              <input
                id="p-issuer"
                className="adm-input mono"
                value={form.issuer}
                onChange={(e) => set('issuer', e.target.value)}
                placeholder="https://sso.example.com/realms/corp"
                required
              />
            </Field>
            <div className="adm-grid">
              <Field id="p-client-id" label="Client ID">
                <input
                  id="p-client-id"
                  className="adm-input mono"
                  value={form.clientId}
                  onChange={(e) => set('clientId', e.target.value)}
                  required
                />
              </Field>
              <Field
                id="p-client-secret"
                label="Client secret"
                help={form.hasClientSecret ? '시크릿이 저장되어 있어요. 비워 두면 그대로 써요.' : '공개 클라이언트면 비워 두세요.'}
              >
                <input
                  id="p-client-secret"
                  className="adm-input mono"
                  type="password"
                  autoComplete="new-password"
                  value={form.clientSecret}
                  placeholder={form.hasClientSecret ? '••••••••••••' : ''}
                  onChange={(e) => set('clientSecret', e.target.value)}
                />
              </Field>
            </div>
            <Field id="p-scopes" label="Scopes" help="openid 가 꼭 있어야 해요. 그룹 정보에 필요한 scope 가 있으면 추가하세요.">
              <input id="p-scopes" className="adm-input mono" value={form.scopes} onChange={(e) => set('scopes', e.target.value)} />
            </Field>
            <Toggle
              id="p-insecure"
              checked={form.allowInsecureRequests}
              onChange={(v) => set('allowInsecureRequests', v)}
              label="HTTP issuer 허용 (시험용)"
              description="TLS 가 없는 사내 IdP 에만 필요해요. 실제 운영에서는 쓰지 마세요."
            />
          </>
        ) : (
          <>
            <Field id="p-entry" label="IdP 로그인 주소" help="IdP 메타데이터에 있는 SAML 2.0 HTTP-Redirect 주소예요.">
              <input
                id="p-entry"
                className="adm-input mono"
                value={form.entryPoint}
                onChange={(e) => set('entryPoint', e.target.value)}
                placeholder="https://adfs.corp.com/adfs/ls/"
                required
              />
            </Field>
            <Field id="p-cert" label="IdP 서명 인증서" help="SAML 응답 서명에 쓰는 X.509 인증서(PEM 또는 base64)를 붙여 넣으세요.">
              <textarea
                id="p-cert"
                className="adm-input mono adm-textarea"
                value={form.idpCert}
                onChange={(e) => set('idpCert', e.target.value)}
                placeholder="-----BEGIN CERTIFICATE-----"
                required
              />
            </Field>
            <div className="adm-grid">
              <Field id="p-entity" label="SP entity ID" help="비워 두면 아래 메타데이터 주소를 써요.">
                <input
                  id="p-entity"
                  className="adm-input mono"
                  value={form.spEntityId}
                  onChange={(e) => set('spEntityId', e.target.value)}
                  placeholder={endpoints.metadataUrl}
                />
              </Field>
              <Field id="p-nameid" label="NameID 형식">
                <select
                  id="p-nameid"
                  className="adm-input"
                  value={form.identifierFormat}
                  onChange={(e) => set('identifierFormat', e.target.value)}
                >
                  {NAMEID_FORMATS.map((f) => (
                    <option key={f.value} value={f.value}>
                      {f.label}
                    </option>
                  ))}
                </select>
              </Field>
            </div>
            {/* 어서션 서명은 끌 수 없다 — 끄면 누구나 임의의 사용자로 로그인할 수 있다 (서버에서도 강제) */}
            <p className="adm-help">
              서명된 assertion 은 항상 필수예요. 없으면 이 서버에 닿을 수 있는 누구나 아무로나 로그인할 수 있어서, 끄는 스위치가 없어요.
            </p>
            <Toggle
              id="p-want-response"
              checked={form.wantAuthnResponseSigned}
              onChange={(v) => set('wantAuthnResponseSigned', v)}
              label="응답 전체에 서명 요구"
              description="기본으로 켜져 있어요. 가로챈 응답을 다시 보내는 것도 막아요. IdP 가 assertion 만 서명해서 로그인이 안 될 때만 끄세요."
            />
          </>
        )}
      </div>

      <div className="adm-section adm-register">
        <span className="adm-section-title">로그인 시스템에 이 값들을 등록하세요</span>
        {form.type === 'oidc' ? (
          <>
            <CopyField label="리디렉션 URI" value={endpoints.redirectUri} />
            <CopyField label="로그아웃 후 리디렉션 URI" value={endpoints.postLogoutRedirectUri} />
          </>
        ) : (
          <>
            <CopyField label="ACS URL (Reply URL)" value={endpoints.acsUrl} />
            <CopyField label="SP entity ID (Identifier)" value={endpoints.spEntityId} />
            <CopyField
              label="SP metadata"
              value={endpoints.metadataUrl}
              href={isNew ? undefined : `/api/auth/saml/${encodeURIComponent(provider.id)}/metadata`}
            />
          </>
        )}
        {!effectiveId && <p className="adm-help">주소를 만들려면 이름을 입력하세요.</p>}
      </div>

      <div className="adm-section">
        <div className="adm-section-head">
          <span className="adm-section-title">사용자 속성</span>
          {form.type === 'saml' && (
            <button type="button" className="adm-btn ghost small" onClick={() => set('claims', { ...MICROSOFT_SAML_CLAIMS })}>
              Microsoft Entra ID / ADFS 이름 쓰기
            </button>
          )}
        </div>
        <p className="adm-help adm-section-help">
          {form.type === 'oidc' ? 'ID 토큰이나 UserInfo 응답의 claim 이름.' : 'SAML assertion 의 속성 이름.'}
        </p>
        <div className="adm-grid">
          <Field id="c-username" label="아이디" help={form.type === 'saml' ? '비우면 NameID 를 써요.' : undefined}>
            <input id="c-username" className="adm-input mono" value={form.claims.username} onChange={(e) => setClaim('username', e.target.value)} />
          </Field>
          <Field id="c-email" label="이메일">
            <input id="c-email" className="adm-input mono" value={form.claims.email} onChange={(e) => setClaim('email', e.target.value)} />
          </Field>
          <Field id="c-display" label="이름">
            <input id="c-display" className="adm-input mono" value={form.claims.displayName} onChange={(e) => setClaim('displayName', e.target.value)} />
          </Field>
          <Field id="c-groups" label="그룹">
            <input id="c-groups" className="adm-input mono" value={form.claims.groups} onChange={(e) => setClaim('groups', e.target.value)} />
          </Field>
        </div>
      </div>

      <div className="adm-section">
        <span className="adm-section-title">역할</span>
        <Field
          id="r-admin-groups"
          label="관리자 그룹"
          help="이 그룹에 속한 사람은 설정을 열 수 있어요. 나머지는 직원으로 로그인해요. 쉼표로 구분하세요. Entra ID 는 그룹 object ID 를 보내요."
        >
          <input
            id="r-admin-groups"
            className="adm-input mono"
            value={form.adminGroups}
            onChange={(e) => set('adminGroups', e.target.value)}
            placeholder="haegom-admins, it-service-desk-leads"
          />
        </Field>
      </div>

      <div className="adm-section">
        <div className="adm-section-head">
          <span className="adm-section-title">외부 사람 (고객사 담당자)</span>
          {form.externalMode !== 'employees' && <span className="adm-badge warning">게스트도 여기로 로그인</span>}
        </div>
        <p className="adm-help adm-section-help">
          외부로 표시된 사람은 관리자가 될 수 없고, 위젯·공지·플로우를 볼 수 없고, 고객용 동작만 쓸 수 있어요 (ServiceNow › 고객 포털). 로그인할 때 정해지고 그룹 설정으로 넓힐 수 없어요. 아래 규칙이 “외부” 라고 하면 그 사람은 외부예요. 설정을 빠뜨려도 더 적게 보이는 쪽으로 동작해요.
        </p>
        <Field id="x-mode" label="이 방식으로 로그인하는 사람">
          <select id="x-mode" className="adm-input" value={form.externalMode} onChange={(e) => set('externalMode', e.target.value)}>
            <option value="employees">직원만 — 여기로 들어오는 사람은 모두 직원</option>
            <option value="mixed">직원과 게스트 — 아래 규칙으로 구분 (Entra ID B2B 게스트)</option>
            <option value="external">외부만 — 여기로 들어오는 사람은 모두 고객사 담당자</option>
          </select>
        </Field>
        {form.externalMode === 'mixed' && (
          <>
            <Field
              id="x-employee-groups"
              label="직원 그룹"
              help="이 그룹에 없는 사람은 외부예요. 가장 안전한 방법: 모든 직원을 한 그룹에 넣고 여기에 적으세요. Entra ID 는 그룹 object ID 를 보내요."
            >
              <input
                id="x-employee-groups"
                className="adm-input mono"
                value={form.employeeGroups}
                onChange={(e) => set('employeeGroups', e.target.value)}
                placeholder="all-employees"
              />
            </Field>
            <div className="adm-grid-2">
              <Field
                id="x-guest-claim"
                label="게스트 claim"
                help='게스트를 표시하는 claim. Entra ID: ID 토큰에 선택 claim "acct" 를 추가하거나 (1 = 게스트) "idp" 를 쓰세요.'
              >
                <input id="x-guest-claim" className="adm-input mono" value={form.guestClaim} onChange={(e) => set('guestClaim', e.target.value)} placeholder="acct" />
              </Field>
              <Field id="x-guest-values" label="게스트를 뜻하는 값" help="쉼표로 구분. claim 만 넣고 비우면 1, true, guest 를 게스트로 봐요.">
                <input id="x-guest-values" className="adm-input mono" value={form.guestValues} onChange={(e) => set('guestValues', e.target.value)} placeholder="1" />
              </Field>
            </div>
            <Field
              id="x-domains"
              label="직원 이메일 도메인"
              help="이메일이 이 도메인이 아니면 외부예요. 선택 — 위 두 규칙의 보조 장치예요."
            >
              <input id="x-domains" className="adm-input mono" value={form.employeeDomains} onChange={(e) => set('employeeDomains', e.target.value)} placeholder="company.com, company.co.kr" />
            </Field>
          </>
        )}
        {form.externalMode !== 'employees' && (
          <p className="adm-help">
            외부 사람은 정책에 따라 IdP 에서 2단계 인증을 해야 하고 (2단계 인증 › 외부 사람 — 기본으로 켜짐), 로그인 유지 시간도 더 짧아요.
          </p>
        )}
      </div>


      <div className="adm-section">
        <div className="adm-section-head">
          <span className="adm-section-title">2단계 인증</span>
          <span className="adm-badge neutral">전체 정책: {globalSsoMode}</span>
        </div>
        <p className="adm-help adm-section-help">
          2단계는 로그인 시스템이 해요. 해곰은 로그인 요청에서 요구하고, 들여보내기 전에 응답을 확인해요.
        </p>
        <Field
          id="m-mode"
          label="이 로그인 방식에서는"
          help="다른 곳과 다를 때만 따로 정하세요. 예: 직접 관리하지 않는 협력사 IdP."
        >
          <select id="m-mode" className="adm-input" value={form.mfaMode} onChange={(e) => set('mfaMode', e.target.value)}>
            <option value="inherit">전체 정책 따르기 ({globalSsoMode})</option>
            <option value="off">끄기 — 요청도 확인도 안 함</option>
            <option value="request">IdP 에 요청하되, 안 해도 들여보냄</option>
            <option value="required">필수 — 없으면 로그인 거절</option>
          </select>
        </Field>

        {effectiveMfaMode !== 'off' && (
          <>
            {form.type === 'oidc' ? (
              <Field
                id="m-acr"
                label="요청 (acr_values)"
                help={`인증 요청에 실어 보내요. Keycloak: 2단계 흐름에 연결된 ACR · Okta: urn:okta:loa:2fa:any · Entra ID: 기본값을 두고 조건부 액세스 정책을 쓰세요. 비우면 "${(mfaDefaults && mfaDefaults.oidcAcrValues) || 'mfa'}" 을(를) 써요.`}
              >
                <input
                  id="m-acr"
                  className="adm-input mono"
                  value={form.mfaAcrValues}
                  onChange={(e) => set('mfaAcrValues', e.target.value)}
                  placeholder={(mfaDefaults && mfaDefaults.oidcAcrValues) || 'mfa'}
                />
              </Field>
            ) : (
              <Field
                id="m-authnctx"
                label="요청 (RequestedAuthnContext)"
                help="한 줄에 AuthnContextClassRef 하나, 'exact' 로 비교해요. ADFS 는 http://schemas.microsoft.com/claims/multipleauthn 을 기대해요. 비우면 표준 MultiFactorAuthentication 을 써요."
              >
                <textarea
                  id="m-authnctx"
                  className="adm-input mono adm-textarea"
                  value={form.mfaAuthnContext}
                  onChange={(e) => set('mfaAuthnContext', e.target.value)}
                  placeholder={((mfaDefaults && mfaDefaults.samlAuthnContext) || []).join('\n')}
                />
              </Field>
            )}

            <div className="adm-grid">
              <Field
                id="m-acc-acr"
                label={form.type === 'oidc' ? '확인된 것으로 인정 (acr)' : '확인된 것으로 인정 (AuthnContextClassRef)'}
                help="쉼표로 구분. 비우면 아래의 흔한 값과 multi-factor 를 뜻하는 값을 인정해요."
              >
                <input
                  id="m-acc-acr"
                  className="adm-input mono"
                  value={form.mfaAcceptedAcr}
                  onChange={(e) => set('mfaAcceptedAcr', e.target.value)}
                  placeholder={((mfaDefaults && mfaDefaults.acceptedAcr) || []).slice(0, 3).join(', ')}
                />
              </Field>
              {form.type === 'oidc' && (
                <Field
                  id="m-acc-amr"
                  label="확인된 것으로 인정 (amr)"
                  help="ID 토큰의 RFC 8176 방식 이름. 비우면 mfa, otp, hwk, swk, sc, fpt, face 등을 인정해요."
                >
                  <input
                    id="m-acc-amr"
                    className="adm-input mono"
                    value={form.mfaAcceptedAmr}
                    onChange={(e) => set('mfaAcceptedAmr', e.target.value)}
                    placeholder={((mfaDefaults && mfaDefaults.acceptedAmr) || []).slice(0, 4).join(', ')}
                  />
                </Field>
              )}
            </div>

            {effectiveMfaMode === 'required' && (
              <div className="adm-alert warning">
                응답이 2단계를 증명하지 않으면 이 방식의 로그인은 거절돼요
                {mfaPolicy && mfaPolicy.sso.appliesTo === 'admins' ? ' (관리자만)' : ''}. 믿고 쓰기 전에 시크릿 창에서 시험해 보세요.
              </div>
            )}
          </>
        )}
      </div>

      {testState.status === 'ok' && (
        <div className="adm-alert success">
          <strong>연결이 잘 돼요.</strong>
          {testState.type === 'oidc' ? (
            <ul className="adm-kv">
              <li><span>Issuer</span><code>{testState.result.issuer}</code></li>
              <li><span>Authorization</span><code>{testState.result.authorizationEndpoint}</code></li>
              <li><span>Token</span><code>{testState.result.tokenEndpoint}</code></li>
              <li><span>로그아웃</span><code>{testState.result.endSessionEndpoint || '지원 안 함'}</code></li>
              <li><span>PKCE (S256)</span><code>{testState.result.supportsPkceS256 ? '지원함' : '알려 주지 않음'}</code></li>
            </ul>
          ) : (
            <ul className="adm-kv">
              <li><span>주체</span><code>{testState.result.subject}</code></li>
              <li><span>만료일</span><code>{new Date(testState.result.validTo).toLocaleString()}</code></li>
              <li><span>SHA-256</span><code>{testState.result.fingerprint256}</code></li>
            </ul>
          )}
          {testState.type === 'saml' && testState.result.expired && (
            <p className="adm-alert-note">⚠️ 이 인증서는 만료됐어요. 바꾸기 전까지 로그인이 안 돼요.</p>
          )}
        </div>
      )}
      {testState.status === 'error' && (
        <div className="adm-alert error" role="alert">
          <strong>연결 시험에 실패했어요.</strong> {testState.message}
        </div>
      )}
      {error && (
        <div className="adm-alert error" role="alert">
          {error}
        </div>
      )}

      <div className="adm-editor-footer">
        <div className="adm-footer-left">
          <button type="button" className="adm-btn secondary" onClick={handleTest} disabled={testState.status === 'running'}>
            {testState.status === 'running' ? '시험하는 중…' : '연결 시험'}
          </button>
          {!isNew && (
            <button type="button" className="adm-btn danger" onClick={handleDelete} disabled={saving}>
              {confirmDelete ? '삭제하려면 한 번 더 누르세요' : '삭제'}
            </button>
          )}
        </div>
        <div className="adm-footer-right">
          <button type="button" className="adm-btn ghost" onClick={onCancel}>
            취소
          </button>
          <button type="submit" className="adm-btn primary" disabled={saving}>
            {saving ? '저장하는 중…' : isNew ? '로그인 방식 추가' : '변경 저장'}
          </button>
        </div>
      </div>
    </form>
  );
}
