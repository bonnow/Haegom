import CustomWidgetFrame from './CustomWidgetFrame';
import CalendarWidget from './builtin/CalendarWidget';
import CompanyUpdatesWidget from './builtin/CompanyUpdatesWidget';
import FeaturedAppsWidget from './builtin/FeaturedAppsWidget';
import InboxSummaryWidget from './builtin/InboxSummaryWidget';
import KnowledgeAuthorsWidget from './builtin/KnowledgeAuthorsWidget';
import PopularContentWidget from './builtin/PopularContentWidget';
import QuickLinksWidget from './builtin/QuickLinksWidget';
import QuickRequestWidget from './builtin/QuickRequestWidget';
import RequestsWidget from './builtin/RequestsWidget';
import TicketDetailsWidget from './builtin/TicketDetailsWidget';

// 기본 제공 위젯 본문 — 각자 /api/widgets/data/<type> 에서 자기 데이터를 가져온다
const BUILTIN = {
  company_updates: CompanyUpdatesWidget,
  requests: RequestsWidget,
  featured_apps: FeaturedAppsWidget,
  quick_links: QuickLinksWidget,
  popular_content: PopularContentWidget,
  content_author: KnowledgeAuthorsWidget,
  inbox_summary: InboxSummaryWidget,
  ticket_details: TicketDetailsWidget,
  date_picker: CalendarWidget,
  create_url: QuickRequestWidget,
};

// 관리자 레이아웃 편집 화면처럼 배치만 보면 되는 곳: 실제 데이터를 부르지 않는다
function WidgetPlaceholder({ definition, type }) {
  return (
    <div className="portal-home-tasks-content">
      <span className="portal-home-check-icon">{definition ? definition.icon : '📊'}</span>
      <p style={{ margin: '8px 0', padding: '0 16px' }}>{definition ? definition.description || definition.title : type}</p>
    </div>
  );
}

// 위젯 타입별 본문 렌더링 (크기에 따라 늘어나도록 부모 높이를 채움)
export default function WidgetContent({ widget, definition, onStartChat, previewSrc, preview = false }) {
  if (definition && definition.source === 'custom') {
    return <CustomWidgetFrame definition={definition} src={previewSrc || definition.frameUrl} onStartChat={onStartChat} />;
  }

  const Component = BUILTIN[widget.type];
  if (!Component || preview) return <WidgetPlaceholder definition={definition} type={widget.type} />;

  return (
    <div className="w-body">
      <Component onStartChat={onStartChat} definition={definition} widget={widget} />
    </div>
  );
}
