import { useEffect, useState } from 'react';
import { api, getErrorMessage } from '../lib/api';

// ==========================================
// 해곰 캘린더 — 공용 일정 + 내 일정 (backend/agent/calendar.js)
//   앞으로 30일을 날짜별로 보여 준다. 여기서 넣고 뺄 수 있고, 대화에서 "15일 3시 김영희 님 미팅 잡아 줘" 라고 해도 된다.
// ==========================================
const DAYS = 30;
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

const blank = () => ({ title: '', date: todayYmd(), time: '10:00', where: 'shared', customerName: '', customerEmail: '', customerPhone: '', note: '' });

export default function CalendarPage() {
  const [events, setEvents] = useState([]);
  const [bookingAction, setBookingAction] = useState(null); // 고객 일정을 넣으면 나가는 저장한 작업의 이름
  const [state, setState] = useState('loading'); // loading | ready | failed
  const [adding, setAdding] = useState(false);
  const [form, setForm] = useState(blank);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [removing, setRemoving] = useState(null);

  // 바뀔 때마다 숫자를 올려서 다시 받는다
  const [version, setVersion] = useState(0);
  const load = () => setVersion((v) => v + 1);

  useEffect(() => {
    let alive = true;
    const from = new Date(`${todayYmd()}T00:00:00+09:00`);
    const to = new Date(from.getTime() + DAYS * 24 * 60 * 60 * 1000);
    api
      .get('/agent/calendar', { params: { from: from.toISOString(), to: to.toISOString() } })
      .then((res) => {
        if (!alive) return;
        setEvents(res.data.events || []);
        setBookingAction(res.data.bookingAction || null);
        setState('ready');
      })
      .catch(() => alive && setState('failed'));
    return () => {
      alive = false;
    };
  }, [version]);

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

  return (
    <div className="portal-page cal-page">
      <header className="cal-head">
        <div>
          <h1 className="portal-page-title">캘린더</h1>
          <p className="portal-page-desc">모두가 함께 보는 공용 일정과 내 일정이에요. 대화에서 “15일 3시에 김영희 님 미팅 잡아 줘” 라고 해도 여기에 들어가요.</p>
        </div>
        {!adding && (
          <button type="button" className="adm-btn primary" id="cal-add-open" onClick={() => setAdding(true)}>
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

      {state === 'loading' ? null : state === 'failed' ? (
        <p className="cal-empty">캘린더를 불러오지 못했어요. 화면을 새로 고쳐 주세요.</p>
      ) : events.length === 0 ? (
        <p className="cal-empty">앞으로 {DAYS}일 동안 잡힌 일정이 없어요.</p>
      ) : (
        <ol className="cal-days">
          {[...byDay.entries()].map(([ymd, list]) => (
            <li key={ymd} className={ymd === todayYmd() ? 'cal-day today' : 'cal-day'}>
              <h2 className="cal-day-title">
                {dayLabel(ymd)}
                {ymd === todayYmd() && <span className="cal-today">오늘</span>}
              </h2>
              <ul className="cal-events">
                {list.map((ev) => (
                  <li key={ev.id} className="cal-event">
                    <span className="cal-time">{ev.allDay ? '하루 종일' : timeLabel(ev.start)}</span>
                    <span className="cal-body">
                      <strong>{ev.title}</strong>
                      <small>
                        {ev.where === 'shared' ? '공용 일정' : '내 일정'}
                        {ev.customer && ev.customer.name ? ` · ${ev.customer.name}` : ''}
                        {ev.customer && ev.customer.phone ? ` · ${ev.customer.phone}` : ''}
                        {ev.note ? ` · ${ev.note}` : ''}
                        {ev.confirmation && CONFIRM_TEXT[ev.confirmation.state] ? ` · ${CONFIRM_TEXT[ev.confirmation.state]}` : ''}
                      </small>
                    </span>
                    {removing === ev.id ? (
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
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
