import { useState } from 'react';
import { useOutletContext } from 'react-router-dom';
import { getErrorMessage } from '../lib/api';
import WidgetContent from './widgets/WidgetContent';
import WidgetGrid from './widgets/WidgetGrid';
import WidgetCatalogPanel from './widgets/WidgetCatalogPanel';
import { addItem, removeItem } from './widgets/gridLayout';

// ==========================================
// 내 위젯 편집 (/widgets)
// 편집 중 변경은 draft 에만 반영되고 Save 시 서버에 저장
// ==========================================
export default function WidgetPage() {
  const { widgets, startChat } = useOutletContext();

  const [draft, setDraft] = useState(null);
  const [showAddPanel, setShowAddPanel] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const isEditMode = draft !== null;

  function startEdit() {
    setDraft(widgets.layout);
    setError('');
  }

  function cancelEdit() {
    setDraft(null);
    setShowAddPanel(false);
    setError('');
  }

  function resetCanvas() {
    setDraft(widgets.defaultLayout);
  }

  async function saveCanvas() {
    setSaving(true);
    setError('');
    try {
      await widgets.save(draft);
      setDraft(null);
      setShowAddPanel(false);
    } catch (err) {
      setError(getErrorMessage(err, "위젯을 저장하지 못했어요. 다시 해 보세요."));
    }
    setSaving(false);
  }

  function toggleWidget(definition) {
    const placed = draft.find((item) => item.type === definition.type);
    if (placed) {
      if (!placed.locked) setDraft(removeItem(draft, placed.i));
      return;
    }
    const newItem = {
      i: `${definition.type}-${Date.now().toString(36)}`,
      type: definition.type,
      w: definition.defaultSize.w,
      h: definition.defaultSize.h,
    };
    setDraft(addItem(draft, newItem, definition));
  }

  const layout = isEditMode ? draft : widgets.layout;

  return (
    <div className="canvas-container">
      <div className="canvas-top-bar">
        <div className="canvas-header-title">
          <h2>위젯</h2>
          <p>나에게 중요한 것들을 모아 두는 공간이에요.</p>
        </div>
        {widgets.status === 'ready' &&
          (isEditMode ? (
            <div className="canvas-edit-controls">
              <button className="canvas-icon-btn" onClick={() => setShowAddPanel(true)} aria-label="위젯 추가">
                ＋
              </button>
              <div className="canvas-divider"></div>
              <button className="canvas-text-btn" onClick={resetCanvas} disabled={saving}>
                처음으로
              </button>
              <button className="canvas-icon-btn cancel" onClick={cancelEdit} aria-label="그만 고치기" disabled={saving}>
                ✕
              </button>
              <button className="canvas-save-btn" onClick={saveCanvas} disabled={saving}>
                {saving ? '저장하는 중…' : '저장'}
              </button>
            </div>
          ) : (
            <button className="canvas-pencil-btn" onClick={startEdit} aria-label="위젯 고치기">
              ✏️
            </button>
          ))}
      </div>

      <div className="widget-page-status">
        {isEditMode ? (
          <span>끌어서 옮기기 · 오른쪽 아래 모서리를 끌어 크기 바꾸기 · 🔒 위젯은 회사에서 정한 필수 위젯</span>
        ) : (
          widgets.status === 'ready' && (
            <span>{widgets.customized ? '내가 바꾼 배치' : "회사 기본 배치"}</span>
          )
        )}
      </div>

      {error && (
        <div className="widget-page-error" role="alert">
          {error}
        </div>
      )}

      <div className="widget-page-grid">
        {widgets.status === 'loading' && <div className="wg-loading" aria-label="위젯을 불러오는 중" />}
        {widgets.status === 'error' && <p className="wg-error">{widgets.error}</p>}
        {widgets.status === 'ready' && (
          <WidgetGrid
            layout={layout}
            catalogByType={widgets.catalogByType}
            editable={isEditMode}
            onChange={setDraft}
            onRemove={(id) => setDraft(removeItem(draft, id))}
            renderContent={(item, definition) => <WidgetContent widget={item} definition={definition} onStartChat={startChat} />}
          />
        )}
      </div>

      {isEditMode && showAddPanel && (
        <WidgetCatalogPanel
          catalog={widgets.catalog}
          layout={draft}
          onToggle={toggleWidget}
          onClose={() => setShowAddPanel(false)}
        />
      )}
    </div>
  );
}
