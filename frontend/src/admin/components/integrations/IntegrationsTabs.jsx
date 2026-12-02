import { NavLink } from 'react-router-dom';

const tabClass = ({ isActive }) => (isActive ? 'adm-tab active' : 'adm-tab');

// 관리자 > Integrations 하위 탭
export default function IntegrationsTabs() {
  return (
    <nav className="adm-tabs" aria-label="연결 설정">
      <NavLink to="/admin/integrations" end className={tabClass}>
        연결
      </NavLink>
      <NavLink to="/admin/integrations/assistant" className={tabClass}>
        해곰
      </NavLink>
      <NavLink to="/admin/integrations/directory" className={tabClass}>
        주소록
      </NavLink>
      <NavLink to="/admin/integrations/activity" className={tabClass}>
        활동
      </NavLink>
    </nav>
  );
}
