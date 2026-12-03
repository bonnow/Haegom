import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, getErrorMessage } from '../../lib/api';

// ==========================================
// 쉬운 설정 > 업무 도구 — 인터넷 검색
//   검색 서비스의 키 하나만 붙여 넣으면 된다. 저장하기 전에 서버가 그 키로 실제로 한 번 찾아본다
//   (backend/easy/index.js 의 /search). 주소 · 허용 사이트 같은 것은 세부 설정에서.
// ==========================================
export default function SearchCard({ onChanged }) {
  const [status, setStatus] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [open, setOpen] = useState(false);
  const [result, setResult] = useState(null); // { ok, text }
  const [pick, setPick] = useState(''); // 고른 검색 서비스 id (비어 있으면 첫 번째)

  const load = useCallback(() => {
    return api
      .get('/admin/easy/search')
      .then((res) => setStatus(res.data))
      .catch((err) => setError(getErrorMessage(err, '불러오지 못했어요. 잠시 뒤 다시 열어 주세요.')));
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  async function connect(e) {
    e.preventDefault();
    setBusy('connect');
    setError('');
    setResult(null);
    try {
      const res = await api.post('/admin/easy/search', { provider: provider.id, apiKey });
      setStatus(res.data);
      setApiKey('');
      setOpen(false);
      setResult({ ok: true, text: '연결했어요. 방금 실제로 한 번 찾아봤고 잘 돼요.' });
      if (onChanged) onChanged();
    } catch (err) {
      setError(getErrorMessage(err, '연결하지 못했어요. 다시 시도해 주세요.'));
    } finally {
      setBusy('');
    }
  }

  // 연결해 둔 AI(Claude)의 검색을 쓴다 — 키가 필요 없다
  async function useAi() {
    setBusy('ai');
    setError('');
    setResult(null);
    try {
      const res = await api.post('/admin/easy/search', { provider: 'ai' });
      setStatus(res.data);
      setOpen(false);
      setResult({ ok: true, text: '켰어요. 방금 실제로 한 번 찾아봤고 잘 돼요.' });
      if (onChanged) onChanged();
    } catch (err) {
      setError(getErrorMessage(err, '켜지 못했어요. 다시 시도해 주세요.'));
    } finally {
      setBusy('');
    }
  }

  async function test() {
    setBusy('test');
    setError('');
    setResult(null);
    try {
      await api.post('/admin/easy/search/test');
      setResult({ ok: true, text: '방금 실제로 한 번 찾아봤어요. 잘 돼요.' });
    } catch (err) {
      setResult({ ok: false, text: getErrorMessage(err, '검색이 되지 않았어요.') });
      setOpen(true);
    } finally {
      setBusy('');
    }
  }

  const providers = (status && status.providers) || [];
  const provider = providers.find((p) => p.id === pick) || providers[0];
  const showForm = status && (!status.connected || open);
  const ai = status && status.ai && status.ai.available ? status.ai : null;
  const usingAi = status && status.connected && status.provider === 'ai';

  return (
    <section className="adm-card easy-search">
      <h2 className="adm-card-title">인터넷 검색</h2>
      <p className="adm-card-desc">
        날씨, 뉴스, 법이 바뀐 것처럼 지금 일어나는 일은 AI 가 혼자서는 몰라요. 검색을 연결하면 해곰이 인터넷에서 찾아보고, 어디서 봤는지와 함께 답해요.
      </p>

      {!status && !error && <p className="adm-card-desc">불러오는 중…</p>}

      {status && status.connected && (
        <div className="easy-search-now">
          <span className={status.enabled ? 'adm-badge success' : 'adm-badge muted'}>{status.enabled ? '연결됨' : '꺼짐'}</span>
          <span>{usingAi && ai ? `${ai.connectionName} 이(가) 직접 찾아봐요` : status.providerLabel}</span>
          <div className="easy-actions">
            <button type="button" className="adm-btn secondary" onClick={test} disabled={Boolean(busy)}>
              {busy === 'test' ? '찾아보는 중…' : '잘 되는지 확인'}
            </button>
            {!open && (
              <button type="button" className="adm-btn secondary" onClick={() => setOpen(true)} disabled={Boolean(busy)}>
                다시 연결
              </button>
            )}
            <Link to={`/admin/integrations/${encodeURIComponent(status.id)}`} className="adm-btn ghost">
              세부 설정
            </Link>
          </div>
        </div>
      )}

      {result && (
        <div className={result.ok ? 'adm-alert success' : 'adm-alert error'} role="status">
          {result.text}
        </div>
      )}

      {showForm && ai && !usingAi && (
        <div className="easy-search-ai">
          <h3>{ai.connectionName} 에게 검색도 맡기기</h3>
          <p>
            연결해 둔 AI 가 직접 인터넷에서 찾아봐요. 따로 가입하거나 키를 받을 필요가 없어요.
            {ai.feeUsd ? ` 검색 한 번에 약 ${ai.feeUsd}달러와 읽은 글만큼의 AI 사용료가 그 AI 계정에 붙어요.` : ''}
          </p>
          <div className="easy-actions">
            <button type="button" className="adm-btn primary" onClick={useAi} disabled={Boolean(busy)}>
              {busy === 'ai' ? '찾아보는 중…' : '확인하고 켜기'}
            </button>
          </div>
          {error && !apiKey && (
            <div className="adm-alert error" role="alert">
              {error}
            </div>
          )}
        </div>
      )}

      {showForm && !ai && !status.connected && (
        <p className="adm-card-desc easy-gap">
          Claude 를 AI 로 연결해 두면 키 없이 검색까지 맡길 수 있어요. 이 PC 의 AI 만 쓰신다면 아래처럼 검색 서비스의 키를 넣어 주세요.
        </p>
      )}

      {showForm && provider && ai && !usingAi && <h3 className="easy-subtitle">또는 검색 서비스를 따로 쓰기</h3>}

      {showForm && provider && (
        <form className="easy-invite-form easy-search-form" onSubmit={connect}>
          {providers.length > 1 && (
            <fieldset className="easy-search-pick">
              <legend>어디서 찾을까요?</legend>
              {providers.map((p) => (
                <label key={p.id} className={p.id === provider.id ? 'easy-search-option chosen' : 'easy-search-option'}>
                  <input
                    type="radio"
                    name="search-provider"
                    value={p.id}
                    checked={p.id === provider.id}
                    onChange={() => {
                      setPick(p.id);
                      setApiKey('');
                      setError('');
                    }}
                  />
                  <span className="easy-search-option-name">{p.label}</span>
                  <span className="easy-search-option-note">
                    {p.good} · {p.free}
                  </span>
                </label>
              ))}
            </fieldset>
          )}
          <ol className="easy-search-steps">
            <li>
              <a href={provider.signupUrl} target="_blank" rel="noopener noreferrer">
                {provider.label} 사이트
              </a>
              를 열어요. {provider.free}.
            </li>
            {(provider.steps || []).map((step) => (
              <li key={step}>{step}</li>
            ))}
            <li>아래에 붙여 넣어요.</li>
          </ol>
          <label className="easy-field">
            <span>API 키</span>
            <input
              className="adm-input"
              type="password"
              autoComplete="off"
              placeholder={provider.keyPlaceholder || ''}
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              required
            />
          </label>
          {error && (apiKey || !ai || usingAi) && (
            <div className="adm-alert error" role="alert">
              {error}
            </div>
          )}
          <div className="easy-actions">
            <button type="submit" className={ai && !usingAi ? 'adm-btn secondary' : 'adm-btn primary'} disabled={Boolean(busy) || !apiKey.trim()}>
              {busy === 'connect' ? '확인하는 중…' : '확인하고 연결'}
            </button>
            {status.connected && (
              <button type="button" className="adm-btn secondary" onClick={() => setOpen(false)} disabled={Boolean(busy)}>
                그만두기
              </button>
            )}
          </div>
          <p className="adm-card-desc easy-gap">
            밖으로 나가는 것은 검색어뿐이에요. 회사 자료는 나가지 않고, 메일 주소나 긴 번호가 섞인 검색어는 보내지 않아요. 키는 이 PC 에 암호화해서 보관해요.
          </p>
        </form>
      )}

      {!showForm && error && (
        <div className="adm-alert error" role="alert">
          {error}
        </div>
      )}
    </section>
  );
}
