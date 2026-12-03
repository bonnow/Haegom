import { useState } from 'react';
import { api, getErrorMessage } from '../../../lib/api';

// ==========================================
// 세부 설정 > AI 모델 — 답변을 누가 할지
//   해곰이 고르기 (기본): 질문마다 이 PC 의 AI 와 연결한 바깥 AI 중에서 고른다 (backend/llm/router.js)
//   직접 정하기: 아래 "일마다 쓸 모델" 의 기본 · 예비 모델만 쓴다 (IT 담당자가 통제하고 싶을 때)
// ==========================================
export default function RoutingModeCard({ routing, onSaved }) {
  const mode = routing && routing.mode === 'fixed' ? 'fixed' : 'auto';
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  async function choose(next) {
    if (next === mode) return;
    setSaving(true);
    setError('');
    try {
      const res = await api.put('/admin/llm/routing', { mode: next });
      onSaved(res.data.routing);
    } catch (err) {
      setError(getErrorMessage(err, '바꾸지 못했어요.'));
    }
    setSaving(false);
  }

  return (
    <div className="adm-card">
      <h3 className="adm-card-title">답변을 누가 할지</h3>
      <div className="easy-choice-list" role="radiogroup" aria-label="답변을 누가 할지">
        <label className={mode === 'auto' ? 'easy-choice selected' : 'easy-choice'}>
          <input type="radio" name="routing-mode" checked={mode === 'auto'} disabled={saving} onChange={() => choose('auto')} />
          <span>
            <strong>해곰이 고르기 (권장)</strong>
            <small>
              질문마다 해곰이 골라요. 간단한 일은 이 PC 의 AI, 어려운 일은 연결한 바깥 AI 에게 맡기고, 하나가 안 되면 다음 AI 로 넘겨요. 아래 기본 · 예비 모델은 같은 급
              안에서 무엇을 먼저 쓸지 정하는 데만 써요.
            </small>
          </span>
        </label>
        <label className={mode === 'fixed' ? 'easy-choice selected' : 'easy-choice'}>
          <input type="radio" name="routing-mode" checked={mode === 'fixed'} disabled={saving} onChange={() => choose('fixed')} />
          <span>
            <strong>직접 정하기</strong>
            <small>아래 “일마다 쓸 모델” 의 기본 모델로만 답하고, 실패하면 예비 모델로 한 번 다시 해요.</small>
          </span>
        </label>
      </div>
      {error && (
        <div className="adm-alert error" role="alert">
          {error}
        </div>
      )}
    </div>
  );
}
