// ==========================================
// 설정 메뉴의 뼈대 (2026-12-11)
//   큰 갈래 → 세부 메뉴 → (필요하면) 화면 위의 탭. 세 단계까지만.
//   예전의 "간단 설정 / 세부 설정" 구분은 없앴다 — 같은 일은 같은 갈래에 모은다 (주인의 결정).
//   주소(/admin/…)는 그대로 두고 묶는 방식만 바꿨다. 새 화면을 만들면 여기에 한 줄 넣는다.
// ==========================================
//
// 2026-12-21 다시 짰다 (주인 결정 — "중복 없이, 큰 분류만 봐도 뭐가 들었는지 알게"):
//   · 화면 하나에 이름 하나 — 옆 메뉴 이름이 곧 화면 이름이다. 같은 낱말을 층마다 되풀이하지 않는다
//   · 큰 분류는 "무엇에 관한 것인가" 로만 나눈다: AI / 연결 / 사람 / 보안 / 이 PC
//   · IT 말(암호화 · 네트워크 · 위젯)은 옆 메뉴에 세우지 않는다 — hidden 으로 두고 관련 화면의 "자세히" 로 들어간다
export const ADMIN_NAV = [
  { id: 'home', label: '홈', to: '/admin/easy' },
  {
    id: 'ai',
    label: 'AI',
    items: [
      {
        label: 'AI 목록',
        tabs: [
          { to: '/admin/easy/ai', label: 'AI 목록' },
          // 같은 목록의 표 모양 — AI 목록 맨 아래의 링크로 들어간다
          { to: '/admin/models', label: '모델 · 맡길 일', hidden: true },
        ],
      },
      { to: '/admin/models/usage', label: '요금 · 사용량' },
      { to: '/admin/integrations/assistant', label: '말투 · 일하는 방식' },
    ],
  },
  {
    id: 'connect',
    label: '연결',
    items: [
      { to: '/admin/easy/outside-ai', label: '바깥 AI' },
      {
        label: '업무 도구',
        tabs: [
          { to: '/admin/easy/tools', label: '연결한 도구' },
          // 같은 연결 목록의 표 모양 — 화면 맨 아래의 링크로 들어간다
          { to: '/admin/integrations', label: '모든 연결', hidden: true },
          { to: '/admin/integrations/activity', label: '사용 기록' },
        ],
      },
      {
        label: '해곰이 할 수 있는 일',
        tabs: [
          { to: '/admin/flows', label: '플로우' },
          { to: '/admin/flows/actions', label: '동작' },
        ],
      },
    ],
  },
  {
    id: 'people',
    label: '사람',
    items: [
      {
        label: '구성원 · 초대',
        tabs: [
          { to: '/admin/easy/people', label: '구성원' },
          { to: '/admin/integrations/directory', label: '주소록' },
        ],
      },
      // 누가 얼마나 쓰는지 · 답이 어디서 틀리는지 (내용 없이 숫자로)
      { to: '/admin/easy/insights', label: '사용 현황' },
      { to: '/admin/auth', label: '로그인 방법' },
    ],
  },
  {
    id: 'security',
    label: '보안',
    items: [
      {
        label: '보안 설정',
        tabs: [
          { to: '/admin/easy/safety', label: '보안 설정' },
          // 아래 셋은 보안 설정의 각 줄 "자세히" 로 들어간다
          { to: '/admin/security/encryption', label: '암호화', hidden: true },
          { to: '/admin/security/network', label: '네트워크', hidden: true },
          { to: '/admin/security', label: '점검 결과', hidden: true },
          { to: '/admin/security/tokens', label: '서비스 토큰' },
        ],
      },
      { to: '/admin/security/audit', label: '기록' },
    ],
  },
  {
    id: 'system',
    label: '이 PC',
    items: [
      { to: '/admin/access', label: '접속 주소' },
      {
        label: '상태',
        tabs: [
          { to: '/admin/system', label: '상태' },
          // 화면 · 위젯은 일반 사무실용으로 바꿀 때까지 메뉴에서 내렸다 (주소로는 들어갈 수 있다)
          { to: '/admin/widgets', label: '기본 배치', hidden: true },
          { to: '/admin/widgets/content', label: '화면 내용', hidden: true },
          { to: '/admin/widgets/custom', label: '직접 만든 위젯', hidden: true },
        ],
      },
      { to: '/admin/data', label: '데이터' },
      // 새 버전이 나왔는지 · 무엇이 바뀌었는지 (알려 주기만 한다)
      { to: '/admin/easy/updates', label: '버전 · 업데이트' },
    ],
  },
  // 맨 아래 — 요금제. Pro 기능 자체는 산 뒤에만 각 화면에 나타난다
  { id: 'pro', label: '해곰 Pro', to: '/admin/pro' },
];

/** 세부 메뉴를 누르면 가는 곳 (탭이 있으면 첫 탭) */
export const firstPath = (entry) => entry.to || (entry.tabs ? (entry.tabs.find((t) => !t.hidden) || entry.tabs[0]).to : entry.items ? firstPath(entry.items[0]) : '/admin/easy');

const covers = (to, pathname) => pathname === to || pathname.startsWith(`${to}/`);

/**
 * 지금 주소가 메뉴의 어디인가 → { category, item, tab }
 *   상세 화면(/admin/integrations/abc 같은 것)은 주소가 가장 길게 겹치는 메뉴에 속한다.
 */
export function locate(pathname) {
  let best = null;
  const consider = (to, found) => {
    if (covers(to, pathname) && (!best || to.length > best.to.length)) best = { to, ...found };
  };
  for (const category of ADMIN_NAV) {
    if (category.to) consider(category.to, { category, item: null, tab: null });
    for (const item of category.items || []) {
      if (item.to) consider(item.to, { category, item, tab: null });
      for (const tab of item.tabs || []) consider(tab.to, { category, item, tab });
    }
  }
  return best || { category: ADMIN_NAV[0], item: null, tab: null };
}
