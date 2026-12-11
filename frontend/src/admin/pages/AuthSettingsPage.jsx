import { useCallback, useEffect, useState } from 'react';
import { api, getErrorMessage } from '../../lib/api';
import { useAuth } from '../../auth/useAuth';
import ProviderEditor from '../components/ProviderEditor';
import GeneralSettingsCard from '../components/GeneralSettingsCard';
import LocalAdminsCard from '../components/LocalAdminsCard';
import MfaPolicyCard from '../components/MfaPolicyCard';
import MyMfaCard from '../components/MyMfaCard';

// ==========================================
// 관리자 > Authentication (SSO)
// ==========================================
export default function AuthSettingsPage() {
  const { user } = useAuth();
  const [settings, setSettings] = useState(null);
  const [loadError, setLoadError] = useState('');
  // null | { mode: 'create' } | { mode: 'edit', id }
  const [editing, setEditing] = useState(null);
  const [notice, setNotice] = useState('');

  useEffect(() => {
    let cancelled = false;
    api
      .get('/admin/auth/settings')
      .then((res) => {
        if (!cancelled) setSettings(res.data);
      })
      .catch((err) => {
        if (!cancelled) setLoadError(getErrorMessage(err, '로그인 설정을 불러오지 못했어요.'));
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // 본인이 2단계 인증을 켜면 아래 계정 목록의 상태도 달라진다
  const refreshSettings = useCallback(() => {
    api
      .get('/admin/auth/settings')
      .then((res) => setSettings(res.data))
      .catch(() => {});
  }, []);

  if (loadError) {
    return (
      <div className="adm-page">
        <div className="adm-alert error">{loadError}</div>
      </div>
    );
  }
  if (!settings) {
    return (
      <div className="adm-page">
        <p className="adm-help">불러오는 중…</p>
      </div>
    );
  }

  function handleProviderSaved(saved) {
    const exists = settings.providers.some((p) => p.id === saved.id);
    setSettings({
      ...settings,
      providers: exists ? settings.providers.map((p) => (p.id === saved.id ? saved : p)) : [...settings.providers, saved],
    });
    setEditing(null);
    setNotice(
      exists
        ? `${saved.name} 을(를) 저장했어요.`
        : `${saved.name} 을(를) 추가했어요. 관리자 계정 로그인을 끄기 전에 시크릿 창에서 로그인 화면을 열어 시험해 보세요.`
    );
  }

  function handleProviderDeleted(id) {
    setSettings({ ...settings, providers: settings.providers.filter((p) => p.id !== id) });
    setEditing(null);
    setNotice('로그인 방식을 삭제했어요.');
  }

  const editingProvider = editing && editing.mode === 'edit' ? settings.providers.find((p) => p.id === editing.id) : null;
  const enabledCount = settings.providers.filter((p) => p.enabled).length;

  return (
    <div className="adm-page">
      <header className="adm-page-header">
        <div>
          <h2 className="adm-page-title">로그인 · 2단계 인증</h2>
          <p className="adm-page-desc">
            회사의 로그인 시스템을 연결하면 직원이 SSO 로 로그인해요. 그룹에 따라 관리자 권한이 정해져요.
          </p>
        </div>
      </header>

      {notice && (
        <div className="adm-alert success adm-notice">
          <span>{notice}</span>
          <button type="button" className="adm-btn ghost small" onClick={() => setNotice('')}>
            닫기
          </button>
        </div>
      )}

      {enabledCount === 0 && !editing && (
        <div className="adm-alert warning">
          아직 켜진 SSO 가 없어서 관리자 계정만 로그인할 수 있어요. 직원이 들어오게 하려면 로그인 시스템을 추가하세요.
        </div>
      )}

      {editing ? (
        <ProviderEditor
          key={editing.mode === 'edit' ? editing.id : 'new'}
          provider={editingProvider}
          publicBaseUrl={settings.publicBaseUrl}
          mfaPolicy={settings.mfa}
          mfaDefaults={settings.mfaDefaults}
          onSaved={handleProviderSaved}
          onDeleted={handleProviderDeleted}
          onCancel={() => setEditing(null)}
        />
      ) : (
        <div className="adm-card">
          <div className="adm-card-header">
            <div>
              <h3 className="adm-card-title">로그인 시스템</h3>
              <p className="adm-card-desc">켜진 로그인 방식은 로그인 화면에 버튼으로 보여요.</p>
            </div>
            <button
              type="button"
              className="adm-btn primary"
              onClick={() => {
                setNotice('');
                setEditing({ mode: 'create' });
              }}
            >
              로그인 방식 추가
            </button>
          </div>

          {settings.providers.length === 0 ? (
            <div className="adm-empty">
              <strong>아직 로그인 시스템이 없어요</strong>
              <span>OpenID Connect (Keycloak, Entra ID, Okta) 와 SAML 2.0 (ADFS 및 대부분의 기업용 SSO) 을 지원해요.</span>
            </div>
          ) : (
            <ul className="adm-list">
              {settings.providers.map((p) => (
                <li key={p.id} className="adm-list-row">
                  <span className="auth-sso-badge">{p.name.slice(0, 1).toUpperCase()}</span>
                  <div className="adm-list-main">
                    <strong>{p.name}</strong>
                    <span className="mono">{p.type === 'oidc' ? p.oidc.issuer : p.saml.entryPoint}</span>
                  </div>
                  <span className="adm-badge neutral">{p.type === 'oidc' ? 'OIDC' : 'SAML'}</span>
                  {p.mfa && p.mfa.mode !== 'inherit' && (
                    <span className="adm-badge neutral">2단계 인증: {p.mfa.mode}</span>
                  )}
                  <span className={p.enabled ? 'adm-badge success' : 'adm-badge muted'}>{p.enabled ? '켜짐' : '꺼짐'}</span>
                  <button
                    type="button"
                    className="adm-btn secondary small"
                    onClick={() => {
                      setNotice('');
                      setEditing({ mode: 'edit', id: p.id });
                    }}
                  >
                    수정
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {!editing && (
        <>
          <GeneralSettingsCard
            settings={settings}
            onSaved={setSettings}
          />
          <MfaPolicyCard settings={settings} onSaved={setSettings} />
          {user.authType === 'local' && <MyMfaCard username={user.username} onPolicyMayChange={refreshSettings} />}
          <LocalAdminsCard
            admins={settings.localAdmins}
            currentUsername={user.authType === 'local' ? user.username : null}
            onChanged={setSettings}
          />
        </>
      )}
    </div>
  );
}
