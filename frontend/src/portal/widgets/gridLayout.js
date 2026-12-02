// ==========================================
// 위젯 그리드 레이아웃 엔진 (순수 함수)
// - 단위: 그리드 칸 (x, y, w, h)
// - 규칙: 겹치면 아래로 밀어내고, 빈 공간은 위로 당긴다 (vertical compaction)
// ※ backend/widgets/layout.js 에 서버 검증용 사본이 있음 — 규칙을 바꾸면 같이 수정
// ==========================================

export const GRID_COLS = 12;
export const DEFAULT_MIN_SIZE = { w: 2, h: 2 };
export const DEFAULT_MAX_SIZE = { w: GRID_COLS, h: 8 };

export function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

export function getBottom(layout) {
  return layout.reduce((max, item) => Math.max(max, item.y + item.h), 0);
}

export function collides(a, b) {
  if (a.i === b.i) return false;
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

export function getSizeLimits(definition, cols = GRID_COLS) {
  const min = (definition && definition.minSize) || DEFAULT_MIN_SIZE;
  const max = (definition && definition.maxSize) || DEFAULT_MAX_SIZE;
  const minW = clamp(min.w, 1, cols);
  const minH = Math.max(1, min.h);
  return { minW, minH, maxW: clamp(max.w, minW, cols), maxH: Math.max(minH, max.h) };
}

export function clampItem(item, definition, cols = GRID_COLS) {
  const { minW, minH, maxW, maxH } = getSizeLimits(definition, cols);
  const w = clamp(Math.round(item.w), minW, maxW);
  const h = clamp(Math.round(item.h), minH, maxH);
  return {
    ...item,
    w,
    h,
    x: clamp(Math.round(item.x), 0, cols - w),
    y: Math.max(0, Math.round(item.y)),
  };
}

function byRowThenColumn(priorityId) {
  return (a, b) => {
    if (a.y !== b.y) return a.y - b.y;
    if (a.i === priorityId) return -1;
    if (b.i === priorityId) return 1;
    return a.x - b.x;
  };
}

// 빈 줄을 위로 당긴다. priorityId 아이템은 같은 줄에서 먼저 자리를 차지한다.
export function compact(layout, priorityId) {
  const placed = [];
  for (const item of [...layout].sort(byRowThenColumn(priorityId))) {
    const next = { ...item };
    while (next.y > 0 && !placed.some((p) => collides({ ...next, y: next.y - 1 }, p))) {
      next.y -= 1;
    }
    while (placed.some((p) => collides(next, p))) {
      next.y += 1;
    }
    placed.push(next);
  }
  const byId = new Map(placed.map((p) => [p.i, p]));
  return layout.map((item) => byId.get(item.i));
}

// anchor 를 고정하고, 겹치는 나머지 아이템을 아래로 밀어낸 뒤 정리
function placeWithPriority(layout, anchor) {
  const result = [anchor];
  const others = layout.filter((item) => item.i !== anchor.i).sort(byRowThenColumn());
  for (const other of others) {
    const next = { ...other };
    let hit = result.find((r) => collides(r, next));
    while (hit) {
      next.y = hit.y + hit.h;
      hit = result.find((r) => collides(r, next));
    }
    result.push(next);
  }
  const byId = new Map(result.map((r) => [r.i, r]));
  return compact(
    layout.map((item) => byId.get(item.i)),
    anchor.i
  );
}

export function moveItem(layout, id, x, y, cols = GRID_COLS) {
  const target = layout.find((item) => item.i === id);
  if (!target) return layout;
  const moved = { ...target, x: clamp(Math.round(x), 0, cols - target.w), y: Math.max(0, Math.round(y)) };
  return placeWithPriority(layout, moved);
}

export function resizeItem(layout, id, w, h, definition, cols = GRID_COLS) {
  const target = layout.find((item) => item.i === id);
  if (!target) return layout;
  const { minW, minH, maxW, maxH } = getSizeLimits(definition, cols);
  const nextW = clamp(Math.round(w), minW, Math.max(minW, Math.min(maxW, cols - target.x)));
  const nextH = clamp(Math.round(h), minH, maxH);
  const resized = { ...target, w: nextW, h: nextH, x: Math.min(target.x, cols - nextW) };
  return placeWithPriority(layout, resized);
}

// 키보드 ↓: 바로 아래(가로로 겹치는) 위젯과 자리를 바꿀 수 있도록 그 위젯 아래로 이동
export function moveItemDown(layout, id, cols = GRID_COLS) {
  const target = layout.find((item) => item.i === id);
  if (!target) return layout;
  const below = layout
    .filter((item) => item.i !== id && item.y >= target.y + target.h && item.x < target.x + target.w && item.x + item.w > target.x)
    .sort((a, b) => a.y - b.y)[0];
  if (!below) return layout;
  return moveItem(layout, id, target.x, below.y + below.h, cols);
}

export function findFreeSpot(layout, w, h, cols = GRID_COLS) {
  const bottom = getBottom(layout);
  for (let y = 0; y <= bottom; y++) {
    for (let x = 0; x + w <= cols; x++) {
      const candidate = { i: '__candidate__', x, y, w, h };
      if (!layout.some((item) => collides(candidate, item))) return { x, y };
    }
  }
  return { x: 0, y: bottom };
}

export function addItem(layout, item, definition, cols = GRID_COLS) {
  const sized = clampItem({ ...item, x: 0, y: 0 }, definition, cols);
  const spot = findFreeSpot(layout, sized.w, sized.h, cols);
  return compact([...layout, { ...sized, ...spot }]);
}

export function removeItem(layout, id) {
  return compact(layout.filter((item) => item.i !== id));
}

// 모바일 등 좁은 화면: 위→아래, 왼→오른쪽 순서로 한 줄 배치
export function toStackedOrder(layout) {
  return [...layout].sort((a, b) => a.y - b.y || a.x - b.x);
}

export function layoutsEqual(a, b) {
  if (!a || !b || a.length !== b.length) return false;
  const byId = new Map(b.map((item) => [item.i, item]));
  return a.every((item) => {
    const other = byId.get(item.i);
    return (
      other &&
      other.type === item.type &&
      other.x === item.x &&
      other.y === item.y &&
      other.w === item.w &&
      other.h === item.h &&
      Boolean(other.locked) === Boolean(item.locked)
    );
  });
}
