import { useEffect, useState } from 'react';
import { api } from '../lib/api';

// ==========================================
// 해곰이 먼저 말 걸기 — 아침 인사 (backend/agent/proactive.js)
//   출근하는 날 해곰을 열면 오늘 일정과 챙길 것을 해곰이 먼저 말한다.
//   해곰은 묻기만 한다: 단추를 누르면 그 말이 대화로 가거나(onSend), 입력 칸에 채워진다(onFill — 사람이 마저 적는다).
// ==========================================
export default function MorningCard({ onSend, onFill }) {
  const [card, setCard] = useState(null);

  useEffect(() => {
    let alive = true;
    api
      .get('/agent/proactive')
      .then((res) => alive && setCard(res.data.card || null))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  if (!card) return null;

  function close() {
    setCard(null);
    api.post('/agent/proactive/dismiss').catch(() => {});
  }

  return (
    <section className="morning-card" aria-label="해곰이 먼저 알려 드려요">
      <header className="morning-head">
        <p className="morning-hello">
          {card.hello} {card.lines.join(' ')}
        </p>
        <button type="button" className="morning-close" onClick={close} aria-label="오늘은 그만 보기" title="오늘은 그만 보기">
          ×
        </button>
      </header>

      {card.events.length > 0 && (
        <ul className="morning-events">
          {card.events.map((e, i) => (
            <li key={`${e.time}-${e.title}-${i}`}>
              <span className="morning-time">{e.time}</span>
              <span className="morning-title">{e.title}</span>
              {e.location && <span className="morning-where">{e.location}</span>}
            </li>
          ))}
        </ul>
      )}

      {card.asks.length > 0 && (
        <ul className="morning-asks">
          {card.asks.map((ask) => (
            <li key={ask.text}>
              <span>{ask.text}</span>
              {ask.button && (
                <button type="button" className="morning-do" onClick={() => (ask.fill ? onFill(ask.prompt) : onSend(ask.prompt))}>
                  {ask.button}
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
