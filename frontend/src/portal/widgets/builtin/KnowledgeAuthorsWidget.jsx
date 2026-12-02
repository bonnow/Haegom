import { useWidgetData } from '../useWidgetData';
import { WidgetError, WidgetLoading, WidgetMessage, WidgetNeedsConnection, WidgetNotConfigured } from './WidgetStates';

function initials(name) {
  return String(name)
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part[0])
    .join('')
    .toUpperCase();
}

// 지식 문서를 가장 많이 쓴 사람들 — 문서로 안 풀릴 때 누구에게 물을지
export default function KnowledgeAuthorsWidget({ onStartChat }) {
  const { status, data, error, reload } = useWidgetData('content_author');

  if (status === 'loading') return <WidgetLoading rows={3} />;
  if (status === 'not_configured') return <WidgetNotConfigured what="지식 자료" />;
  if (status === 'needs_connection') return <WidgetNeedsConnection message={data.message} />;
  if (status === 'error') return <WidgetError message={error} onRetry={reload} />;
  if (status === 'empty') return <WidgetMessage icon="✍️" title="아직 글을 쓴 사람이 없어요" />;

  return (
    <ul className="w-list">
      {data.authors.map((author) => (
        <li key={author.name} className="w-row">
          <span className="w-avatar" aria-hidden="true">
            {initials(author.name)}
          </span>
          <div className="w-row-main">
            <span className="w-row-title">{author.name}</span>
            <p className="w-row-meta">
              글 {author.articles}개
              {author.latestTitle ? ` · 최신: ${author.latestTitle}` : ''}
            </p>
            {onStartChat && (
              <button type="button" className="w-link-btn subtle" onClick={() => onStartChat(`${author.name} 님은 어떤 주제의 지식 문서를 썼어?`)}>
                쓴 글 보기
              </button>
            )}
          </div>
        </li>
      ))}
    </ul>
  );
}
