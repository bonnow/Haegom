import { Link, Navigate, useLocation } from 'react-router-dom';
import { useAuth } from './useAuth';

export function FullPageLoader() {
  return (
    <div className="auth-fullpage-loader" role="status" aria-live="polite">
      <span className="loading-star">✧</span> 불러오는 중…
    </div>
  );
}

// 로그인 필수 라우트 가드. role="admin" 을 주면 관리자만 접근 가능
export function RequireAuth({ role, children }) {
  const { status, user } = useAuth();
  const location = useLocation();

  if (status === 'loading') {
    return <FullPageLoader />;
  }

  if (status !== 'authenticated') {
    const returnTo = location.pathname + location.search;
    return <Navigate to={`/login?returnTo=${encodeURIComponent(returnTo)}`} replace />;
  }

  if (role && user.role !== role) {
    return (
      <div className="auth-page">
        <div className="auth-card">
          <h1 className="auth-title">들어올 수 없어요</h1>
          <p className="auth-subtitle">
            설정은 주인과 관리자만 볼 수 있어요.
          </p>
          <Link to="/" className="auth-primary-btn auth-link-btn">
            해곰으로 돌아가기
          </Link>
        </div>
      </div>
    );
  }

  return children;
}
