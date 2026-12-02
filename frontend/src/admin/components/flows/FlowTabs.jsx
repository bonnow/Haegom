import { NavLink } from 'react-router-dom';

const tabClass = ({ isActive }) => (isActive ? 'adm-tab active' : 'adm-tab');

// 관리자 > Flow & Action 하위 탭
export default function FlowTabs() {
  return (
    <nav className="adm-tabs" aria-label="플로우 · 동작 설정">
      <NavLink to="/admin/flows" end className={tabClass}>
        플로우
      </NavLink>
      <NavLink to="/admin/flows/actions" className={tabClass}>
        동작
      </NavLink>
    </nav>
  );
}
