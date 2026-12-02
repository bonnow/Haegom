import { useEffect, useRef, useState } from 'react';
import {
  GRID_COLS,
  getBottom,
  getSizeLimits,
  layoutsEqual,
  moveItem,
  moveItemDown,
  resizeItem,
  toStackedOrder,
} from './gridLayout';

export const ROW_HEIGHT = 60;
export const GAP = 16;
const STACK_BREAKPOINT = 720;

function toPixels(item, colWidth) {
  return {
    left: item.x * (colWidth + GAP),
    top: item.y * (ROW_HEIGHT + GAP),
    width: item.w * colWidth + (item.w - 1) * GAP,
    height: item.h * ROW_HEIGHT + (item.h - 1) * GAP,
  };
}

// ==========================================
// 위젯 그리드
// - 편집 모드: 카드를 끌어서 이동, 오른쪽 아래 모서리를 끌어서 크기 조절
// - 키보드: 방향키 이동, Shift+방향키 크기 조절, Delete 제거
// - 좁은 화면(< 720px): 한 줄로 쌓아서 보여주고 편집은 막음
// ==========================================
export default function WidgetGrid({
  layout,
  catalogByType,
  editable = false,
  onChange,
  onRemove,
  renderContent,
  renderItemActions,
  cols = GRID_COLS,
}) {
  const containerRef = useRef(null);
  const dragRef = useRef(null);
  const [width, setWidth] = useState(0);
  const [interaction, setInteraction] = useState(null);
  const [announcement, setAnnouncement] = useState('');

  useEffect(() => {
    const element = containerRef.current;
    if (!element) return undefined;
    const observer = new ResizeObserver((entries) => {
      setWidth(entries[0].contentRect.width);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const isStacked = width > 0 && width < STACK_BREAKPOINT;
  const colWidth = width > 0 ? (width - GAP * (cols - 1)) / cols : 0;
  const activeLayout = interaction ? interaction.preview : layout;

  function describe(item) {
    const def = catalogByType[item.type];
    return `${def ? def.title : item.type}, ${item.x + 1}번째 칸, ${item.y + 1}번째 줄, 크기 ${item.w}×${item.h}`;
  }

  // ---------- 포인터 드래그 / 리사이즈 ----------
  function startInteraction(event, item, mode) {
    if (!editable || isStacked || event.button !== 0) return;
    if (mode === 'move' && event.target.closest('[data-no-drag]')) return;
    event.preventDefault();
    const card = event.currentTarget.closest('.wg-item');
    card.setPointerCapture(event.pointerId);
    card.focus({ preventScroll: true });
    dragRef.current = {
      id: item.i,
      mode,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      origin: toPixels(item, colWidth),
      base: layout,
      preview: layout,
    };
    setInteraction({ id: item.i, mode, dx: 0, dy: 0, preview: layout });
  }

  function handlePointerMove(event) {
    const drag = dragRef.current;
    if (!drag || event.pointerId !== drag.pointerId) return;
    const dx = event.clientX - drag.startX;
    const dy = event.clientY - drag.startY;
    const item = drag.base.find((it) => it.i === drag.id);

    if (drag.mode === 'move') {
      const gridX = Math.round((drag.origin.left + dx) / (colWidth + GAP));
      const gridY = Math.round((drag.origin.top + dy) / (ROW_HEIGHT + GAP));
      drag.preview = moveItem(drag.base, drag.id, gridX, gridY, cols);
    } else {
      const gridW = Math.round((drag.origin.width + dx + GAP) / (colWidth + GAP));
      const gridH = Math.round((drag.origin.height + dy + GAP) / (ROW_HEIGHT + GAP));
      drag.preview = resizeItem(drag.base, drag.id, gridW, gridH, catalogByType[item.type], cols);
    }
    setInteraction({ id: drag.id, mode: drag.mode, dx, dy, preview: drag.preview });
  }

  function endInteraction(event) {
    const drag = dragRef.current;
    if (!drag || event.pointerId !== drag.pointerId) return;
    dragRef.current = null;
    setInteraction(null);
    if (!layoutsEqual(drag.preview, drag.base)) {
      const moved = drag.preview.find((it) => it.i === drag.id);
      setAnnouncement(`${drag.mode === 'move' ? '옮겼어요' : '크기를 바꿨어요'} ${describe(moved)}`);
      onChange(drag.preview);
    }
  }

  // ---------- 키보드 ----------
  function handleKeyDown(event, item) {
    if (!editable || isStacked || interaction) return;
    const def = catalogByType[item.type];
    let next = null;

    if (event.shiftKey) {
      const limits = getSizeLimits(def, cols);
      const resizeBy = { ArrowRight: [1, 0], ArrowLeft: [-1, 0], ArrowDown: [0, 1], ArrowUp: [0, -1] }[event.key];
      if (resizeBy) {
        const w = Math.max(limits.minW, item.w + resizeBy[0]);
        const h = Math.max(limits.minH, item.h + resizeBy[1]);
        next = resizeItem(layout, item.i, w, h, def, cols);
      }
    } else if (event.key === 'ArrowLeft') {
      next = moveItem(layout, item.i, item.x - 1, item.y, cols);
    } else if (event.key === 'ArrowRight') {
      next = moveItem(layout, item.i, item.x + 1, item.y, cols);
    } else if (event.key === 'ArrowUp') {
      next = moveItem(layout, item.i, item.x, item.y - 1, cols);
    } else if (event.key === 'ArrowDown') {
      next = moveItemDown(layout, item.i, cols);
    } else if ((event.key === 'Delete' || event.key === 'Backspace') && onRemove && !item.locked) {
      event.preventDefault();
      setAnnouncement(`${describe(item)} 을(를) 뺐어요`);
      onRemove(item.i);
      return;
    }

    if (next) {
      event.preventDefault();
      if (!layoutsEqual(next, layout)) {
        setAnnouncement(describe(next.find((it) => it.i === item.i)));
        onChange(next);
      }
    }
  }

  // ---------- 렌더 ----------
  function renderCard(item) {
    const def = catalogByType[item.type];
    return (
      <div className="wg-card">
        <div className="wg-card-header">
          <h3 className="wg-card-title">{def ? def.title : item.type}</h3>
          {item.locked && (
            <span className="wg-lock-badge" title="관리자가 정한 필수 위젯">
              🔒
            </span>
          )}
        </div>
        <div className="wg-card-body">{renderContent(item, def)}</div>
      </div>
    );
  }

  const rows = getBottom(activeLayout) + (editable ? 2 : 0);
  const containerHeight = Math.max(rows * (ROW_HEIGHT + GAP) - GAP, editable ? 4 * ROW_HEIGHT : 0);
  const placeholderItem = interaction ? activeLayout.find((it) => it.i === interaction.id) : null;
  const placeholderPx = placeholderItem && width > 0 ? toPixels(placeholderItem, colWidth) : null;

  let content = null;
  if (isStacked) {
    content = (
      <div className="wg-stack">
        {editable && <p className="wg-stack-note">위젯 배치는 더 넓은 화면에서 고칠 수 있어요.</p>}
        {toStackedOrder(layout).map((item) => {
          const rowsShown = Math.min(item.h, 6);
          return (
            <div key={item.i} className="wg-stack-item" style={{ height: rowsShown * ROW_HEIGHT + (rowsShown - 1) * GAP }}>
              {renderCard(item)}
            </div>
          );
        })}
      </div>
    );
  } else if (width > 0) {
    content = (
      <div
        className={['wg-container', editable ? 'editing' : '', renderItemActions ? 'extra-actions' : ''].filter(Boolean).join(' ')}
        style={{ height: containerHeight }}
      >
        {/* 칸 가이드는 끌고 있는 동안에만 표시 */}
        {editable && interaction && (
          <div className="wg-guides" aria-hidden="true">
            {Array.from({ length: rows * cols }, (_, index) => {
              const cell = toPixels({ x: index % cols, y: Math.floor(index / cols), w: 1, h: 1 }, colWidth);
              return (
                <span
                  key={index}
                  className="wg-guide-cell"
                  style={{ width: cell.width, height: cell.height, transform: `translate(${cell.left}px, ${cell.top}px)` }}
                />
              );
            })}
          </div>
        )}

        {placeholderPx && (
          <div
            className="wg-placeholder"
            style={{
              width: placeholderPx.width,
              height: placeholderPx.height,
              transform: `translate(${placeholderPx.left}px, ${placeholderPx.top}px)`,
            }}
          />
        )}

        {activeLayout.map((item) => {
          const isActive = Boolean(interaction && interaction.id === item.i);
          let px = toPixels(item, colWidth);
          if (isActive && interaction.mode === 'move') {
            const origin = toPixels(layout.find((it) => it.i === item.i), colWidth);
            px = { ...origin, left: origin.left + interaction.dx, top: origin.top + interaction.dy };
          }
          const className = ['wg-item', editable ? 'editable' : '', isActive ? 'active' : '', item.locked ? 'locked' : '']
            .filter(Boolean)
            .join(' ');
          const title = catalogByType[item.type] ? catalogByType[item.type].title : item.type;

          return (
            <div
              key={item.i}
              className={className}
              style={{ width: px.width, height: px.height, transform: `translate(${px.left}px, ${px.top}px)` }}
              tabIndex={editable ? 0 : undefined}
              role={editable ? 'group' : undefined}
              aria-roledescription={editable ? '옮길 수 있는 위젯' : undefined}
              aria-label={editable ? `${describe(item)}. 화살표 키로 옮기고, Shift 와 화살표 키로 크기를 바꿔요.` : undefined}
              data-widget-id={item.i}
              onPointerDown={(event) => startInteraction(event, item, 'move')}
              onPointerMove={handlePointerMove}
              onPointerUp={endInteraction}
              onPointerCancel={endInteraction}
              onKeyDown={(event) => handleKeyDown(event, item)}
            >
              {renderCard(item)}

              {editable && (
                <div className="wg-item-actions" data-no-drag>
                  {renderItemActions && renderItemActions(item)}
                  {onRemove && !item.locked && (
                    <button type="button" className="wg-icon-btn" aria-label={`${title} 삭제`} onClick={() => onRemove(item.i)}>
                      ✕
                    </button>
                  )}
                </div>
              )}

              {editable && (
                <div
                  className="wg-resize-handle"
                  data-no-drag
                  aria-hidden="true"
                  onPointerDown={(event) => startInteraction(event, item, 'resize')}
                />
              )}
            </div>
          );
        })}
      </div>
    );
  }

  // ResizeObserver 가 항상 같은 요소를 보도록 바깥 래퍼는 고정
  return (
    <div ref={containerRef} className="wg-root">
      {content}
      <div className="wg-sr-only" aria-live="polite">
        {announcement}
      </div>
    </div>
  );
}
