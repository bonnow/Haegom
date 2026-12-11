import { useEffect, useState } from 'react';
import { api, getErrorMessage } from '../../lib/api';
import WidgetGrid from '../../portal/widgets/WidgetGrid';
import WidgetContent from '../../portal/widgets/WidgetContent';
import WidgetCatalogPanel from '../../portal/widgets/WidgetCatalogPanel';
import WidgetsTabs from '../components/WidgetsTabs';
import { addItem, layoutsEqual, removeItem } from '../../portal/widgets/gridLayout';

// ==========================================
// 관리자 > Widgets: 전 직원 기본 레이아웃 + 고정(필수) 위젯
// ==========================================
export default function WidgetDefaultsPage() {
  const [data, setData] = useState(null);
  const [draft, setDraft] = useState(null);
  const [loadError, setLoadError] = useState('');
  const [showAddPanel, setShowAddPanel] = useState(false);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState(null);

  useEffect(() => {
    let cancelled = false;
    api
      .get('/admin/widgets/default')
      .then((res) => {
        if (cancelled) return;
        setData(res.data);
        setDraft(res.data.layout);
      })
      .catch((err) => {
        if (!cancelled) setLoadError(getErrorMessage(err, '기본 위젯 배치를 불러오지 못했어요.'));
      });
    return () => {
      cancelled = true;
    };
  }, []);

  if (loadError) {
    return (
      <div className="adm-page">
        <div className="adm-alert error">{loadError}</div>
      </div>
    );
  }
  if (!data) {
    return (
      <div className="adm-page">
        <p className="adm-help">불러오는 중…</p>
      </div>
    );
  }

  const catalogByType = Object.fromEntries(data.catalog.map((definition) => [definition.type, definition]));
  const isDirty = !layoutsEqual(draft, data.layout);
  const lockedCount = draft.filter((item) => item.locked).length;

  function updateDraft(next) {
    setDraft(next);
    setMessage(null);
  }

  function toggleLock(id) {
    updateDraft(draft.map((item) => (item.i === id ? { ...item, locked: !item.locked } : item)));
  }

  function toggleWidget(definition) {
    const placed = draft.find((item) => item.type === definition.type);
    if (placed) {
      updateDraft(removeItem(draft, placed.i));
      return;
    }
    const newItem = {
      i: `${definition.type}-${Date.now().toString(36)}`,
      type: definition.type,
      w: definition.defaultSize.w,
      h: definition.defaultSize.h,
      locked: false,
    };
    updateDraft(addItem(draft, newItem, definition));
  }

  async function handleSave() {
    setSaving(true);
    setMessage(null);
    try {
      const res = await api.put('/admin/widgets/default', { layout: draft });
      setData(res.data);
      setDraft(res.data.layout);
      setMessage({ type: 'success', text: '기본 배치를 저장했어요. 직원이 다음에 포털을 열 때 보여요.' });
    } catch (err) {
      setMessage({ type: 'error', text: getErrorMessage(err, '기본 배치를 저장하지 못했어요.') });
    }
    setSaving(false);
  }

  return (
    <div className="adm-page wide">
      <header className="adm-page-header">
        <h2 className="adm-page-title">기본 배치</h2>
        <p className="adm-page-desc">
          모든 직원이 처음 보는 홈 화면을 정해요. 위젯을 따로 바꾸지 않은 사람에게는 바로 적용돼요. 잠근 위젯은 모두의 화면에 들어가고 뺄 수 없지만, 옮기거나 크기를 바꿀 수는 있어요.
        </p>
      </header>

      <WidgetsTabs />

      <div className="adm-card">
        <div className="adm-card-header">
          <div>
            <h3 className="adm-card-title">기본 배치</h3>
            <p className="adm-card-desc">
              {draft.length} 개 위젯 · {lockedCount} 개 잠김
              {data.updatedAt
                ? ` · 마지막 저장 ${new Date(data.updatedAt).toLocaleString()}${data.updatedBy ? ` by ${data.updatedBy}` : ''}`
                : ' · 기본 제공 배치 사용 중'}
            </p>
          </div>
          <div className="adm-footer-right">
            <button type="button" className="adm-btn secondary" onClick={() => setShowAddPanel(true)}>
              위젯 추가
            </button>
            <button type="button" className="adm-btn ghost" onClick={() => updateDraft(data.layout)} disabled={!isDirty || saving}>
              변경 되돌리기
            </button>
            <button type="button" className="adm-btn primary" onClick={handleSave} disabled={!isDirty || saving}>
              {saving ? '저장하는 중…' : '기본 배치 저장'}
            </button>
          </div>
        </div>

        {message && <div className={`adm-alert ${message.type}`}>{message.text}</div>}

        <p className="adm-help adm-section-help">
          끌어서 옮기고, 오른쪽 아래 모서리를 끌어 크기를 바꾸고, 잠금 버튼으로 필수 위젯을 정하세요.
        </p>

        <div className="adm-widget-canvas">
          {draft.length === 0 ? (
            <div className="adm-empty">
              <strong>기본 배치에 위젯이 없어요</strong>
              <span>직원이 빈 홈 화면으로 시작해요. “위젯 추가” 로 골라 넣으세요.</span>
            </div>
          ) : (
            <WidgetGrid
              layout={draft}
              catalogByType={catalogByType}
              editable
              onChange={updateDraft}
              onRemove={(id) => updateDraft(removeItem(draft, id))}
              // 커스텀 위젯은 공개 대상 그룹과 무관하게 관리자 미리보기 경로로 렌더
              renderContent={(item, definition) => (
                <WidgetContent
                  widget={item}
                  definition={definition}
                  preview
                  previewSrc={
                    definition && definition.source === 'custom'
                      ? `/api/widgets/custom/${encodeURIComponent(definition.type)}/frame?preview=1&version=${definition.version}`
                      : undefined
                  }
                />
              )}
              renderItemActions={(item) => (
                <button
                  type="button"
                  className={item.locked ? 'wg-lock-toggle on' : 'wg-lock-toggle'}
                  aria-pressed={item.locked}
                  onClick={() => toggleLock(item.i)}
                >
                  {item.locked ? '🔒 잠김' : '🔓 잠그기'}
                </button>
              )}
            />
          )}
        </div>
      </div>

      {showAddPanel && (
        <WidgetCatalogPanel
          title="기본 배치에 추가"
          catalog={data.catalog}
          layout={draft}
          allowLockedRemoval
          onToggle={toggleWidget}
          onClose={() => setShowAddPanel(false)}
        />
      )}
    </div>
  );
}
