import { useMemo, useState } from 'react';
import { useWidgetData } from '../useWidgetData';
import { ExternalLink, WidgetLoading } from './WidgetStates';
import { dayKey, shortTime, toDate } from './format';

const WEEKDAYS = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];

function monthMatrix(year, month) {
  const first = new Date(year, month, 1);
  const start = new Date(year, month, 1 - first.getDay());
  return Array.from({ length: 42 }, (_, index) => new Date(start.getFullYear(), start.getMonth(), start.getDate() + index));
}

// 달력 + 고른 날짜의 일정 (Microsoft 365 가 연결돼 있을 때)
export default function CalendarWidget() {
  const { status, data } = useWidgetData('date_picker');
  const today = new Date();
  const [selected, setSelected] = useState(today);
  const [cursor, setCursor] = useState({ year: today.getFullYear(), month: today.getMonth() });

  const eventsByDay = useMemo(() => {
    const map = new Map();
    for (const event of (data && data.events) || []) {
      const key = dayKey(event.start);
      if (!key) continue;
      if (!map.has(key)) map.set(key, []);
      map.get(key).push(event);
    }
    return map;
  }, [data]);

  if (status === 'loading') return <WidgetLoading rows={4} />;

  const days = monthMatrix(cursor.year, cursor.month);
  const selectedKey = dayKey(selected);
  const selectedEvents = eventsByDay.get(selectedKey) || [];
  const monthLabel = new Date(cursor.year, cursor.month, 1).toLocaleDateString('ko-KR', { month: 'long', year: 'numeric' });

  function shiftMonth(delta) {
    const next = new Date(cursor.year, cursor.month + delta, 1);
    setCursor({ year: next.getFullYear(), month: next.getMonth() });
  }

  return (
    <div className="w-stack">
      <div className="w-cal-head">
        <button type="button" className="w-icon-btn" onClick={() => shiftMonth(-1)} aria-label="이전 달">
          ‹
        </button>
        <span className="w-cal-month">{monthLabel}</span>
        <button type="button" className="w-icon-btn" onClick={() => shiftMonth(1)} aria-label="다음 달">
          ›
        </button>
      </div>
      <div className="w-cal-grid" role="grid">
        {WEEKDAYS.map((label, index) => (
          <span key={`${label}-${index}`} className="w-cal-weekday">
            {label}
          </span>
        ))}
        {days.map((day) => {
          const key = dayKey(day);
          const outside = day.getMonth() !== cursor.month;
          const classes = ['w-cal-day'];
          if (outside) classes.push('outside');
          if (key === dayKey(today)) classes.push('today');
          if (key === selectedKey) classes.push('selected');
          return (
            <button key={key} type="button" className={classes.join(' ')} onClick={() => setSelected(day)} aria-pressed={key === selectedKey}>
              {day.getDate()}
              {eventsByDay.has(key) && <span className="w-cal-dot" aria-hidden="true" />}
            </button>
          );
        })}
      </div>
      <div className="w-cal-agenda">
        <p className="w-cal-agenda-title">{selected.toLocaleDateString('ko-KR', { weekday: 'long', month: 'short', day: 'numeric' })}</p>
        {!data.calendar && <p className="w-row-meta">Microsoft 365 를 연결하면 회의가 여기에 보여요.</p>}
        {data.calendar && selectedEvents.length === 0 && <p className="w-row-meta">일정이 없어요.</p>}
        <ul className="w-list">
          {selectedEvents
            .slice()
            .sort((a, b) => (toDate(a.start) || 0) - (toDate(b.start) || 0))
            .map((event, index) => (
              <li key={`${event.subject}-${index}`} className="w-row">
                <span className="w-cal-time">{shortTime(event.start)}</span>
                <div className="w-row-main">
                  <ExternalLink className="w-row-title" href={event.joinUrl || event.url}>
                    {event.subject}
                  </ExternalLink>
                  {(event.location || event.organizer) && <p className="w-row-meta">{[event.location, event.organizer].filter(Boolean).join(' · ')}</p>}
                </div>
              </li>
            ))}
        </ul>
      </div>
    </div>
  );
}
