import { useState } from 'react';
import { api, getErrorMessage } from '../lib/api';
import { useAuth } from '../auth/useAuth';
import MyMfaCard from '../admin/components/MyMfaCard';
import RoutinesCard from './RoutinesCard';
import ProfileCard from './ProfileCard';
import MemoryCard from './MemoryCard';
import ActionsCard from './ActionsCard';
import MailCard from './MailCard';

// ==========================================
// 내 계정 — 본인이 비밀번호를 바꾸고 2단계 인증을 켜고 끄는 곳
//   회사 계정(SSO)으로 들어온 사람은 회사 로그인 시스템에서 바꾼다.
// ==========================================
const RANK_LABELS = { owner: '주인', admin: '관리자', member: '직원' };

export default function AccountPage() {
  const { user } = useAuth();
  const [form, setForm] = useState({ currentPassword: '', newPassword: '', confirm: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState(false);

  const local = user.authType === 'local';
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

        {user.kind !== 'external' && <MailCard />}

        {user.kind !== 'external' && <ProfileCard />}

        {user.kind !== 'external' && <MemoryCard />}

        {user.kind !== 'external' && <ActionsCard />}
        <RoutinesCard />

        {!local && (
          <section className="adm-card">
            <h2 className="adm-card-title">회사 계정으로 들어왔어요</h2>
            <p className="adm-card-desc">비밀번호와 2단계 인증은 {user.providerName || '회사 로그인 시스템'} 에서 바꿔요.</p>
          </section>
        )}

        {local && (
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

        {local && <MyMfaCard username={user.username} />}
      </div>
    </div>
  );
}
