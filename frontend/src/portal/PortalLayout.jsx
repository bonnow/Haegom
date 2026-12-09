import { useCallback, useState } from 'react';
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../auth/useAuth';
import { useWidgetLayout } from './widgets/useWidgetLayout';
import { useAgentChat } from '../chat/useAgentChat';
import { useDoneInbox } from './useDoneInbox';
import { Brand, Icon } from '../brand/Brand';

function getInitials(name) {
  const parts = (name || '?').trim().split(/\s+/);
  const initials = parts.length > 1 ? parts[0][0] + parts[parts.length - 1][0] : parts[0].slice(0, 2);
  return initials.toUpperCase();
}

function menuClass({ isActive }) {
  return isActive ? 'haegom-menu-item active' : 'haegom-menu-item';
}

// ==========================================
// 일반 임직원용 포털 레이아웃 (사이드바 + 페이지)
// 탭을 이동해도 채팅/위젯 상태가 유지되도록 레이아웃에서 상태를 들고 Outlet context로 전달
// ==========================================
export default function PortalLayout() {
  const { user, logout } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();

  const [isSidebarOpen, setIsSidebarOpen] = useState(true);
  const [isUserMenuOpen, setIsUserMenuOpen] = useState(false);
  // 사용자별 위젯 레이아웃 (서버 저장)
  const widgets = useWidgetLayout();
  // 어시스턴트 대화 (연동 도구 사용) — 탭을 옮겨도 유지
  const chat = useAgentChat('/agent/chat');
  const [query, setQuery] = useState('');
  // 해곰이 혼자 해 둔 일 중 아직 안 본 것 (홈 목록 · 지난 대화 표시 · 메뉴 숫자)
  const inbox = useDoneInbox(user.kind !== 'external');

  // 커스텀 위젯에서 Haegom.startChat(text) 호출 시: 홈 입력창에 채워두고 사용자가 보내도록
  const startChat = useCallback(
    (text) => {
      setQuery(text);
      navigate('/');
    },
    [navigate]
  );

  const isWidgetPage = location.pathname.startsWith('/widgets');
  // 홈(= 어시스턴트 대화) 화면에서는 사이드바에 이미 있는 브랜드를 한 번 더 띄우지 않는다
  const isChatPage = location.pathname === '/';

  return (
    <div className="haegom-layout">
      <nav className={isSidebarOpen ? 'haegom-sidebar' : 'haegom-sidebar collapsed'}>
        <div className="haegom-sidebar-header">
          <button className="haegom-hamburger" onClick={() => setIsSidebarOpen(!isSidebarOpen)} aria-label="메뉴 접기/펴기">
            <Icon name="menu" size={22} />
          </button>
          <Link to="/" className="haegom-brand" style={{ color: 'inherit', textDecoration: 'none' }}>
            <Brand size={26} />
          </Link>
        </div>

        <ul className="haegom-menu">
          <li>
            <NavLink to="/" end className={menuClass}>
              <span className="icon"><Icon name="home" /></span>
              <span className="menu-text">홈</span>
            </NavLink>
          </li>
          {user.kind !== 'external' && (
            <li>
              <NavLink to="/widgets" className={menuClass}>
                <span className="icon"><Icon name="grid" /></span>
                <span className="menu-text">위젯</span>
              </NavLink>
            </li>
          )}
        </ul>

        <div className="haegom-menu-divider"></div>

        <ul className="haegom-menu">
          <li>
            <NavLink to="/history" className={menuClass}>
              <span className="icon"><Icon name="clock" /></span>
              <span className="menu-text">지난 대화</span>
              {inbox.count > 0 && (
                <span className="menu-count" aria-label={`새 결과 ${inbox.count}건`}>
                  {inbox.count}
                </span>
              )}
            </NavLink>
          </li>
        </ul>

        <div className="haegom-user-wrap">
          {isUserMenuOpen && (
            <div className="haegom-user-menu" role="menu">
              <div className="haegom-user-menu-header">
                <strong>{user.displayName}</strong>
                <span>{user.email || user.username}</span>
                <span className="haegom-user-menu-meta">
                  {user.rank === 'owner' ? '주인' : user.role === 'admin' ? '관리자' : user.kind === 'external' ? '고객' : '직원'}
                </span>
              </div>
              {user.role === 'admin' && (
                <Link to="/admin" className="haegom-user-menu-item" role="menuitem">
                  <Icon name="settings" size={18} /> 설정
                </Link>
              )}
              <Link to="/account" className="haegom-user-menu-item" role="menuitem" onClick={() => setIsUserMenuOpen(false)}>
                <Icon name="user" size={18} /> 내 계정
              </Link>
              <button type="button" className="haegom-user-menu-item" role="menuitem" onClick={logout}>
                <Icon name="logout" size={18} /> 로그아웃
              </button>
            </div>
          )}
          <button
            type="button"
            className="haegom-user"
            onClick={() => setIsUserMenuOpen(!isUserMenuOpen)}
            aria-haspopup="menu"
            aria-expanded={isUserMenuOpen}
          >
            <div className="user-avatar">{getInitials(user.displayName)}</div>
            <span className="menu-text">{user.displayName}</span>
          </button>
        </div>
      </nav>

      <main className="haegom-main">
        {!isWidgetPage && !isChatPage && (
          <header className="minimal-header">
            <Brand size={26} />
          </header>
        )}
        <Outlet context={{ widgets, chat, query, setQuery, startChat, inbox }} />
      </main>
    </div>
  );
}
