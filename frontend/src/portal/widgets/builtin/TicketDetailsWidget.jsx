import { useState } from 'react';
import { api, getErrorMessage } from '../../../lib/api';
import { useWidgetData } from '../useWidgetData';
import { ExternalLink, WidgetError, WidgetLoading, WidgetMessage, WidgetNeedsConnection, WidgetNotConfigured } from './WidgetStates';
import { relativeDay } from './format';

// 내가 연 가장 최근 티켓 + 나를 기다리는 승인 (승인/반려는 서버 허용 목록을 통해서만)
export default function TicketDetailsWidget({ onStartChat }) {
  const { status, data, error, reload } = useWidgetData('ticket_details');
  const [busy, setBusy] = useState('');
  const [actionError, setActionError] = useState('');
  const [decided, setDecided] = useState('');

  if (status === 'loading') return <WidgetLoading rows={4} />;
  if (status === 'not_configured') return <WidgetNotConfigured what="티켓 시스템" />;
  if (status === 'needs_connection') return <WidgetNeedsConnection message={data.message} />;
  if (status === 'error') return <WidgetError message={error} onRetry={reload} />;
  if (status === 'empty') return <WidgetMessage icon="🎫" title="열려 있는 티켓이 없어요" hint="올린 요청이 최신 상태와 함께 여기에 보여요." />;

  const { ticket, approval, canDecide } = data;

  async function decide(decision) {
    setBusy(decision);
    setActionError('');
    try {
      await api.post('/widgets/actions/ticket_details/decide', { approvalId: approval.approvalId, decision });
      setDecided(decision);
      reload();
    } catch (err) {
      setActionError(getErrorMessage(err, "결정을 기록하지 못했어요."));
    } finally {
      setBusy('');
    }
  }

  return (
    <div className="w-stack">
      {approval && (
        <div className="w-callout">
          <p className="w-callout-title">✋ 내 승인을 기다리는 중 — {approval.record || '요청'}</p>
          {decided ? (
            <p className="w-row-meta">나 {decided} </p>
          ) : (
            <div className="w-btn-row">
              {canDecide && (
                <>
                  <button type="button" className="w-btn primary" disabled={Boolean(busy)} onClick={() => decide('approved')}>
                    {busy === 'approved' ? '승인하는 중…' : '승인'}
                  </button>
                  <button type="button" className="w-btn" disabled={Boolean(busy)} onClick={() => decide('rejected')}>
                    {busy === 'rejected' ? '거절하는 중…' : '거절'}
                  </button>
                </>
              )}
              <ExternalLink className="w-link-btn subtle" href={approval.url}>
                ServiceNow 에서 열기
              </ExternalLink>
            </div>
          )}
          {actionError && <p className="w-inline-error">{actionError}</p>}
        </div>
      )}

      {ticket && (
        <div className="w-detail">
          <div className="w-detail-head">
            <ExternalLink className="w-row-title" href={ticket.url}>
              {ticket.title || ticket.short_description || ticket.number}
            </ExternalLink>
            <span className="w-chip">{ticket.number}</span>
          </div>
          <dl className="w-facts">
            <div>
              <dt>상태</dt>
              <dd>{ticket.state || '—'}</dd>
            </div>
            <div>
              <dt>담당자</dt>
              <dd>{ticket.assignedTo || ticket.assigned_to || '아직 담당자 없음'}</dd>
            </div>
            <div>
              <dt>올린 날</dt>
              <dd>{relativeDay(ticket.opened || ticket.opened_at)}</dd>
            </div>
            <div>
              <dt>수정한 날</dt>
              <dd>{relativeDay(ticket.updated || ticket.sys_updated_on)}</dd>
            </div>
          </dl>
          {onStartChat && (
            <button type="button" className="w-link-btn" onClick={() => onStartChat(`${ticket.number} 은(는) 지금 어떻게 되고 있고, 다음에는 무슨 일이 있어?`)}>
              이 티켓을 해곰에게 물어보기
            </button>
          )}
        </div>
      )}
    </div>
  );
}
