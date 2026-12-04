import { useEffect, useState } from 'react';
import { api, getErrorMessage } from '../lib/api';

// ==========================================
// 내 계정 › 반복 작업 — 해곰에게 "매주 월요일마다 …" 라고 맡겨 둔 일
//   등록은 대화에서 말로 한다. 여기서는 보고, 멈추고, 지우고, 지금 한 번 해 본다.
//   본인 것만 보인다 (관리자도 남의 것은 못 본다) — backend/agent/routines.js
// ==========================================
function peopleText(list) {
  return (list || []).map((p) => p.name || p.email).join(', ');
}

function lastText(r) {
  if (!r.lastRunAt) return '아직 한 번도 하지 않았어요';
  const when = new Date(r.lastRunAt).toLocaleString('ko-KR', { month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  if (r.lastOk) return `마지막: ${when} · ${r.lastDelivery === 'mail' ? '메일로 보냈어요' : '대화 목록에 넣었어요'}`;
  return `마지막: ${when} · 잘 안 됐어요 — ${r.lastError || '까닭을 알 수 없어요'}`;
}

export default function RoutinesCard() {
  const [routines, setRoutines] = useState(null);
  const [busyId, setBusyId] = useState(null);
  const [confirmId, setConfirmId] = useState(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  useEffect(() => {
    let alive = true;
    api
      .get('/agent/routines')
      .then((res) => alive && setRoutines(res.data.routines))
      .catch((err) => alive && setError(getErrorMessage(err, '반복 작업을 불러오지 못했어요.')));
    return () => {
      alive = false;
    };
  }, []);

  async function act(id, fn, failText) {
    setBusyId(id);
    setError('');
    setNotice('');
    try {
      await fn();
    } catch (err) {
      setError(getErrorMessage(err, failText));
    }
    setBusyId(null);
  }

  const replace = (routine) => setRoutines((list) => list.map((r) => (r.id === routine.id ? routine : r)));

  const toggle = (r) =>
    act(
      r.id,
      async () => {
        const res = await api.put(`/agent/routines/${r.id}`, { enabled: !r.enabled });
        replace(res.data.routine);
      },
      '바꾸지 못했어요.'
    );

  const remove = (r) =>
    act(
      r.id,
      async () => {
        const res = await api.delete(`/agent/routines/${r.id}`);
        setRoutines(res.data.routines);
        setConfirmId(null);
      },
      '지우지 못했어요.'
    );

  const runNow = (r) =>
    act(
      r.id,
      async () => {
        const res = await api.post(`/agent/routines/${r.id}/run`, {}, { timeout: 5 * 60 * 1000 });
        replace(res.data.routine);
        if (res.data.ok) setNotice(res.data.delivery === 'mail' ? `“${r.title}” 을(를) 해서 메일로 보냈어요. 대화 기록에서도 볼 수 있어요.` : `“${r.title}” 을(를) 했어요. 대화 기록에서 볼 수 있어요.`);
        else setError(res.data.error || '잘 안 됐어요.');
      },
      '지금 하지 못했어요.'
    );

  return (
    <section className="adm-card">
      <h2 className="adm-card-title">반복 작업</h2>
      <p className="adm-card-desc">해곰에게 맡겨 둔 일이에요. 대화에서 “매주 월요일마다 경제 뉴스 요약해서 보내 줘” 나 “오늘 오후 2시에 정리해서 보내 줘” 처럼 말하면 등록돼요.</p>
      {error && (
        <div className="adm-alert error" role="alert">
          {error}
        </div>
      )}
      {notice && (
        <div className="adm-alert success" role="status">
          {notice}
        </div>
      )}
      {routines && routines.length === 0 && <p className="routine-empty">아직 맡겨 둔 일이 없어요.</p>}
      {routines && routines.length > 0 && (
        <ul className="routine-list">
          {routines.map((r) => (
            <li key={r.id} className={r.enabled ? 'routine-row' : 'routine-row paused'}>
              <div className="routine-main">
                <strong>{r.title}</strong>
                <span className="routine-when">
                  {r.when} · 받는 사람: {peopleText(r.to) || '나'}
                  {r.cc && r.cc.length ? ` · 참조: ${peopleText(r.cc)}` : ''}
                </span>
                <span className="routine-what">{r.instruction}</span>
                <span className={r.lastRunAt && !r.lastOk ? 'routine-last failed' : 'routine-last'}>{lastText(r)}</span>
              </div>
              <span className={`adm-badge ${r.done ? 'neutral' : r.enabled ? 'success' : 'neutral'}`}>{r.done ? '끝남' : r.enabled ? (r.once ? '예약됨' : '하는 중') : '멈춤'}</span>
              {confirmId === r.id ? (
                <span className="routine-actions">
                  <span>지울까요?</span>
                  <button type="button" className="adm-btn danger small" disabled={busyId === r.id} onClick={() => remove(r)}>
                    지우기
                  </button>
                  <button type="button" className="adm-btn secondary small" onClick={() => setConfirmId(null)}>
                    그만두기
                  </button>
                </span>
              ) : (
                <span className="routine-actions">
                  <button type="button" className="adm-btn secondary small" disabled={busyId === r.id} onClick={() => runNow(r)}>
                    {busyId === r.id ? '하는 중…' : '지금 한 번 해 보기'}
                  </button>
                  {!r.done && (
                    <button type="button" className="adm-btn secondary small" disabled={busyId === r.id} onClick={() => toggle(r)}>
                      {r.enabled ? (r.once ? '취소하기' : '멈추기') : '다시 하기'}
                    </button>
                  )}
                  <button type="button" className="adm-btn ghost small" disabled={busyId === r.id} onClick={() => setConfirmId(r.id)}>
                    지우기
                  </button>
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
