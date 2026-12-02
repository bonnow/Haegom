import { useWidgetData } from '../useWidgetData';
import { ExternalLink, WidgetError, WidgetLoading, WidgetMessage } from './WidgetStates';

// 관리자가 고른 사내 앱 바로가기
export default function FeaturedAppsWidget() {
  const { status, data, error, reload } = useWidgetData('featured_apps');

  if (status === 'loading') return <WidgetLoading rows={3} />;
  if (status === 'error') return <WidgetError message={error} onRetry={reload} />;
  if (status === 'empty') {
    return <WidgetMessage icon="🧩" title="아직 회사에서 추천한 앱이 없어요" hint="관리자가 위젯 › 포털 내용에서 추가할 수 있어요." />;
  }

  return (
    <ul className="w-tile-list">
      {data.apps.map((app) => (
        <li key={app.id}>
          <ExternalLink className="w-tile" href={app.url}>
            <span className="w-tile-icon" aria-hidden="true">
              {app.icon || '🔗'}
            </span>
            <span className="w-tile-text">
              <span className="w-tile-name">{app.name}</span>
              {app.description && <span className="w-tile-desc">{app.description}</span>}
            </span>
          </ExternalLink>
        </li>
      ))}
    </ul>
  );
}
