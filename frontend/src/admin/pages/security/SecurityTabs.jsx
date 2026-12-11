// 탭은 이제 설정 화면의 틀이 그린다 (admin/AdminLayout.jsx · adminNav.js)
export default function SecurityTabs() {
  return null;
}

export function SecurityHeader({ children, title = '보호 상태' }) {
  return (
    <>
      <header className="adm-page-header">
        <h2 className="adm-page-title">{title}</h2>
        <p className="adm-page-desc">{children}</p>
      </header>
    </>
  );
}

export function formatWhen(value) {
  if (!value) return '—';
  return new Date(value).toLocaleString('ko-KR', { year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}
