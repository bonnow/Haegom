import { useWidgetData } from '../useWidgetData';
import { ExternalLink, WidgetError, WidgetLoading, WidgetMessage, WidgetNeedsConnection, WidgetNotConfigured } from './WidgetStates';

// 많이 읽힌 사내 지식 문서
export default function PopularContentWidget({ onStartChat }) {
  const { status, data, error, reload } = useWidgetData('popular_content');

  if (status === 'loading') return <WidgetLoading rows={3} />;
  if (status === 'not_configured') return <WidgetNotConfigured what="지식 자료" />;
  if (status === 'needs_connection') return <WidgetNeedsConnection message={data.message} />;
  if (status === 'error') return <WidgetError message={error} onRetry={reload} />;
  if (status === 'empty') return <WidgetMessage icon="📚" title="아직 게시된 글이 없어요" />;

  return (
    <ol className="w-list numbered">
      {data.articles.map((article, index) => (
        <li key={article.number || index} className="w-row">
          <span className="w-rank" aria-hidden="true">
            {index + 1}
          </span>
          <div className="w-row-main">
            <ExternalLink className="w-row-title" href={article.url}>
              {article.title}
            </ExternalLink>
            <p className="w-row-meta">
              {article.category && <span className="w-chip">{article.category}</span>}
              {article.views > 0 ? `${article.views.toLocaleString()} views` : article.number}
            </p>
            {onStartChat && (
              <button type="button" className="w-link-btn subtle" onClick={() => onStartChat(`지식 문서 ${article.number} 을(를) 요약해 줘: ${article.title}`)}>
                요약
              </button>
            )}
          </div>
        </li>
      ))}
    </ol>
  );
}
