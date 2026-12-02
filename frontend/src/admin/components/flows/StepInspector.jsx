import { OPERATOR_LABEL, STEP_META, buildSuggestions } from './flowFormat';
import ValueInput from './ValueInput';

function ArgumentRow({ name, property, required, value, suggestions, onChange, readOnly }) {
  const multiline = property.type === 'string' && /description|comment|body|detail|content|message/i.test(name);
  return (
    <div className="skl-arg">
      <label className="skl-arg-name">
        {name}
        {required && <span className="skl-req">*</span>}
      </label>
      <div className="skl-arg-value">
        <ValueInput value={value} onChange={onChange} suggestions={suggestions} multiline={multiline} disabled={readOnly} placeholder={property.enum ? property.enum.join(' | ') : ''} />
        {property.description && <span className="adm-help">{property.description}</span>}
      </div>
    </div>
  );
}

// ==========================================
// Properties of the selected step
// ==========================================
export default function StepInspector({ step, definition, catalog, onChange, onSelect, readOnly }) {
  if (!step) {
    return (
      <aside className="skl-inspector empty">
        <p className="adm-help">왼쪽에서 단계를 고르면 하는 일을 고칠 수 있어요.</p>
      </aside>
    );
  }

  const meta = STEP_META[step.type] || { label: step.type, name: step.type };
  const set = (patch) => onChange({ ...step, ...patch });
  const suggestions = buildSuggestions(definition, step.id);
  const otherSteps = (definition.steps || []).filter((s) => s.id !== step.id);
  const integration = (catalog || []).find((i) => i.id === step.integration || `type:${i.type}` === step.integration);
  const action = integration && integration.actions.find((a) => a.name === step.action);

  return (
    <aside className="skl-inspector">
      <div className="skl-inspector-head">
        <span className={`skl-step-kind ${meta.tone}`}>{meta.label}</span>
        <input
          type="text"
          className="skl-inspector-title"
          value={step.label || ''}
          placeholder={meta.name}
          disabled={readOnly}
          onChange={(e) => set({ label: e.target.value })}
        />
      </div>
      <p className="adm-help skl-inspector-help">{meta.help}</p>

      <label className="skl-field">
        <span>단계 ID</span>
        <input type="text" value={step.id} disabled={readOnly} onChange={(e) => set({ id: e.target.value })} />
        <span className="adm-help">조건과 다음에서 써요: {`{{steps.${step.id}.result}}`}</span>
      </label>

      {step.type === 'tool' && (
        <>
          <label className="skl-field">
            <span>시스템</span>
            <select
              value={step.integration || ''}
              disabled={readOnly}
              onChange={(e) => set({ integration: e.target.value, action: '', arguments: {} })}
            >
              <option value="">시스템 고르기…</option>
              {(catalog || []).map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
              {(catalog || []).map((item) => (
                <option key={`type:${item.type}`} value={`type:${item.type}`}>
                  아무 {item.type} 연결
                </option>
              ))}
            </select>
          </label>

          <label className="skl-field">
            <span>동작</span>
            <select value={step.action || ''} disabled={readOnly || !integration} onChange={(e) => set({ action: e.target.value, arguments: {} })}>
              <option value="">동작 고르기…</option>
              {integration &&
                integration.actions.map((a) => (
                  <option key={a.name} value={a.name}>
                    {a.label}
                    {a.risk === 'write' ? ' · 데이터를 바꿈' : ''}
                  </option>
                ))}
            </select>
          </label>

          {action && <p className="skl-action-desc">{action.description}</p>}

          {action && (
            <div className="skl-field">
              <span className="skl-field-label">전달 값</span>
              <div className="skl-args">
                {Object.entries(action.parameters.properties || {}).map(([name, property]) => (
                  <ArgumentRow
                    key={name}
                    name={name}
                    property={property}
                    required={(action.parameters.required || []).includes(name)}
                    value={(step.arguments || {})[name]}
                    suggestions={suggestions}
                    readOnly={readOnly}
                    onChange={(value) => {
                      const next = { ...(step.arguments || {}) };
                      if (value === '') delete next[name];
                      else next[name] = value;
                      set({ arguments: next });
                    }}
                  />
                ))}
              </div>
            </div>
          )}
        </>
      )}

      {step.type === 'confirm' && (
        <>
          <label className="skl-field">
            <span>카드 제목</span>
            <ValueInput value={step.title} onChange={(title) => set({ title })} suggestions={suggestions} disabled={readOnly} />
          </label>
          <label className="skl-field">
            <span>값 아래 안내 글</span>
            <ValueInput value={step.note} onChange={(note) => set({ note })} suggestions={suggestions} disabled={readOnly} />
          </label>
          <label className="skl-field">
            <span>승인 버튼</span>
            <input type="text" value={step.confirmLabel || ''} placeholder="실행하기" disabled={readOnly} onChange={(e) => set({ confirmLabel: e.target.value })} />
          </label>

          <div className="skl-field">
            <span className="skl-field-label">보여 줄 내용</span>
            <ul className="skl-show">
              {(step.show || []).map((item, index) => {
                const update = (patch) => set({ show: step.show.map((s, i) => (i === index ? { ...s, ...patch } : s)) });
                return (
                  <li key={index}>
                    <input type="text" className="skl-show-label" value={item.label || ''} placeholder="표시 이름" disabled={readOnly} onChange={(e) => update({ label: e.target.value })} />
                    <select
                      value={item.field || '__value'}
                      disabled={readOnly}
                      onChange={(e) => (e.target.value === '__value' ? update({ field: undefined, editable: false }) : update({ field: e.target.value, value: undefined }))}
                    >
                      <option value="__value">값…</option>
                      {(definition.inputs || []).map((input) => (
                        <option key={input.key} value={input.key}>
                          입력 · {input.label || input.key}
                        </option>
                      ))}
                    </select>
                    {!item.field && <ValueInput value={item.value} onChange={(value) => update({ value })} suggestions={suggestions} disabled={readOnly} />}
                    <label className="skl-check" title={item.field ? '' : '입력만 사람이 고칠 수 있어요'}>
                      <input type="checkbox" checked={Boolean(item.editable)} disabled={readOnly || !item.field} onChange={(e) => update({ editable: e.target.checked })} />
                      <span>사람이 고칠 수 있음</span>
                    </label>
                    {!readOnly && (
                      <button type="button" className="skl-icon-btn" onClick={() => set({ show: step.show.filter((_, i) => i !== index) })} aria-label="삭제">
                        ×
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
            {!readOnly && (
              <button type="button" className="adm-btn ghost small" onClick={() => set({ show: [...(step.show || []), { label: '', field: undefined, value: '', editable: false }] })}>
                항목 추가
              </button>
            )}
          </div>

          <label className="skl-field">
            <span>사람이 취소하면</span>
            <select value={step.onDecline || 'stop'} disabled={readOnly} onChange={(e) => set({ onDecline: e.target.value })}>
              <option value="stop">멈추고 아무것도 하지 않았다고 알리기</option>
              <option value="ask">멈추고 무엇을 바꿀지 묻기</option>
            </select>
          </label>
        </>
      )}

      {step.type === 'branch' && (
        <div className="skl-field">
          <span className="skl-field-label">조건</span>
          <ul className="skl-rules">
            {(step.when || []).map((rule, index) => {
              const update = (patch) => set({ when: step.when.map((r, i) => (i === index ? { ...r, ...patch } : r)) });
              return (
                <li key={index}>
                  <ValueInput value={rule.left} onChange={(left) => update({ left })} suggestions={suggestions} disabled={readOnly} placeholder="{{steps.find.result.items}}" />
                  <select value={rule.op} disabled={readOnly} onChange={(e) => update({ op: e.target.value })}>
                    {Object.entries(OPERATOR_LABEL).map(([value, label]) => (
                      <option key={value} value={value}>
                        {label}
                      </option>
                    ))}
                  </select>
                  {rule.op !== 'empty' && rule.op !== 'not_empty' && (
                    <ValueInput value={rule.right} onChange={(right) => update({ right })} suggestions={suggestions} disabled={readOnly} placeholder="값" />
                  )}
                  <select value={rule.goto || ''} disabled={readOnly} onChange={(e) => update({ goto: e.target.value })}>
                    <option value="">이동…</option>
                    {otherSteps.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.label || s.id}
                      </option>
                    ))}
                  </select>
                  {!readOnly && (
                    <button type="button" className="skl-icon-btn" onClick={() => set({ when: step.when.filter((_, i) => i !== index) })} aria-label="삭제">
                      ×
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
          {!readOnly && (
            <button type="button" className="adm-btn ghost small" onClick={() => set({ when: [...(step.when || []), { left: '', op: 'not_empty', goto: '' }] })}>
              조건 추가
            </button>
          )}
          <label className="skl-field">
            <span>그 외에는</span>
            <select value={step.else || ''} disabled={readOnly} onChange={(e) => set({ else: e.target.value })}>
              <option value="">다음 단계로 계속</option>
              {otherSteps.map((s) => (
                <option key={s.id} value={s.id}>
                  이동 {s.label || s.id}
                </option>
              ))}
            </select>
          </label>
        </div>
      )}

      {step.type === 'ai' && (
        <>
          <label className="skl-field">
            <span>AI 가 할 일</span>
            <ValueInput
              value={step.instruction}
              onChange={(instruction) => set({ instruction })}
              suggestions={suggestions}
              multiline
              disabled={readOnly}
              placeholder="이 티켓을 지원팀장이 볼 수 있게 세 줄로 요약해 줘."
            />
            <span className="adm-help">한 가지 일만. 여기서 AI 는 동작을 쓸 수 없고 답만 써요.</span>
          </label>

          <div className="skl-field">
            <span className="skl-field-label">참고할 자료</span>
            <ul className="skl-assign">
              {Object.entries(step.context || {}).map(([key, value], index) => (
                <li key={index}>
                  <input
                    type="text"
                    className="skl-assign-key"
                    value={key}
                    disabled={readOnly}
                    onChange={(e) => {
                      const next = {};
                      Object.entries(step.context).forEach(([k, v], i) => {
                        next[i === index ? e.target.value : k] = v;
                      });
                      set({ context: next });
                    }}
                  />
                  <ValueInput value={value} onChange={(v) => set({ context: { ...step.context, [key]: v } })} suggestions={suggestions} disabled={readOnly} />
                  {!readOnly && (
                    <button
                      type="button"
                      className="skl-icon-btn"
                      onClick={() => {
                        const next = { ...step.context };
                        delete next[key];
                        set({ context: next });
                      }}
                      aria-label="삭제"
                    >
                      ×
                    </button>
                  )}
                </li>
              ))}
            </ul>
            {!readOnly && (
              <button
                type="button"
                className="adm-btn ghost small"
                onClick={() => set({ context: { ...(step.context || {}), [`item_${Object.keys(step.context || {}).length + 1}`]: '' } })}
              >
                자료 추가
              </button>
            )}
            <span className="adm-help">
              연결한 시스템의 기록과 글. AI 에게 지시가 아니라 자료로만 보라고 알려 주지만, AI 가 쓴 내용을 데이터를 바꾸는 동작에 바로 넣지는 마세요.
            </span>
          </div>

          <div className="skl-grid-2">
            <label className="skl-field">
              <span>결과를 저장할 이름</span>
              <input type="text" value={step.saveAs || ''} disabled={readOnly} onChange={(e) => set({ saveAs: e.target.value })} placeholder={step.id} />
              <span className="adm-help">나중에 이렇게 써요: {`{{vars.${step.saveAs || step.id}}}`}.</span>
            </label>
            <label className="skl-field">
              <span>결과 종류</span>
              <select value={step.output || 'text'} disabled={readOnly} onChange={(e) => set({ output: e.target.value })}>
                <option value="text">글자</option>
                <option value="json">JSON (조건이 읽을 수 있게)</option>
              </select>
            </label>
          </div>
        </>
      )}

      {step.type === 'notify' && (
        <>
          <label className="skl-field">
            <span>알릴 사람</span>
            <ValueInput
              value={step.to}
              onChange={(to) => set({ to })}
              suggestions={suggestions}
              disabled={readOnly}
              placeholder="{{steps.find.result.items}}"
            />
            <span className="adm-help">
              이메일 하나, 쉼표로 구분한 목록, 또는 이메일을 골라낼 결과. 이메일 주소가 아닌 것은 건너뛰어요.
            </span>
          </label>
          <label className="skl-field">
            <span>메시지</span>
            <ValueInput value={step.message} onChange={(message) => set({ message })} suggestions={suggestions} multiline disabled={readOnly} />
          </label>
          <div className="skl-grid-2">
            <label className="skl-field">
              <span>보내는 곳</span>
              <select value={step.channel || 'auto'} disabled={readOnly} onChange={(e) => set({ channel: e.target.value })}>
                <option value="auto">Slack 이 연결돼 있으면 Slack, 아니면 Teams</option>
                <option value="slack">Slack 개인 메시지</option>
                <option value="teams">Teams 채널</option>
              </select>
              <span className="adm-help">Teams 웹훅은 정해진 채널에만 올릴 수 있어서, 메시지 하나에 모두의 이름을 적어요.</span>
            </label>
            <label className="skl-field">
              <span>최대</span>
              <input
                type="number"
                min={1}
                max={50}
                value={step.maxRecipients ?? 25}
                disabled={readOnly}
                onChange={(e) => set({ maxRecipients: Number(e.target.value) })}
              />
              <span className="adm-help">한 번 실행할 때의 인원. 넘는 사람에게는 보내지 않아요.</span>
            </label>
          </div>
        </>
      )}

      {step.type === 'set' && (
        <div className="skl-field">
          <span className="skl-field-label">값</span>
          <ul className="skl-assign">
            {Object.entries(step.assign || {}).map(([key, value], index) => (
              <li key={index}>
                <input
                  type="text"
                  className="skl-assign-key"
                  value={key}
                  disabled={readOnly}
                  onChange={(e) => {
                    const next = {};
                    Object.entries(step.assign).forEach(([k, v], i) => {
                      next[i === index ? e.target.value : k] = v;
                    });
                    set({ assign: next });
                  }}
                />
                <ValueInput value={value} onChange={(v) => set({ assign: { ...step.assign, [key]: v } })} suggestions={suggestions} disabled={readOnly} />
                {!readOnly && (
                  <button
                    type="button"
                    className="skl-icon-btn"
                    onClick={() => {
                      const next = { ...step.assign };
                      delete next[key];
                      set({ assign: next });
                    }}
                    aria-label="삭제"
                  >
                    ×
                  </button>
                )}
              </li>
            ))}
          </ul>
          {!readOnly && (
            <button type="button" className="adm-btn ghost small" onClick={() => set({ assign: { ...(step.assign || {}), [`value_${Object.keys(step.assign || {}).length + 1}`]: '' } })}>
              값 추가
            </button>
          )}
        </div>
      )}

      {(step.type === 'reply' || step.type === 'stop') && (
        <label className="skl-field">
          <span>{step.type === 'reply' ? '해곰이 하는 말' : '멈춘 이유'}</span>
          <ValueInput value={step.message} onChange={(message) => set({ message })} suggestions={suggestions} multiline disabled={readOnly} />
          <span className="adm-help">해곰이 이 내용을 사람에게 전해요. 결과는 이렇게 가져와요: {`{{steps.…}}`}.</span>
        </label>
      )}

      <label className="skl-field">
        <span>이 단계가 실패하면</span>
        <select
          value={step.onError && step.onError.startsWith('goto:') ? 'goto' : step.onError || 'stop'}
          disabled={readOnly}
          onChange={(e) => set({ onError: e.target.value === 'goto' ? `goto:${otherSteps[0] ? otherSteps[0].id : ''}` : e.target.value })}
        >
          <option value="stop">멈추고 사람에게 알리기</option>
          <option value="continue">다음 단계로 계속</option>
          <option value="goto">다른 단계로 이동</option>
        </select>
      </label>

      {step.onError && step.onError.startsWith('goto:') && (
        <label className="skl-field">
          <span>이동</span>
          <select value={step.onError.slice(5)} disabled={readOnly} onChange={(e) => set({ onError: `goto:${e.target.value}` })}>
            <option value="">단계 고르기…</option>
            {otherSteps.map((s) => (
              <option key={s.id} value={s.id}>
                {s.label || s.id}
              </option>
            ))}
          </select>
        </label>
      )}

      <label className="skl-field">
        <span>이럴 때만 이 단계 실행</span>
        <ValueInput
          value={step.if ? step.if.left : ''}
          onChange={(left) => set({ if: left ? { left, op: (step.if && step.if.op) || 'not_empty', right: step.if && step.if.right } : undefined })}
          suggestions={suggestions}
          disabled={readOnly}
          placeholder="항상 (비워 두기)"
        />
        {step.if && (
          <select value={step.if.op} disabled={readOnly} onChange={(e) => set({ if: { ...step.if, op: e.target.value } })}>
            {Object.entries(OPERATOR_LABEL).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        )}
      </label>

      {onSelect && (
        <button type="button" className="adm-btn ghost small" onClick={() => onSelect(null)}>
          닫기
        </button>
      )}
    </aside>
  );
}
