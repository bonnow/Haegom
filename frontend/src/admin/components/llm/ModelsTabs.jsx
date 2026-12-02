import { NavLink } from 'react-router-dom';

export default function ModelsTabs() {
  return (
    <nav className="adm-tabs" aria-label="AI 모델 설정">
      <NavLink to="/admin/models" end className={({ isActive }) => (isActive ? 'adm-tab active' : 'adm-tab')}>
        모델
      </NavLink>
      <NavLink to="/admin/models/usage" className={({ isActive }) => (isActive ? 'adm-tab active' : 'adm-tab')}>
        사용량
      </NavLink>
    </nav>
  );
}
