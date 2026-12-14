import { useEffect, useState } from 'react';
import { Link, Outlet, useLocation } from 'react-router-dom';
import { useAuth } from '../auth/useAuth';
import { BrandMark } from '../brand/Brand';
import { ADMIN_NAV, firstPath, locate } from './adminNav';

// ==========================================
// 설정 화면의 틀 (/admin/*)
//   왼쪽: 큰 갈래(AI · 연결 · 구성원 · 보안 · 시스템)와 그 안의 세부 메뉴
//   위:   지금 어디인지 한 줄 + 그 세부 메뉴가 여러 화면이면 탭
//   갈래는 하나씩 접고 펼 수 있고, 위의 단추로 한꺼번에 접고 편다. 접어 둔 것은 이 브라우저가 기억한다.
//   메뉴의 뼈대는 adminNav.js 한 곳에 있다
// ==========================================
const FOLD_KEY = 'haegom.settings.folded';
const GROUPS = ADMIN_NAV.filter((category) => category.items).map((category) => category.id);

function readFolded() {
  try {
    const saved = JSON.parse(window.localStorage.getItem(FOLD_KEY) || '[]');
    return Array.isArray(saved) ? saved.filter((id) => GROUPS.includes(id)) : [];
  } catch {
    return []; // 저장소를 못 쓰는 브라우저에서는 전부 펼친 채로
  }
}
export default function AdminLayout() {
  const { user, logout } = useAuth();
  const { pathname } = useLocation();
  const here = locate(pathname);
  const [folded, setFolded] = useState(readFolded);

  useEffect(() => {
    try {
      window.localStorage.setItem(FOLD_KEY, JSON.stringify(folded));
    } catch {
      // 기억하지 못해도 접고 펴는 것은 된다
    }
  }, [folded]);

  const toggle = (id) => setFolded((list) => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id]));
  const allFolded = folded.length === GROUPS.length;

  return (
    <div className="app-container easy">
      <nav className="sidebar settings-nav" aria-label="설정 메뉴">
        <div className="sidebar-logo">
          <BrandMark size={26} />
          <span>설정</span>
        </div>

        <button type="button" className="nav-fold-all" onClick={() => setFolded(allFolded ? [] : GROUPS)}>
          {allFolded ? '모두 펼치기' : '모두 접기'}
        </button>

        {ADMIN_NAV.map((category) => {
          const current = here.category.id === category.id;
          if (!category.items) {
            return (
              <Link key={category.id} to={category.to} className={`nav-item nav-top${current ? ' active' : ''}`} aria-current={current ? 'page' : undefined}>
                {category.label}
              </Link>
            );
          }
          const open = !folded.includes(category.id);
          return (
            <div key={category.id} className={`nav-cat${open ? ' open' : ''}${current ? ' current' : ''}`}>
              <button type="button" className="nav-cat-label" id={`nav-cat-${category.id}`} aria-expanded={open} aria-controls={`nav-cat-items-${category.id}`} onClick={() => toggle(category.id)}>
                <span>{category.label}</span>
                <svg className="nav-cat-chevron" width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
                  <path d="M4 6l4 4 4-4" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </button>
              <div className="nav-cat-items" id={`nav-cat-items-${category.id}`} role="group" aria-labelledby={`nav-cat-${category.id}`} hidden={!open}>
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
            {/* 숨긴 탭(겹치는 화면)은 줄에 세우지 않는다. 볼 탭이 하나뿐이면 줄 자체가 필요 없다 — 숨긴 화면에 와 있을 때는 돌아갈 길로 보여 준다 */}
            {here.item.tabs && (here.item.tabs.filter((t) => !t.hidden).length > 1 || (here.tab && here.tab.hidden)) && (
              <nav className="adm-tabs settings-tabs" aria-label={`${here.item.label} 안의 화면`}>
                {here.item.tabs
                  .filter((t) => !t.hidden)
                  .map((tab) => (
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
