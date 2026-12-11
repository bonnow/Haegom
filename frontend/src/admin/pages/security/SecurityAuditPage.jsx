import { useEffect, useState } from 'react';
import { api, getErrorMessage } from '../../../lib/api';
import { SecurityHeader, formatWhen } from './SecurityTabs';

// ==========================================
// 관리자 > Security > Audit log
//   해시 체인으로 연결된 보안 이벤트 — 변경·삭제된 행은 표시된다
// ==========================================

function detailText(detail) {
  if (detail === null || detail === undefined) return '';
  if (typeof detail === 'string') return detail;
  const entries = Object.entries(detail);
  if (!entries.length) return '';
  return JSON.stringify(detail);
}

export default function SecurityAuditPage() {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [expanded, setExpanded] = useState(null);
  const [loading, setLoading] = useState(false);

  function load() {
    setLoading(true);
    api
      .get('/admin/security/audit?limit=300')
      .then((res) => {
        setData(res.data);
        setError('');
      })
      .catch((err) => setError(getErrorMessage(err, '감사 기록을 불러오지 못했어요.')))
      .finally(() => setLoading(false));
  }
  useEffect(load, []);

  const chain = data && data.chain;

  return (
    <div className="adm-page wide">
      <SecurityHeader title="감사 기록">로그인, 보안 설정 변경, 키 교체, 토큰 사용 기록이에요. 각 항목이 앞 항목과 사슬처럼 이어져 있어서, 고치거나 지운 항목이 있으면 여기에 드러나요.</SecurityHeader>
      {error && <div className="adm-alert error">{error}</div>}
      {chain && (
        <div className={chain.ok ? 'adm-alert success' : 'adm-alert error'} role="status">
          {chain.ok
            ? `사슬 정상 — 최근 ${chain.checked}개 항목을 확인했어요.`
            : `사슬이 다음 항목에서 끊겼어요: ${chain.brokenIds.slice(0, 10).join(', ')}. 그 앞의 항목이 데이터베이스에서 바뀌거나 지워졌어요.`}
        </div>
      )}
      <div>
        <button type="button" className="adm-btn secondary" onClick={load} disabled={loading}>
          {loading ? '새로 고치는 중…' : '새로 고침'}
        </button>
      </div>
      {!data && !error && <p className="adm-help">불러오는 중…</p>}
      {data && (
        <div className="adm-table-wrap">
          <table className="adm-table">
            <thead>
              <tr>
                <th>언제</th>
                <th>이벤트</th>
                <th>누가</th>
                <th>어디서</th>
                <th>서명</th>
              </tr>
            </thead>
            <tbody>
              {data.entries.map((e) => {
                const detail = detailText(e.detail);
                return (
                  <tr key={e.id} className={expanded === e.id ? 'selected' : undefined}>
                    <td className="sec-nowrap">{formatWhen(e.at)}</td>
                    <td>
                      <code>{e.event}</code> {e.outcome !== 'ok' && <span className="adm-badge warning">{e.outcome}</span>}
                      {detail && (
                        <button type="button" className="adm-link-btn sec-detail-btn" onClick={() => setExpanded(expanded === e.id ? null : e.id)}>
                          {expanded === e.id ? '자세히 숨기기' : '자세히'}
                        </button>
                      )}
                      {expanded === e.id && <pre className="sec-detail">{JSON.stringify(e.detail, null, 2)}</pre>}
                    </td>
                    <td>{e.actor || '—'}</td>
                    <td>
                      {e.ip || '—'}
                      <span className="adm-table-sub">{e.node}</span>
                    </td>
                    <td>{e.verified ? <span className="adm-badge success">정상</span> : <span className="adm-badge danger">끊김</span>}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
