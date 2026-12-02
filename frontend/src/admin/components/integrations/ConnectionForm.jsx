import { useState } from 'react';
import { api, getErrorMessage } from '../../../lib/api';
import { Toggle } from '../ProviderEditor';
import { formatLatency } from '../llm/llmFormat';

function visible(field, config) {
  if (!field.showIf) return true;
  return Object.entries(field.showIf).every(([key, values]) => values.includes(config[key]));
}

function initialConfig(connector, integration) {
  const config = {};
  for (const field of connector.fields) {
    if (field.type === 'secret') continue;
    const saved = integration && integration.config ? integration.config[field.key] : undefined;
    if (field.type === 'boolean') config[field.key] = saved !== undefined ? saved : field.default !== undefined ? field.default : false;
    else if (field.type === 'select') config[field.key] = saved !== undefined ? saved : field.default || field.options[0].value;
    else config[field.key] = saved !== undefined ? saved : '';
  }
  return config;
}

// ==========================================
// 연결 설정 폼 — 커넥터가 알려준 fields 정의로 화면을 그린다 (추가/수정 공용)
// ==========================================
export default function ConnectionForm({ connector, integration, onSaved, onCancel, submitLabel }) {
  const isNew = !integration;
  const [name, setName] = useState(integration ? integration.name : connector.label);
  const [config, setConfig] = useState(() => initialConfig(connector, integration));
  const [secrets, setSecrets] = useState({});
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [busy, setBusy] = useState('');
  const [test, setTest] = useState(null);
  const [error, setError] = useState('');

  const hasAdvanced = connector.fields.some((f) => f.advanced);

  function setField(key, value) {
    setConfig((prev) => ({ ...prev, [key]: value }));
    setTest(null);
  }

  function setSecret(key, value) {
    setSecrets((prev) => ({ ...prev, [key]: value }));
    setTest(null);
  }

  function payload() {
    const visibleConfig = {};
    for (const field of connector.fields) {
      if (field.type === 'secret' || !visible(field, config)) continue;
      visibleConfig[field.key] = config[field.key];
    }
    return {
      ...(integration ? { id: integration.id } : {}),
      type: connector.type,
      name,
      config: visibleConfig,
      secrets,
    };
  }

  async function handleTest() {
    setBusy('test');
    setError('');
    try {
      const res = await api.post('/admin/integrations/test', payload());
      setTest(res.data);
    } catch (err) {
      setTest({ ok: false, error: getErrorMessage(err, '연결하지 못했어요.') });
    }
    setBusy('');
  }

  async function handleSubmit(event) {
    event.preventDefault();
    setBusy('save');
    setError('');
    try {
      const res = isNew
        ? await api.post('/admin/integrations', payload())
        : await api.put(`/admin/integrations/${encodeURIComponent(integration.id)}`, payload());
      onSaved(res.data);
    } catch (err) {
      setError(getErrorMessage(err, '연결을 저장하지 못했어요.'));
      setBusy('');
    }
  }

  function renderField(field) {
    const id = `int-${field.key}`;
    if (field.type === 'boolean') {
      return (
        <div key={field.key} className="adm-field int-field-wide">
          <Toggle id={id} checked={Boolean(config[field.key])} onChange={(value) => setField(field.key, value)} label={field.label} description={field.help} />
        </div>
      );
    }
    const savedSecret = field.type === 'secret' && integration && integration.secretsSet && integration.secretsSet[field.key];
    return (
      <div key={field.key} className={field.type === 'textarea' ? 'adm-field int-field-wide' : 'adm-field'}>
        <label className="adm-label" htmlFor={id}>
          {field.label} {!field.required && field.type !== 'select' && <span className="adm-optional">선택</span>}
        </label>
        {field.type === 'select' ? (
          <select id={id} className="adm-input" value={config[field.key]} onChange={(e) => setField(field.key, e.target.value)}>
            {field.options.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        ) : field.type === 'textarea' ? (
          <textarea id={id} className="adm-input adm-textarea" value={config[field.key]} onChange={(e) => setField(field.key, e.target.value)} placeholder={field.placeholder} />
        ) : field.type === 'secret' ? (
          <input
            id={id}
            className="adm-input mono"
            type="password"
            autoComplete="new-password"
            value={secrets[field.key] || ''}
            onChange={(e) => setSecret(field.key, e.target.value)}
            placeholder={savedSecret ? '•••••••• 저장됨 — 비워 두면 그대로 써요' : field.placeholder}
            required={field.required && !savedSecret}
          />
        ) : (
          <input
            id={id}
            className={field.type === 'url' ? 'adm-input mono' : 'adm-input'}
            type={field.type === 'url' ? 'url' : 'text'}
            value={config[field.key]}
            onChange={(e) => setField(field.key, e.target.value)}
            placeholder={field.placeholder || (field.default !== undefined ? String(field.default) : '')}
            required={field.required}
          />
        )}
        {(field.help || field.type === 'secret') && (
          <p className="adm-help">
            {field.help}
            {field.type === 'secret' ? `${field.help ? ' ' : ''}암호화해서 저장하고 다시 보여 주지 않아요.` : ''}
          </p>
        )}
      </div>
    );
  }

  const mainFields = connector.fields.filter((f) => !f.advanced && visible(f, config));
  const advancedFields = connector.fields.filter((f) => f.advanced && visible(f, config));

  return (
    <form className="int-form" onSubmit={handleSubmit}>
      <div className="adm-grid">
        <div className="adm-field">
          <label className="adm-label" htmlFor="int-name">
            이름
          </label>
          <input id="int-name" className="adm-input" value={name} onChange={(e) => setName(e.target.value)} required maxLength={60} />
          <p className="adm-help">관리자 화면과 해곰의 “사용한 것” 목록에 보여요. 예: “ServiceNow (운영)”.</p>
        </div>
        {mainFields.map(renderField)}
      </div>

      {hasAdvanced && (
        <button type="button" className="adm-inline-hint" onClick={() => setShowAdvanced(!showAdvanced)} aria-expanded={showAdvanced}>
          {showAdvanced ? '고급 설정 숨기기 ▴' : '고급 설정 ▾'}
        </button>
      )}
      {showAdvanced && <div className="adm-grid int-advanced">{advancedFields.map(renderField)}</div>}

      {test && test.ok && (
        <div className="adm-alert success" role="status">
          {test.summary}
          {test.latencyMs ? ` · ${formatLatency(test.latencyMs)}` : ''}
        </div>
      )}
      {test && !test.ok && (
        <div className="adm-alert error" role="alert">
          {test.error}
        </div>
      )}
      {error && (
        <div className="adm-alert error" role="alert">
          {error}
        </div>
      )}

      <div className="adm-editor-footer">
        <button type="button" className="adm-btn secondary" onClick={handleTest} disabled={busy === 'test'}>
          {busy === 'test' ? '시험하는 중…' : '연결 시험'}
        </button>
        <div className="adm-footer-right">
          {onCancel && (
            <button type="button" className="adm-btn ghost" onClick={onCancel}>
              취소
            </button>
          )}
          <button type="submit" className="adm-btn primary" disabled={busy === 'save'}>
            {busy === 'save' ? '저장하는 중…' : submitLabel || (isNew ? '연결' : '저장')}
          </button>
        </div>
      </div>
    </form>
  );
}
