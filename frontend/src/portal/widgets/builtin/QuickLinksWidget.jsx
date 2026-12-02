import { useState } from 'react';
import { api, getErrorMessage } from '../../../lib/api';
import { useWidgetData } from '../useWidgetData';
import { ExternalLink, WidgetError, WidgetLoading } from './WidgetStates';

// 관리자가 올린 링크 + 내가 담은 링크
//   · 관리자가 🔒 고정한 링크는 숨길 수 없다 (위젯 레이아웃의 고정 위젯과 같은 규칙)
//   · 내 링크 추가·삭제는 이 위젯 안에서 바로 한다
export default function QuickLinksWidget() {
  const { status, data, error, reload } = useWidgetData('quick_links');
  // 저장에 성공한 서버 응답만 local 에 담는다 — 서버 데이터를 effect 로 복사하지 않는다
  const [local, setLocal] = useState(null);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState({ label: '', url: '' });
  const [saveError, setSaveError] = useState('');
  const [busy, setBusy] = useState(false);
  const view = local || data;
  const setView = setLocal;

  if (status === 'loading' && !view) return <WidgetLoading rows={2} />;
  if (status === 'error' && !view) return <WidgetError message={error} onRetry={reload} />;
  if (!view) return <WidgetLoading rows={2} />;

  async function persist(next) {
    setBusy(true);
    setSaveError('');
    const previous = view;
    setView({ ...view, ...next });
    try {
      const res = await api.put('/widgets/quick-links', { own: next.own, hidden: next.hidden });
      setView(res.data);
    } catch (err) {
      setView(previous);
      setSaveError(getErrorMessage(err, "링크를 저장하지 못했어요."));
    } finally {
      setBusy(false);
    }
  }

  function addLink(event) {
    event.preventDefault();
    if (!draft.label.trim() || !draft.url.trim() || busy) return;
    persist({ own: [...view.own, { label: draft.label, url: draft.url }], hidden: view.hidden });
    setDraft({ label: '', url: '' });
  }

  function removeOwn(id) {
    persist({ own: view.own.filter((link) => link.id !== id), hidden: view.hidden });
  }

  function hideAdmin(id) {
    persist({ own: view.own, hidden: [...view.hidden, id] });
  }

  function restore(id) {
    persist({ own: view.own, hidden: view.hidden.filter((value) => value !== id) });
  }

  async function resetMine() {
    setBusy(true);
    setSaveError('');
    try {
      const res = await api.delete('/widgets/quick-links');
      setView(res.data);
      setEditing(false);
    } catch (err) {
      setSaveError(getErrorMessage(err, "링크를 처음으로 되돌리지 못했어요."));
    } finally {
      setBusy(false);
    }
  }

  const full = view.own.length >= view.maxOwn;

  return (
    <div className="w-stack">
      <div className="w-chip-grid">
        {view.links.map((link) => (
          <span key={link.id} className={editing ? 'w-link-chip editing' : 'w-link-chip'}>
            <ExternalLink className="w-link-chip-body" href={editing ? null : link.url}>
              <span aria-hidden="true">{link.icon || (link.source === 'mine' ? '⭐' : '🔗')}</span>
              {link.label}
            </ExternalLink>
            {editing && !link.locked && (
              <button
                type="button"
                className="w-chip-x"
                disabled={busy}
                aria-label={link.source === 'mine' ? `${link.label} 삭제` : `${link.label} 숨기기`}
                title={link.source === 'mine' ? '삭제' : '이 회사 링크 숨기기'}
                onClick={() => (link.source === 'mine' ? removeOwn(link.id) : hideAdmin(link.id))}
              >
                ×
              </button>
            )}
            {editing && link.locked && (
              <span className="w-chip-lock" title="관리자가 고정한 링크예요" aria-label="관리자가 고정함">
                🔒
              </span>
            )}
          </span>
        ))}

        {!full && (
          <button type="button" className="w-link-chip add" onClick={() => setEditing(true)} disabled={busy}>
            ＋ 추가
          </button>
        )}
      </div>

      {view.links.length === 0 && !editing && <p className="w-row-meta">매일 여는 페이지를 추가하세요.</p>}

      {editing && (
        <>
          <form className="w-inline-form" onSubmit={addLink}>
            <input
              className="w-input"
              type="text"
              maxLength={60}
              placeholder="이름"
              value={draft.label}
              onChange={(event) => setDraft({ ...draft, label: event.target.value })}
            />
            <input
              className="w-input"
              type="text"
              maxLength={2000}
              placeholder="https://…"
              value={draft.url}
              onChange={(event) => setDraft({ ...draft, url: event.target.value })}
            />
            <button type="submit" className="w-btn primary" disabled={!draft.label.trim() || !draft.url.trim() || busy || full}>
              추가
            </button>
          </form>
          {full && <p className="w-row-meta">링크가 최대 {view.maxOwn} 개예요. 하나를 지워야 추가할 수 있어요.</p>}

          {view.hiddenLinks.length > 0 && (
            <p className="w-row-meta">
              숨긴 링크:{' '}
              {view.hiddenLinks.map((link) => (
                <button key={link.id} type="button" className="w-link-btn subtle" disabled={busy} onClick={() => restore(link.id)}>
                  {link.label} ↩
                </button>
              ))}
            </p>
          )}

          <div className="w-btn-row">
            <button type="button" className="w-link-btn" onClick={() => setEditing(false)}>
              완료
            </button>
            {view.customized && (
              <button type="button" className="w-link-btn subtle" disabled={busy} onClick={resetMine}>
                회사 링크로 되돌리기
              </button>
            )}
          </div>
        </>
      )}

      {!editing && view.links.length > 0 && (
        <button type="button" className="w-link-btn subtle" onClick={() => setEditing(true)}>
          링크 고치기
        </button>
      )}

      {saveError && <p className="w-inline-error">{saveError}</p>}
    </div>
  );
}
