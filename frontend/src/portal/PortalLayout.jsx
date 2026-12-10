import { useCallback, useEffect, useState } from 'react';
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../auth/useAuth';
import { useWidgetLayout } from './widgets/useWidgetLayout';
import { useAgentChat } from '../chat/useAgentChat';
import { useDoneInbox } from './useDoneInbox';
import { Brand, BrandMark, Icon } from '../brand/Brand';
import { api } from '../lib/api';

function getInitials(name) {
  const parts = (name || '?').trim().split(/\s+/);
  const initials = parts.length > 1 ? parts[0][0] + parts[parts.length - 1][0] : parts[0].slice(0, 2);
  return initials.toUpperCase();
}

function menuClass({ isActive }) {
  return isActive ? 'haegom-menu-item active' : 'haegom-menu-item';
}

// 옆 메뉴에 보여 줄 지난 대화 수 — 더 보려면 "지난 대화" 로 간다
const RECENT_SHOWN = 12;

// ==========================================
// 일반 임직원용 포털 레이아웃 (사이드바 + 페이지)
//   옆 메뉴는 책상 위 앱처럼: 접기 단추 · 새 대화 · 지난 대화 목록 (2026-12-09).
//   나중에 설치 파일로 내는 앱에서도 같은 모양으로 쓴다.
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

  // 옆 메뉴의 지난 대화 목록 — 대화가 바뀌거나 답이 끝날 때마다 다시 받는다. 못 받아도 조용히 넘어간다
  const [recent, setRecent] = useState([]);
  const [opening, setOpening] = useState(null);
  const chatBusy = chat.busy;
  const currentId = chat.conversationId;
  useEffect(() => {
    if (chatBusy) return undefined;
    let alive = true;
    api
      .get('/agent/conversations')
      .then((res) => alive && setRecent((res.data.items || []).slice(0, RECENT_SHOWN)))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [chatBusy, currentId, location.pathname]);

  const fresh = new Set((inbox.items || []).map((item) => item.conversationId).filter(Boolean));

  // 로고 — 열려 있던 대화를 내려놓고 처음 화면(인사말 · 위젯)으로. 답을 기다리는 중이면 대화는 그대로 둔다
  function goHome() {
    if (!chat.busy) {
      chat.reset();
      setQuery('');
    }
  }

  function newChat() {
    if (chat.busy) return;
    chat.reset();
    setQuery('');
    navigate('/');
  }

  async function openRecent(item) {
    if (chat.busy || opening) return;
    if (chat.conversationId === item.id) {
      navigate('/');
      return;
    }
    setOpening(item.id);
    try {
      await chat.open(item.id);
      if (fresh.has(item.id)) inbox.refresh();
      navigate('/');
    } catch {
      // 못 열면 전체 목록으로 보낸다 — 거기서 다시 누르면 이유가 보인다
      navigate('/history');
    }
    setOpening(null);
  }

  const roleLabel = user.rank === 'owner' ? '주인' : user.role === 'admin' ? '관리자' : user.kind === 'external' ? '고객' : '직원';
  const isWidgetPage = location.pathname.startsWith('/widgets');
  // 홈(= 어시스턴트 대화) 화면에서는 사이드바에 이미 있는 브랜드를 한 번 더 띄우지 않는다
  const isChatPage = location.pathname === '/';

  return (
    <div className="haegom-layout">
      <nav className={isSidebarOpen ? 'haegom-sidebar' : 'haegom-sidebar collapsed'}>
        <div className="haegom-sidebar-header">
          {isSidebarOpen ? (
            <>
            <Link to="/" className="haegom-brand" style={{ color: 'inherit', textDecoration: 'none' }} onClick={goHome} title="홈으로">
              <Brand size={26} />
            </Link>
            <button
              type="button"
              className="haegom-hamburger"
              onClick={() => setIsSidebarOpen(!isSidebarOpen)}
              aria-label="옆 메뉴 접기"
              aria-expanded={isSidebarOpen}
              title="옆 메뉴 접기"
            >
              <Icon name="sidebar" size={22} />
            </button>
            </>
          ) : (
            // 접었을 때: 로고만 남고, 로고가 펴는 단추가 된다 (마우스를 올리면 펴기 아이콘으로 바뀐다)
            <button type="button" className="haegom-expand" onClick={() => setIsSidebarOpen(true)} aria-label="옆 메뉴 펴기" aria-expanded={false} title="옆 메뉴 펴기">
              <span className="haegom-expand-mark"><BrandMark size={26} /></span>
              <span className="haegom-expand-icon"><Icon name="sidebar" size={22} /></span>
            </button>
          )}
        </div>

        <ul className="haegom-menu">
          <li>
            <button type="button" className="haegom-menu-item haegom-new-chat" onClick={newChat} disabled={chat.busy} title="새 대화">
              <span className="icon"><Icon name="compose" /></span>
              <span className="menu-text">새 대화</span>
            </button>
          </li>
          {user.kind !== 'external' && (
            <li>
              <NavLink to="/widgets" className={menuClass}>
                <span className="icon"><Icon name="grid" /></span>
                <span className="menu-text">위젯</span>
              </NavLink>
            </li>
          )}
          {user.kind !== 'external' && (
            <li>
              <NavLink to="/calendar" className={menuClass}>
                <span className="icon"><Icon name="calendar" /></span>
                <span className="menu-text">캘린더</span>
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

        {recent.length > 0 && (
          <ul className="haegom-recent" aria-label="지난 대화 목록">
            {recent.map((item) => {
              const isOpen = location.pathname === '/' && chat.conversationId === item.id;
              return (
                <li key={item.id}>
                  <button
                    type="button"
                    className={isOpen ? 'haegom-recent-item active' : 'haegom-recent-item'}
                    onClick={() => openRecent(item)}
                    disabled={chat.busy || Boolean(opening)}
                    aria-current={isOpen ? 'page' : undefined}
                    title={item.title || '제목 없는 대화'}
                  >
                    <span className="haegom-recent-title">{item.title || '제목 없는 대화'}</span>
                    {fresh.has(item.id) && <span className="haegom-recent-dot" aria-label="새 결과" />}
                  </button>
                </li>
              );
            })}
          </ul>
        )}

        <div className="haegom-user-wrap">
          {isUserMenuOpen && (
            <div className="haegom-user-menu" role="menu">
              <div className="haegom-user-menu-header">
                <strong>{user.displayName}</strong>
                <span>{user.email || user.username}</span>
                <span className="haegom-user-menu-meta">{roleLabel}</span>
              </div>
              {user.role === 'admin' && (
                <Link to="/admin" className="haegom-user-menu-item" role="menuitem" onClick={() => setIsUserMenuOpen(false)}>
                  <Icon name="gear" size={18} /> 설정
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
          <div className="haegom-user-row">
            <button
              type="button"
              className="haegom-user"
              onClick={() => setIsUserMenuOpen(!isUserMenuOpen)}
              aria-haspopup="menu"
              aria-expanded={isUserMenuOpen}
            >
              <div className="user-avatar">{getInitials(user.displayName)}</div>
              <span className="menu-text haegom-user-text">
                <span className="haegom-user-name">{user.displayName}</span>
                <span className="haegom-user-role">{roleLabel}</span>
              </span>
            </button>
          </div>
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
