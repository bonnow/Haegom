import { useState } from 'react';
import { api, getErrorMessage } from '../../../lib/api';
import { formatLatency, formatNumber, formatUsd } from './llmFormat';

// 관리자 "Try it" — 선택한 모델을 직접 호출해 응답·토큰·시간 확인
export default function TryModel({ model, onClose }) {
  const isChat = model.capabilities.includes('chat');
  const [prompt, setPrompt] = useState(isChat ? 'VPN 비밀번호는 어떻게 다시 설정하나요? 한 문장으로 알려 줘.' : 'VPN 비밀번호 재설정');
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState(null);

  async function handleRun(event) {
    event.preventDefault();
    setRunning(true);
    setResult(null);
    try {
      const res = await api.post(`/admin/llm/models/${encodeURIComponent(model.id)}/test`, { prompt });
      setResult(res.data);
    } catch (err) {
      setResult({ ok: false, error: getErrorMessage(err, '모델이 답하지 않았어요.') });
    }
    setRunning(false);
  }

  return (
    <form className="llm-try" onSubmit={handleRun}>
      <div className="llm-try-row">
        <label className="adm-label" htmlFor={`try-${model.id}`}>
          {isChat ? '질문' : '임베딩할 글'}
        </label>
        <textarea id={`try-${model.id}`} className="adm-input llm-try-input" value={prompt} onChange={(e) => setPrompt(e.target.value)} rows={2} />
      </div>
      <div className="adm-editor-footer">
        <span className="adm-help">시험 호출은 사용량에 “시험” 으로 집계돼요.</span>
        <div className="adm-footer-right">
          <button type="button" className="adm-btn ghost" onClick={onClose}>
            닫기
          </button>
          <button type="submit" className="adm-btn primary" disabled={running}>
            {running ? '실행하는 중…' : '실행'}
          </button>
        </div>
      </div>

      {result && result.ok && result.kind === 'chat' && (
        <div className="llm-try-result">
          <pre>{result.text}</pre>
          <span className="adm-help">
            {formatLatency(result.latencyMs)} · {formatNumber(result.usage.promptTokens)} 토큰 입력 · {formatNumber(result.usage.completionTokens)} 토큰 출력
            {typeof result.usage.costUsd === 'number' ? ` · 약 ${formatUsd(result.usage.costUsd)}` : ''}
          </span>
        </div>
      )}
      {result && result.ok && result.kind === 'embedding' && (
        <div className="llm-try-result">
          <pre>
            {result.dimensions} 차원 · [{result.preview.map((n) => n.toFixed(3)).join(', ')}, …]
          </pre>
          <span className="adm-help">{formatLatency(result.latencyMs)}</span>
        </div>
      )}
      {result && !result.ok && (
        <div className="adm-alert error" role="alert">
          {result.error}
        </div>
      )}
    </form>
  );
}
