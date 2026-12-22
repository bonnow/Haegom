import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, getErrorMessage } from '../../lib/api';

// ==========================================
// 연결 › 업무 도구 › 인터넷 검색
//   따로 연결하는 것이 아니다 — 검색할 줄 아는 바깥 AI 를 연결하면 저절로 켜진다 (easy/index.js 의 syncSearch).
//   여기서는 지금 되는지, 누가 찾아보는지만 보여 준다. 켜고 끄기는 아래 "연결된 도구" 의 스위치로 한다.
// ==========================================
export default function SearchCard({ onChanged }) {
  const [status, setStatus] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null); // { ok, text }

  const load = useCallback(async () => {
    try {
      const res = await api.get('/admin/easy/search');
      setStatus(res.data);
      setError('');
      // 방금 저절로 켜졌으면 아래 목록에도 보여야 한다
      if (onChanged) onChanged();
    } catch (err) {
      setError(getErrorMessage(err, '인터넷 검색 상태를 불러오지 못했어요.'));
    }
    // 처음 한 번만 — onChanged 는 부를 때마다 새로 만들어진다
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  async function test() {
    setBusy(true);
    setResult(null);
    try {
      await api.post('/admin/easy/search/test');
      setResult({ ok: true, text: '잘 찾아와요.' });
    } catch (err) {
      setResult({ ok: false, text: getErrorMessage(err, '찾아보지 못했어요.') });
    } finally {
      setBusy(false);
    }
  }

  const ai = status && status.ai && status.ai.available ? status.ai : null;
  const viaAi = status && status.connected && status.provider === 'ai';
  const working = status && status.connected && status.enabled && (viaAi ? Boolean(ai) : true);

  return (
    <section className="adm-card">
      <h2 className="adm-card-title">인터넷 검색</h2>

      {error && (
        <div className="adm-alert error" role="alert">
          {error}
        </div>
      )}
      {!status && !error && <p className="adm-card-desc">불러오는 중…</p>}

      {status && working && (
        <>
          <p className="adm-card-desc">
            <span className="adm-badge success">켜짐</span>{' '}
            {viaAi ? `${ai.connectionName} 이(가) 인터넷에서 찾아봐요. 따로 연결할 것은 없어요.` : `${status.providerLabel} (으)로 찾아봐요.`}
          </p>
          {viaAi && ai.feeUsd ? <p className="adm-help">찾아볼 때마다 AI 요금에 한 번에 약 ${ai.feeUsd} 가 더 들어요. 나가는 것은 검색어뿐이에요.</p> : null}
          <div className="easy-actions">
            <button type="button" className="adm-btn secondary small" onClick={test} disabled={busy}>
              {busy ? '찾아보는 중…' : '지금 한 번 찾아보기'}
            </button>
          </div>
        </>
      )}

      {status && status.connected && !status.enabled && (ai || !viaAi) && <p className="adm-card-desc">꺼져 있어요. 아래 "연결된 도구" 에서 다시 켤 수 있어요.</p>}

      {status && !ai && (!status.connected || viaAi) && (
        <p className="adm-card-desc">
          인터넷에서 찾아볼 수 있는 바깥 AI 가 아직 없어요. <Link to="/admin/easy/outside-ai">연결 › 바깥 AI</Link> 에서 Claude 를 연결하면 저절로 켜져요.
        </p>
      )}

      {result && (
        <div className={result.ok ? 'adm-alert success' : 'adm-alert error'} role="status">
          {result.text}
        </div>
      )}
    </section>
  );
}
