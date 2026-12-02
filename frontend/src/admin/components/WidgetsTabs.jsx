import { NavLink } from 'react-router-dom';

// 관리자 > Widgets 하위 탭
export default function WidgetsTabs() {
  return (
    <nav className="adm-tabs" aria-label="위젯 설정">
      <NavLink to="/admin/widgets" end className={({ isActive }) => (isActive ? 'adm-tab active' : 'adm-tab')}>
        기본 배치
      </NavLink>
      <NavLink to="/admin/widgets/content" className={({ isActive }) => (isActive ? 'adm-tab active' : 'adm-tab')}>
        포털 내용
      </NavLink>
      <NavLink to="/admin/widgets/custom" className={({ isActive }) => (isActive ? 'adm-tab active' : 'adm-tab')}>
        직접 만든 위젯
      </NavLink>
    </nav>
  );
}
