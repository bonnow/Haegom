import { useState } from 'react';
import { api, getErrorMessage } from '../../lib/api';

// ==========================================
// 관리자 > Authentication > 2단계 인증 정책
//   로컬 관리자 로그인과 SSO 로그인을 완전히 따로 설정한다.
// ==========================================

const LOCAL_MODES = [
  { value: 'off', title: '끄기', desc: '비밀번호만 사용해요.' },
  { value: 'optional', title: '선택', desc: '관리자가 각자 켤 수 있어요.' },
  { value: 'required', title: '필수', desc: '모두 다음 로그인 때 설정해요.' },
];

const SSO_MODES = [
  { value: 'off', title: '끄기', desc: "로그인 시스템의 정책에 맡겨요." },
  { value: 'request', title: 'IdP 에 요청', desc: '2단계를 요청하지만, 안 해도 들어올 수 있어요.' },
  { value: 'required', title: '필수', desc: "IdP 가 확인해 주지 않으면 로그인을 거절해요." },
];

const EXTERNAL = [
  { value: 'required', title: '필수', desc: '게스트로 로그인한 고객사 담당자는 위 설정과 상관없이 2단계 인증을 해야 해요.' },
  { value: 'inherit', title: '직원과 같게', desc: '위의 SSO 설정을 따라요.' },
];

const SCOPES = [
  { value: 'all', title: '모두', desc: 'SSO 로 로그인하는 모든 직원.' },
  { value: 'admins', title: '관리자만', desc: '관리자 그룹에 속한 사람만.' },
];

function Choice({ name, options, value, onChange }) {
  return (
    <div className="adm-segmented" role="radiogroup" aria-label={name}>
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          role="radio"
          aria-checked={value === option.value}
          className={value === option.value ? 'adm-segment active' : 'adm-segment'}
          onClick={() => onChange(option.value)}
        >
          <strong>{option.title}</strong>
          <span>{option.desc}</span>
        </button>
      ))}
    </div>
  );
}

export default function MfaPolicyCard({ settings, onSaved }) {
  const [form, setForm] = useState({
    local: settings.mfa.local.mode,
    sso: settings.mfa.sso.mode,
    appliesTo: settings.mfa.sso.appliesTo,
    external: settings.mfa.sso.external || 'required',
  });
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState(null);

  const dirty =
    form.local !== settings.mfa.local.mode ||
    form.sso !== settings.mfa.sso.mode ||
    form.appliesTo !== settings.mfa.sso.appliesTo ||
    form.external !== (settings.mfa.sso.external || 'required');

  const notEnrolled = settings.localAdmins.filter((a) => !a.mfa.enrolled);
  const ssoProviders = settings.providers.filter((p) => p.enabled);
  const overriddenProviders = settings.providers.filter((p) => p.mfa && p.mfa.mode !== 'inherit');

  async function handleSubmit(e) {
    e.preventDefault();
    setSaving(true);
    setMessage(null);
    try {
      const res = await api.put('/admin/auth/mfa', {
        local: { mode: form.local },
        sso: { mode: form.sso, appliesTo: form.appliesTo, external: form.external },
      });
      onSaved(res.data);
      setMessage({ type: 'success', text: '2단계 인증 정책을 저장했어요.' });
    } catch (err) {
      setMessage({ type: 'error', text: getErrorMessage(err, '정책을 저장하지 못했어요.') });
    }
    setSaving(false);
  }

  return (
    <form className="adm-card" onSubmit={handleSubmit}>
      <div className="adm-card-header">
        <div>
          <h3 className="adm-card-title">2단계 인증 (MFA)</h3>
          <p className="adm-card-desc">
            들어오는 두 가지 길에 따로 정해요. 관리자 계정은 해곰에서 인증 앱으로 확인하고, SSO 사용자는 로그인 시스템에서 확인해요. 해곰은 실제로 확인했는지 검사해요.
          </p>
        </div>
      </div>

      <div className="adm-section">
        <div className="adm-section-head">
          <span className="adm-section-title">관리자 계정 로그인</span>
          <span className="adm-badge neutral">인증 앱 + 복구 코드</span>
        </div>
        <Choice name="Local MFA" options={LOCAL_MODES} value={form.local} onChange={(v) => setForm({ ...form, local: v })} />
        {form.local === 'required' && notEnrolled.length > 0 && (
          <p className="adm-help">
            {notEnrolled.length} / {settings.localAdmins.length} 명의 관리자 계정이 아직 설정하지 않았어요 ({notEnrolled.map((a) => a.username).join(', ')}). 다음 로그인 때 QR 코드를 찍으라고 안내돼요.
          </p>
        )}
        {form.local !== 'required' && settings.localAdmins.some((a) => a.mfa.enrolled) && (
          <p className="adm-help">
            이미 켠 관리자는 계속 코드를 입력해요. 끄는 건 본인만 할 수 있고, 인증 앱을 잃어버렸으면 관리자 계정에서 초기화할 수 있어요.
          </p>
        )}
      </div>

      <div className="adm-section">
        <div className="adm-section-head">
          <span className="adm-section-title">SSO 로그인</span>
          <span className="adm-badge neutral">IdP 응답으로 확인</span>
        </div>
        <Choice name="SSO MFA" options={SSO_MODES} value={form.sso} onChange={(v) => setForm({ ...form, sso: v })} />

        {form.sso !== 'off' && (
          <>
            <p className="adm-help adm-section-help">
              해곰은 로그인 요청에서 2단계를 요구하고 (OIDC <code>acr_values</code>, SAML{' '}
              <code>RequestedAuthnContext</code>) 응답의 <code>acr</code>/<code>amr</code> 또는{' '}
              <code>AuthnContextClassRef</code>값으로 확인해요. 어떤 값을 인정할지는 로그인 방식마다 조정할 수 있어요.
            </p>
            {form.sso === 'required' && (
              <div className="adm-subsection">
                <span className="adm-section-title">누가 해야 하나요</span>
                <Choice name="Scope" options={SCOPES} value={form.appliesTo} onChange={(v) => setForm({ ...form, appliesTo: v })} />
              </div>
            )}
          </>
        )}

        <div className="adm-subsection">
          <span className="adm-section-title">외부 사람</span>
          <Choice name="External people" options={EXTERNAL} value={form.external} onChange={(v) => setForm({ ...form, external: v })} />
        </div>

        {form.sso === 'required' && ssoProviders.length > 0 && (
          <div className="adm-alert warning">
            <strong>믿고 쓰기 전에 시크릿 창에서 시험해 보세요.</strong> 로그인 시스템이 2단계를 알려 주지 않으면 해당 로그인은 거절돼요. 다시 들어올 길로 관리자 계정 로그인을 켜 두세요
            {settings.localLoginEnabled ? '' : ' — 지금은 꺼져 있어요'}.
          </div>
        )}
        {overriddenProviders.length > 0 && (
          <p className="adm-help">
            따로 정한 곳: {overriddenProviders.map((p) => `${p.name} (${p.mfa.mode})`).join(', ')}.
          </p>
        )}
        {ssoProviders.length === 0 && <p className="adm-help">아직 켜진 로그인 시스템이 없어서 효과가 없어요.</p>}
      </div>

      {message && <div className={`adm-alert ${message.type}`}>{message.text}</div>}

      <div className="adm-editor-footer">
        <span className="adm-help">다음 로그인부터 적용돼요. 이미 로그인한 사람은 그대로예요.</span>
        <button type="submit" className="adm-btn primary" disabled={saving || !dirty}>
          {saving ? '저장하는 중…' : '정책 저장'}
        </button>
      </div>
    </form>
  );
}
