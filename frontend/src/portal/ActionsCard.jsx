import { useCallback, useEffect, useState } from 'react';
import { api, getErrorMessage } from '../lib/api';

// ==========================================
// 내 계정 › 저장한 작업
//   "고객 일정이 잡히면 이런 메일을 보내 줘" 처럼 내 방식을 저장해 둔 것 (backend/agent/actions.js).
//   대화에서 말로 저장하는 것이 기본이고, 여기서는 보고 · 고치고 · 끄고 · 지운다.
//   내 작업은 나만 본다. 모두에게 적용한 작업은 모두가 보고, 주인 · 관리자만 고친다.
// ==========================================
const STATE = {
  sent: '보냄',
  no_address: '고객 메일 주소가 없어서 안 보냄',
  no_sender: '연결된 메일이 없어서 못 보냄',
  limit: '오늘 자동 메일 한도를 넘어서 못 보냄',
  failed: '보내지 못함',
};
const blank = () => ({ name: '', when: 'booking_added', subject: '', body: '', shop: false });

export default function ActionsCard() {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(null); // null | 'new' | id
  const [form, setForm] = useState(blank());
  const [removing, setRemoving] = useState(null);

  const load = useCallback(() => {
    return api
      .get('/agent/actions')
      .then((res) => {
        setData(res.data);
        setError('');
      })
      .catch((err) => setError(getErrorMessage(err, '불러오지 못했어요. 잠시 뒤 다시 열어 주세요.')));
  }, []);
  useEffect(() => {
    load();
  }, [load]);

  async function send(request, fallback) {
    setBusy(true);
    setError('');
    try {
      const res = await request();
      setData(res.data);
      setEditing(null);
      setRemoving(null);
      return true;
    } catch (err) {
      setError(getErrorMessage(err, fallback));
      return false;
    } finally {
      setBusy(false);
    }
  }

  function startEdit(action) {
    setForm({ name: action.name, when: action.when, subject: action.subject, body: action.body, shop: action.shop });
    setEditing(action.id);
  }
  function startNew() {
    setForm(blank());
    setEditing('new');
  }
  function submit(e) {
    e.preventDefault();
    if (editing === 'new') send(() => api.post('/agent/actions', form), '저장하지 못했어요. 다시 해 주세요.');
    else send(() => api.put(`/agent/actions/${editing}`, form), '고치지 못했어요. 다시 해 주세요.');
  }

  const whenOptions = (data && data.when) || [];
  const chosen = whenOptions.find((w) => w.value === form.when);

  return (
    <section className="adm-card actions-card" id="saved-actions">
      <h2 className="adm-card-title">저장한 작업</h2>
      <p className="adm-card-desc">
        자주 하는 일을 내 방식대로 저장해 두면 해곰이 그대로 해요. 대화에서 <strong>“고객 일정이 잡히면 이런 확인 메일을 보내 줘”</strong> 처럼 말하면 저장돼요.
      </p>

      {error && (
        <div className="adm-alert error" role="alert">
          {error}
        </div>
      )}
      {!data && !error && <p className="adm-card-desc">불러오는 중…</p>}

      {data && data.actions.length === 0 && editing !== 'new' && <p className="actions-empty">아직 저장한 작업이 없어요.</p>}

      {data && data.actions.length > 0 && (
        <ul className="actions-list">
          {data.actions.map((action) =>
            editing === action.id ? null : (
              <li key={action.id} className={`actions-item${action.enabled ? '' : ' off'}`}>
                <div className="actions-head">
                  <strong>{action.name}</strong>
                  <span className="actions-tag">{action.shop ? '모두에게 적용' : '내 작업'}</span>
                  {!action.enabled && <span className="actions-tag muted">꺼짐</span>}
                </div>
                <p className="actions-when">
                  {action.whenLabel} · {action.auto ? '저장한 글 그대로 바로 보내요' : '이 글로 쓰고, 보내기 전에 확인받아요'}
                </p>
                <details className="actions-text">
                  <summary>{action.preview.subject}</summary>
                  <pre>{action.preview.body}</pre>
                  <p className="actions-hint">김영희 님과의 일정을 예시로 채운 모습이에요.</p>
                </details>
                {action.auto && (
                  <p className="actions-runs">
                    지금까지 {action.runs}번 보냈어요{action.lastState && action.lastState !== 'sent' ? ` · 마지막: ${STATE[action.lastState] || action.lastState}` : ''}
                  </p>
                )}
                {action.canEdit ? (
                  removing === action.id ? (
                    <div className="actions-buttons">
                      <span>지울까요?</span>
                      <button type="button" className="adm-btn danger" disabled={busy} onClick={() => send(() => api.delete(`/agent/actions/${action.id}`), '지우지 못했어요.')}>
                        지우기
                      </button>
                      <button type="button" className="adm-btn secondary" onClick={() => setRemoving(null)}>
                        그만두기
                      </button>
                    </div>
                  ) : (
                    <div className="actions-buttons">
                      <button type="button" className="adm-btn secondary" disabled={busy} onClick={() => startEdit(action)}>
                        고치기
                      </button>
                      <button type="button" className="adm-btn secondary" disabled={busy} onClick={() => send(() => api.put(`/agent/actions/${action.id}`, { enabled: !action.enabled }), '바꾸지 못했어요.')}>
                        {action.enabled ? '끄기' : '켜기'}
                      </button>
                      {data.canShare && (
                        <button type="button" className="adm-btn secondary" disabled={busy} onClick={() => send(() => api.put(`/agent/actions/${action.id}`, { shop: !action.shop }), '바꾸지 못했어요.')}>
                          {action.shop ? '내 작업으로 내리기' : '모두에게 적용'}
                        </button>
                      )}
                      <button type="button" className="adm-btn secondary" disabled={busy} onClick={() => setRemoving(action.id)}>
                        지우기
                      </button>
                    </div>
                  )
                ) : (
                  <p className="actions-hint">모두에게 적용된 작업이에요. 주인이나 관리자가 고칠 수 있어요.</p>
                )}
              </li>
            )
          )}
        </ul>
      )}

      {editing && (
        <form className="actions-form" onSubmit={submit}>
          <label htmlFor="action-name">이름</label>
          <input id="action-name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="예: 일정 확인 메일" maxLength={40} />
          <label htmlFor="action-when">언제</label>
          <select id="action-when" value={form.when} onChange={(e) => setForm({ ...form, when: e.target.value })}>
            {whenOptions.map((w) => (
              <option key={w.value} value={w.value}>
                {w.label}
              </option>
            ))}
          </select>
          <p className="actions-hint">
            {chosen && chosen.auto ? '고객 메일 주소가 있는 일정이면, 아래 글이 묻지 않고 바로 나가요.' : '이 메일을 부탁하면 해곰이 아래 글로 쓰고, 보내기 전에 확인받아요.'}
          </p>
          <label htmlFor="action-subject">메일 제목</label>
          <input id="action-subject" value={form.subject} onChange={(e) => setForm({ ...form, subject: e.target.value })} maxLength={150} required />
          <label htmlFor="action-body">메일 글</label>
          <textarea id="action-body" value={form.body} onChange={(e) => setForm({ ...form, body: e.target.value })} rows={8} maxLength={2000} required />
          <p className="actions-hint">
            해곰이 채워 주는 빈칸: {((data && data.placeholders) || []).map((p) => `{${p}}`).join(' ')}
          </p>
          {data && data.canShare && editing === 'new' && (
            <label className="actions-check">
              <input type="checkbox" checked={form.shop} onChange={(e) => setForm({ ...form, shop: e.target.checked })} />
              모두에게 적용 (누가 넣은 일정이든)
            </label>
          )}
          <div className="actions-buttons">
            <button type="submit" className="adm-btn primary" disabled={busy}>
              {busy ? '저장하는 중…' : '저장하기'}
            </button>
            <button type="button" className="adm-btn secondary" onClick={() => setEditing(null)} disabled={busy}>
              그만두기
            </button>
          </div>
        </form>
      )}

      {data && !editing && (
        <div className="actions-buttons">
          <button type="button" className="adm-btn secondary" id="action-new" onClick={startNew}>
            직접 만들기
          </button>
        </div>
      )}
    </section>
  );
}
