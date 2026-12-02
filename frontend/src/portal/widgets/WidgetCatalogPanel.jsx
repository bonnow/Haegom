// 위젯 추가/제거 패널 (포털 사용자 · 관리자 기본 레이아웃 공용)
export default function WidgetCatalogPanel({ catalog, layout, onToggle, onClose, title = '내 위젯에 추가', allowLockedRemoval = false }) {
  return (
    <div className="canvas-add-panel" role="dialog" aria-label={title}>
      <div className="add-panel-header">
        <h3>{title}</h3>
        <button type="button" className="close-panel-btn" onClick={onClose} aria-label="닫기">
          ✕
        </button>
      </div>
      <div className="add-panel-list">
        {catalog.map((definition) => {
          const placed = layout.find((item) => item.type === definition.type);
          const isRequired = Boolean(placed && placed.locked && !allowLockedRemoval);
          return (
            <label
              key={definition.type}
              className={isRequired ? 'add-panel-item required' : 'add-panel-item'}
              htmlFor={`catalog-${definition.type}`}
            >
              <input
                id={`catalog-${definition.type}`}
                type="checkbox"
                checked={Boolean(placed)}
                disabled={isRequired}
                onChange={() => onToggle(definition)}
                style={{ width: '20px', height: '20px', cursor: isRequired ? 'not-allowed' : 'pointer', flexShrink: 0 }}
              />
              <div className="item-text">
                <strong>{definition.title}</strong>
                <p>{isRequired ? '관리자가 정한 필수 위젯' : definition.description}</p>
              </div>
              <div className="item-icon">{isRequired ? '🔒' : definition.icon}</div>
            </label>
          );
        })}
      </div>
    </div>
  );
}
