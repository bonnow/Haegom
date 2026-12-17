import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, getErrorMessage } from '../lib/api';
import { useAuth } from '../auth/useAuth';
import { FullPageLoader } from '../auth/RequireAuth';
import { Brand } from '../brand/Brand';
import { MfaCodeField, MfaEnrollPanel, RecoveryCodesPanel } from '../auth/mfaPanels';

// ==========================================
// 초대 링크 · 비밀번호 재설정 링크를 연 사람이 보는 화면 (로그인 전)
//   이름과 비밀번호를 정하면 바로 들어간다. 회사가 2단계 인증을 요구하면 이어서 등록한다.
//   링크는 한 번만 쓸 수 있다 (backend/auth/routes.js 의 /invite/:token).
// ==========================================
const RANK_LABELS = { owner: '주인', admin: '관리자', member: '직원' };

export default function InvitePage() {
  const { token } = useParams();
  const { setUser } = useAuth();
  const navigate = useNavigate();

  const [invite, setInvite] = useState(null);
  const [gone, setGone] = useState('');
  const [form, setForm] = useState({ displayName: '', password: '', confirm: '' });
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  // 'form' → ('verify' | 'enroll') → 'codes'
  const [stage, setStage] = useState('form');
  const [enrollment, setEnrollment] = useState(null);
  const [code, setCode] = useState('');
  const [recovery, setRecovery] = useState(null);

  useEffect(() => {
    let cancelled = false;
    api
      .get(`/auth/invite/${encodeURIComponent(token)}`)
      .then((res) => {
        if (cancelled) return;
        setInvite(res.data);
        setForm((prev) => ({ ...prev, displayName: res.data.displayName || '' }));
      })
      .catch((err) => {
        if (!cancelled) setGone(getErrorMessage(err, '이 링크를 열지 못했어요. 잠시 뒤 다시 해 보세요.'));
      });
    return () => {
      cancelled = true;
    };
  }, [token]);

  function finish(user) {
    navigate('/', { replace: true });
    setUser(user);
  }

  async function submit(e) {
    e.preventDefault();
    if (form.password !== form.confirm) {
      setError('비밀번호 두 개가 서로 달라요.');
      return;
    }
    setSubmitting(true);
    setError('');
    try {
      const res = await api.post(`/auth/invite/${encodeURIComponent(token)}`, { displayName: form.displayName, password: form.password });
      if (!res.data.mfaRequired) {
        finish(res.data.user);
        return;
      }
      setCode('');
      if (res.data.step === 'enroll') {
        const enroll = await api.get('/auth/local/mfa/enroll');
        setEnrollment(enroll.data);
        setStage('enroll');
      } else {
        setStage('verify');
      }
    } catch (err) {
      if (err.response && err.response.status === 404) setGone(getErrorMessage(err, '이 링크는 쓸 수 없어요.'));
      else setError(getErrorMessage(err, '저장하지 못했어요. 다시 시도해 주세요.'));
    }
    setSubmitting(false);
  }

  async function submitCode(e) {
    e.preventDefault();
    setSubmitting(true);
    setError('');
    try {
      if (stage === 'enroll') {
        const res = await api.post('/auth/local/mfa/enroll', { code });
        setRecovery({ codes: res.data.recoveryCodes, user: res.data.user });
        setStage('codes');
      } else {
        const res = await api.post('/auth/local/mfa/verify', { code });
        finish(res.data.user);
        return;
      }
    } catch (err) {
      // 계정은 이미 만들어졌다 — 시간이 지났으면 로그인 화면에서 이어서 하면 된다
      if (err.response && err.response.status === 410) {
        navigate('/login', { replace: true });
        return;
      }
      setError(getErrorMessage(err, '코드가 맞지 않아요. 다음 코드를 입력해 주세요.'));
      setCode('');
    }
    setSubmitting(false);
  }

  if (gone) {
    return (
      <div className="auth-page">
        <div className="auth-brand">
          <Brand />
        </div>
        <div className="auth-card">
          <h1 className="auth-title">이 링크는 쓸 수 없어요</h1>
          <p className="auth-subtitle">{gone}</p>
          <Link to="/login" className="auth-primary-btn auth-link-btn">
            로그인 화면으로
          </Link>
        </div>
      </div>
    );
  }

  if (!invite) return <FullPageLoader />;

  if (stage === 'codes' && recovery) {
    return (
      <div className="auth-page">
        <div className="auth-brand">
          <Brand />
        </div>
        <div className="auth-card wide">
          <RecoveryCodesPanel codes={recovery.codes} account={invite.username} onAcknowledge={() => finish(recovery.user)} acknowledgeLabel="해곰으로 계속" />
        </div>
      </div>
    );
  }

  if (stage === 'enroll' || stage === 'verify') {
    const enrolling = stage === 'enroll';
    return (
      <div className="auth-page">
        <div className="auth-brand">
          <Brand />
        </div>
        <div className={enrolling ? 'auth-card wide' : 'auth-card'}>
          <span className="auth-step">2단계 중 2단계</span>
          <h1 className="auth-title">{enrolling ? '2단계 인증 설정' : '2단계 인증'}</h1>
          <p className="auth-subtitle">
            {enrolling ? '이 회사는 2단계 인증을 써요. 휴대폰 인증 앱에 한 번만 등록하면 돼요.' : '인증 앱의 코드를 입력하세요.'}
          </p>
          <form className="auth-form" onSubmit={submitCode}>
            {enrolling ? (
              <MfaEnrollPanel enrollment={enrollment} code={code} onCodeChange={setCode} disabled={submitting} />
            ) : (
              <MfaCodeField id="invite-mfa-code" value={code} onChange={setCode} />
            )}
            {error && (
              <div className="auth-alert error" role="alert">
                {error}
              </div>
            )}
            <button type="submit" className="auth-primary-btn" disabled={submitting || code.length < 6}>
              {submitting ? '확인하는 중…' : enrolling ? '켜고 들어가기' : '확인'}
            </button>
          </form>
        </div>
      </div>
    );
  }

  const reset = invite.kind === 'reset';
  return (
    <div className="auth-page">
      <div className="auth-brand">
        <Brand />
      </div>
      <div className="auth-card">
        <h1 className="auth-title">{reset ? '새 비밀번호 정하기' : '해곰에 오신 걸 환영해요'}</h1>
        <p className="auth-subtitle">
          {reset
            ? `${invite.username} 계정의 비밀번호를 새로 정해요.`
            : `${invite.invitedBy ? `${invite.invitedBy} 님이 ` : ''}${RANK_LABELS[invite.rank] || '직원'}으로 초대했어요. 이름과 비밀번호만 정하면 바로 쓸 수 있어요.`}
        </p>

        {invite.registersDevice && (
          <p className="auth-device-note">
            <strong>이 기기가 등록돼요.</strong> 사무실 밖에서는 등록한 기기에서만 해곰에 들어올 수 있어요. 앞으로 쓸 휴대폰이나 PC 가 아니라면, 그 기기에서 이 링크를 다시 열어 주세요.
          </p>
        )}
        <form className="auth-form" onSubmit={submit}>
          <label className="auth-label" htmlFor="invite-username">
            로그인할 때 쓰는 메일 주소
          </label>
          <input id="invite-username" className="auth-input" value={invite.username} autoComplete="username" readOnly />

          {!reset && (
            <>
              <label className="auth-label" htmlFor="invite-name">
                이름
              </label>
              <input
                id="invite-name"
                className="auth-input"
                autoComplete="name"
                value={form.displayName}
                onChange={(e) => setForm({ ...form, displayName: e.target.value })}
                required
              />
            </>
          )}

          <label className="auth-label" htmlFor="invite-password">
            {reset ? '새 비밀번호' : '비밀번호'}
          </label>
          <input
            id="invite-password"
            className="auth-input"
            type="password"
            autoComplete="new-password"
            minLength={12}
            value={form.password}
            onChange={(e) => setForm({ ...form, password: e.target.value })}
            required
          />
          <p className="auth-help">12자 이상. 긴 문장처럼 쓰면 외우기 쉬워요.</p>

          <label className="auth-label" htmlFor="invite-confirm">
            비밀번호 한 번 더
          </label>
          <input
            id="invite-confirm"
            className="auth-input"
            type="password"
            autoComplete="new-password"
            value={form.confirm}
            onChange={(e) => setForm({ ...form, confirm: e.target.value })}
            required
          />

          {error && (
            <div className="auth-alert error" role="alert">
              {error}
            </div>
          )}
          <button type="submit" className="auth-primary-btn" disabled={submitting}>
            {submitting ? '저장하는 중…' : reset ? '비밀번호 바꾸고 들어가기' : '시작하기'}
          </button>
        </form>
      </div>
      <p className="auth-footnote">이 링크는 한 번만 쓸 수 있어요.</p>
    </div>
  );
}
