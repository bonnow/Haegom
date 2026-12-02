import { FILL_BY_LABEL } from './flowFormat';
import ValueInput from './ValueInput';

const TYPES = [
  ['string', '짧은 글'],
  ['text', '긴 글'],
  ['integer', '정수'],
  ['number', '숫자'],
  ['boolean', '예 / 아니요'],
  ['select', '목록에서 하나'],
];

function slugKey(label, taken) {
  const base =
    String(label || '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 30) || 'value';
  let key = /^[a-z]/.test(base) ? base : `v_${base}`;
  let n = 2;
  while (taken.includes(key)) key = `${base}_${n++}`;
  return key;
}

// ==========================================
// Editing inputs — the important part is who decides each value (fillBy)
// ==========================================
export default function InputsEditor({ definition, onChange, readOnly }) {
  const inputs = definition.inputs || [];
  const set = (index, patch) => onChange(inputs.map((input, i) => (i === index ? { ...input, ...patch } : input)));
  const remove = (index) => onChange(inputs.filter((_, i) => i !== index));
  const add = () =>
    onChange([...inputs, { key: slugKey('value', inputs.map((i) => i.key)), label: '', type: 'string', fillBy: 'ai', required: false, description: '' }]);

  return (
    <div className="skl-section">
      <div className="skl-section-head">
        <div>
          <h3 className="adm-card-title">입력</h3>
          <p className="adm-card-desc">
            이 플로우를 실행하는 데 필요한 것. <strong>고정</strong> 그리고 <strong>로그인한 사람의 정보</strong> 값은 AI 에게 보여 주지 않아서 AI 가 정할 수 없어요. 우선순위, 분류, 요청자를 AI 손에 맡기지 않는 방법이에요.
          </p>
        </div>
        {!readOnly && (
          <button type="button" className="adm-btn ghost" onClick={add}>
            입력 추가
          </button>
        )}
      </div>

      {inputs.length === 0 && (
        <div className="adm-empty">
          <strong>입력 없음</strong>
          <span>대화에서 받아야 하는 것이 있으면 추가하세요.</span>
        </div>
      )}

      <ul className="skl-inputs">
        {inputs.map((input, index) => (
          <li key={index} className="skl-input">
            <div className="skl-input-head">
              <input
                type="text"
                className="skl-input-label"
                value={input.label || ''}
                placeholder="사람에게 보이는 이름"
                disabled={readOnly}
                onChange={(e) => {
                  const label = e.target.value;
                  const auto = !input.label || input.key === slugKey(input.label, []);
                  set(index, auto ? { label, key: slugKey(label, inputs.filter((_, i) => i !== index).map((i) => i.key)) } : { label });
                }}
              />
              <code className="skl-input-key">{`{{input.${input.key}}}`}</code>
              {!readOnly && (
                <button type="button" className="skl-icon-btn" onClick={() => remove(index)} aria-label="입력 삭제">
                  ×
                </button>
              )}
            </div>

            <div className="skl-input-grid">
              <label>
                <span>종류</span>
                <select value={input.type} disabled={readOnly} onChange={(e) => set(index, { type: e.target.value })}>
                  {TYPES.map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>

              <label>
                <span>누가 정하나요</span>
                <select value={input.fillBy} disabled={readOnly} onChange={(e) => set(index, { fillBy: e.target.value })}>
                  {Object.entries(FILL_BY_LABEL).map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>

              <label className="skl-check">
                <input type="checkbox" checked={Boolean(input.required)} disabled={readOnly} onChange={(e) => set(index, { required: e.target.checked })} />
                <span>필수</span>
              </label>
            </div>

            {(input.fillBy === 'ai' || input.fillBy === 'user') && (
              <label className="skl-field">
                <span>AI 에게 줄 메모</span>
                <input
                  type="text"
                  value={input.description || ''}
                  placeholder="예: 사람이 말한 그대로, 지어내지 말 것"
                  disabled={readOnly}
                  onChange={(e) => set(index, { description: e.target.value })}
                />
              </label>
            )}

            {(input.fillBy === 'fixed' || input.fillBy === 'context') && (
              <label className="skl-field">
                <span>{input.fillBy === 'fixed' ? '값' : '로그인한 사람의 정보'}</span>
                <ValueInput
                  value={input.value}
                  disabled={readOnly}
                  placeholder={input.fillBy === 'context' ? '{{user.email}}' : '3'}
                  suggestions={[
                    { value: '{{user.email}}', hint: '이메일' },
                    { value: '{{user.displayName}}', hint: '이름' },
                    { value: '{{user.username}}', hint: '아이디' },
                  ]}
                  onChange={(value) => set(index, { value })}
                />
              </label>
            )}

            {input.type === 'select' && (
              <label className="skl-field">
                <span>선택지 (한 줄에 하나, 값 | 표시 이름)</span>
                <textarea
                  rows={3}
                  disabled={readOnly}
                  value={(input.options || []).map((o) => (o.label && o.label !== o.value ? `${o.value} | ${o.label}` : o.value)).join('\n')}
                  onChange={(e) =>
                    set(index, {
                      options: e.target.value
                        .split('\n')
                        .map((line) => line.trim())
                        .filter(Boolean)
                        .map((line) => {
                          const [value, label] = line.split('|').map((p) => p.trim());
                          return { value, label: label || value };
                        }),
                    })
                  }
                />
              </label>
            )}

            {(input.type === 'integer' || input.type === 'number') && (
              <div className="skl-input-grid">
                <label>
                  <span>최소</span>
                  <input type="number" value={input.min ?? ''} disabled={readOnly} onChange={(e) => set(index, { min: e.target.value })} />
                </label>
                <label>
                  <span>최대</span>
                  <input type="number" value={input.max ?? ''} disabled={readOnly} onChange={(e) => set(index, { max: e.target.value })} />
                </label>
                <label>
                  <span>기본값</span>
                  <input type="number" value={input.default ?? ''} disabled={readOnly} onChange={(e) => set(index, { default: e.target.value })} />
                </label>
              </div>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
