import { useState } from 'react';
import { api, getErrorMessage } from '../../../lib/api';

const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];

function blankAction(index) {
  return {
    name: index === 0 ? 'get_leave_balance' : `action_${index + 1}`,
    label: '',
    description: '',
    method: 'GET',
    path: '/',
    risk: '',
    responsePath: '',
    params: [],
  };
}

function toDraft(actions) {
  return (actions || []).map((a) => ({
    ...a,
    label: a.label || '',
    risk: a.risk || '',
    responsePath: a.responsePath || '',
    params: (a.params || []).map((p) => ({ ...p, description: p.description || '', value: p.value || '', enum: (p.enum || []).join(', ') })),
  }));
}

function ParamRow({ param, index, method, onChange, onRemove }) {
  const id = (field) => `param-${index}-${field}`;
  return (
    <tr>
      <td>
        <input id={id('name')} aria-label="매개변수 이름" className="adm-input mono" value={param.name} onChange={(e) => onChange({ name: e.target.value })} placeholder="employeeId" />
      </td>
      <td>
        <select aria-label="위치" className="adm-input" value={param.in} onChange={(e) => onChange({ in: e.target.value })}>
          <option value="path">경로</option>
          <option value="query">쿼리</option>
          <option value="body" disabled={method === 'GET' || method === 'DELETE'}>
            본문
          </option>
        </select>
      </td>
      <td>
        <select aria-label="종류" className="adm-input" value={param.type} onChange={(e) => onChange({ type: e.target.value })}>
          <option value="string">글자</option>
          <option value="integer">정수</option>
          <option value="number">숫자</option>
          <option value="boolean">예/아니요</option>
        </select>
      </td>
      <td>
        <input
          aria-label="고정 값"
          className="adm-input mono"
          value={param.value}
          onChange={(e) => onChange({ value: e.target.value })}
          placeholder="AI 가 정함"
          title="비우면 해곰이 정해요. {{user.email}} 을 넣으면 항상 그 사람의 이메일을 보내요."
        />
      </td>
      <td>
        <input
          aria-label="해곰에게 줄 설명"
          className="adm-input"
          value={param.description}
          onChange={(e) => onChange({ description: e.target.value })}
          placeholder="이 값이 뜻하는 것"
          disabled={Boolean(param.value)}
        />
      </td>
      <td className="int-param-check">
        <input
          type="checkbox"
          aria-label="필수"
          checked={param.in === 'path' || Boolean(param.required)}
          disabled={param.in === 'path' || Boolean(param.value)}
          onChange={(e) => onChange({ required: e.target.checked })}
        />
      </td>
      <td className="adm-table-actions">
        <button type="button" className="adm-btn ghost small" onClick={onRemove} aria-label={`매개변수 ${param.name} 삭제`}>
          ✕
        </button>
      </td>
    </tr>
  );
}

function ActionEditor({ action, index, onChange, onRemove }) {
  const set = (patch) => onChange({ ...action, ...patch });
  const setParam = (i, patch) => set({ params: action.params.map((p, n) => (n === i ? { ...p, ...patch } : p)) });
  const placeholders = [...String(action.path).matchAll(/\{([^}]+)\}/g)].map((m) => m[1]);
  const missing = placeholders.filter((ph) => !action.params.some((p) => p.name === ph && p.in === 'path'));
  const id = (field) => `action-${index}-${field}`;

  return (
    <div className="int-action-editor">
      <div className="adm-grid">
        <div className="adm-field">
          <label className="adm-label" htmlFor={id('name')}>
            도구 이름
          </label>
          <input id={id('name')} className="adm-input mono" value={action.name} onChange={(e) => set({ name: e.target.value })} placeholder="get_leave_balance" />
          <p className="adm-help">영어 소문자, 숫자, _.</p>
        </div>
        <div className="adm-field">
          <label className="adm-label" htmlFor={id('label')}>
            표시 이름 <span className="adm-optional">선택</span>
          </label>
          <input id={id('label')} className="adm-input" value={action.label} onChange={(e) => set({ label: e.target.value })} placeholder="남은 연차 보기" />
          <p className="adm-help">대화와 확인 카드에서 사람에게 보여요.</p>
        </div>
        <div className="adm-field int-field-wide">
          <label className="adm-label" htmlFor={id('description')}>
            해곰이 언제 써야 하나요?
          </label>
          <textarea
            id={id('description')}
            className="adm-input int-try-text"
            rows={2}
            value={action.description}
            onChange={(e) => set({ description: e.target.value })}
            placeholder="현재 사용자의 남은 연차와 병가 일수를 가져온다. 남은 휴가를 물을 때 쓴다."
          />
        </div>
        <div className="adm-field">
          <label className="adm-label" htmlFor={id('path')}>
            요청
          </label>
          <div className="int-request-row">
            <select aria-label="방식" className="adm-input" value={action.method} onChange={(e) => set({ method: e.target.value })}>
              {METHODS.map((m) => (
                <option key={m}>{m}</option>
              ))}
            </select>
            <input id={id('path')} className="adm-input mono" value={action.path} onChange={(e) => set({ path: e.target.value })} placeholder="/employees/{employeeId}/leave" />
          </div>
          <p className="adm-help">기본 주소 뒤의 경로. 경로 매개변수는 중괄호로 감싸세요.</p>
          {missing.length > 0 && (
            <button
              type="button"
              className="adm-inline-hint"
              onClick={() => set({ params: [...action.params, ...missing.map((name) => ({ name, in: 'path', type: 'string', required: true, description: '', value: '', enum: '' }))] })}
            >
              경로 매개변수 추가 {missing.map((m) => `{${m}}`).join(', ')}
            </button>
          )}
        </div>
        <div className="adm-field">
          <label className="adm-label" htmlFor={id('risk')}>
            권한
          </label>
          <select id={id('risk')} className="adm-input" value={action.risk} onChange={(e) => set({ risk: e.target.value })}>
            <option value="">자동 ({action.method === 'GET' ? '데이터를 읽음' : '데이터를 바꿈'})</option>
            <option value="read">데이터를 읽음</option>
            <option value="write">데이터를 바꿈</option>
          </select>
          <p className="adm-help">데이터를 바꾸는 동작은 기본으로 먼저 물어요.</p>
        </div>
        <div className="adm-field">
          <label className="adm-label" htmlFor={id('responsePath')}>
            응답의 일부만 쓰기 <span className="adm-optional">선택</span>
          </label>
          <input id={id('responsePath')} className="adm-input mono" value={action.responsePath} onChange={(e) => set({ responsePath: e.target.value })} placeholder="data.items" />
          <p className="adm-help">쓸모 있는 부분의 점(.) 경로. 해곰이 읽을 양이 줄어요.</p>
        </div>
      </div>

      <span className="adm-label">매개변수</span>
      {action.params.length > 0 && (
        <div className="adm-table-wrap int-params">
          <table className="adm-table">
            <thead>
              <tr>
                <th scope="col">이름</th>
                <th scope="col">위치</th>
                <th scope="col">종류</th>
                <th scope="col">고정 값</th>
                <th scope="col">해곰에게 줄 설명</th>
                <th scope="col">필수</th>
                <th scope="col">
                  <span className="wg-sr-only">삭제</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {action.params.map((param, i) => (
                <ParamRow
                  key={i}
                  param={param}
                  index={`${index}-${i}`}
                  method={action.method}
                  onChange={(patch) => setParam(i, patch)}
                  onRemove={() => set({ params: action.params.filter((_, n) => n !== i) })}
                />
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="adm-help">
        “고정 값” 을 비우면 해곰이 채워요. <code>{'{{user.email}}'}</code> 또는 <code>{'{{user.username}}'}</code> 을 쓰면 항상 그 사람 본인의 정보를 보내요. 해곰이 바꿀 수 없어요.
      </p>
      <div className="adm-editor-footer">
        <button
          type="button"
          className="adm-btn secondary small"
          onClick={() => set({ params: [...action.params, { name: '', in: action.method === 'GET' ? 'query' : 'body', type: 'string', required: false, description: '', value: '', enum: '' }] })}
        >
          매개변수 추가
        </button>
        <button type="button" className="adm-btn danger small" onClick={onRemove}>
          동작 삭제
        </button>
      </div>
    </div>
  );
}

// ==========================================
// REST API 연동: 관리자가 정의하는 동작(API 호출) 목록
// ==========================================
export default function CustomActionsEditor({ integration, onSaved }) {
  const [draft, setDraft] = useState(() => toDraft(integration.customActions));
  const [openIndex, setOpenIndex] = useState(integration.customActions.length === 0 ? null : -1);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState(null);

  const dirty = JSON.stringify(draft) !== JSON.stringify(toDraft(integration.customActions));

  function payload() {
    return draft.map((a) => ({
      ...a,
      risk: a.risk || undefined,
      params: a.params.map((p) => ({ ...p, enum: p.enum ? p.enum.split(',').map((s) => s.trim()).filter(Boolean) : undefined, value: p.value || undefined })),
    }));
  }

  async function handleSave() {
    setBusy(true);
    setMessage(null);
    try {
      const res = await api.put(`/admin/integrations/${encodeURIComponent(integration.id)}/tools`, { customActions: payload() });
      onSaved(res.data);
      setDraft(toDraft(res.data.customActions));
      setOpenIndex(-1);
      setMessage({ ok: true, text: '동작을 저장했어요. 아래 도구에서 켜고 끌 수 있어요.' });
    } catch (err) {
      setMessage({ ok: false, text: getErrorMessage(err, '동작을 저장하지 못했어요.') });
    }
    setBusy(false);
  }

  return (
    <div className="adm-card">
      <div className="adm-card-header">
        <div>
          <h3 className="adm-card-title">동작</h3>
          <p className="adm-card-desc">해곰이 다음 시스템에 보낼 수 있는 API 호출: {integration.config.baseUrl}. 해곰은 매개변수 값만 채우고, 주소나 방식은 바꾸지 못해요.</p>
        </div>
        <div className="adm-footer-right">
          {dirty && (
            <button type="button" className="adm-btn ghost" onClick={() => setDraft(toDraft(integration.customActions))} disabled={busy}>
              되돌리기
            </button>
          )}
          <button type="button" className="adm-btn primary" onClick={handleSave} disabled={!dirty || busy}>
            {busy ? '저장하는 중…' : '동작 저장'}
          </button>
        </div>
      </div>

      {draft.length === 0 && (
        <div className="adm-empty">
          <strong>아직 동작이 없어요</strong>
          <span>이 시스템에서 해곰이 할 수 있어야 하는 일마다 하나씩 추가하세요.</span>
        </div>
      )}

      <ul className="int-actions">
        {draft.map((action, index) => (
          <li key={index} className={openIndex === index ? 'int-action open' : 'int-action'}>
            <button type="button" className="int-action-head" onClick={() => setOpenIndex(openIndex === index ? -1 : index)} aria-expanded={openIndex === index}>
              <span className="int-method">{action.method}</span>
              <span className="mono int-action-path">{action.path}</span>
              <strong>{action.label || action.name}</strong>
              <span className="int-row-chevron" aria-hidden="true">
                {openIndex === index ? '▴' : '▾'}
              </span>
            </button>
            {openIndex === index && (
              <ActionEditor
                action={action}
                index={index}
                onChange={(next) => setDraft(draft.map((a, n) => (n === index ? next : a)))}
                onRemove={() => {
                  setDraft(draft.filter((_, n) => n !== index));
                  setOpenIndex(-1);
                }}
              />
            )}
          </li>
        ))}
      </ul>

      <div className="adm-editor-footer">
        <button
          type="button"
          className="adm-btn secondary"
          onClick={() => {
            setDraft([...draft, blankAction(draft.length)]);
            setOpenIndex(draft.length);
          }}
        >
          동작 추가
        </button>
      </div>
      {message && (
        <div className={message.ok ? 'adm-alert success' : 'adm-alert error'} role={message.ok ? 'status' : 'alert'}>
          {message.text}
        </div>
      )}
    </div>
  );
}
