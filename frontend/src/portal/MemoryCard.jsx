import { useEffect, useState } from 'react';
import { api, getErrorMessage } from '../lib/api';

// ==========================================
// 해곰이 기억하는 것 — 대화하다가 적어 둔 것을 본인이 보고, 지우고, 직접 적고, 끄는 곳
//   본인만 본다 (backend/agent/memory.js). AI 를 다시 가르치는 것이 아니라 메모장이라, 지우면 바로 없어진다.
// ==========================================
function when(iso) {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : `${d.getMonth() + 1}월 ${d.getDate()}일`;
}

export default function MemoryCard() {
  const [data, setData] = useState(null);
  const [state, setState] = useState('loading'); // loading | ready | busy | failed
  const [error, setError] = useState('');
  const [text, setText] = useState('');
  const [confirmAll, setConfirmAll] = useState(false);

  useEffect(() => {
    let alive = true;
    api
      .get('/agent/memory')
      .then((res) => {
        if (!alive) return;
        setData(res.data);
        setState('ready');
      })
      .catch(() => alive && setState('failed'));
    return () => {
      alive = false;
    };
  }, []);

  async function run(call) {
    setState('busy');
    setError('');
    try {
      const res = await call();
      setData(res.data);
      setState('ready');
      return true;
    } catch (err) {
      setError(getErrorMessage(err, '처리하지 못했어요. 다시 시도해 주세요.'));
      setState('ready');
      return false;
    }
  }

  async function add(e) {
    e.preventDefault();
    if (!text.trim()) return;
    if (await run(() => api.post('/agent/memory', { text }))) setText('');
  }

  if (state === 'loading') return null;
  if (state === 'failed' || !data) {
    return (
      <section className="adm-card">
        <h2 className="adm-card-title">해곰이 기억하는 것</h2>
        <p className="adm-card-desc">불러오지 못했어요. 화면을 새로 고쳐 주세요.</p>
      </section>
    );
  }

  const busy = state === 'busy';
  const items = data.items || [];
  return (
    <section className="adm-card" id="my-memory">
      <h2 className="adm-card-title">해곰이 기억하는 것{items.length > 0 ? ` ${items.length}개` : ''}</h2>
      <p className="adm-card-desc">
        대화하다가 알려 주신 것을 적어 두고 다음 대화에서 써요. 나만 볼 수 있고, 지우면 바로 잊어요. 메일이나 문서에서 읽은 내용은 적지 않아요.
      </p>

      <label className="memory-switch">
        <input type="checkbox" id="memory-on" checked={!data.paused} disabled={busy} onChange={(e) => run(() => api.put('/agent/memory/paused', { paused: !e.target.checked }))} />
        <span>대화에서 알게 된 것을 기억하기</span>
      </label>
      {data.paused && <p className="memory-note">지금은 새로 기억하지 않아요. 아래에 적혀 있는 것은 계속 써요.</p>}

      {error && (
        <div className="adm-alert error" role="alert">
          {error}
        </div>
      )}

      {items.length === 0 ? (
        <p className="memory-empty">아직 기억해 둔 것이 없어요. 대화에서 "우리 거래처 한빛상사 담당자는 박 대리야" 처럼 알려 주거나 아래에 직접 적어 보세요.</p>
      ) : (
        <ul className="memory-list">
          {items.map((item) => (
            <li key={item.id}>
              <span className="memory-text">{item.text}</span>
              <span className="memory-meta">
                {when(item.createdAt)} · {item.by === 'me' ? '직접 적음' : '대화에서'}
              </span>
              <button type="button" className="adm-btn ghost small" disabled={busy} onClick={() => run(() => api.delete(`/agent/memory/${encodeURIComponent(item.id)}`))} aria-label={`지우기: ${item.text}`}>
                지우기
              </button>
            </li>
          ))}
        </ul>
      )}

      <form className="memory-add" onSubmit={add}>
        <input className="adm-input" id="memory-text" value={text} onChange={(e) => setText(e.target.value)} maxLength={200} placeholder="직접 적기 — 예: 견적서는 항상 부가세 별도로 써요" aria-label="기억할 내용 직접 적기" />
        <button type="submit" className="adm-btn secondary" disabled={busy || !text.trim()}>
          기억시키기
        </button>
      </form>

      {items.length > 0 &&
        (confirmAll ? (
          <p className="memory-clear">
            <span>{items.length}개를 모두 지울까요? 되돌릴 수 없어요.</span>
            <button
              type="button"
              className="adm-btn danger small"
              disabled={busy}
              onClick={async () => {
                await run(() => api.delete('/agent/memory'));
                setConfirmAll(false);
              }}
            >
              모두 지우기
            </button>
            <button type="button" className="adm-btn secondary small" onClick={() => setConfirmAll(false)}>
              그만두기
            </button>
          </p>
        ) : (
          <p className="memory-clear">
            <button type="button" className="memory-clear-link" onClick={() => setConfirmAll(true)}>
              전부 지우기
            </button>
          </p>
        ))}
    </section>
  );
}
