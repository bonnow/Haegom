import { useState } from 'react';
import { api, getErrorMessage } from '../../../lib/api';

// ==========================================
// 세부 설정 > AI 모델 — 답변을 누가 할지
//   해곰이 고르기 (기본): 질문마다 이 PC 의 AI 와 연결한 바깥 AI 중에서 고른다 (backend/llm/router.js)
//   직접 정하기: 아래 "일마다 쓸 모델" 의 기본 · 예비 모델만 쓴다 (IT 담당자가 통제하고 싶을 때)
// ==========================================
//   작업 반장: 질문마다 무엇을 어디서 가져올지 순서를 짜는 모델 (backend/llm/planner.js). 갈아 끼울 수 있다
// ==========================================
function plannerOptionLabel(o, total) {
  if (o.external) return `${o.name} — 바깥 AI`;
  // 누가 어디서 만든 모델인지 같이 보여 준다
  const made = o.maker ? ` · ${o.maker} (${o.country})` : '';
  if (o.score === null) return `${o.name}${made} — 재 보지 않음`;
  return `${o.name}${made} — ${o.score}/${total}${o.usable ? '' : ' (권하지 않아요)'}`;
}

export default function RoutingModeCard({ routing, planner, onSaved }) {
  const mode = routing && routing.mode === 'fixed' ? 'fixed' : 'auto';
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  async function choose(next) {
    if (next === mode) return;
    setSaving(true);
    setError('');
    try {
      const res = await api.put('/admin/llm/routing', { mode: next });
      onSaved(res.data.routing, res.data.planner);
    } catch (err) {
      setError(getErrorMessage(err, '바꾸지 못했어요.'));
    }
    setSaving(false);
  }

  async function seat(next) {
    setSaving(true);
    setError('');
    try {
      const res = await api.put('/admin/llm/routing', { planner: next });
      onSaved(res.data.routing, res.data.planner);
    } catch (err) {
      setError(getErrorMessage(err, '바꾸지 못했어요.'));
    }
    setSaving(false);
  }

  const setting = (planner && planner.setting) || 'auto';
  const active = planner && planner.active;
  const picked = planner && planner.options.find((o) => o.modelId === setting);
  const WHY = {
    off: '꺼 두었어요. 맡은 AI 가 순서도 직접 정해요.',
    fixed_mode: '“직접 정하기” 에서는 쓰지 않아요.',
    no_external: '바깥 AI 가 연결되어 있지 않아 나눌 것이 없어요. 전부 이 PC 의 AI 가 해요.',
    no_fit_model: `맡길 만한 모델이 이 PC 에 없어요${planner && planner.recommended && planner.recommended.length ? ` (${planner.recommended.join(', ')} 을(를) 받으면 돼요)` : ''}. 지금은 규칙으로 나눠요.`,
    env_off: '서버 설정(HAEGOM_PLANNER=off)으로 꺼져 있어요.',
  };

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
      {planner && mode === 'auto' && (
        <div className="adm-field" style={{ marginTop: 16 }}>
          <label className="adm-label" htmlFor="planner-seat">작업 반장 — 질문마다 무엇을 어디서 가져올지 정하는 모델</label>
          <select id="planner-seat" className="adm-input" value={picked || setting === 'off' ? setting : 'auto'} disabled={saving} onChange={(e) => seat(e.target.value)}>
            <option value="auto">해곰이 고르기 (재 본 모델 중에서)</option>
            {planner.options.map((o) => (
              <option key={o.modelId} value={o.modelId}>
                {plannerOptionLabel(o, planner.total)}
              </option>
            ))}
            <option value="off">두지 않기</option>
          </select>
          <p className="adm-help">
            {active
              ? `지금: ${active.model} (${active.note})${active.external ? ' — 질문이 이 AI 로 나가고 요금이 들어요' : ''}`
              : `지금: 없음 — ${WHY[planner.why] || ''}`}
            {picked && !picked.external && picked.usable === false ? ' 이 모델은 재 보니 순서를 자주 틀렸어요.' : ''}
          </p>
        </div>
      )}
      {error && (
        <div className="adm-alert error" role="alert">
          {error}
        </div>
      )}
    </div>
  );
}
