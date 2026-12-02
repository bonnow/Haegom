import { useState } from 'react';
import { api, getErrorMessage } from '../../../lib/api';
import { formatLatency } from '../llm/llmFormat';

const LONG_TEXT = /description|body|comment|content|text|message/i;

function humanize(key) {
  return String(key)
    .replace(/_/g, ' ')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/^\w/, (c) => c.toUpperCase());
}

// 관리자가 도구 하나를 직접 실행해 보는 폼 (JSON 스키마 → 입력칸)
export default function TryTool({ integration, action, onClose }) {
  const properties = (action.parameters && action.parameters.properties) || {};
  const required = (action.parameters && action.parameters.required) || [];
  const [values, setValues] = useState({});
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState(null);

  function set(key, value) {
    setValues((prev) => ({ ...prev, [key]: value }));
  }

  async function handleRun(event) {
    event.preventDefault();
    const args = {};
    for (const [key, prop] of Object.entries(properties)) {
      const v = values[key];
      if (v === undefined || v === '') continue;
      args[key] = prop.type === 'array' ? String(v).split(',').map((s) => s.trim()).filter(Boolean) : v;
    }
    setRunning(true);
    setResult(null);
    try {
      const res = await api.post(`/admin/integrations/${encodeURIComponent(integration.id)}/tools/${encodeURIComponent(action.name)}/try`, { arguments: args });
      setResult(res.data);
    } catch (err) {
      setResult({ ok: false, error: getErrorMessage(err, '도구가 실행되지 않았어요.') });
    }
    setRunning(false);
  }

  const entries = Object.entries(properties);

  return (
    <form className="int-try" onSubmit={handleRun}>
      {entries.length === 0 && <p className="adm-help">이 도구는 입력이 필요 없어요.</p>}
      <div className="adm-grid">
        {entries.map(([key, prop]) => {
          const id = `try-${action.name}-${key}`;
          const isRequired = required.includes(key);
          return (
            <div key={key} className={prop.type === 'string' && LONG_TEXT.test(key) ? 'adm-field int-field-wide' : 'adm-field'}>
              <label className="adm-label" htmlFor={id}>
                {humanize(key)} {!isRequired && <span className="adm-optional">선택</span>}
              </label>
              {prop.enum ? (
                <select id={id} className="adm-input" value={values[key] || ''} onChange={(e) => set(key, e.target.value)} required={isRequired}>
                  <option value="">—</option>
                  {prop.enum.map((v) => (
                    <option key={v} value={v}>
                      {v}
                    </option>
                  ))}
                </select>
              ) : prop.type === 'boolean' ? (
                <select id={id} className="adm-input" value={values[key] === undefined ? '' : String(values[key])} onChange={(e) => set(key, e.target.value === '' ? undefined : e.target.value === 'true')}>
                  <option value="">—</option>
                  <option value="true">예</option>
                  <option value="false">아니요</option>
                </select>
              ) : prop.type === 'string' && LONG_TEXT.test(key) ? (
                <textarea id={id} className="adm-input int-try-text" rows={2} value={values[key] || ''} onChange={(e) => set(key, e.target.value)} required={isRequired} />
              ) : (
                <input
                  id={id}
                  className="adm-input"
                  type={prop.type === 'integer' || prop.type === 'number' ? 'number' : 'text'}
                  value={values[key] || ''}
                  onChange={(e) => set(key, e.target.value)}
                  required={isRequired}
                />
              )}
              {prop.description && (
                <p className="adm-help">
                  {prop.description}
                  {prop.type === 'array' ? ' (쉼표로 구분)' : ''}
                </p>
              )}
            </div>
          );
        })}
      </div>
      <div className="adm-editor-footer">
        <span className="adm-help">
          {action.risk === 'write' ? `${integration.name} 에서 내 계정으로 실제로 실행돼요. ` : '내 계정으로 실행돼요. '}
          활동 기록에 “시험” 으로 남아요.
        </span>
        <div className="adm-footer-right">
          <button type="button" className="adm-btn ghost" onClick={onClose}>
            닫기
          </button>
          <button type="submit" className="adm-btn primary" disabled={running}>
            {running ? '실행하는 중…' : '실행'}
          </button>
        </div>
      </div>
      {result && result.ok && (
        <div className="llm-try-result">
          <pre>{JSON.stringify(result.result, null, 2)}</pre>
          <span className="adm-help">걸린 시간 {formatLatency(result.latencyMs) === '—' ? '0 ms' : formatLatency(result.latencyMs)}</span>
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
