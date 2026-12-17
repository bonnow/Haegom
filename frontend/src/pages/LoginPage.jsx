import { useEffect, useState } from 'react';
import { Navigate, useNavigate, useSearchParams } from 'react-router-dom';
import { api, getErrorMessage } from '../lib/api';
import { useAuth } from '../auth/useAuth';
import { Brand } from '../brand/Brand';
import { MfaCodeField, MfaEnrollPanel, RecoveryCodesPanel } from '../auth/mfaPanels';

const ERROR_MESSAGES = {
  sso_provider_not_found: '그 로그인 방식은 더 이상 쓸 수 없어요. 다른 방식을 고르거나 관리자에게 문의하세요.',
  sso_unavailable: "로그인 시스템에 연결하지 못했어요. 잠시 뒤에 다시 해 보세요.",
  sso_session_expired: '로그인 시간이 지났거나 다른 탭에서 시작됐어요. 다시 해 보세요.',
  outside_not_allowed: '사무실 밖에서는 주인님이 “밖에서도 쓰기” 를 켜 준 해곰 계정으로만 들어올 수 있어요.',
  sso_denied: '로그인이 취소됐거나 로그인 시스템에서 거절했어요.',
  sso_failed: "로그인을 확인하지 못했어요. 다시 해 보시고, 계속되면 관리자에게 문의하세요.",
  mfa_required:
    '회사에서 이 계정에 2단계 인증을 요구하는데, 로그인 시스템이 확인해 주지 않았어요. 다시 로그인해서 2단계를 마치거나 관리자에게 문의하세요.',
};

// 서버의 sanitizeReturnTo 와 같은 규칙: 같은 오리진의 상대 경로만 허용
function safeReturnTo(value) {
  if (!value || !value.startsWith('/') || value.startsWith('//') || value.startsWith('/\\')) return '/';
  if (value.startsWith('/login') || value.startsWith('/setup')) return '/';
  return value;
}

export default function LoginPage() {
  const { status, setUser } = useAuth();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const returnTo = safeReturnTo(searchParams.get('returnTo'));
  const errorCode = searchParams.get('error');

  const [info, setInfo] = useState(null);
  const [loadError, setLoadError] = useState('');
  const [showLocalForm, setShowLocalForm] = useState(false);
  const [form, setForm] = useState({ username: '', password: '' });
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState('');
  const [formHint, setFormHint] = useState(''); // 막힌 이유 아래에 붙는 "그래서 어떻게 하면 되는지" (등록 안 된 기기)

  // 'password' → ('verify' | 'enroll') → ('codes') 로 이어지는 2단계 인증 흐름
  const [stage, setStage] = useState('password');
  const [challenge, setChallenge] = useState(null); // { username, recoveryAvailable }
  const [enrollment, setEnrollment] = useState(null);
  const [code, setCode] = useState('');
  const [recovery, setRecovery] = useState(null); // { codes, user }

  useEffect(() => {
    let cancelled = false;
    api
      .get('/auth/providers')
      .then((res) => {
        if (!cancelled) setInfo(res.data);
      })
      .catch(() => {
        if (!cancelled) setLoadError('해곰 서버에 연결하지 못했어요. 잠시 뒤 다시 시도해 주세요.');
      });
    return () => {
      cancelled = true;
    };
  }, []);

  if (status === 'authenticated') {
    return <Navigate to={returnTo} replace />;
  }
  if (info && info.setupRequired) {
    return <Navigate to="/setup" replace />;
  }

  const providers = info ? info.providers : [];
  const hasSso = providers.length > 0;
  const localFormOpen = showLocalForm || (info && !hasSso);

  function finish(user) {
    // 로그인하면 가려던 곳(기본: 홈)으로. 처음 설정 안내는 설정 > 홈 이 맡는다
    navigate(returnTo, { replace: true });
    setUser(user);
  }

  // 2단계 세션이 만료되면 처음부터 다시
  function handleStepError(error, fallback) {
    const expired = error && error.response && error.response.status === 410;
    if (expired) {
      resetToPassword('로그인 시간이 지났어요. 비밀번호를 다시 입력해 주세요.');
      return;
    }
    setFormError(getErrorMessage(error, fallback));
  }

  function resetToPassword(message) {
    setStage('password');
    setChallenge(null);
    setEnrollment(null);
    setRecovery(null);
    setCode('');
    setForm((prev) => ({ ...prev, password: '' }));
    setFormError(message || '');
    setSubmitting(false);
  }

  async function handleLocalLogin(e) {
    e.preventDefault();
    setSubmitting(true);
    setFormError('');
    setFormHint('');
    try {
      const res = await api.post('/auth/local/login', form);
      if (!res.data.mfaRequired) {
        finish(res.data.user);
        return;
      }
      setChallenge({ username: res.data.username, recoveryAvailable: res.data.recoveryAvailable });
      setCode('');
      if (res.data.step === 'enroll') {
        const enroll = await api.get('/auth/local/mfa/enroll');
        setEnrollment(enroll.data);
        setStage('enroll');
      } else {
        setStage('verify');
      }
      setSubmitting(false);
    } catch (error) {
      setFormError(getErrorMessage(error, '로그인하지 못했어요. 다시 시도해 주세요.'));
      setFormHint((error.response && error.response.data && error.response.data.hint) || '');
      setSubmitting(false);
    }
  }

  async function handleVerify(e) {
    e.preventDefault();
    setSubmitting(true);
    setFormError('');
    try {
      const res = await api.post('/auth/local/mfa/verify', { code });
      finish(res.data.user);
    } catch (error) {
      handleStepError(error, "코드가 맞지 않아요. 다음 코드를 입력해 주세요.");
      setCode('');
      setSubmitting(false);
    }
  }

  async function handleEnroll(e) {
    e.preventDefault();
    setSubmitting(true);
    setFormError('');
    try {
      const res = await api.post('/auth/local/mfa/enroll', { code });
      setRecovery({ codes: res.data.recoveryCodes, user: res.data.user });
      setStage('codes');
      setSubmitting(false);
    } catch (error) {
      handleStepError(error, "코드가 맞지 않아요. 다음 코드를 입력해 주세요.");
      setCode('');
      setSubmitting(false);
    }
  }

  async function handleCancel() {
    try {
      await api.post('/auth/local/mfa/cancel');
    } catch {
      // 세션이 이미 없어도 화면만 되돌리면 된다
    }
    resetToPassword('');
  }

  // ------------------------------------------
  // 2단계 인증 화면
  // ------------------------------------------
  if (stage === 'codes' && recovery) {
    return (
      <div className="auth-page">
        <div className="auth-brand">
          <Brand />
        </div>
        <div className="auth-card wide">
          <RecoveryCodesPanel
            codes={recovery.codes}
            account={challenge && challenge.username}
            onAcknowledge={() => finish(recovery.user)}
            acknowledgeLabel="해곰으로 계속"
          />
        </div>
      </div>
    );
  }

  if (stage === 'verify' || stage === 'enroll') {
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
            {enrolling
              ? `이 회사는 2단계 인증을 써요. ${challenge.username} 계정에 한 번만 설정하면 돼요.`
              : `${challenge.username} 계정의 인증 앱 코드를 입력하세요.`}
          </p>

          <form className="auth-form" onSubmit={enrolling ? handleEnroll : handleVerify}>
            {enrolling ? (
              <MfaEnrollPanel enrollment={enrollment} code={code} onCodeChange={setCode} disabled={submitting} />
            ) : (
              <>
                <MfaCodeField id="mfa-code" value={code} onChange={setCode} />
                {challenge.recoveryAvailable && (
                  <p className="auth-hint">휴대폰을 잃어버렸나요? 복구 코드를 대신 입력하세요.</p>
                )}
              </>
            )}

            {formError && (
              <div className="auth-alert error" role="alert">
                {formError}
              </div>
            )}

            <button type="submit" className="auth-primary-btn" disabled={submitting || code.length < 6}>
              {submitting ? '확인하는 중…' : enrolling ? '켜고 로그인' : '확인'}
            </button>
            <button type="button" className="auth-text-btn" onClick={handleCancel}>
              로그인으로 돌아가기
            </button>
          </form>
        </div>
      </div>
    );
  }

  // ------------------------------------------
  // 1단계: 아이디 / 비밀번호 · SSO
  // ------------------------------------------
  return (
    <div className="auth-page">
      <div className="auth-brand">
        <Brand />
      </div>

      <div className="auth-card">
        <h1 className="auth-title">해곰에 오신 걸 환영해요</h1>
        <p className="auth-subtitle">로그인하면 말 한 마디로 일을 맡길 수 있어요.</p>

        {errorCode && (
          <div className="auth-alert error" role="alert">
            {ERROR_MESSAGES[errorCode] || ERROR_MESSAGES.sso_failed}
          </div>
        )}
        {loadError && (
          <div className="auth-alert error" role="alert">
            {loadError}
          </div>
        )}

        {!info && !loadError && <div className="auth-skeleton" aria-hidden="true" />}

        {hasSso && (
          <div className="auth-sso-list">
            {providers.map((p) => (
              <a
                key={p.id}
                className="auth-sso-btn"
                href={`/api/auth/sso/${encodeURIComponent(p.id)}/login?returnTo=${encodeURIComponent(returnTo)}`}
              >
                <span className="auth-sso-badge">{p.name.slice(0, 1).toUpperCase()}</span>
                <span>{p.name} 계정으로 계속하기</span>
              </a>
            ))}
          </div>
        )}

        {info && info.localLoginEnabled && (
          <>
            {hasSso && !localFormOpen && (
              <button type="button" className="auth-text-btn" onClick={() => setShowLocalForm(true)}>
                메일 주소와 비밀번호로 로그인
              </button>
            )}

            {localFormOpen && (
              <form className="auth-form" onSubmit={handleLocalLogin}>
                {hasSso && <div className="auth-divider">해곰 계정</div>}
                <label className="auth-label" htmlFor="login-username">
                메일 주소 또는 아이디
                </label>
                <input
                  id="login-username"
                  className="auth-input"
                  autoComplete="username"
                  value={form.username}
                  onChange={(e) => setForm({ ...form, username: e.target.value })}
                  required
                />
                <label className="auth-label" htmlFor="login-password">
                  비밀번호
                </label>
                <input
                  id="login-password"
                  className="auth-input"
                  type="password"
                  autoComplete="current-password"
                  value={form.password}
                  onChange={(e) => setForm({ ...form, password: e.target.value })}
                  required
                />
                {formError && (
                  <div className="auth-alert error" role="alert">
                    {formError}
                    {formHint && <span className="auth-alert-hint">{formHint}</span>}
                  </div>
                )}
                <button type="submit" className="auth-primary-btn" disabled={submitting}>
                  {submitting ? '로그인하는 중…' : '로그인'}
                </button>
              </form>
            )}
          </>
        )}
      </div>

      <p className="auth-footnote">비밀번호를 잊었으면 회사 관리자에게 새로 정할 링크를 부탁하세요.</p>
    </div>
  );
}
