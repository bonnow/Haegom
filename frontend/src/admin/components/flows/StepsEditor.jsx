import { STEP_META, isWriteStep, newStep, summarizeStep } from './flowFormat';

const ADD_ORDER = ['tool', 'ai', 'notify', 'confirm', 'branch', 'set', 'reply', 'stop'];

// ==========================================
// The flow — runs top to bottom; only a branch or an error handler jumps elsewhere
// ==========================================
export default function StepsEditor({ definition, catalog, selectedId, onSelect, onChange, readOnly }) {
  const steps = definition.steps || [];

  const replace = (next) => onChange(next);
  const move = (index, delta) => {
    const target = index + delta;
    if (target < 0 || target >= steps.length) return;
    const next = [...steps];
    [next[index], next[target]] = [next[target], next[index]];
    replace(next);
  };
  const remove = (index) => {
    const step = steps[index];
    replace(steps.filter((_, i) => i !== index));
    if (selectedId === step.id) onSelect(null);
  };
  const add = (type) => {
    const step = newStep(type, steps.map((s) => s.id));
    replace([...steps, step]);
    onSelect(step.id);
  };

  // Find the point where something changes before anyone has confirmed
  const firstConfirm = steps.findIndex((s) => s.type === 'confirm');
  const unconfirmedWrite = steps.findIndex((s, i) => isWriteStep(s, catalog) && (firstConfirm === -1 || firstConfirm > i));

  return (
    <div className="skl-section">
      <div className="skl-section-head">
        <div>
          <h3 className="adm-card-title">플로우</h3>
          <p className="adm-card-desc">위에서 아래로 실행돼요. 해곰이 순서를 바꾸거나 확인을 건너뛸 수 없어요.</p>
        </div>
      </div>

      {unconfirmedWrite !== -1 && (
        <div className="adm-alert warning">
          <strong>단계 {unconfirmedWrite + 1} 은(는) 앞에 확인 단계 없이 실제 시스템을 바꿔요.</strong> 그 위에 <em>사람에게 묻기</em> 단계를 추가하세요. 없으면 해곰이 먼저 보여 주지 않고 기록을 만들어요.
        </div>
      )}

      <ol className="skl-steps">
        {steps.map((step, index) => {
          const meta = STEP_META[step.type] || { label: step.type, tone: 'neutral' };
          const selected = selectedId === step.id;
          return (
            <li key={step.id} className={`skl-step ${selected ? 'selected' : ''}`}>
              <button type="button" className="skl-step-main" onClick={() => onSelect(step.id)} aria-current={selected}>
                <span className="skl-step-no">{index + 1}</span>
                <span className={`skl-step-kind ${meta.tone}`}>{meta.label}</span>
                <span className="skl-step-text">
                  <strong>{step.label || meta.name}</strong>
                  <span className="skl-step-sub">{summarizeStep(step, catalog) || '—'}</span>
                </span>
                {isWriteStep(step, catalog) && <span className="adm-badge danger">데이터를 바꿈</span>}
                {step.type === 'confirm' && <span className="adm-badge info">대기</span>}
              </button>
              {!readOnly && (
                <span className="skl-step-tools">
                  <button type="button" className="skl-icon-btn" onClick={() => move(index, -1)} disabled={index === 0} aria-label="위로">
                    ↑
                  </button>
                  <button type="button" className="skl-icon-btn" onClick={() => move(index, 1)} disabled={index === steps.length - 1} aria-label="아래로">
                    ↓
                  </button>
                  <button type="button" className="skl-icon-btn danger" onClick={() => remove(index)} aria-label="단계 삭제">
                    ×
                  </button>
                </span>
              )}
            </li>
          );
        })}
      </ol>

      {!readOnly && (
        <div className="skl-add">
          <span className="adm-help">단계 추가</span>
          <div className="skl-add-buttons">
            {ADD_ORDER.map((type) => (
              <button key={type} type="button" className="skl-add-btn" onClick={() => add(type)} title={STEP_META[type].help}>
                <span className={`skl-step-kind ${STEP_META[type].tone}`}>{STEP_META[type].label}</span>
                {STEP_META[type].name}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
