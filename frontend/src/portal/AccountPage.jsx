import DevicesCard from './DevicesCard';
import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api, getErrorMessage } from '../lib/api';
import { useAuth } from '../auth/useAuth';
import MyMfaCard from '../admin/components/MyMfaCard';
import ProactiveCard from './ProactiveCard';
import RoutinesCard from './RoutinesCard';
import ProfileCard from './ProfileCard';
import MemoryCard from './MemoryCard';
import ActionsCard from './ActionsCard';
import VoiceCard from './VoiceCard';
import MailCard from './MailCard';

// ==========================================
// 내 계정 — 해곰이 나에 대해 아는 것, 알아서 해 주는 일, 내 메일, 로그인
//   한 화면에 다 늘어놓으면 너무 길어서 탭으로 나눴다 (주소의 ?tab= 으로 바로 열 수 있다).
//   회사 계정(SSO)으로 들어온 사람은 비밀번호를 회사 로그인 시스템에서 바꾼다.
// ==========================================
const TABS = [
  { id: 'me', label: '나에 대해', staffOnly: true },
  { id: 'auto', label: '알아서 하는 일' },
  { id: 'mail', label: '메일 · 일정', staffOnly: true },
  { id: 'voice', label: '음성' },
  { id: 'login', label: '로그인 · 보안' },
];
const RANK_LABELS = { owner: '주인', admin: '관리자', member: '직원' };

export default function AccountPage() {
  const { user } = useAuth();
  const [form, setForm] = useState({ currentPassword: '', newPassword: '', confirm: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState(false);

  const local = user.authType === 'local';
  const staff = user.kind !== 'external';
  const tabs = TABS.filter((t) => staff || !t.staffOnly);
  const [params, setParams] = useSearchParams();
  // Google 로그인에서 돌아오면(?google=…) 메일 탭을 연다
  const wanted = params.get('tab') || (params.has('google') || params.has('mail') ? 'mail' : null);
  const tab = (tabs.find((t) => t.id === wanted) || tabs[0]).id;
  function openTab(id) {
    const next = new URLSearchParams(params);
    next.set('tab', id);
    setParams(next, { replace: true });
  }
  const rankLabel = local ? RANK_LABELS[user.rank] || '직원' : user.role === 'admin' ? '관리자' : user.kind === 'external' ? '고객' : '직원';

  async function changePassword(e) {
    e.preventDefault();
    setDone(false);
    if (form.newPassword !== form.confirm) {
      setError('새 비밀번호 두 개가 서로 달라요.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await api.post('/auth/password', { currentPassword: form.currentPassword, newPassword: form.newPassword });
      setForm({ currentPassword: '', newPassword: '', confirm: '' });
      setDone(true);
    } catch (err) {
      setError(getErrorMessage(err, '바꾸지 못했어요. 다시 시도해 주세요.'));
    }
    setBusy(false);
  }

  return (
    <div className="account-page">
      <div className="adm-page easy-page">
        <header>
          <h1 className="adm-page-title">내 계정</h1>
          <p className="adm-page-desc">
            {user.displayName} · {user.email || user.username} · {rankLabel}
          </p>
        </header>

        <nav className="adm-tabs" role="tablist" aria-label="내 계정">
          {tabs.map((t) => (
            <button key={t.id} type="button" role="tab" aria-selected={tab === t.id} className={`adm-tab account-tab${tab === t.id ? ' active' : ''}`} onClick={() => openTab(t.id)}>
              {t.label}
            </button>
          ))}
        </nav>

        {tab === 'me' && (
          <>
            <ProfileCard />
            <MemoryCard />
          </>
        )}

        {tab === 'auto' && (
          <>
            {staff && <ProactiveCard />}
            {staff && <ActionsCard />}
            <RoutinesCard />
          </>
        )}

        {tab === 'mail' && <MailCard />}

        {tab === 'voice' && <VoiceCard />}

        {tab === 'login' && !local && (
          <section className="adm-card">
            <h2 className="adm-card-title">회사 계정으로 들어왔어요</h2>
            <p className="adm-card-desc">비밀번호와 2단계 인증은 {user.providerName || '회사 로그인 시스템'} 에서 바꿔요.</p>
          </section>
        )}

        {tab === 'login' && local && (
          <section className="adm-card">
            <h2 className="adm-card-title">비밀번호 바꾸기</h2>
            <p className="adm-card-desc">바꾸면 다른 기기에 열어 둔 해곰은 모두 닫혀요. 지금 이 화면은 그대로예요.</p>
            <form className="easy-invite-form" onSubmit={changePassword}>
              <label className="easy-field">
                <span>지금 비밀번호</span>
                <input
                  className="adm-input"
                  type="password"
                  autoComplete="current-password"
                  value={form.currentPassword}
                  onChange={(e) => setForm({ ...form, currentPassword: e.target.value })}
                  required
                />
              </label>
              <label className="easy-field">
                <span>새 비밀번호 (12자 이상)</span>
                <input
                  className="adm-input"
                  type="password"
                  autoComplete="new-password"
                  minLength={12}
                  value={form.newPassword}
                  onChange={(e) => setForm({ ...form, newPassword: e.target.value })}
                  required
                />
              </label>
              <label className="easy-field">
                <span>새 비밀번호 한 번 더</span>
                <input
                  className="adm-input"
                  type="password"
                  autoComplete="new-password"
                  value={form.confirm}
                  onChange={(e) => setForm({ ...form, confirm: e.target.value })}
                  required
                />
              </label>
              {error && (
                <div className="adm-alert error" role="alert">
                  {error}
                </div>
              )}
              {done && (
                <div className="adm-alert success" role="status">
                  비밀번호를 바꿨어요.
                </div>
              )}
              <div className="easy-actions">
                <button type="submit" className="adm-btn primary" disabled={busy}>
                  {busy ? '바꾸는 중…' : '비밀번호 바꾸기'}
                </button>
              </div>
            </form>
            <p className="adm-card-desc easy-gap">지금 비밀번호가 기억나지 않으면 회사 관리자에게 “비밀번호 다시 정하게 하기” 를 부탁하세요.</p>
          </section>
        )}

        {tab === 'login' && local && <DevicesCard />}

        {tab === 'login' && local && <MyMfaCard username={user.username} />}
      </div>
    </div>
  );
}
