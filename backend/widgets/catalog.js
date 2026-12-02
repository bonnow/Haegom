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
    title: "내 최근 티켓",
    description: "가장 최근에 올린 열린 티켓과 상태, 그리고 내 승인을 기다리는 것.",
    icon: "🎫",
    defaultSize: { w: 6, h: 5 },
    minSize: { w: 4, h: 4 },
    maxSize: { w: 12, h: 8 },
  },
  {
    type: "create_url",
    title: "빠른 요청",
    description: "홈 화면에서 두세 줄로 티켓을 올려요.",
    icon: "⚡",
    defaultSize: { w: 4, h: 4 },
    minSize: { w: 3, h: 3 },
    maxSize: { w: 8, h: 6 },
  },
  {
    type: "content_author",
    title: "지식 문서 작성자",
    description: "지식 문서를 가장 많이 쓰는 사람들. 문서로 부족할 때 물어볼 사람.",
    icon: "✍️",
    defaultSize: { w: 3, h: 4 },
    minSize: { w: 3, h: 3 },
    maxSize: { w: 6, h: 8 },
  },
  {
    type: "inbox_summary",
    title: "받은 일 요약",
    description: "승인할 것, 맡은 일, 오늘 회의를 한 목록에.",
    icon: "📥",
    defaultSize: { w: 4, h: 4 },
    minSize: { w: 3, h: 3 },
    maxSize: { w: 12, h: 8 },
  },
  {
    type: "date_picker",
    title: "캘린더",
    description: "날짜를 고르면 그날 일정을 보여 줘요.",
    icon: "📅",
    defaultSize: { w: 3, h: 5 },
    minSize: { w: 3, h: 4 },
    maxSize: { w: 4, h: 6 },
  },
  {
    type: "popular_content",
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
const FACTORY_DEFAULT_LAYOUT = [
  { i: "company_updates-default", type: "company_updates", x: 0, y: 0, w: 6, h: 4, locked: false },
  { i: "requests-default", type: "requests", x: 6, y: 0, w: 3, h: 4, locked: false },
  { i: "featured_apps-default", type: "featured_apps", x: 9, y: 0, w: 3, h: 4, locked: false },
];

const custom = require("./custom");

/**
 * 기본 제공 위젯 + 게시된 커스텀 위젯
 * @param user  로그인 사용자 (공개 대상 그룹 필터 적용). null 이면 게시된 커스텀 위젯 전부 (관리자용)
 */
function getCatalog(user) {
  // 외부(고객사) 사용자에게는 위젯이 없다 — 홈은 채팅뿐 (auth/external.js)
  if (user && user.kind === "external") return [];
  const builtin = BUILTIN_WIDGETS.map((w) => ({ ...w, source: "builtin" }));
  return [...builtin, ...custom.listPublishedCatalog(user === undefined ? null : user)];
}

function getCatalogByType(user) {
  return new Map(getCatalog(user).map((w) => [w.type, w]));
}

module.exports = { getCatalog, getCatalogByType, FACTORY_DEFAULT_LAYOUT, BUILTIN_WIDGETS };
