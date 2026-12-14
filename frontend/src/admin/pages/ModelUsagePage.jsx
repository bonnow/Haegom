import { useEffect, useRef, useState } from 'react';
import { api, getErrorMessage } from '../../lib/api';
import ModelsTabs from '../components/llm/ModelsTabs';
import UsageChart from '../components/llm/UsageChart';
import AiCostCard from '../components/llm/AiCostCard';
import { PROVIDER_SHORT, formatCompact, formatLatency, formatNumber, formatUsd } from '../components/llm/llmFormat';

const RANGES = [7, 30, 90];
const PURPOSE_LABELS = { chat: ['answer', 'answers'], embedding: ['embedding', 'embeddings'], test: ['test', 'tests'] };

function purposeLabel(purpose, count) {
  const labels = PURPOSE_LABELS[purpose];
  return labels ? labels[count === 1 ? 0 : 1] : purpose;
}

function errorRate(errors, requests) {
  if (!requests) return '0%';
  const rate = (errors / requests) * 100;
  return `${rate < 1 && rate > 0 ? rate.toFixed(1) : Math.round(rate)}%`;
}

// ==========================================
// 관리자 > AI Models > Usage
// ==========================================
export default function ModelUsagePage() {
  const [days, setDays] = useState(7);
  const [result, setResult] = useState({ days: null, data: null, error: '' });
  const [showTable, setShowTable] = useState(false);
  const [chartWidth, setChartWidth] = useState(0);
  const chartRef = useRef(null);

  useEffect(() => {
    let cancelled = false;
    api
      .get(`/admin/llm/usage?days=${days}`)
      .then((res) => {
        if (!cancelled) setResult({ days, data: res.data, error: '' });
      })
      .catch((err) => {
        if (!cancelled) setResult((prev) => ({ ...prev, error: getErrorMessage(err, '사용량을 불러오지 못했어요.') }));
      });
    return () => {
      cancelled = true;
    };
  }, [days]);

  useEffect(() => {
    const el = chartRef.current;
    if (!el) return undefined;
    const observer = new ResizeObserver((entries) => setChartWidth(Math.floor(entries[0].contentRect.width)));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const data = result.data;
  const loading = result.days !== days;
  const totals = data ? data.totals : null;
  // 요청은 있는데 단가가 없는(비용 0으로 잡힌) 모델 — 셀프호스팅이면 정상
  const unpricedExternal = data ? data.models.filter((m) => m.requests > 0 && m.external && !m.priced && !m.costUsd) : [];

  return (
    <div className="adm-page wide">
      <header className="adm-page-header">
        <h2 className="adm-page-title">AI 요금 · 사용량</h2>
        <p className="adm-page-desc">이번 달 AI 에 얼마를 썼는지, 어느 AI 에 썼는지 보여 드려요.</p>
      </header>

      <ModelsTabs />

      <AiCostCard />

      <h3 className="cost-detail-title">자세히 보기</h3>
      <p className="adm-help cost-detail-help">모델마다 얼마나 불렀고 얼마나 걸렸는지 (달러 · 토큰). 실패한 요청과 관리자 시험도 들어 있어요.</p>

      <div className="adm-segmented-small llm-range" role="radiogroup" aria-label="기간">
        {RANGES.map((n) => (
          <button key={n} type="button" role="radio" aria-checked={days === n} className={days === n ? 'active' : ''} onClick={() => setDays(n)}>
            최근 {n} 일
          </button>
        ))}
      </div>

      {result.error && <div className="adm-alert error">{result.error}</div>}

      <div className={loading && data ? 'llm-usage refetching' : 'llm-usage'}>
        <div className="llm-kpis">
          <div className="llm-kpi">
            <span className="llm-kpi-label">요청</span>
            <span className="llm-kpi-value">{totals ? formatCompact(totals.requests) : '—'}</span>
          </div>
          <div className="llm-kpi">
            <span className="llm-kpi-label">예상 비용</span>
            <span className="llm-kpi-value">{totals ? formatUsd(totals.costUsd) : '—'}</span>
            {unpricedExternal.length > 0 && (
              <span className="adm-help llm-kpi-warn">
                ▲ 외부 모델 {unpricedExternal.length}개에 가격이 없어요
              </span>
            )}
          </div>
          <div className="llm-kpi">
            <span className="llm-kpi-label">토큰 입력 / 출력</span>
            <span className="llm-kpi-value">
              {totals ? `${formatCompact(totals.promptTokens)} / ${formatCompact(totals.completionTokens)}` : '—'}
            </span>
          </div>
          <div className="llm-kpi">
            <span className="llm-kpi-label">평균 응답 시간</span>
            <span className="llm-kpi-value">{totals ? formatLatency(totals.avgLatencyMs) : '—'}</span>
          </div>
          <div className="llm-kpi">
            <span className="llm-kpi-label">오류 비율</span>
            <span className="llm-kpi-value">{totals ? errorRate(totals.errors, totals.requests) : '—'}</span>
            {totals && totals.fallbacks > 0 && <span className="adm-help">{formatNumber(totals.fallbacks)} 예비 모델이 답함</span>}
          </div>
        </div>

        <div className="adm-card">
          <div className="adm-card-header">
            <div>
              <h3 className="adm-card-title">하루 요청 수</h3>
              {data && (
                <p className="adm-card-desc">
                  {data.from} – {data.to}
                </p>
              )}
            </div>
            <button type="button" className="adm-btn ghost small" onClick={() => setShowTable(!showTable)} aria-expanded={showTable}>
              {showTable ? '표 숨기기' : '표로 보기'}
            </button>
          </div>
          <div ref={chartRef} className="llm-chart-frame">
            {data && <UsageChart daily={data.daily} width={chartWidth} />}
          </div>
          {showTable && data && (
            <div className="adm-table-wrap">
              <table className="adm-table">
                <thead>
                  <tr>
                    <th scope="col">날짜</th>
                    <th scope="col">요청</th>
                    <th scope="col">오류</th>
                    <th scope="col">토큰 입력</th>
                    <th scope="col">토큰 출력</th>
                    <th scope="col">예상 비용</th>
                  </tr>
                </thead>
                <tbody>
                  {[...data.daily].reverse().map((d) => (
                    <tr key={d.date}>
                      <td>{d.date}</td>
                      <td className="num">{formatNumber(d.requests)}</td>
                      <td className="num">{formatNumber(d.errors)}</td>
                      <td className="num">{formatNumber(d.promptTokens)}</td>
                      <td className="num">{formatNumber(d.completionTokens)}</td>
                      <td className="num">{d.costUsd ? formatUsd(d.costUsd) : '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <div className="adm-card">
          <div className="adm-card-header">
            <h3 className="adm-card-title">모델별</h3>
          </div>
          {data && data.models.length === 0 ? (
            <div className="adm-empty">
              <strong>이 기간에 요청이 없어요</strong>
              <span>해곰이나 데이터 동기화가 모델을 부르면 바로 여기에 사용량이 보여요.</span>
            </div>
          ) : (
            <div className="adm-table-wrap">
              <table className="adm-table">
                <thead>
                  <tr>
                    <th scope="col">모델</th>
                    <th scope="col">요청</th>
                    <th scope="col">오류 비율</th>
                    <th scope="col">토큰 입력</th>
                    <th scope="col">토큰 출력</th>
                    <th scope="col">평균 시간</th>
                    <th scope="col">예상 비용</th>
                  </tr>
                </thead>
                <tbody>
                  {data &&
                    data.models.map((m) => (
                      <tr key={m.modelId}>
                        <td>
                          <strong>{m.displayName}</strong>
                          <span className="adm-table-sub">
                            {m.provider ? `${PROVIDER_SHORT[m.provider] || m.provider}${m.external ? ' (외부)' : ''} · ` : ''}
                            {Object.entries(m.byPurpose)
                              .map(([purpose, count]) => `${formatNumber(count)} ${purposeLabel(purpose, count)}`)
                              .join(' · ')}
                          </span>
                        </td>
                        <td className="num">{formatNumber(m.requests)}</td>
                        <td className="num">
                          {errorRate(m.errors, m.requests)}
                          {m.errors > 0 && <span className="adm-table-sub">{formatNumber(m.errors)} 실패</span>}
                        </td>
                        <td className="num">{formatNumber(m.promptTokens)}</td>
                        <td className="num">{formatNumber(m.completionTokens)}</td>
                        <td className="num">{formatLatency(m.avgLatencyMs)}</td>
                        <td className="num">
                          {m.costUsd > 0 || m.priced ? (
                            formatUsd(m.costUsd)
                          ) : (
                            <span className="adm-help" title="이 모델에 정한 가격이 없어요">
                              —
                            </span>
                          )}
                        </td>
                      </tr>
                    ))}
                </tbody>
              </table>
            </div>
          )}
          <p className="adm-help llm-footnote">
            예상 비용 = 토큰 × 요청 당시 모델에 정해 둔 가격. 가격을 바꿔도 지난 날짜는 바뀌지 않아요. 최종 금액은 제공 업체의 청구서가 기준이에요.
            {unpricedExternal.length > 0 && ` 가격이 없는 외부 모델: ${unpricedExternal.map((m) => m.displayName).join(', ')}.`}
          </p>
        </div>
      </div>
    </div>
  );
}
