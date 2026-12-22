import { useEffect, useState } from 'react';
import { api, getErrorMessage } from '../lib/api';

// ==========================================
// 해곰 캘린더 — 공용 일정 + 내 일정 (backend/agent/calendar.js)
//   한 달을 달력으로 보여 준다 — 일정이 없어도 날짜는 다 보인다. 날짜를 누르면 그날의 일정이 아래에 나온다.
//   여기서 넣고 뺄 수 있고, 대화에서 "15일 3시 김영희 님 미팅 잡아 줘" 라고 해도 된다.
// ==========================================
const WEEKDAYS = ['일', '월', '화', '수', '목', '금', '토'];
const MAX_CHIPS = 3; // 한 칸에 보여 주는 일정 수 — 넘으면 "+N"
const CONFIRM_TEXT = {
  sent: '고객에게 메일을 보냈어요',
  off: '',
  no_address: '고객 메일 주소가 없어 메일은 안 보냈어요',
  no_sender: '연결된 메일이 없어 메일은 못 보냈어요',
  limit: '오늘 자동 메일 한도를 넘어 메일은 못 보냈어요',
  failed: '메일을 보내지 못했어요 — 직접 연락해 주세요',
};

const todayYmd = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul' }).format(new Date());
const dayLabel = (ymd) => new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', month: 'long', day: 'numeric', weekday: 'short' }).format(new Date(`${ymd}T12:00:00+09:00`));
const timeLabel = (iso) => new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', hour: 'numeric', minute: '2-digit', hour12: true }).format(new Date(iso));

const pad = (n) => String(n).padStart(2, '0');
const monthLabel = (year, month) => `${year}년 ${month + 1}월`;
const shortTime = (iso) => {
  const [h, m] = iso.slice(11, 16).split(':').map(Number);
  return `${h < 12 ? '오전' : '오후'} ${h % 12 || 12}${m ? `:${pad(m)}` : '시'}`;
};

/** 그 달의 달력 칸들 (일요일부터, 주 단위로 꽉 채운다). 날짜 계산은 시간대와 상관없이 숫자로만 한다 */
function monthCells(year, month) {
  const offset = new Date(Date.UTC(year, month, 1)).getUTCDay();
  const daysInMonth = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  const count = Math.ceil((offset + daysInMonth) / 7) * 7;
  return Array.from({ length: count }, (_, i) => {
    const d = new Date(Date.UTC(year, month, 1 - offset + i));
    return { ymd: `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`, day: d.getUTCDate(), inMonth: d.getUTCMonth() === month, weekday: d.getUTCDay() };
  });
}

const blank = (date = todayYmd()) => ({ title: '', date, time: '10:00', where: 'shared', customerName: '', customerEmail: '', customerPhone: '', note: '' });

export default function CalendarPage() {
  const [events, setEvents] = useState([]);
  const [linked, setLinked] = useState({ from: [], problems: [] });
  const [bookingAction, setBookingAction] = useState(null); // 고객 일정을 넣으면 나가는 저장한 작업의 이름
  const [state, setState] = useState('loading'); // loading | ready | failed
  const [adding, setAdding] = useState(false);
  const [form, setForm] = useState(blank);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [removing, setRemoving] = useState(null);
  const [off, setOff] = useState({ days: [], extra: [], work: false, canEdit: false, until: '' }); // 쉬는 날 — 공휴일 + 회사가 따로 쉬는 날
  const [offName, setOffName] = useState('');
  // 보고 있는 달과 고른 날
  const [cursor, setCursor] = useState(() => ({ year: Number(todayYmd().slice(0, 4)), month: Number(todayYmd().slice(5, 7)) - 1 }));
  const [selected, setSelected] = useState(todayYmd);
  const cells = monthCells(cursor.year, cursor.month);
  const rangeFrom = cells[0].ymd;
  const rangeTo = cells[cells.length - 1].ymd;

  // 바뀔 때마다 숫자를 올려서 다시 받는다
  const [version, setVersion] = useState(0);
  const load = () => setVersion((v) => v + 1);

  useEffect(() => {
    let alive = true;
    const from = new Date(`${rangeFrom}T00:00:00+09:00`);
    const to = new Date(new Date(`${rangeTo}T00:00:00+09:00`).getTime() + 24 * 60 * 60 * 1000);
    api
      .get('/agent/calendar', { params: { from: from.toISOString(), to: to.toISOString() } })
      .then((res) => {
        if (!alive) return;
        setEvents(res.data.events || []);
        // 연결한 캘린더(Google 등)에서 읽어 온 곳과, 이번에 못 읽은 곳
        setLinked({ from: res.data.linkedFrom || [], problems: res.data.linkedProblems || [] });
        setBookingAction(res.data.bookingAction || null);
        setState('ready');
      })
      .catch(() => alive && setState('failed'));
    api
      .get('/agent/calendar/holidays', { params: { from: rangeFrom, to: rangeTo } })
      .then((res) => alive && setOff(res.data))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [version, rangeFrom, rangeTo]);

  function shiftMonth(delta) {
    const next = new Date(Date.UTC(cursor.year, cursor.month + delta, 1));
    setCursor({ year: next.getUTCFullYear(), month: next.getUTCMonth() });
  }
  function goToday() {
    const today = todayYmd();
    setCursor({ year: Number(today.slice(0, 4)), month: Number(today.slice(5, 7)) - 1 });
    setSelected(today);
  }
  function pick(cell) {
    setSelected(cell.ymd);
    setRemoving(null);
    if (!cell.inMonth) setCursor({ year: Number(cell.ymd.slice(0, 4)), month: Number(cell.ymd.slice(5, 7)) - 1 });
  }
  // 쉬는 날을 바꾼다 (관리자만) — 회사 쉬는 날 넣기 · 빼기, 공휴일에도 일하는지
  async function changeOff(call) {
    setBusy(true);
    setError('');
    try {
      await call();
      setOffName('');
      load();
    } catch (err) {
      setError(getErrorMessage(err, '바꾸지 못했어요. 다시 해 주세요.'));
    }
    setBusy(false);
  }
  function openForm() {
    setForm(blank(selected));
    setAdding(true);
  }

  async function add(e) {
    e.preventDefault();
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const res = await api.post('/agent/calendar', {
        title: form.title,
        start: form.time ? `${form.date}T${form.time}` : form.date,
        where: form.where,
        customerName: form.customerName,
        customerEmail: form.customerEmail,
        customerPhone: form.customerPhone,
        note: form.note,
      });
      const c = res.data.event && res.data.event.confirmation;
      setNotice(`넣었어요.${c && CONFIRM_TEXT[c.state] ? ` ${CONFIRM_TEXT[c.state]}.` : ''}`);
      setSelected(form.date);
      setCursor({ year: Number(form.date.slice(0, 4)), month: Number(form.date.slice(5, 7)) - 1 });
      setForm(blank());
      setAdding(false);
      load();
    } catch (err) {
      setError(getErrorMessage(err, '넣지 못했어요. 다시 해 주세요.'));
    }
    setBusy(false);
  }

  async function remove(id) {
    setBusy(true);
    setError('');
    try {
      await api.delete(`/agent/calendar/${encodeURIComponent(id)}`);
      setRemoving(null);
      load();
    } catch (err) {
      setError(getErrorMessage(err, '빼지 못했어요.'));
    }
    setBusy(false);
  }

  const set = (key) => (e) => setForm({ ...form, [key]: e.target.value });
  const byDay = new Map();
  for (const ev of events) {
    const key = ev.start.slice(0, 10);
    if (!byDay.has(key)) byDay.set(key, []);
    byDay.get(key).push(ev);
  }
  const booking = form.where === 'shared';
  const today = todayYmd();
  const dayEvents = byDay.get(selected) || [];
  const offByDay = new Map((off.days || []).map((d) => [d.date, d]));
  const selectedOff = offByDay.get(selected);

  return (
    <div className="portal-page cal-page">
      <header className="cal-head">
        <div>
          <h1 className="portal-page-title">캘린더</h1>
          <p className="portal-page-desc">모두가 함께 보는 공용 일정과 내 일정이에요. 대화에서 “15일 3시에 김영희 님 미팅 잡아 줘” 라고 해도 여기에 들어가요.</p>
        </div>
        {!adding && (
          <button type="button" className="adm-btn primary" id="cal-add-open" onClick={openForm}>
            일정 넣기
          </button>
        )}
      </header>

      {notice && (
        <div className="adm-alert success" role="status">
          {notice}
        </div>
      )}
      {error && (
        <div className="adm-alert error" role="alert">
          {error}
        </div>
      )}

      {adding && (
        <form className="adm-card cal-form" id="cal-form" onSubmit={add}>
          <div className="mail-providers" role="radiogroup" aria-label="어디에 넣을지">
            <button type="button" role="radio" aria-checked={booking} className={booking ? 'mail-provider on' : 'mail-provider'} onClick={() => setForm({ ...form, where: 'shared' })}>
              공용 일정 (모두가 봐요)
            </button>
            <button type="button" role="radio" aria-checked={!booking} className={!booking ? 'mail-provider on' : 'mail-provider'} onClick={() => setForm({ ...form, where: 'mine' })}>
              내 일정 (나만 봐요)
            </button>
          </div>
          <label className="easy-field">
            <span>무슨 일정인가요</span>
            <input className="adm-input" id="cal-title" value={form.title} onChange={set('title')} placeholder={booking ? '예: 김영희 님 상담' : '예: 치과'} maxLength={120} required />
          </label>
          <div className="cal-row">
            <label className="easy-field">
              <span>날짜</span>
              <input className="adm-input" id="cal-date" type="date" value={form.date} onChange={set('date')} required />
            </label>
            <label className="easy-field">
              <span>시간 (비우면 하루 종일)</span>
              <input className="adm-input" id="cal-time" type="time" value={form.time} onChange={set('time')} />
            </label>
          </div>
          {booking && (
            <>
              <div className="cal-row">
                <label className="easy-field">
                  <span>고객 이름</span>
                  <input className="adm-input" id="cal-name" value={form.customerName} onChange={set('customerName')} placeholder="예: 김영희" maxLength={40} />
                </label>
                <label className="easy-field">
                  <span>고객 전화 (선택)</span>
                  <input className="adm-input" id="cal-phone" value={form.customerPhone} onChange={set('customerPhone')} placeholder="예: 010-1234-5678" maxLength={30} />
                </label>
              </div>
              <label className="easy-field">
                <span>고객 메일 주소 (선택)</span>
                <input className="adm-input" id="cal-email" type="email" value={form.customerEmail} onChange={set('customerEmail')} placeholder="예: kim@example.com" />
                <small className="mailsetup-hint">
                  {bookingAction ? `적으면 넣는 즉시 저장한 작업 ‘${bookingAction}’ 대로 메일이 나가요.` : '고객 일정이 잡힐 때 보내도록 저장한 작업이 없어요. 대화에서 “고객 일정이 잡히면 이런 확인 메일을 보내 줘” 라고 하면 만들어져요.'}
                </small>
              </label>
            </>
          )}
          <label className="easy-field">
            <span>메모 (선택)</span>
            <input className="adm-input" id="cal-note" value={form.note} onChange={set('note')} maxLength={300} />
          </label>
          <div className="profile-actions">
            <button type="submit" className="adm-btn primary" disabled={busy || !form.title.trim() || !form.date}>
              {busy ? '넣는 중…' : '넣기'}
            </button>
            <button type="button" className="adm-btn secondary" onClick={() => setAdding(false)} disabled={busy}>
              그만두기
            </button>
          </div>
        </form>
      )}

      <section className="cal-month" aria-label={`${monthLabel(cursor.year, cursor.month)} 달력`}>
        <div className="cal-bar">
          <h2 className="cal-month-title" aria-live="polite">
            {monthLabel(cursor.year, cursor.month)}
          </h2>
          <div className="cal-bar-buttons">
            <button type="button" className="cal-nav" onClick={() => shiftMonth(-1)} aria-label="이전 달">
              ‹
            </button>
            <button type="button" className="cal-nav wide" onClick={goToday}>
              오늘
            </button>
            <button type="button" className="cal-nav" onClick={() => shiftMonth(1)} aria-label="다음 달">
              ›
            </button>
          </div>
        </div>
        {state === 'failed' && <p className="cal-empty">일정을 불러오지 못했어요. 화면을 새로 고쳐 주세요.</p>}
        <div className="cal-grid" role="grid">
          {WEEKDAYS.map((label, index) => (
            <span key={label} role="columnheader" className={`cal-weekday${index === 0 ? ' sun' : index === 6 ? ' sat' : ''}`}>
              {label}
            </span>
          ))}
          {cells.map((cell) => {
            const list = byDay.get(cell.ymd) || [];
            const rest = offByDay.get(cell.ymd);
            const classes = ['cal-cell'];
            if (rest && rest.off) classes.push('off');
            if (!cell.inMonth) classes.push('outside');
            if (cell.ymd === today) classes.push('today');
            if (cell.ymd === selected) classes.push('selected');
            if (cell.weekday === 0) classes.push('sun');
            if (cell.weekday === 6) classes.push('sat');
            return (
              <button key={cell.ymd} type="button" role="gridcell" className={classes.join(' ')} onClick={() => pick(cell)} aria-pressed={cell.ymd === selected} aria-label={`${dayLabel(cell.ymd)}${rest ? `, ${rest.name}` : ''}${list.length ? `, 일정 ${list.length}개` : ''}`}>
                <span className="cal-date">{cell.day}</span>
                {rest && <span className={`cal-rest${rest.off ? '' : ' work'}`}>{rest.name}</span>}
                <span className="cal-chips">
                  {list.slice(0, MAX_CHIPS).map((ev) => (
                    <span key={ev.id} className={`cal-chip ${ev.where === 'shared' ? 'shared' : 'mine'}`}>
                      {!ev.allDay && <em>{shortTime(ev.start)}</em>} {ev.title}
                    </span>
                  ))}
                  {list.length > MAX_CHIPS && <span className="cal-more">+{list.length - MAX_CHIPS}개 더</span>}
                </span>
                {list.length > 0 && <span className="cal-dot" aria-hidden="true" />}
              </button>
            );
          })}
        </div>
        <p className="cal-legend">
          <span className="cal-chip shared">공용 일정</span>
          <span className="cal-chip mine">내 일정</span>
        </p>
      </section>

      <section className="cal-day today" aria-label="고른 날의 일정">
        <h2 className="cal-day-title">
          {dayLabel(selected)}
          {selected === today && <span className="cal-today">오늘</span>}
          {selectedOff && <span className={`cal-rest-tag${selectedOff.off ? '' : ' work'}`}>{selectedOff.name}{selectedOff.off ? ' · 쉬는 날' : ''}</span>}
        </h2>
        {dayEvents.length === 0 ? (
          <p className="cal-empty">
            {state === 'loading' ? '불러오는 중…' : '이 날은 일정이 없어요.'}
            {state !== 'loading' && !adding && (
              <button type="button" className="adm-btn ghost small" onClick={openForm}>
                이 날에 넣기
              </button>
            )}
          </p>
        ) : (
          <ul className="cal-events">
            {dayEvents.map((ev) => (
              <li key={ev.id} className="cal-event">
                <span className="cal-time">{ev.allDay ? '하루 종일' : timeLabel(ev.start)}</span>
                <span className="cal-body">
                  <strong>{ev.title}</strong>
                  <small>
                    {ev.where === 'linked' ? ev.linked : ev.where === 'shared' ? '공용 일정' : '내 일정'}
                    {ev.where === 'linked' && ev.location ? ` · ${ev.location}` : ''}
                    {ev.customer && ev.customer.name ? ` · ${ev.customer.name}` : ''}
                    {ev.customer && ev.customer.phone ? ` · ${ev.customer.phone}` : ''}
                    {ev.note ? ` · ${ev.note}` : ''}
                    {ev.confirmation && CONFIRM_TEXT[ev.confirmation.state] ? ` · ${CONFIRM_TEXT[ev.confirmation.state]}` : ''}
                  </small>
                </span>
                {ev.readOnly ? (
                  // 연결한 캘린더의 일정은 읽기만 한다 — 고치거나 빼는 것은 그 캘린더에서
                  <span className="cal-readonly">보기만</span>
                ) : removing === ev.id ? (
                  <span className="mail-confirm">
                    <button type="button" className="adm-btn danger small" onClick={() => remove(ev.id)} disabled={busy}>
                      빼기
                    </button>
                    <button type="button" className="adm-btn secondary small" onClick={() => setRemoving(null)}>
                      그만두기
                    </button>
                  </span>
                ) : (
                  <button type="button" className="adm-btn ghost small" onClick={() => setRemoving(ev.id)} aria-label={`빼기: ${ev.title}`}>
                    빼기
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
        {/* 어느 캘린더까지 같이 보고 있는지 — 연결한 것이 없으면 아무 말도 하지 않는다 */}
        {(linked.from.length > 0 || linked.problems.length > 0) && (
          <p className="cal-linked-note">
            {linked.from.length > 0 && <>함께 보는 캘린더: {linked.from.join(', ')}. 이 일정들은 보기만 돼요. </>}
            {linked.problems.length > 0 && <span className="problem">{linked.problems.join(', ')} 의 일정은 지금 불러오지 못했어요. 내 계정 › 메일 · 일정에서 연결을 확인해 주세요.</span>}
          </p>
        )}
        {off.canEdit && (
          <div className="cal-off-edit">
            {selectedOff && selectedOff.kind === 'office' ? (
              <button type="button" className="adm-btn ghost small" disabled={busy} onClick={() => changeOff(() => api.delete(`/agent/calendar/holidays/${selected}`))}>
                회사 쉬는 날에서 빼기
              </button>
            ) : (
              <form
                className="cal-off-form"
                onSubmit={(e) => {
                  e.preventDefault();
                  changeOff(() => api.post('/agent/calendar/holidays', { date: selected, name: offName }));
                }}
              >
                <input type="text" value={offName} onChange={(e) => setOffName(e.target.value)} maxLength={30} placeholder="예: 창립기념일, 임시공휴일" aria-label="쉬는 날 이름" />
                <button type="submit" className="adm-btn ghost small" disabled={busy}>
                  이 날을 회사 쉬는 날로
                </button>
              </form>
            )}
            <label className="cal-off-work">
              <input type="checkbox" checked={off.work} disabled={busy} onChange={(e) => changeOff(() => api.put('/agent/calendar/holidays', { work: e.target.checked }))} />
              우리 사무실은 공휴일에도 일해요
            </label>
          </div>
        )}
      </section>
    </div>
  );
}
