import { useCallback, useEffect, useState } from 'react';
import { api, getErrorMessage } from '../../lib/api';

// ==========================================
// 사람 › 사용 현황 (backend/agent/quality.js)
//   누가 얼마나 쓰는지, 답이 어디서 틀리는지를 숫자로 본다.
//   대화 내용은 없다. 예외는 하나 — 본인이 "별로예요" 를 누르고 개선용으로 보내기로 한 질문과 답.
// ==========================================
const GUARD = {
  search_failed: '검색이 안 됐는데 답하려 함',
  hidden_failure: '실패를 숨기고 답하려 함',
  filled_empty: '없는 내용을 채워 답하려 함',
};

function when(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  return `${d.getMonth() + 1}월 ${d.getDate()}일 ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function Stat({ label, value, help }) {
  return (
    <div className="easy-stat">
      <span className="easy-stat-value">{value}</span>
      <span className="easy-stat-label">{label}</span>
      {help && <span className="easy-stat-help">{help}</span>}
    </div>
  );
}

export default function InsightsPage() {
  const [days, setDays] = useState(14);
  const [data, setData] = useState(null);
  const [error, setError] = useState('');

  const load = useCallback(async (span) => {
    try {
      const res = await api.get('/admin/easy/insights', { params: { days: span } });
      setData(res.data);
      setError('');
    } catch (err) {
      setError(getErrorMessage(err, '사용 현황을 불러오지 못했어요.'));
    }
  }, []);

  useEffect(() => {
    load(days);
  }, [load, days]);

  const t = data && data.total;
  const rated = t ? t.up + t.down : 0;

  return (
    <div className="adm-page easy-page">
      <header>
        <h1 className="adm-page-title">사용 현황</h1>
        <p className="adm-page-desc">누가 얼마나 쓰는지, 답이 어디서 틀리는지 보여요. 대화 내용은 보이지 않아요. 본인이 개선용으로 보내기로 한 질문과 답만 보여요.</p>
      </header>

      <div className="easy-actions">
        {[7, 14, 30, 90].map((d) => (
          <button key={d} type="button" className={d === days ? 'adm-btn secondary small' : 'adm-btn ghost small'} onClick={() => setDays(d)} aria-pressed={d === days}>
            최근 {d}일
          </button>
        ))}
      </div>

      {error && (
        <div className="adm-alert error" role="alert">
          {error}
        </div>
      )}
      {!data && !error && <p className="easy-loading">불러오는 중…</p>}

      {data && t.turns === 0 && (
        <section className="adm-card">
          <p className="adm-card-desc">이 기간에는 아직 기록이 없어요. 누군가 해곰에게 물어보면 여기에 쌓여요.</p>
        </section>
      )}

      {data && t.turns > 0 && (
        <>
          <section className="adm-card">
            <h2 className="adm-card-title">한눈에</h2>
            <div className="easy-stats">
              <Stat label="쓴 사람" value={`${t.people}명`} />
              <Stat label="물어본 횟수" value={`${t.turns}번`} />
              <Stat label="답까지 걸린 시간" value={`${t.medianSeconds}초`} help={`느릴 때는 ${t.slowSeconds}초`} />
              <Stat label="바깥 AI 가 답한 비율" value={`${t.outsideShare}%`} />
              <Stat label="좋아요 / 별로예요" value={`${t.up} / ${t.down}`} help={rated ? `평가한 답 ${rated}개` : '아직 평가가 없어요'} />
            </div>
          </section>

          <section className="adm-card">
            <h2 className="adm-card-title">문제가 있었던 답</h2>
            <p className="adm-card-desc">해곰이 스스로 잡아낸 것들이에요. 숫자가 크면 그 부분을 고쳐야 해요.</p>
            <div className="easy-stats">
              <Stat label="지어내려다 막은 답" value={`${t.guarded}번`} />
              <Stat label="다른 AI 로 넘긴 답" value={`${t.handedOver}번`} />
              <Stat label="도구가 실패한 답" value={`${t.toolFailed}번`} />
              <Stat label="답을 못 만든 경우" value={`${t.empties}번`} />
              <Stat label="오류" value={`${t.errors}번`} />
            </div>
          </section>

          <section className="adm-card">
            <h2 className="adm-card-title">사람별</h2>
            <table className="adm-table">
              <thead>
                <tr>
                  <th>이름</th>
                  <th>쓴 날</th>
                  <th>물어본 횟수</th>
                  <th>좋아요</th>
                  <th>별로예요</th>
                  <th>마지막으로 쓴 때</th>
                </tr>
              </thead>
              <tbody>
                {data.people.map((p, i) => (
                  <tr key={i}>
                    <td>{p.name}</td>
                    <td>{p.days}일</td>
                    <td>{p.turns}번</td>
                    <td>{p.up}</td>
                    <td>{p.down}</td>
                    <td>{when(p.lastAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>

          <section className="adm-card">
            <h2 className="adm-card-title">두뇌별</h2>
            <table className="adm-table">
              <thead>
                <tr>
                  <th>답한 두뇌</th>
                  <th>답한 횟수</th>
                  <th>걸린 시간</th>
                  <th>지어내려다 막힘</th>
                  <th>별로예요</th>
                </tr>
              </thead>
              <tbody>
                {data.models.map((m, i) => (
                  <tr key={i}>
                    <td>
                      {m.name}
                      {m.place ? ` · ${m.place === 'outside' ? '바깥 AI' : '이 PC'}` : ''}
                    </td>
                    <td>{m.turns}번</td>
                    <td>{m.medianSeconds}초</td>
                    <td>{m.guarded}</td>
                    <td>{m.down}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>

          <section className="adm-card">
            <h2 className="adm-card-title">별로였던 답</h2>
            {data.downs.length === 0 ? (
              <p className="adm-card-desc">아직 없어요.</p>
            ) : (
              <ul className="easy-down-list">
                {data.downs.map((d) => (
                  <li key={d.id} className="easy-down">
                    <div className="easy-down-head">
                      <strong>{d.name}</strong>
                      <span>
                        {when(d.at)} · {d.model || '답하지 못함'} · {d.seconds}초
                        {d.guard ? ` · ${GUARD[d.guard] || d.guard}` : ''}
                        {d.handedOver ? ' · 다른 AI 로 넘김' : ''}
                        {d.toolFailures ? ` · 도구 실패 ${d.toolFailures}번` : ''}
                      </span>
                    </div>
                    {d.reason && <p className="easy-down-reason">{d.reason}</p>}
                    {d.shared ? (
                      <div className="easy-down-body">
                        <p>
                          <span className="easy-down-key">질문</span>
                          {d.question}
                        </p>
                        <p>
                          <span className="easy-down-key">답</span>
                          {d.answer}
                        </p>
                      </div>
                    ) : (
                      <p className="adm-help">질문과 답은 보내지 않았어요.</p>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>
      )}
    </div>
  );
}
