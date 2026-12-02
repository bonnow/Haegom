import { formatLatency } from '../llm/llmFormat';

// 연결 테스트 결과는 " · " 로 이어 붙인 한 줄로 온다.
// 그대로 뿌리면 화면 밖으로 흘러나가서, 정작 읽어야 할 경고를 못 본다 — 항목으로 끊어 세로로 쌓는다.
function notesOf(summary) {
  return String(summary || '')
    .split('·')
    .map((part) => part.trim())
    .filter(Boolean)
    .map((text) => ({
      text,
      // 경고는 눈에 띄어야 하고, 참고는 조용해야 한다
      tone: text.startsWith('⚠') ? 'warn' : text.startsWith('note:') ? 'muted' : 'ok',
    }));
}

// 연결 상태 표시: 확인 중 / 연결됨 / 실패
export default function StatusPill({ status, compact = false }) {
  if (!status) return <span className="llm-status checking">확인하는 중…</span>;

  if (!status.ok) {
    if (compact) {
      return (
        <span className="llm-status offline" title={status.error}>
          <span aria-hidden="true">▲</span> 연결 안 됨
        </span>
      );
    }
    return (
      <div className="int-status">
        <span className="llm-status offline">
          <span aria-hidden="true">▲</span> 연결 실패
        </span>
        {status.error && <p className="int-status-note warn">{status.error}</p>}
      </div>
    );
  }

  if (compact) {
    return (
      <span className="llm-status online" title={status.summary}>
        <span aria-hidden="true">●</span> 연결됨
      </span>
    );
  }

  const notes = notesOf(status.summary);
  return (
    <div className="int-status">
      <span className="llm-status online">
        <span aria-hidden="true">●</span> 연결됨
        {status.latencyMs ? <span className="int-status-latency">{formatLatency(status.latencyMs)}</span> : null}
      </span>
      {notes.length > 0 && (
        <ul className="int-status-notes">
          {notes.map((note, index) => (
            <li key={index} className={`int-status-note ${note.tone}`}>
              {note.text}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
