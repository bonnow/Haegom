import { useState } from 'react';

// ==========================================
// 홈 › 해곰이 해 둔 일 — 자리를 비운 동안 해곰이 혼자 끝낸 일
//   누르면 그 결과(대화)가 열리고, 열면 본 것이 된다. 못 한 일은 까닭을 보여 주고 "확인했어요" 로 치운다
// ==========================================
function whenText(iso) {
  const at = new Date(iso);
  const today = new Date().toDateString() === at.toDateString();
  const time = at.toLocaleTimeString('ko-KR', { hour: 'numeric', minute: '2-digit' });
  return today ? `오늘 ${time}` : `${at.toLocaleDateString('ko-KR', { month: 'long', day: 'numeric' })} ${time}`;
}

export default function DoneInbox({ inbox, chat }) {
  const [opening, setOpening] = useState(null);
  const [error, setError] = useState('');
  if (!inbox || inbox.count === 0) return null;

  async function open(item) {
    if (chat.busy || opening) return;
    setError('');
    setOpening(item.id);
    try {
      await chat.open(item.conversationId);
      // 서버가 대화를 열 때 본 것으로 적는다 — 목록만 다시 받는다
      inbox.refresh();
    } catch {
      setError('그 결과를 열지 못했어요. 지난 대화에서 찾아볼 수 있어요.');
    }
    setOpening(null);
  }

  return (
    <section className="done-inbox" aria-label="해곰이 해 둔 일">
      <header className="done-inbox-head">
        <h2>해곰이 해 둔 일 {inbox.count}건</h2>
        <button type="button" className="done-inbox-clear" onClick={() => inbox.markSeen({ all: true })}>
          모두 확인했어요
        </button>
      </header>
      {error && (
        <p className="done-inbox-error" role="alert">
          {error}
        </p>
      )}
      <ul className="done-inbox-list">
        {inbox.items.slice(0, 5).map((item) =>
          item.conversationId ? (
            <li key={item.id}>
              <button type="button" className="done-inbox-item" onClick={() => open(item)} disabled={chat.busy || Boolean(opening)}>
                <span className="done-inbox-title">{item.title}</span>
                <span className="done-inbox-meta">
                  {whenText(item.at)}
                  {item.ok ? (item.delivery === 'mail' ? ' · 메일로도 보냈어요' : '') : ` · ${item.error || '잘 안 된 부분이 있어요'}`}
                </span>
                <span className="done-inbox-go">{opening === item.id ? '여는 중…' : '결과 보기'}</span>
              </button>
            </li>
          ) : (
            <li key={item.id}>
              <div className="done-inbox-item failed">
                <span className="done-inbox-title">{item.title}</span>
                <span className="done-inbox-meta">
                  {whenText(item.at)} · 하지 못했어요 — {item.error || '까닭을 알 수 없어요'}
                </span>
                <button type="button" className="done-inbox-go as-button" onClick={() => inbox.markSeen({ ids: [item.id] })}>
                  확인했어요
                </button>
              </div>
            </li>
          )
        )}
      </ul>
      {inbox.count > 5 && <p className="done-inbox-more">그 밖에 {inbox.count - 5}건은 지난 대화에 “새 결과” 로 표시되어 있어요.</p>}
    </section>
  );
}
