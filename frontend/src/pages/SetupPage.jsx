import { useEffect, useState } from 'react';
import { Navigate, useNavigate, useSearchParams } from 'react-router-dom';
import { api, getErrorMessage } from '../lib/api';
import { useAuth } from '../auth/useAuth';
import { FullPageLoader } from '../auth/RequireAuth';
import { Brand } from '../brand/Brand';

// ==========================================
// 최초 설치 화면: 로컬 관리자(break-glass) 계정 생성
// 설정 코드는 백엔드 서버 콘솔에 출력된다.
// ==========================================
export default function SetupPage() {
  const { setUser } = useAuth();
  const navigate = useNavigate();

  const [setupRequired, setSetupRequired] = useState(null);
  // 설치 프로그램(런처)이 브라우저를 열 때 설정 코드를 주소에 실어 준다 — 그러면 코드를 묻지 않는다
  const [params] = useSearchParams();
  const codeFromLauncher = params.get('code') || '';
  const [form, setForm] = useState({ setupToken: codeFromLauncher, displayName: '', username: 'admin', email: '', password: '', confirm: '' });
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    let cancelled = false;
    api
      .get('/auth/providers')
      .then((res) => {
        if (!cancelled) setSetupRequired(res.data.setupRequired);
      })
      .catch(() => {
        if (!cancelled) setError('해곰 서버에 연결하지 못했어요. 잠시 뒤 다시 시도해 주세요.');
      });
    return () => {
      cancelled = true;
    };
  }, []);

  if (setupRequired === false) {
    return <Navigate to="/login" replace />;
  }
  if (setupRequired === null && !error) {
    return <FullPageLoader />;
  }

  function update(field) {
    return (e) => setForm({ ...form, [field]: e.target.value });
  }

  async function handleSubmit(e) {
    e.preventDefault();
    setError('');
    if (form.password !== form.confirm) {
      setError('비밀번호가 서로 달라요.');
      return;
    }
    setSubmitting(true);
    try {
      const res = await api.post('/auth/setup', {
        setupToken: form.setupToken,
        displayName: form.displayName,
        username: form.username,
        email: form.email,
        password: form.password,
      });
      // 계정을 만들면 처음 시작하기(한 화면씩)로 이어진다
      navigate('/welcome', { replace: true });
      setUser(res.data.user);
    } catch (err) {
      setError(getErrorMessage(err, '만들지 못했어요. 다시 시도해 주세요.'));
      setSubmitting(false);
    }
  }

  return (
    <div className="auth-page">
      <div className="auth-brand">
        <Brand />
      </div>

      <div className="auth-card wide">
        <span className="auth-step">처음 한 번만</span>
        <h1 className="auth-title">관리자 계정을 만들어 주세요</h1>
        <p className="auth-subtitle">
          해곰을 설정하고 관리할 계정이에요. 만들고 나면 나머지는 버튼 몇 번이면 끝나요.
        </p>

        <form className="auth-form" onSubmit={handleSubmit}>
          {!codeFromLauncher && (
            <>
              <label className="auth-label" htmlFor="setup-token">
                설정 코드
              </label>
              <input
                id="setup-token"
                className="auth-input mono"
                value={form.setupToken}
                onChange={update('setupToken')}
                autoComplete="off"
                required
              />
              <p className="auth-help">설치할 때 화면(서버 콘솔)에 표시된 코드예요.</p>
            </>
          )}

          <div className="auth-row">
            <div>
              <label className="auth-label" htmlFor="setup-display-name">
                이름
              </label>
              <input
                id="setup-display-name"
                className="auth-input"
                value={form.displayName}
                onChange={update('displayName')}
                placeholder="홍길동"
              />
            </div>
            <div>
              <label className="auth-label" htmlFor="setup-username">
                아이디
              </label>
              <input
                id="setup-username"
                className="auth-input"
                value={form.username}
                onChange={update('username')}
                autoComplete="username"
                required
              />
            </div>
          </div>

          <label className="auth-label" htmlFor="setup-email">
            이메일 <span className="auth-optional">선택</span>
          </label>
          <input
            id="setup-email"
            className="auth-input"
            type="email"
            value={form.email}
            onChange={update('email')}
            placeholder="you@company.com"
            autoComplete="email"
          />
          <p className="auth-help">연결한 업무 도구에서 내 메일·요청을 찾는 데 써요. 나중에 넣어도 돼요.</p>

          <label className="auth-label" htmlFor="setup-password">
            비밀번호
          </label>
          <input
            id="setup-password"
            className="auth-input"
            type="password"
            value={form.password}
            onChange={update('password')}
            autoComplete="new-password"
            minLength={12}
            required
          />
          <p className="auth-help">12자 이상. 잊지 않게 안전한 곳에 적어 두세요.</p>

          <label className="auth-label" htmlFor="setup-confirm">
            비밀번호 한 번 더
          </label>
          <input
            id="setup-confirm"
            className="auth-input"
            type="password"
            value={form.confirm}
            onChange={update('confirm')}
            autoComplete="new-password"
            required
          />

          {error && (
            <div className="auth-alert error" role="alert">
              {error}
            </div>
          )}

          {/* 설치본(런처가 연 화면)에서만 — 런처가 절전을 막는다는 것을 미리 알린다 */}
          {codeFromLauncher && (
            <p className="auth-help">
              해곰이 켜져 있는 동안 이 컴퓨터는 절전 모드로 들어가지 않아요. 다른 사람이 언제든 들어올 수 있게 하려는 거예요. 화면은 평소처럼 꺼져요.
            </p>
          )}

          <button type="submit" className="auth-primary-btn" disabled={submitting}>
            {submitting ? '만드는 중…' : '계정 만들고 시작하기'}
          </button>
        </form>
      </div>
    </div>
  );
}
