import { useCallback, useEffect, useState } from 'react';
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../auth/useAuth';
import { api } from '../lib/api';
import { BrandMark } from '../brand/Brand';

// 세부 설정 — 모든 항목을 하나하나 (IT 담당자가 생겼을 때)
const EXPERT_NAV = [
  { to: '/admin/auth', label: '로그인 (SSO)' },
  { to: '/admin/widgets', label: '위젯' },
  { to: '/admin/models', label: 'AI 모델' },
  { to: '/admin/integrations', label: '연결' },
  { to: '/admin/flows', label: '플로우 · 동작' },
  { to: '/admin/data', label: '데이터 · 저장 공간' },
  { to: '/admin/security', label: '보안' },
  { to: '/admin/system', label: '시스템' },
];

// 쉬운 설정 — IT 담당자가 없는 사무실용. 같은 설정을 쉬운 말과 알아서 정한 값으로 보여 준다
const EASY_NAV = [
  { to: '/admin/easy', label: '홈', end: true },
  { to: '/admin/easy/ai', label: 'AI' },
  { to: '/admin/easy/tools', label: '업무 도구' },
  { to: '/admin/easy/people', label: '직원' },
  { to: '/admin/easy/safety', label: '안심' },
];

function navClass({ isActive }) {
  return isActive ? 'nav-item active' : 'nav-item';
}

// ==========================================
// 관리자 콘솔 레이아웃 (/admin/*)
//   mode 'easy'   — 쉬운 설정 메뉴 (기본)
//   mode 'expert' — 세부 설정 메뉴 (화면에는 '세부 설정' 으로만 보인다)
//   모드는 서버에 저장한다 — 관리자가 여럿이어도 같은 화면으로 열린다
// ==========================================
export default function AdminLayout() {
  const { user, logout } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();
  const [mode, setMode] = useState(null); // null = 읽는 중
  const [switching, setSwitching] = useState(false);

  useEffect(() => {
    let cancelled = false;
    api
      .get('/admin/easy/mode')
      .then((res) => {
        if (!cancelled) setMode(res.data.mode === 'expert' ? 'expert' : 'easy');
      })
      .catch(() => {
        // 쉬운 설정 API 가 없는 예전 서버 — 세부 설정만 보여 준다
        if (!cancelled) setMode('expert');
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const switchMode = useCallback(
    async (next) => {
      setSwitching(true);
      try {
        await api.put('/admin/easy/mode', { mode: next });
        setMode(next);
        navigate(next === 'easy' ? '/admin/easy' : '/admin/auth');
      } catch {
        // 저장에 실패해도 이번 화면에서는 바꿔 준다 (다음에 열면 저장된 모드로 돌아간다)
        setMode(next);
        navigate(next === 'easy' ? '/admin/easy' : '/admin/auth');
      } finally {
        setSwitching(false);
      }
    },
    [navigate]
  );

  const easy = mode === 'easy';
  const onEasyPage = location.pathname.startsWith('/admin/easy');
  const items = easy ? EASY_NAV : mode === 'expert' ? EXPERT_NAV : [];

  return (
    <div className={easy ? 'app-container easy' : 'app-container'}>
      <nav className="sidebar" aria-label={easy ? '설정 메뉴' : '설정 메뉴'}>
        <div className="sidebar-logo">
          <BrandMark size={26} />
          <span>{easy ? '설정' : '세부 설정'}</span>
        </div>
        {items.map((item) => (
          <NavLink key={item.to} to={item.to} end={item.end} className={navClass}>
            {item.label}
          </NavLink>
        ))}

        <div className="admin-sidebar-footer">
          <div className="admin-sidebar-user">
            <strong>{user.displayName}</strong>
            <span>{user.authType === 'local' ? (user.rank === 'owner' ? '주인' : '관리자') : user.providerName}</span>
          </div>
          {mode && (
            <button type="button" className="admin-sidebar-link easy-mode-switch" disabled={switching} onClick={() => switchMode(easy ? 'expert' : 'easy')}>
              {easy ? '세부 설정 열기' : '쉬운 설정으로 돌아가기'}
            </button>
          )}
          <Link to="/" className="admin-sidebar-link">
            해곰으로 돌아가기
          </Link>
          <button type="button" className="admin-sidebar-link" onClick={logout}>
            로그아웃
          </button>
        </div>
      </nav>
      <main className="content-area">
        {easy && !onEasyPage && (
          <div className="easy-return-bar" role="note">
            <span>세부 설정 화면이에요. 잘 모르는 항목은 그대로 두셔도 돼요.</span>
            <Link to="/admin/easy">쉬운 설정으로 돌아가기</Link>
          </div>
        )}
        <Outlet context={{ mode, switchMode }} />
      </main>
    </div>
  );
}
