import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, getErrorMessage } from '../../lib/api';

// ==========================================
// 연결 › 바깥 AI (2026-12-21, AI 연결 화면에서 옮겼다)
//   위: 연결한 바깥 AI — 키 바꾸기 · 연결 끊기
//   아래: 더 연결하기 — 아직 연결하지 않은 AI 만 보인다. 키를 붙여 넣으면 모델까지 알아서 고른다
//   어느 것을 기본으로 쓸지는 AI › AI 목록에서 고른다
// ==========================================
export default function OutsideAiPage() {
  const [view, setView] = useState(null);
  const [loadError, setLoadError] = useState('');
  const [provider, setProvider] = useState('');
  const [changing, setChanging] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [connecting, setConnecting] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState('');
  const [confirmId, setConfirmId] = useState(null);
  const [disconnecting, setDisconnecting] = useState('');
  const formRef = useRef(null);
  const chosenRef = useRef('');

  const load = useCallback(
    () =>
      api
        .get('/admin/easy/ai')
        .then((res) => {
          setView(res.data);
          setLoadError('');
        })
        .catch((err) => setLoadError(getErrorMessage(err, '바깥 AI 설정을 불러오지 못했어요.'))),
    []
  );
  useEffect(() => {
    load();
  }, [load]);

  async function connect(e) {
    e.preventDefault();
    setError('');
    setDone('');
    setConnecting(true);
    try {
      const res = await api.post('/admin/easy/ai/external', { provider: chosenRef.current, apiKey });
      setApiKey('');
      setChanging('');
      setDone(`${res.data.connectionName.replace(/\s*\(.*\)\s*$/, '')} 을(를) 연결했어요.`);
      await load();
    } catch (err) {
      setError(getErrorMessage(err, '연결하지 못했어요. 다시 시도해 주세요.'));
    } finally {
      setConnecting(false);
    }
  }

  function changeKey(c) {
    setChanging(c.providerId);
    setApiKey('');
    setError('');
    setDone('');
    if (formRef.current) formRef.current.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  async function disconnect(c) {
    setDisconnecting(c.id);
    setError('');
    setDone('');
    try {
      await api.delete(`/admin/easy/ai/external/${encodeURIComponent(c.id)}`);
      setConfirmId(null);
      await load();
    } catch (err) {
      setError(getErrorMessage(err, '끊지 못했어요. 다시 시도해 주세요.'));
    } finally {
      setDisconnecting('');
    }
  }

  if (loadError) {
    return (
      <div className="adm-page easy-page">
        <div className="adm-alert error" role="alert">
          {loadError}
        </div>
      </div>
    );
  }
  if (!view) return <div className="adm-page easy-page easy-loading">불러오는 중…</div>;

  const connected = view.connected || [];
  const external = view.external || [];
  const connectedIds = new Set(connected.map((c) => c.providerId));
  const changingProvider = changing ? external.find((p) => p.id === changing) : null;
  const addable = external.filter((p) => !connectedIds.has(p.id));
  const chosen = changingProvider || addable.find((p) => p.id === provider) || addable[0] || null;
  chosenRef.current = chosen ? chosen.id : '';

  return (
    <div className="adm-page easy-page">
      <header>
        <h1 className="adm-page-title">바깥 AI</h1>
        <p className="adm-page-desc">
          쓰고 있는 AI 를 연결해 두면 PC 사양과 상관없이 똑똑한 답을 받을 수 있어요. 쓴 만큼만 그 회사에 요금을 내요. 어느 것을 기본으로 쓸지는{' '}
          <Link to="/admin/easy/ai">AI › AI 목록</Link>에서 골라요.
        </p>
      </header>

      <section className="adm-card easy-connected">
        <h2 className="adm-card-title">연결한 바깥 AI</h2>
        {!connected.length && <p className="adm-help">아직 연결한 바깥 AI 가 없어요.</p>}
        <ul className="easy-ai-list">
          {connected.map((c) => (
            <li key={c.id} className="easy-ai-row">
              <span className="easy-ai-dot outside" aria-hidden="true" />
              <span className="easy-ai-main">
                <strong>{c.name}</strong>
                <span>
                  {c.models.some((m) => m.grade === 'fast') && c.models.some((m) => m.grade === 'smart') ? '간단한 일용 · 어려운 일용 모델 둘 다' : c.models.map((m) => m.model).join(', ')}
                  {c.searches ? ' · 인터넷 검색도 해요' : ''}
                </span>
              </span>
              <span className="adm-badge success">연결됨</span>
              {confirmId === c.id ? (
                <span className="easy-ai-confirm">
                  <span>{c.name} 키를 지울까요?</span>
                  <button type="button" className="adm-btn danger small" disabled={disconnecting === c.id} onClick={() => disconnect(c)}>
                    {disconnecting === c.id ? '끊는 중…' : '끊기'}
                  </button>
                  <button type="button" className="adm-btn secondary small" onClick={() => setConfirmId(null)}>
                    그만두기
                  </button>
                </span>
              ) : (
                <span className="easy-ai-actions">
                  <button type="button" className="adm-btn secondary small" onClick={() => changeKey(c)}>
                    키 바꾸기
                  </button>
                  <button type="button" className="adm-btn ghost small" onClick={() => setConfirmId(c.id)}>
                    연결 끊기
                  </button>
                </span>
              )}
            </li>
          ))}
        </ul>
      </section>

      <section className="adm-card" ref={formRef}>
        <h2 className="adm-card-title">{changingProvider ? `${changingProvider.title} 키 바꾸기` : connected.length ? '더 연결하기' : '연결하기'}</h2>
        {!chosen && <p className="adm-help">연결할 수 있는 AI 를 모두 연결했어요.</p>}
        {done && !chosen && (
          <div className="adm-alert success" role="status">
            {done}
          </div>
        )}
        {chosen && (
          <form className="easy-form" onSubmit={connect}>
            {!changingProvider && (
              <div className="easy-provider-row" role="radiogroup" aria-label="연결할 AI">
                {addable.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    role="radio"
                    aria-checked={chosen.id === p.id}
                    className={chosen.id === p.id ? 'adm-segment active easy-provider' : 'adm-segment easy-provider'}
                    onClick={() => {
                      setProvider(p.id);
                      setError('');
                      setDone('');
                    }}
                  >
                    {p.title}
                  </button>
                ))}
              </div>
            )}

            <ol className="easy-howto">
              <li>
                <a href={chosen.keyUrl} target="_blank" rel="noreferrer">
                  {chosen.title} 키 만드는 곳
                </a>
                을 열고 로그인해서 새 키를 만들어요.
              </li>
              <li>
                만든 키(<code>{chosen.keyHint}…</code> 로 시작해요)를 복사해 아래에 붙여 넣어요.
              </li>
            </ol>
            <p className="adm-help">ChatGPT·Claude 앱의 월 구독과 이 키는 별개예요. 구독 중이어도 키는 따로 만들어야 하고, 쓴 만큼 요금이 나와요.</p>

            <label className="adm-label" htmlFor="outside-api-key">
              키
            </label>
            <input
              id="outside-api-key"
              className="adm-input"
              type="password"
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              placeholder={`${chosen.keyHint}…`}
              autoComplete="off"
              spellCheck={false}
              required
            />

            {!changingProvider && (
              <div className="adm-alert warning">
                연결하면 해곰에게 한 말과 업무 내용이 {chosen.title} 서버로 전송돼요. 주민등록번호·급여처럼 민감한 일은 이 PC 의 AI 로 처리하는 걸 권해요.
              </div>
            )}
            {error && (
              <div className="adm-alert error" role="alert">
                {error}
              </div>
            )}
            {done && (
              <div className="adm-alert success" role="status">
                {done}
              </div>
            )}

            <div className="easy-actions">
              <button type="submit" className="adm-btn primary easy-big-btn" disabled={connecting || !apiKey.trim()}>
                {connecting ? '키를 확인하는 중…' : changingProvider ? '새 키로 바꾸기' : '연결하기'}
              </button>
              {changingProvider && (
                <button
                  type="button"
                  className="adm-btn secondary"
                  onClick={() => {
                    setChanging('');
                    setApiKey('');
                    setError('');
                  }}
                >
                  그만두기
                </button>
              )}
            </div>
          </form>
        )}
        {error && !chosen && (
          <div className="adm-alert error" role="alert">
            {error}
          </div>
        )}
      </section>
    </div>
  );
}
