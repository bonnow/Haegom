import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, getErrorMessage } from '../../../lib/api';

// 이번 달 AI 요금 — 달러 · 토큰이 아니라 "이번 달 얼마, 어디에 썼나" 를 원으로 보여 준다.
//   compact: 연결한 AI 화면 위에 한 줄로. 아니면 사용량 화면의 큰 카드.
const won = (n) => `${Math.round(n).toLocaleString('ko-KR')}원`;
// 10원도 안 되는 돈을 "0원" 이라고 하면 틀린 말이다
const wonAbout = (n) => (n <= 0 ? '0원' : n < 10 ? '10원 미만' : `약 ${won(n >= 1000 ? Math.round(n / 10) * 10 : n)}`);
const LOCAL = '이 PC 의 AI';

function byAi(models) {
  const groups = new Map();
  for (const m of models) {
    if (!m.requests) continue;
    const name = m.external ? m.connectionName || m.displayName : LOCAL;
    const g = groups.get(name) || { name, local: !m.external, costUsd: 0, requests: 0, unpriced: false };
    g.costUsd += m.costUsd || 0;
    g.requests += m.requests;
    if (m.external && !m.priced && !m.costUsd) g.unpriced = true;
    groups.set(name, g);
  }
  return [...groups.values()].sort((a, b) => b.costUsd - a.costUsd || b.requests - a.requests);
}

export default function AiCostCard({ compact = false }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [editing, setEditing] = useState(false);
  const [rateText, setRateText] = useState('');

  const load = useCallback(() => {
    api
      .get('/admin/llm/usage?month=1')
      .then((res) => setData(res.data))
      .catch((err) => setError(getErrorMessage(err, 'AI 요금을 불러오지 못했어요.')));
  }, []);
  useEffect(load, [load]);

  if (error) return compact ? null : <div className="adm-alert error">{error}</div>;
  if (!data) return null;

  const rate = data.krwPerUsd || 1350;
  const total = data.totals.costUsd * rate;
  const today = (data.daily[data.daily.length - 1] || { costUsd: 0 }).costUsd * rate;
  const groups = byAi(data.models);
  const paid = groups.filter((g) => !g.local);
  const unpriced = paid.filter((g) => g.unpriced);
  const passed = data.daily.length;
  // 이 속도면 월말에 얼마 — 사흘은 지나야 말한다 (하루 이틀로 한 달을 점치면 틀린다)
  const forecast = passed >= 3 && total > 0 ? (total / passed) * (data.daysInMonth || 30) : 0;
  const month = Number(data.to.slice(5, 7));
  const top = Math.max(...data.daily.map((d) => d.costUsd), 0);

  if (compact) {
    if (!groups.length) return null;
    return (
      <Link to="/admin/models/usage" className="cost-line">
        <span>
          {month}월 AI 요금 <strong>{paid.length ? wonAbout(total) : '0원'}</strong>
          {!paid.length && ' — 이 PC 의 AI 만 써서 요금이 없어요'}
          {unpriced.length > 0 && ' · 요금을 못 센 AI 가 있어요'}
        </span>
        <span className="cost-line-more">자세히</span>
      </Link>
    );
  }

  async function saveRate(event) {
    event.preventDefault();
    try {
      await api.put('/admin/llm/usage/rate', { krwPerUsd: Number(rateText) });
      setEditing(false);
      setError('');
      load();
    } catch (err) {
      setError(getErrorMessage(err));
    }
  }

  return (
    <section className="adm-card cost-card" aria-label="이번 달 AI 요금">
      <p className="cost-label">{month}월 AI 요금 (1일 ~ 오늘)</p>
      <p className="cost-total">{wonAbout(total)}</p>
      <p className="cost-sub">
        오늘 {wonAbout(today)}
        {forecast > 0 && ` · 이대로 쓰면 이번 달 ${wonAbout(forecast)}`}
      </p>

      {groups.length === 0 ? (
        <p className="cost-empty">이번 달에는 아직 AI 를 쓰지 않았어요.</p>
      ) : (
        <ul className="cost-by">
          {groups.map((g) => (
            <li key={g.name}>
              <span className="cost-by-name">{g.name}</span>
              <span className="cost-by-bar" aria-hidden="true">
                <i style={{ width: `${g.local || !data.totals.costUsd ? 0 : Math.max(2, (g.costUsd / data.totals.costUsd) * 100)}%` }} />
              </span>
              <span className="cost-by-won">{g.local ? '무료' : g.unpriced && !g.costUsd ? '요금을 못 셌어요' : `${wonAbout(g.costUsd * rate)}${g.unpriced ? ' + α' : ''}`}</span>
              <span className="cost-by-count">{g.requests.toLocaleString('ko-KR')}번 부름</span>
            </li>
          ))}
        </ul>
      )}

      {top > 0 && (
        <div className="cost-days" role="img" aria-label="날마다 쓴 요금">
          {data.daily.map((d) => (
            <span key={d.date} title={`${Number(d.date.slice(8))}일 · ${wonAbout(d.costUsd * rate)}`}>
              <i style={{ height: `${d.costUsd ? Math.max(4, (d.costUsd / top) * 100) : 0}%` }} />
              <small>{Number(d.date.slice(8))}</small>
            </span>
          ))}
        </div>
      )}

      {unpriced.length > 0 && (
        <div className="adm-alert warning">
          {unpriced.map((g) => g.name).join(', ')} 의 모델 가운데 가격표가 없는 것이 있어서, 그만큼은 요금에 넣지 못했어요 (+ α). 실제 요금은 여기 보이는 것보다 많을 수 있어요. 설정 › AI › 모델에서 가격을 넣어 주세요.
        </div>
      )}

      <div className="cost-note">
        해곰이 센 값이에요 (쓴 양 × 가격표). 실제 청구 금액은 AI 회사의 결제 화면이 맞아요. 1달러 = {rate.toLocaleString('ko-KR')}원으로 계산했어요.{' '}
        {editing ? (
          <form className="cost-rate" onSubmit={saveRate}>
            <input type="number" inputMode="numeric" min="500" max="5000" value={rateText} onChange={(e) => setRateText(e.target.value)} aria-label="1달러에 몇 원" />
            <button type="submit" className="adm-btn small">
              저장
            </button>
            <button type="button" className="adm-btn ghost small" onClick={() => setEditing(false)}>
              취소
            </button>
          </form>
        ) : (
          <button
            type="button"
            className="cost-rate-edit"
            onClick={() => {
              setRateText(String(rate));
              setEditing(true);
            }}
          >
            환율 바꾸기
          </button>
        )}
      </div>
    </section>
  );
}
