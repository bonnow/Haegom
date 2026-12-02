import { useWidgetData } from '../useWidgetData';
import { ExternalLink, WidgetError, WidgetLoading, WidgetMessage, WidgetNeedsConnection, WidgetNotConfigured } from './WidgetStates';
import { relativeDay } from './format';

// 내가 연 티켓 · 나를 기다리는 승인 · 내 Jira 이슈
export default function RequestsWidget({ onStartChat }) {
  const { status, data, error, reload } = useWidgetData('requests');

  if (status === 'loading') return <WidgetLoading rows={3} />;
  if (status === 'not_configured') return <WidgetNotConfigured what="티켓 시스템" />;
  if (status === 'needs_connection') return <WidgetNeedsConnection message={data.message} />;
  if (status === 'error') return <WidgetError message={error} onRetry={reload} />;
  if (status === 'empty') {
    return (
      <WidgetMessage
        icon="☑️"
        title="지금 기다리는 것이 없어요"
        action={
          onStartChat ? (
            <button type="button" className="w-link-btn" onClick={() => onStartChat('닫힌 것을 포함해서 내 최근 요청을 보여 줘.')}>
              끝난 요청 보기
            </button>
          ) : null
        }
      />
    );
  }

  const { counts, approvals, tickets, issues } = data;

  return (
    <div className="w-stack">
      <div className="w-count-row">
        {counts.approvals > 0 && <span className="w-count urgent">{counts.approvals} 내 확인 대기</span>}
        {counts.tickets > 0 && <span className="w-count">{counts.tickets} 열림</span>}
        {counts.issues > 0 && <span className="w-count">{counts.issues} 개 이슈</span>}
      </div>
      <ul className="w-list">
        {approvals.map((item) => (
          <li key={`ap-${item.approvalId}`} className="w-row">
            <div className="w-row-main">
              <ExternalLink className="w-row-title" href={item.url}>
                ✋ 승인 {item.record || '요청'}
              </ExternalLink>
              <p className="w-row-meta">대기 중 {relativeDay(item.waitingSince)}</p>
            </div>
          </li>
        ))}
        {tickets.map((item) => (
          <li key={`t-${item.number}`} className="w-row">
            <div className="w-row-main">
              <ExternalLink className="w-row-title" href={item.url}>
                {item.title || item.number}
              </ExternalLink>
              <p className="w-row-meta">
                <span className="w-chip">{item.number}</span>
                {item.state ? `${item.state} · ` : ''}
                수정됨 {relativeDay(item.updated)}
              </p>
            </div>
          </li>
        ))}
        {issues.map((item) => (
          <li key={`j-${item.key}`} className="w-row">
            <div className="w-row-main">
              <ExternalLink className="w-row-title" href={item.url}>
                {item.summary || item.key}
              </ExternalLink>
              <p className="w-row-meta">
                <span className="w-chip">{item.key}</span>
                {item.status} · 수정됨 {relativeDay(item.updated)}
              </p>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
