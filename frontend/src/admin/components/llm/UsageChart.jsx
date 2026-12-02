import { useRef, useState } from 'react';
import { formatCompact, formatNumber, formatUsd } from './llmFormat';

const HEIGHT = 220;
const PAD = { top: 12, right: 12, bottom: 28, left: 48 };

// 4칸 눈금이 정수로 떨어지는 가장 작은 최대값 (1, 2, 2.5, 5 × 10^k)
function niceMax(value) {
  if (value <= 4) return 4;
  for (let power = 0; power < 12; power++) {
    for (const base of [1, 2, 2.5, 5]) {
      const step = base * 10 ** power;
      if (Number.isInteger(step) && step * 4 >= value) return step * 4;
    }
  }
  return value;
}

function shortDate(iso) {
  const [, month, day] = iso.split('-');
  return `${Number(month)}/${Number(day)}`;
}

// 일별 요청 수 (단일 계열 세로 막대) + 막대별 hover/focus 툴팁
export default function UsageChart({ daily, width }) {
  const [active, setActive] = useState(null);
  const wrapRef = useRef(null);

  const innerW = Math.max(0, width - PAD.left - PAD.right);
  const innerH = HEIGHT - PAD.top - PAD.bottom;
  const max = niceMax(Math.max(...daily.map((d) => d.requests), 0));
  const band = innerW / daily.length;
  const barW = Math.max(2, Math.min(24, band - 2));
  const ticks = [0, 1, 2, 3, 4].map((i) => (max / 4) * i);
  const labelEvery = daily.length <= 7 ? 1 : daily.length <= 30 ? 5 : 15;
  const activeDay = active !== null ? daily[active] : null;

  if (width <= 0) return <div ref={wrapRef} style={{ height: HEIGHT }} />;

  return (
    <div className="llm-chart" ref={wrapRef} onPointerLeave={() => setActive(null)}>
      <svg width={width} height={HEIGHT} role="img" aria-label={`하루 요청 수, ${daily[0].date} ~ ${daily[daily.length - 1].date}`}>
        {ticks.map((t) => {
          const y = PAD.top + innerH - (t / max) * innerH;
          return (
            <g key={t}>
              <line x1={PAD.left} x2={width - PAD.right} y1={y} y2={y} className="llm-chart-grid" />
              <text x={PAD.left - 8} y={y} className="llm-chart-tick" textAnchor="end" dominantBaseline="middle">
                {formatCompact(t)}
              </text>
            </g>
          );
        })}

        {daily.map((d, i) => {
          const h = d.requests > 0 ? Math.max(2, (d.requests / max) * innerH) : 0;
          const x = PAD.left + i * band + (band - barW) / 2;
          const y = PAD.top + innerH - h;
          const r = Math.min(4, barW / 2, h);
          // 윗부분만 둥글게, 바닥은 직각
          const path = h
            ? `M${x},${y + h} V${y + r} Q${x},${y} ${x + r},${y} H${x + barW - r} Q${x + barW},${y} ${x + barW},${y + r} V${y + h} Z`
            : '';
          return (
            <g key={d.date}>
              {path && <path d={path} className={active === i ? 'llm-chart-bar active' : 'llm-chart-bar'} />}
              {(i % labelEvery === 0 || i === daily.length - 1) && (
                <text x={PAD.left + i * band + band / 2} y={HEIGHT - 8} className="llm-chart-tick" textAnchor="middle">
                  {shortDate(d.date)}
                </text>
              )}
              <rect
                x={PAD.left + i * band}
                y={PAD.top}
                width={band}
                height={innerH}
                fill="transparent"
                tabIndex={0}
                aria-label={`${d.date}: 요청 ${d.requests}, 오류 ${d.errors}`}
                onPointerEnter={() => setActive(i)}
                onFocus={() => setActive(i)}
                onBlur={() => setActive(null)}
              />
            </g>
          );
        })}
        <line x1={PAD.left} x2={width - PAD.right} y1={PAD.top + innerH} y2={PAD.top + innerH} className="llm-chart-axis" />
      </svg>

      {activeDay && (
        <div
          className="llm-chart-tooltip"
          style={{
            left: Math.min(Math.max(PAD.left + active * band + band / 2, 90), width - 90),
            top: PAD.top,
          }}
          role="status"
        >
          <span className="llm-tip-date">{activeDay.date}</span>
          <span>
            <strong>{formatNumber(activeDay.requests)}</strong> 요청
          </span>
          <span>
            <strong>{formatNumber(activeDay.promptTokens + activeDay.completionTokens)}</strong> 토큰
          </span>
          <span>
            <strong>{formatNumber(activeDay.errors)}</strong> 오류
          </span>
          {activeDay.costUsd > 0 && (
            <span>
              <strong>{formatUsd(activeDay.costUsd)}</strong> 예상 비용
            </span>
          )}
        </div>
      )}
    </div>
  );
}
