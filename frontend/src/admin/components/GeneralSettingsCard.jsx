import { useState } from 'react';
import { api, getErrorMessage } from '../../lib/api';
import { Toggle } from './ProviderEditor';

export default function GeneralSettingsCard({ settings, onSaved }) {
  const [form, setForm] = useState({
    publicBaseUrl: settings.publicBaseUrl,
    sessionTtlMinutes: String(settings.sessionTtlMinutes),
    externalSessionTtlMinutes: String(settings.externalSessionTtlMinutes || 60),
    localLoginEnabled: settings.localLoginEnabled,
  });
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState(null);

  const currentOrigin = window.location.origin;
  const originMismatch = form.publicBaseUrl.replace(/\/+$/, '') !== currentOrigin;

  async function handleSubmit(e) {
    e.preventDefault();
    setSaving(true);
    setMessage(null);
    try {
      const res = await api.put('/admin/auth/settings', {
        publicBaseUrl: form.publicBaseUrl,
        sessionTtlMinutes: Number(form.sessionTtlMinutes),
        externalSessionTtlMinutes: Number(form.externalSessionTtlMinutes),
        localLoginEnabled: form.localLoginEnabled,
      });
      onSaved(res.data);
      // 공개 주소를 바꿨으면 IdP 쪽 콜백 주소도 같이 바꿔야 로그인이 돌아온다.
      const urlChanged = form.publicBaseUrl.replace(/\/+$/, '') !== (settings.publicBaseUrl || '').replace(/\/+$/, '');
      const hasProviders = (settings.providers || []).length > 0;
      setMessage({
        type: 'success',
        text:
          urlChanged && hasProviders
            ? '저장했어요. 이제 로그인 시스템(IdP)에 콜백 주소를 다시 등록해 주세요. 아래 각 항목에 새 리디렉션 / ACS 주소가 나와 있어요.'
            : '설정을 저장했어요.',
      });
    } catch (err) {
      setMessage({ type: 'error', text: getErrorMessage(err, '설정을 저장하지 못했어요.') });
    }
    setSaving(false);
  }

  return (
    <form className="adm-card" onSubmit={handleSubmit}>
      <div className="adm-card-header">
        <div>
          <h3 className="adm-card-title">로그인 설정</h3>
          <p className="adm-card-desc">모든 로그인 방식에 적용돼요.</p>
        </div>
      </div>

      <div className="adm-grid">
        <div className="adm-field">
          <label className="adm-label" htmlFor="g-base-url">
            접속 주소
          </label>
          <input
            id="g-base-url"
            className="adm-input mono"
            value={form.publicBaseUrl}
            onChange={(e) => setForm({ ...form, publicBaseUrl: e.target.value })}
            required
          />
          <p className="adm-help">
            직원이 해곰을 열 때 입력하는 주소예요 (https://haegom.corp.example.com). SSO 콜백 주소와 같은 사이트 검사가 이 주소로 만들어지니, 도메인이나 리버스 프록시가 바뀌면 꼭 고쳐 주세요.
          </p>
          {originMismatch && (
            <button
              type="button"
              className="adm-inline-hint"
              onClick={() => setForm({ ...form, publicBaseUrl: currentOrigin })}
            >
              지금 접속한 주소: {currentOrigin} — 이 주소로 바꾸기
            </button>
          )}
        </div>
        <div className="adm-field">
          <label className="adm-label" htmlFor="g-ttl">
            로그인 유지 시간 (분)
          </label>
          <input
            id="g-ttl"
            className="adm-input"
            type="number"
            min={15}
            max={10080}
            value={form.sessionTtlMinutes}
            onChange={(e) => setForm({ ...form, sessionTtlMinutes: e.target.value })}
            required
          />
          <p className="adm-help">이 시간이 지나면 다시 로그인해요. 480 = 하루 근무 시간.</p>
        </div>
        <div className="adm-field">
          <label className="adm-label" htmlFor="g-ttl-external">
            외부 사람의 로그인 유지 시간 (분)
          </label>
          <input
            id="g-ttl-external"
            className="adm-input"
            type="number"
            min={15}
            max={1440}
            value={form.externalSessionTtlMinutes}
            onChange={(e) => setForm({ ...form, externalSessionTtlMinutes: e.target.value })}
            required
          />
          <p className="adm-help">게스트로 로그인한 고객사 담당자에게 적용돼요 (로그인 방식 › 외부 사람). 밖에서 들어오는 접속이라 더 짧게 둬요.</p>
        </div>
      </div>

      <Toggle
        id="g-local"
        checked={form.localLoginEnabled}
        onChange={(v) => setForm({ ...form, localLoginEnabled: v })}
        label="관리자 계정 로그인 허용"
        description="SSO 를 시험해 보기 전까지는 켜 두세요. 로그인 시스템이 멈췄을 때 다시 들어오는 길이에요."
      />

      {message && <div className={`adm-alert ${message.type}`}>{message.text}</div>}

      <div className="adm-editor-footer">
        <span />
        <button type="submit" className="adm-btn primary" disabled={saving}>
          {saving ? '저장하는 중…' : '설정 저장'}
        </button>
      </div>
    </form>
  );
}
