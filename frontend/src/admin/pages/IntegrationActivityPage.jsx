import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api, getErrorMessage } from '../../lib/api';
import { integrationIcon } from '../../chat/integrationIcons';
import IntegrationsTabs from '../components/integrations/IntegrationsTabs';
import { SOURCE_LABELS, formatDateTime } from '../components/integrations/integrationFormat';
import { formatLatency } from '../components/llm/llmFormat';

const FILTERS = [
  { value: '', label: '전체' },
  { value: 'write', label: '변경' },
  { value: 'error', label: '실패' },
];

// ==========================================
// 관리자 > Integrations > Activity (도구 실행 기록)
// ==========================================
export default function IntegrationActivityPage() {
  const [params, setParams] = useSearchParams();
  const integrationId = params.get('integrationId') || '';
  const outcome = params.get('outcome') || '';
  const [entries, setEntries] = useState(null);
  const [integrations, setIntegrations] = useState([]);
  const [error, setError] = useState('');
  const [refreshing, setRefreshing] = useState(false);

  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let cancelled = false;
    const query = new URLSearchParams({ limit: '300' });
    if (integrationId) query.set('integrationId', integrationId);
    if (outcome) query.set('outcome', outcome);
    api
      .get(`/admin/integrations/activity?${query}`)
      .then((res) => {
        if (cancelled) return;
        setEntries(res.data.entries);
        setError('');
      })
      .catch((err) => !cancelled && setError(getErrorMessage(err, '활동 기록을 불러오지 못했어요.')))
      .finally(() => !cancelled && setRefreshing(false));
    return () => {
      cancelled = true;
    };
  }, [integrationId, outcome, reloadKey]);

  function refresh() {
    setRefreshing(true);
    setReloadKey((k) => k + 1);
  }

  useEffect(() => {
    api
      .get('/admin/integrations')
      .then((res) => setIntegrations(res.data.integrations))
      .catch(() => {});
  }, []);

  function setFilter(key, value) {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value);
    else next.delete(key);
    setParams(next, { replace: true });
  }

  return (
    <div className="adm-page wide">
      <header className="adm-page-header">
        <h2 className="adm-page-title">사용 기록</h2>
        <p className="adm-page-desc">해곰이 부른 모든 동작이에요. 누가 요청했는지, 무엇이 실행됐는지, 사람이 확인했는지, 결과가 어땠는지. 90일 동안 보관해요.</p>
      </header>
      <IntegrationsTabs />

      <div className="int-activity-bar">
        <div className="int-filter" role="group" aria-label="걸러 보기">
          {FILTERS.map((f) => (
            <button key={f.value} type="button" className={outcome === f.value ? 'int-filter-btn active' : 'int-filter-btn'} onClick={() => setFilter('outcome', f.value)} aria-pressed={outcome === f.value}>
              {f.label}
            </button>
          ))}
        </div>
        <select aria-label="시스템" className="adm-input int-activity-select" value={integrationId} onChange={(e) => setFilter('integrationId', e.target.value)}>
          <option value="">모든 시스템</option>
          {integrations.map((i) => (
            <option key={i.id} value={i.id}>
              {i.name}
            </option>
          ))}
        </select>
        <button type="button" className="adm-btn ghost" onClick={refresh} disabled={refreshing}>
          {refreshing ? '새로 고치는 중…' : '새로 고침'}
        </button>
      </div>

      {error && <div className="adm-alert error">{error}</div>}
      {!entries && !error && <p className="adm-help">불러오는 중…</p>}
      {entries && entries.length === 0 && (
        <div className="adm-empty">
          <strong>활동 없음{outcome || integrationId ? ' (이 조건에서)' : ' yet'}</strong>
          <span>사람들이 해곰을 쓰기 시작하면 여기에 동작 기록이 보여요.</span>
        </div>
      )}
      {entries && entries.length > 0 && (
        <div className="adm-table-wrap">
          <table className="adm-table int-activity-table">
            <thead>
              <tr>
                <th scope="col">언제</th>
                <th scope="col">사람</th>
                <th scope="col">동작</th>
                <th scope="col">입력</th>
                <th scope="col">결과</th>
                <th scope="col" className="num">
                  시간
                </th>
              </tr>
            </thead>
            <tbody>
              {entries.map((e) => (
                <tr key={e.id}>
                  <td className="int-nowrap">
                    {formatDateTime(e.at)}
                    <span className="adm-table-sub">{SOURCE_LABELS[e.source] || e.source}</span>
                  </td>
                  <td>
                    {e.userName || e.user || '—'}
                    {e.userName && e.user && e.userName !== e.user && <span className="adm-table-sub">{e.user}</span>}
                  </td>
                  <td>
                    <span className="int-activity-action">
                      <span aria-hidden="true">{integrationIcon(e.integrationType)}</span>
                      <strong>{e.actionLabel}</strong>
                    </span>
                    <span className="adm-table-sub">
                      {e.integrationName}
                      {e.risk === 'write' && <span className="int-risk write int-inline">변경</span>}
                      {e.confirmed === true && <span className="adm-badge success int-inline">확인함</span>}
                    </span>
                  </td>
                  <td>
                    <code className="int-args" title={e.arguments}>
                      {e.arguments === '{}' ? '—' : e.arguments}
                    </code>
                  </td>
                  <td>{e.ok ? <span className="llm-status online">✓ 완료</span> : <span className="int-failed" title={e.error}>✕ {e.error}</span>}</td>
                  <td className="num">{formatLatency(e.latencyMs)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
