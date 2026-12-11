import { Link, Outlet, useLocation } from 'react-router-dom';
import { useAuth } from '../auth/useAuth';
import { BrandMark } from '../brand/Brand';
import { ADMIN_NAV, firstPath, locate } from './adminNav';

// ==========================================
// 설정 화면의 틀 (/admin/*)
//   왼쪽: 큰 갈래(AI · 연결 · 구성원 · 보안 · 시스템)와 그 안의 세부 메뉴
//   위:   지금 어디인지 한 줄 + 그 세부 메뉴가 여러 화면이면 탭
//   메뉴의 뼈대는 adminNav.js 한 곳에 있다
// ==========================================
export default function AdminLayout() {
  const { user, logout } = useAuth();
  const { pathname } = useLocation();
  const here = locate(pathname);

  return (
    <div className="app-container easy">
      <nav className="sidebar settings-nav" aria-label="설정 메뉴">
        <div className="sidebar-logo">
          <BrandMark size={26} />
          <span>설정</span>
        </div>

        {ADMIN_NAV.map((category) => {
          const open = here.category.id === category.id;
          if (!category.items) {
            return (
              <Link key={category.id} to={category.to} className={`nav-item nav-top${open ? ' active' : ''}`} aria-current={open ? 'page' : undefined}>
                {category.label}
              </Link>
            );
          }
          return (
            <div key={category.id} className={`nav-cat${open ? ' open' : ''}`}>
              {/* 좁은 화면에서는 갈래 이름이 단추가 된다 (그 갈래의 첫 화면으로) */}
              <Link to={firstPath(category)} className="nav-cat-label" id={`nav-cat-${category.id}`}>
                {category.label}
              </Link>
              <div className="nav-cat-items" role="group" aria-labelledby={`nav-cat-${category.id}`}>
                {category.items.map((item) => {
                  const active = here.item === item;
                  return (
                    <Link key={item.label} to={firstPath(item)} className={`nav-item sub${active ? ' active' : ''}`} aria-current={active ? 'page' : undefined}>
                      {item.label}
                    </Link>
                  );
                })}
              </div>
            </div>
          );
        })}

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
        {here.item && (
          <div className="settings-where">
            <p className="settings-crumb">
              <span>{here.category.label}</span>
              <span aria-hidden="true">›</span>
              <strong>{here.item.label}</strong>
            </p>
            {here.item.tabs && (
              <nav className="adm-tabs settings-tabs" aria-label={`${here.item.label} 안의 화면`}>
                {here.item.tabs.map((tab) => (
                  <Link key={tab.to} to={tab.to} className={`adm-tab${here.tab === tab ? ' active' : ''}`} aria-current={here.tab === tab ? 'page' : undefined}>
                    {tab.label}
                  </Link>
                ))}
              </nav>
            )}
          </div>
        )}
        <Outlet />
      </main>
    </div>
  );
}
