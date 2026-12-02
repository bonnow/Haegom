// 위젯 본문의 공통 상태 표시 (로딩 / 비어 있음 / 연결 없음 / 오류)
export function WidgetLoading({ rows = 3 }) {
  return (
    <div className="w-skeleton" aria-label="불러오는 중">
      {Array.from({ length: rows }).map((_, index) => (
        <span key={index} className="w-skeleton-row" />
      ))}
    </div>
  );
}

export function WidgetMessage({ icon, title, hint, action }) {
  return (
    <div className="w-state">
      {icon && <span className="w-state-icon">{icon}</span>}
      <p className="w-state-title">{title}</p>
      {hint && <p className="w-state-hint">{hint}</p>}
      {action}
    </div>
  );
}

// 위임 자격이 없어서 막힌 것 — 남의 권한으로 읽은 데이터를 대신 보여주지 않는다 (docs/permissions.md)
export function WidgetNeedsConnection({ message }) {
  return <WidgetMessage icon="🔐" title="계정을 연결하면 볼 수 있어요" hint={message} />;
}

export function WidgetNotConfigured({ what }) {
  return <WidgetMessage icon="🔌" title={`${what} 이(가) 아직 연결되지 않았어요`} hint="관리자가 연결에서 연결할 수 있어요." />;
}

export function WidgetError({ message, onRetry }) {
  return (
    <WidgetMessage
      icon="⚠️"
      title="지금은 불러올 수 없어요"
      hint={message}
      action={
        onRetry ? (
          <button type="button" className="w-link-btn" onClick={onRetry}>
            다시 시도
          </button>
        ) : null
      }
    />
  );
}

// 위젯 안의 링크는 항상 새 탭 (포털 세션을 벗어나지 않게)
export function ExternalLink({ href, children, className }) {
  if (!href) return <span className={className}>{children}</span>;
  return (
    <a className={className} href={href} target="_blank" rel="noopener noreferrer">
      {children}
    </a>
  );
}
