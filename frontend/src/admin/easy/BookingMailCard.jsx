import { useEffect, useState } from 'react';
import { api, getErrorMessage } from '../../lib/api';

// ==========================================
// 예약 확인 메일 — 캘린더에 손님 예약이 들어오면 정해 둔 문구로 바로 보낸다 (backend/agent/calendar.js)
//   글은 여기서 정한 그대로 나간다 (빈칸만 코드가 채운다). AI 가 메일 글을 쓰지 않는다.
// ==========================================
export default function BookingMailCard() {
  const [data, setData] = useState(null);
  const [form, setForm] = useState(null);
  const [state, setState] = useState('loading');
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    let alive = true;
    api
      .get('/admin/easy/booking-mail')
      .then((res) => {
        if (!alive) return;
        setData(res.data);
        setForm(res.data.settings);
        setState('ready');
      })
      .catch(() => alive && setState('failed'));
    return () => {
      alive = false;
    };
  }, []);

  if (state === 'loading' || !form) return null;
  if (state === 'failed') return null;

  const set = (patch) => {
    setSaved(false);
    setError('');
    setForm({ ...form, ...patch });
  };

  async function save(e) {
    e.preventDefault();
    setState('saving');
    try {
      const res = await api.put('/admin/easy/booking-mail', { settings: form });
      setData(res.data);
      setForm(res.data.settings);
      setSaved(true);
    } catch (err) {
      setError(getErrorMessage(err, '저장하지 못했어요.'));
    }
    setState('ready');
  }

  return (
    <section className="adm-card" id="booking-mail">
      <h2 className="adm-card-title">예약 확인 메일</h2>
      <p className="adm-card-desc">캘린더에 손님 예약이 들어오면, 손님 메일 주소로 아래 문구를 바로 보내요. 글은 여기 적은 그대로 나가고, 해곰이 묻지 않아요.</p>
      <form className="mailsetup-form" onSubmit={save}>
        <label className="memory-switch">
          <input type="checkbox" id="booking-on" checked={form.enabled} onChange={(e) => set({ enabled: e.target.checked })} />
          <span>예약이 잡히면 확인 메일 자동으로 보내기</span>
        </label>
        <label className="easy-field">
          <span>가게(회사) 이름</span>
          <input className="adm-input" id="booking-shop" value={form.shopName} onChange={(e) => set({ shopName: e.target.value })} placeholder="예: 해곰미용실" maxLength={40} />
        </label>
        <label className="easy-field">
          <span>제목</span>
          <input className="adm-input" id="booking-subject" value={form.subject} onChange={(e) => set({ subject: e.target.value })} maxLength={150} />
        </label>
        <label className="easy-field">
          <span>내용</span>
          <textarea className="adm-input" id="booking-body" rows={9} value={form.body} onChange={(e) => set({ body: e.target.value })} maxLength={2000} />
          <small className="mailsetup-hint">
            쓸 수 있는 빈칸: {'{이름}'} {'{가게}'} {'{날짜}'} {'{시간}'} {'{제목}'} {'{장소}'} — 보낼 때 예약 내용으로 바뀌어요.
          </small>
        </label>
        {data.preview && (
          <div className="mail-steps">
            <strong>이렇게 나가요 (저장한 문구 기준, 예시)</strong>
            <p className="booking-preview-subject">{data.preview.subject}</p>
            <pre className="booking-preview">{data.preview.body}</pre>
          </div>
        )}
        <p className="mailsetup-hint">
          보내는 메일은 예약을 넣은 사람의 연결된 메일이에요. 그 사람에게 연결된 메일이 없으면 이 설정을 저장한 분의 메일로 나가요. 하루 50통까지 보내요.
        </p>
        {error && (
          <div className="adm-alert error" role="alert">
            {error}
          </div>
        )}
        <div className="profile-actions">
          <button type="submit" className="adm-btn primary" disabled={state === 'saving'}>
            {state === 'saving' ? '저장하는 중…' : '저장하기'}
          </button>
          <button type="button" className="adm-btn secondary" onClick={() => set({ subject: data.defaults.subject, body: data.defaults.body })}>
            처음 문구로
          </button>
          {saved && (
            <span className="profile-done" role="status">
              저장했어요.
            </span>
          )}
        </div>
      </form>
    </section>
  );
}
