import { Link, NavLink, Outlet } from 'react-router-dom';
import { useAuth } from '../auth/useAuth';
import { BrandMark } from '../brand/Brand';

// 설정 메뉴는 하나다 (2026-12-03). 자주 쓰는 간단 설정을 위에, IT 담당자용 세부 설정을 아래에 둔다
const MAIN_NAV = [
  { to: '/admin/easy', label: '홈', end: true },
  { to: '/admin/easy/ai', label: 'AI' },
  { to: '/admin/easy/tools', label: '업무 도구' },
  { to: '/admin/easy/people', label: '직원' },
  { to: '/admin/easy/safety', label: '안심' },
];

const DETAIL_NAV = [
  { to: '/admin/models', label: 'AI 모델' },
  { to: '/admin/integrations', label: '연결' },
  { to: '/admin/auth', label: '로그인 · 2단계 인증' },
  { to: '/admin/flows', label: '플로우 · 동작' },
  { to: '/admin/widgets', label: '위젯' },
  { to: '/admin/data', label: '데이터 · 저장 공간' },
  { to: '/admin/security', label: '보안' },
  { to: '/admin/system', label: '시스템' },
];

function navClass({ isActive }) {
  return isActive ? 'nav-item active' : 'nav-item';
}

// ==========================================
// 관리자 콘솔 레이아웃 (/admin/*)
//   예전에는 쉬운 설정과 세부 설정을 모드로 나눠 메뉴를 바꿔 보여 줬다. 지금은 한 메뉴에 위아래로 둔다
// ==========================================
export default function AdminLayout() {
  const { user, logout } = useAuth();

  return (
    <div className="app-container easy">
      <nav className="sidebar" aria-label="설정 메뉴">
        <div className="sidebar-logo">
          <BrandMark size={26} />
          <span>설정</span>
        </div>
        {MAIN_NAV.map((item) => (
          <NavLink key={item.to} to={item.to} end={item.end} className={navClass}>
            {item.label}
          </NavLink>
        ))}

        <div className="nav-group-label" id="detail-nav-label">
          세부 설정
        </div>
        <div className="nav-group" aria-labelledby="detail-nav-label">
          {DETAIL_NAV.map((item) => (
            <NavLink key={item.to} to={item.to} end={item.end} className={(state) => `${navClass(state)} sub`}>
              {item.label}
            </NavLink>
          ))}
        </div>

        <div className="admin-sidebar-footer">
          <div className="admin-sidebar-user">
            <strong>{user.displayName}</strong>
            <span>{user.authType === 'local' ? (user.rank === 'owner' ? '주인' : '관리자') : user.providerName}</span>
          </div>
          <Link to="/" className="admin-sidebar-link">
            해곰으로 돌아가기
          </Link>
          <button type="button" className="admin-sidebar-link" onClick={logout}>
            로그아웃
          </button>
        </div>
      </nav>
      <main className="content-area">
        <Outlet />
      </main>
    </div>
  );
}
