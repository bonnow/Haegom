import { useState } from 'react';
import { useWidgetData } from '../useWidgetData';
import { ExternalLink, WidgetError, WidgetLoading, WidgetMessage } from './WidgetStates';
import { relativeDay } from './format';

// 관리자가 Widgets › Portal content 에서 올린 사내 공지
export default function CompanyUpdatesWidget() {
  const { status, data, error, reload } = useWidgetData('company_updates');
  const [openId, setOpenId] = useState(null);

  if (status === 'loading') return <WidgetLoading rows={3} />;
  if (status === 'error') return <WidgetError message={error} onRetry={reload} />;
  if (status === 'empty') return <WidgetMessage icon="📰" title="아직 회사 소식이 없어요" hint="관리자가 올린 공지가 여기에 보여요." />;

  return (
    <ul className="w-list">
      {data.updates.map((update) => {
        const open = openId === update.id;
        return (
          <li key={update.id} className="w-row">
            <div className="w-row-main">
              <div className="w-row-head">
                {update.pinned && <span className="w-pin" title="고정">📌</span>}
                <button type="button" className="w-row-title as-button" onClick={() => setOpenId(open ? null : update.id)} aria-expanded={open}>
                  {update.title}
                </button>
              </div>
              <p className="w-row-meta">
                {update.category && <span className="w-chip">{update.category}</span>}
                {relativeDay(update.publishedAt)}
              </p>
              {open && update.body && <p className="w-row-body">{update.body}</p>}
              {open && update.url && (
                <ExternalLink className="portal-home-link" href={update.url}>
                  자세히 보기
                </ExternalLink>
              )}
            </div>
          </li>
        );
      })}
    </ul>
  );
}
