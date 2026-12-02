// ==========================================
// 서버 측 레이아웃 검증/정규화
// ※ frontend/src/portal/widgets/gridLayout.js 와 같은 규칙 (겹침 → 아래로, 빈칸 → 위로)
// ==========================================

const GRID_COLS = 12;
const MAX_ITEMS = 40;
const ITEM_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

class LayoutValidationError extends Error {
  constructor(message) {
    super(message);
    this.status = 400;
  }
}

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function getBottom(layout) {
  return layout.reduce((max, item) => Math.max(max, item.y + item.h), 0);
}

function collides(a, b) {
  if (a.i === b.i) return false;
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

function clampItem(item, definition) {
  const min = definition.minSize || { w: 2, h: 2 };
  const max = definition.maxSize || { w: GRID_COLS, h: 8 };
  const minW = clamp(min.w, 1, GRID_COLS);
  const w = clamp(Math.round(item.w), minW, clamp(max.w, minW, GRID_COLS));
  const h = clamp(Math.round(item.h), Math.max(1, min.h), Math.max(min.h, max.h));
  return { ...item, w, h, x: clamp(Math.round(item.x), 0, GRID_COLS - w), y: Math.max(0, Math.round(item.y)) };
}

function compact(layout) {
  const placed = [];
  for (const item of [...layout].sort((a, b) => a.y - b.y || a.x - b.x)) {
    const next = { ...item };
    while (next.y > 0 && !placed.some((p) => collides({ ...next, y: next.y - 1 }, p))) next.y -= 1;
    while (placed.some((p) => collides(next, p))) next.y += 1;
    placed.push(next);
  }
  const byId = new Map(placed.map((p) => [p.i, p]));
  return layout.map((item) => byId.get(item.i));
}

/**
 * 클라이언트가 보낸 레이아웃을 검증하고 정규화한다.
 * @param {unknown} input
 * @param {Map<string, object>} catalogByType
 * @param {{ allowLocked: boolean }} options  관리자 기본 레이아웃만 locked 지정 가능
 */
function sanitizeLayout(input, catalogByType, options) {
  if (!Array.isArray(input)) throw new LayoutValidationError("layout 은 배열이어야 해요");
  if (input.length > MAX_ITEMS) throw new LayoutValidationError(`배치에는 위젯을 최대 ${MAX_ITEMS}개까지 넣을 수 있어요`);

  const seen = new Set();
  const items = [];
  for (const raw of input) {
    if (!raw || typeof raw !== "object") throw new LayoutValidationError("배치 항목이 올바르지 않아요");
    const i = typeof raw.i === "string" ? raw.i : "";
    if (!ITEM_ID_RE.test(i)) throw new LayoutValidationError("위젯 ID 가 올바르지 않아요");
    if (seen.has(i)) throw new LayoutValidationError(`위젯 ID '${i}' 이(가) 겹쳐요`);
    const definition = catalogByType.get(raw.type);
    if (!definition) throw new LayoutValidationError(`알 수 없는 위젯 종류 '${raw.type}'`);
    for (const key of ["x", "y", "w", "h"]) {
      if (!Number.isFinite(raw[key])) throw new LayoutValidationError(`위젯 '${i}' 의 ${key} 이(가) 올바르지 않아요`);
    }
    seen.add(i);
    const item = clampItem({ i, type: raw.type, x: raw.x, y: raw.y, w: raw.w, h: raw.h }, definition);
    if (options && options.allowLocked) item.locked = raw.locked === true;
    items.push(item);
  }
  return resolveOverlaps(items);
}

// 겹치는 아이템을 순서대로 아래로 밀고 정리
function resolveOverlaps(items) {
  const placed = [];
  for (const item of [...items].sort((a, b) => a.y - b.y || a.x - b.x)) {
    const next = { ...item };
    let hit = placed.find((p) => collides(p, next));
    while (hit) {
      next.y = hit.y + hit.h;
      hit = placed.find((p) => collides(p, next));
    }
    placed.push(next);
  }
  const byId = new Map(placed.map((p) => [p.i, p]));
  return compact(items.map((item) => byId.get(item.i)));
}

module.exports = { GRID_COLS, LayoutValidationError, sanitizeLayout, resolveOverlaps, getBottom, collides, compact };
