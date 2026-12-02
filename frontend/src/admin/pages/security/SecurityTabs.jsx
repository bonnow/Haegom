import { NavLink } from 'react-router-dom';

const tabClass = ({ isActive }) => (isActive ? 'adm-tab active' : 'adm-tab');

// 관리자 > Security 하위 탭
export default function SecurityTabs() {
  return (
    <nav className="adm-tabs" aria-label="보안 설정">
      <NavLink to="/admin/security" end className={tabClass}>
        한눈에 보기
      </NavLink>
      <NavLink to="/admin/security/encryption" className={tabClass}>
        암호화
      </NavLink>
      <NavLink to="/admin/security/network" className={tabClass}>
        네트워크
      </NavLink>
      <NavLink to="/admin/security/tokens" className={tabClass}>
        서비스 토큰
      </NavLink>
      <NavLink to="/admin/security/audit" className={tabClass}>
        감사 기록
      </NavLink>
    </nav>
  );
}

export function SecurityHeader({ children }) {
  return (
    <>
      <header className="adm-page-header">
        <h2 className="adm-page-title">보안</h2>
        <p className="adm-page-desc">{children}</p>
      </header>
      <SecurityTabs />
    </>
  );
}

export function formatWhen(value) {
  if (!value) return '—';
  return new Date(value).toLocaleString('ko-KR', { year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}
