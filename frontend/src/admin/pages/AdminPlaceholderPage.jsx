// 기존 관리자 탭(매핑/설정/동기화/AI 테스트) 자리 — 이전 App.jsx의 placeholder 그대로
export default function AdminPlaceholderPage({ icon, title, description }) {
  return (
    <div className="tab-content">
      <h2>
        {icon} {title}
      </h2>
      <p>{description}</p>
    </div>
  );
}
