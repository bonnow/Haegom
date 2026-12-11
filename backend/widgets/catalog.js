// ==========================================
// 기본 제공 위젯 카탈로그
// 크기 단위: 12열 그리드 칸 (w: 열 수, h: 행 수 — 1행 ≈ 60px)
// 관리자가 업로드한 커스텀 위젯은 custom.js 에서 합쳐진다
// ==========================================

const BUILTIN_WIDGETS = [
  {
    type: "company_updates",
    title: "회사 소식",
    description: "회사 곳곳의 공지와 소식.",
    icon: "📰",
    defaultSize: { w: 6, h: 4 },
    minSize: { w: 3, h: 3 },
    maxSize: { w: 12, h: 8 },
  },
  {
    type: "requests",
    needs: "servicenow", // 이 시스템이 연결된 회사에서만 보인다
    title: "요청",
    description: "열려 있는 요청과 승인 대기를 한눈에.",
    icon: "☑️",
    defaultSize: { w: 3, h: 4 },
    minSize: { w: 3, h: 3 },
    maxSize: { w: 8, h: 8 },
  },
  {
    type: "featured_apps",
    title: "추천 앱",
    description: "회사에서 매일 쓰라고 추천하는 앱.",
    icon: "🧩",
    defaultSize: { w: 3, h: 4 },
    minSize: { w: 3, h: 3 },
    maxSize: { w: 12, h: 6 },
  },
  {
    type: "ticket_details",
    needs: "servicenow", // 이 시스템이 연결된 회사에서만 보인다
    title: "내 최근 티켓",
    description: "가장 최근에 올린 열린 티켓과 상태, 그리고 내 승인을 기다리는 것.",
    icon: "🎫",
    defaultSize: { w: 6, h: 5 },
    minSize: { w: 4, h: 4 },
    maxSize: { w: 12, h: 8 },
  },
  {
    type: "create_url",
    needs: "servicenow", // 이 시스템이 연결된 회사에서만 보인다
    title: "빠른 요청",
    description: "홈 화면에서 두세 줄로 티켓을 올려요.",
    icon: "⚡",
    defaultSize: { w: 4, h: 4 },
    minSize: { w: 3, h: 3 },
    maxSize: { w: 8, h: 6 },
  },
  {
    type: "content_author",
    needs: "servicenow", // 이 시스템이 연결된 회사에서만 보인다
    title: "지식 문서 작성자",
    description: "지식 문서를 가장 많이 쓰는 사람들. 문서로 부족할 때 물어볼 사람.",
    icon: "✍️",
    defaultSize: { w: 3, h: 4 },
    minSize: { w: 3, h: 3 },
    maxSize: { w: 6, h: 8 },
  },
  {
    type: "inbox_summary",
    title: "오늘 챙길 것",
    description: "오늘 일정과, 연결한 업무 도구에서 내가 처리할 것을 한 목록에.",
    icon: "📥",
    defaultSize: { w: 4, h: 4 },
    minSize: { w: 3, h: 3 },
    maxSize: { w: 12, h: 8 },
  },
  {
    type: "date_picker",
    title: "캘린더",
    description: "달력에서 날짜를 고르면 그날 일정을 보여 줘요 (해곰 캘린더와 연결한 캘린더).",
    icon: "📅",
    defaultSize: { w: 3, h: 5 },
    minSize: { w: 3, h: 4 },
    maxSize: { w: 4, h: 6 },
  },
  {
    type: "popular_content",
    needs: "servicenow", // 이 시스템이 연결된 회사에서만 보인다
    title: "인기 글",
    description: "동료들이 가장 많이 읽는 지식 문서.",
    icon: "📚",
    defaultSize: { w: 4, h: 4 },
    minSize: { w: 3, h: 3 },
    maxSize: { w: 12, h: 8 },
  },
  {
    type: "quick_links",
    title: "바로 가기",
    description: "자주 쓰는 도구의 바로 가기를 모아 두는 위젯.",
    icon: "🔗",
    defaultSize: { w: 3, h: 3 },
    minSize: { w: 2, h: 2 },
    maxSize: { w: 12, h: 6 },
  },
];

// 설치 직후(관리자가 아직 기본 레이아웃을 저장하지 않았을 때) 사용할 레이아웃
//   어느 회사에서든 바로 쓸모 있는 것만 둔다 — 특정 업무 시스템(ServiceNow 등)이 있어야 하는 위젯은 넣지 않는다 (2026-12-11)
const FACTORY_DEFAULT_LAYOUT = [
  { i: "inbox_summary-default", type: "inbox_summary", x: 0, y: 0, w: 5, h: 5, locked: false },
  { i: "date_picker-default", type: "date_picker", x: 5, y: 0, w: 3, h: 5, locked: false },
  { i: "quick_links-default", type: "quick_links", x: 8, y: 0, w: 4, h: 3, locked: false },
  { i: "company_updates-default", type: "company_updates", x: 0, y: 5, w: 8, h: 4, locked: false },
];

/** 지금 연결되어 켜져 있는 업무 시스템 종류 — needs 가 있는 위젯을 가리는 데 쓴다 */
function connectedTypes() {
  try {
    return new Set(
      require("../integrations/store")
        .listIntegrations()
        .filter((integration) => integration.enabled !== false)
        .map((integration) => integration.type)
    );
  } catch {
    return new Set(); // 연결 목록을 못 읽으면 일반 위젯만 보여 준다
  }
}

const custom = require("./custom");

/**
 * 기본 제공 위젯 + 게시된 커스텀 위젯
 * @param user  로그인 사용자 (공개 대상 그룹 필터 적용). null 이면 게시된 커스텀 위젯 전부 (관리자용)
 */
function getCatalog(user) {
  // 외부(고객사) 사용자에게는 위젯이 없다 — 홈은 채팅뿐 (auth/external.js)
  if (user && user.kind === "external") return [];
  // 특정 업무 시스템이 있어야 하는 위젯은 그 시스템을 연결한 회사에서만 보인다 (없는 회사의 화면을 빈 위젯으로 채우지 않는다)
  const connected = connectedTypes();
  const builtin = BUILTIN_WIDGETS.filter((w) => !w.needs || connected.has(w.needs)).map(({ needs: _needs, ...w }) => ({ ...w, source: "builtin" }));
  return [...builtin, ...custom.listPublishedCatalog(user === undefined ? null : user)];
}

function getCatalogByType(user) {
  return new Map(getCatalog(user).map((w) => [w.type, w]));
}

module.exports = { getCatalog, getCatalogByType, FACTORY_DEFAULT_LAYOUT, BUILTIN_WIDGETS };
