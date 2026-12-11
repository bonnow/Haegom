import { useWidgetData } from '../useWidgetData';
import { ExternalLink, WidgetError, WidgetLoading, WidgetMessage, WidgetNeedsConnection, WidgetNotConfigured } from './WidgetStates';

// 오늘 챙길 것 — 해곰 캘린더의 오늘 일정 + (연결한 업무 시스템이 있으면) 승인 · 맡은 일 · 내 요청
export default function InboxSummaryWidget({ onStartChat }) {
  const { status, data, error, reload } = useWidgetData('inbox_summary');

  if (status === 'loading') return <WidgetLoading rows={4} />;
  if (status === 'not_configured') return <WidgetNotConfigured what="업무 시스템" />;
  if (status === 'needs_connection') return <WidgetNeedsConnection message={data.message} />;
  if (status === 'error') return <WidgetError message={error} onRetry={reload} />;
  if (status === 'empty') return <WidgetMessage icon="📥" title="지금 처리할 것이 없어요" hint="오늘 일정과, 연결한 업무 도구에서 내가 처리할 것이 여기에 보여요." />;

  return (
    <div className="w-stack">
      <ul className="w-list">
        {data.highlights.map((item, index) => (
          <li key={`${item.kind}-${index}`} className="w-row">
            <span className="w-row-icon" aria-hidden="true">
              {item.icon}
            </span>
            <div className="w-row-main">
              <ExternalLink className="w-row-title" href={item.url}>
                {item.title}
              </ExternalLink>
              {item.meta && <p className="w-row-meta">{item.meta}</p>}
            </div>
          </li>
        ))}
      </ul>
      {onStartChat && (
        <button type="button" className="w-link-btn" onClick={() => onStartChat('오늘 내가 챙겨야 할 것을 요약하고 무엇부터 할지 알려 줘.')}>
          해곰에게 요약해 달라고 하기
        </button>
      )}
    </div>
  );
}
