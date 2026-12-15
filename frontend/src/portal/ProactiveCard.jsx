import { useEffect, useState } from 'react';
import { api, getErrorMessage } from '../lib/api';

// 내 계정 › 알아서 하는 일 — 해곰이 먼저 말 걸기를 켜고 끈다 (본인 것만)
export default function ProactiveCard() {
  const [on, setOn] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    api
      .get('/agent/proactive')
      .then((res) => setOn(res.data.on !== false))
      .catch(() => setOn(true));
  }, []);

  async function toggle(next) {
    setError('');
    const before = on;
    setOn(next);
    try {
      await api.put('/agent/proactive', { on: next });
    } catch (err) {
      setOn(before);
      setError(getErrorMessage(err, '바꾸지 못했어요.'));
    }
  }

  if (on === null) return null;
  return (
    <section className="adm-card" id="proactive">
      <h2 className="adm-card-title">해곰이 먼저 알려 주기</h2>
      <p className="adm-card-desc">출근하는 날(월~금) 해곰을 열면, 오늘 일정과 챙길 것을 해곰이 먼저 말해 줘요. 해곰은 묻기만 하고, 단추를 눌러야 해요.</p>
      <label className="voice-row">
        <input type="checkbox" checked={on} onChange={(e) => toggle(e.target.checked)} />
        <span>
          <strong>아침에 먼저 알려 주기</strong>
          <small>오늘 일정, 장소가 안 정해진 일정, 겹치는 일정, 안 읽은 메일 수. 나만 보여요.</small>
        </span>
      </label>
      {error && (
        <div className="adm-alert error" role="alert">
          {error}
        </div>
      )}
    </section>
  );
}
