// ==========================================
// 해곰 브랜드 표시와 아이콘 (이모지 대신 한 벌의 선 아이콘)
//   표시: 코발트 말풍선 안의 노란 점 — "해곰이 깨어서 듣고 있다"
// ==========================================
export function BrandMark({ size = 28 }) {
  return (
    <svg className="brand-mark" width={size} height={size} viewBox="0 0 32 32" aria-hidden="true">
      <path d="M16 3c7.2 0 13 5.2 13 12s-5.8 12-13 12c-1.5 0-3-.2-4.3-.7L6.2 29.2c-.8.4-1.7-.3-1.5-1.2l1-4.6C4 21.2 3 18.2 3 15 3 8.2 8.8 3 16 3z" fill="var(--ds-accent, #2b4eff)" />
      <circle cx="16" cy="15" r="4.2" fill="var(--ds-mark, #ffe45c)" />
    </svg>
  );
}

export function Brand({ size = 28, name = '해곰' }) {
  return (
    <span className="brand-lockup">
      <BrandMark size={size} />
      <span className="brand-name">{name}</span>
    </span>
  );
}

const PATHS = {
  home: 'M4 11.5 12 5l8 6.5V19a1 1 0 0 1-1 1h-4.5v-5.5h-5V20H5a1 1 0 0 1-1-1z',
  grid: 'M4.5 4.5h6v6h-6zM13.5 4.5h6v6h-6zM4.5 13.5h6v6h-6zM13.5 13.5h6v6h-6z',
  clock: 'M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17zM12 7.5V12l3 2',
  settings: 'M5 7h9M18 7h1M5 17h1M10 17h9M16 4.5v5M8 14.5v5',
  logout: 'M10 4.5H6a1 1 0 0 0-1 1v13a1 1 0 0 0 1 1h4M14.5 8l4 4-4 4M18.5 12H9.5',
  menu: 'M4.5 7h15M4.5 12h15M4.5 17h15',
  // 옆 메뉴 접기/펴기 — 창 왼쪽에 칸이 있는 모양
  sidebar: 'M5.5 4.5h13a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2v-11a2 2 0 0 1 2-2zM9 4.5v15',
  // 캘린더
  calendar: 'M6 5.5h12A1.5 1.5 0 0 1 19.5 7v11A1.5 1.5 0 0 1 18 19.5H6A1.5 1.5 0 0 1 4.5 18V7A1.5 1.5 0 0 1 6 5.5zM4.5 10h15M8.5 3.5v4M15.5 3.5v4',
  // 임시 대화 — 흔적을 남기지 않는 유령
  ghost: 'M9 10h.01M15 10h.01M12 2a8 8 0 0 0-8 8v12l3-3 2.5 2.5L12 19l2.5 2.5L17 19l3 3V10a8 8 0 0 0-8-8z',
  // 설정 — 톱니바퀴
  gear: 'M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2zM12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z',
  // 새 대화 — 종이와 연필
  compose: 'M11 5.5H6.5a1.5 1.5 0 0 0-1.5 1.5v10.5A1.5 1.5 0 0 0 6.5 19H17a1.5 1.5 0 0 0 1.5-1.5V13M10 14l.6-2.9 7.6-7.6a1.4 1.4 0 0 1 2 2l-7.6 7.6z',
  send: 'M12 19V5.5M6 11l6-6 6 6',
  // 말로 하기 — 마이크
  mic: 'M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3zM5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v3',
  plus: 'M12 5.5v13M5.5 12h13',
  user: 'M12 12a3.75 3.75 0 1 0 0-7.5 3.75 3.75 0 0 0 0 7.5zM5 19.5c.6-3.2 3.4-5 7-5s6.4 1.8 7 5',
};

export function Icon({ name, size = 20 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={PATHS[name]} />
    </svg>
  );
}
