import { useState } from 'react';
import { api, getErrorMessage } from '../../../lib/api';
import { formatLatency } from './llmFormat';

const NAME_PLACEHOLDERS = {
  ollama: 'GPU 서버',
  openai: 'OpenAI',
  anthropic: 'Claude',
  gemini: 'Gemini',
  'azure-openai': 'Azure OpenAI (한국 중부)',
};

function initialExternal(provider, connection) {
  if (provider.external === 'always') return true;
  if (connection) return connection.external;
  return provider.defaultExternal;
}

// 모델 연결 추가/수정 — Ollama 서버 또는 외부 API (OpenAI 호환, Anthropic, Gemini, Azure OpenAI)
export default function ServerEditor({ connection, providers, onSaved, onCancel }) {
  const isNew = !connection;
  const [type, setType] = useState(connection ? connection.type : providers[0].type);
  const provider = providers.find((p) => p.type === type) || providers[0];

  const [form, setForm] = useState(() => ({
    name: connection ? connection.name : '',
    baseUrl: connection ? connection.baseUrl : provider.defaultBaseUrl,
    apiKey: '',
    clearApiKey: false,
    apiVersion: connection && connection.apiVersion ? connection.apiVersion : '',
    external: initialExternal(provider, connection),
    timeoutSeconds: connection ? connection.timeoutSeconds : 120,
    tlsCaPem: connection && connection.tlsCaPem ? connection.tlsCaPem : '',
    tlsClientCertPem: connection && connection.tlsClientCertPem ? connection.tlsClientCertPem : '',
    tlsClientKeyPem: '',
    clearTlsClientKey: false,
  }));
  const [showTls, setShowTls] = useState(Boolean(connection && (connection.tlsCaPem || connection.tlsClientCertPem)));
  const [busy, setBusy] = useState('');
  const [test, setTest] = useState(null);
  const [error, setError] = useState('');

  const keyRequired = provider.apiKey === 'required';
  const hasSavedKey = Boolean(connection && connection.hasApiKey && !form.clearApiKey);

  function set(field, value) {
    setForm((prev) => ({ ...prev, [field]: value }));
    setTest(null);
  }

  function changeType(nextType) {
    const next = providers.find((p) => p.type === nextType);
    setType(nextType);
    setForm((prev) => ({
      ...prev,
      baseUrl: next.defaultBaseUrl,
      apiVersion: '',
      external: initialExternal(next, null),
    }));
    setTest(null);
    setError('');
  }

  function payload() {
    return {
      ...(connection ? { id: connection.id } : {}),
      type,
      name: form.name,
      baseUrl: form.baseUrl,
      apiKey: form.apiKey,
      clearApiKey: form.clearApiKey,
      ...(provider.apiVersion ? { apiVersion: form.apiVersion } : {}),
      ...(provider.external === 'choose' ? { external: form.external } : {}),
      timeoutSeconds: Number(form.timeoutSeconds),
      tlsCaPem: form.tlsCaPem,
      tlsClientCertPem: form.tlsClientCertPem,
      ...(form.tlsClientKeyPem ? { tlsClientKeyPem: form.tlsClientKeyPem } : {}),
      ...(form.clearTlsClientKey ? { clearTlsClientKey: true, tlsClientCertPem: '' } : {}),
    };
  }

  async function handleTest() {
    setBusy('test');
    setError('');
    try {
      const res = await api.post('/admin/llm/connections/test', payload());
      setTest({ ok: true, ...res.data });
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
        ? await api.post('/admin/llm/connections', payload())
        : await api.put(`/admin/llm/connections/${encodeURIComponent(connection.id)}`, payload());
      onSaved(res.data);
    } catch (err) {
      setError(getErrorMessage(err, '연결을 저장하지 못했어요.'));
      setBusy('');
    }
  }

  return (
    <form className="llm-editor" onSubmit={handleSubmit}>
      <h4 className="llm-editor-title">{isNew ? '연결 추가' : `${connection.name} 수정`}</h4>

      {isNew ? (
        <fieldset className="adm-fieldset">
          <legend className="adm-label">제공 업체</legend>
          <div className="llm-provider-grid" role="radiogroup" aria-label="제공 업체">
            {providers.map((p) => (
              <button
                key={p.type}
                type="button"
                role="radio"
                aria-checked={type === p.type}
                className={type === p.type ? 'adm-segment active' : 'adm-segment'}
                onClick={() => changeType(p.type)}
              >
                <strong>{p.label}</strong>
                <span>{p.description}</span>
              </button>
            ))}
          </div>
        </fieldset>
      ) : (
        <p className="adm-help llm-editor-provider">
          제공 업체: <strong>{provider.label}</strong>
        </p>
      )}

      <div className="adm-grid">
        <div className="adm-field">
          <label className="adm-label" htmlFor="srv-name">
            이름
          </label>
          <input
            id="srv-name"
            className="adm-input"
            value={form.name}
            onChange={(e) => set('name', e.target.value)}
            placeholder={NAME_PLACEHOLDERS[type] || provider.label}
            required
          />
        </div>
        <div className="adm-field">
          <label className="adm-label" htmlFor="srv-url">
            {provider.baseUrlLabel}
          </label>
          <input
            id="srv-url"
            className="adm-input mono"
            value={form.baseUrl}
            onChange={(e) => set('baseUrl', e.target.value)}
            placeholder={provider.baseUrlPlaceholder}
            required={!provider.defaultBaseUrl}
          />
          <p className="adm-help">{provider.baseUrlHelp}</p>
        </div>
        <div className="adm-field">
          <label className="adm-label" htmlFor="srv-key">
            API 키 {!keyRequired && <span className="adm-optional">선택</span>}
          </label>
          <input
            id="srv-key"
            className="adm-input mono"
            type="password"
            autoComplete="new-password"
            value={form.apiKey}
            onChange={(e) => set('apiKey', e.target.value)}
            placeholder={hasSavedKey ? '•••••••• 저장됨' : ''}
            disabled={form.clearApiKey}
            required={keyRequired && !hasSavedKey}
          />
          <p className="adm-help">{provider.apiKeyHelp} 암호화해서 저장하고 다시 보여 주지 않아요.</p>
          {connection && connection.hasApiKey && !keyRequired && (
            <label className="adm-radio">
              <input type="checkbox" checked={form.clearApiKey} onChange={(e) => set('clearApiKey', e.target.checked)} />
              저장된 키 삭제
            </label>
          )}
        </div>
        {provider.apiVersion ? (
          <div className="adm-field">
            <label className="adm-label" htmlFor="srv-version">
              API 버전
            </label>
            <input
              id="srv-version"
              className="adm-input mono"
              value={form.apiVersion}
              onChange={(e) => set('apiVersion', e.target.value)}
              placeholder={provider.apiVersion.default}
            />
            <p className="adm-help">{provider.apiVersion.help}</p>
          </div>
        ) : (
          <div className="adm-field">
            <label className="adm-label" htmlFor="srv-timeout">
              대기 시간 (초)
            </label>
            <input
              id="srv-timeout"
              className="adm-input"
              type="number"
              min={5}
              max={1800}
              value={form.timeoutSeconds}
              onChange={(e) => set('timeoutSeconds', e.target.value)}
            />
            <p className="adm-help">
              {type === 'ollama' ? 'CPU 에서 돌리는 큰 모델은 답하는 데 시간이 걸릴 수 있어요.' : '답 하나를 기다리는 시간.'}
            </p>
          </div>
        )}
      </div>

      {provider.external === 'choose' && (
        <fieldset className="adm-fieldset">
          <legend className="adm-label">어디서 돌아가나요?</legend>
          <label className="adm-radio">
            <input type="radio" name="srv-external" checked={!form.external} onChange={() => set('external', false)} />
            우리 네트워크 안
          </label>
          <label className="adm-radio">
            <input type="radio" name="srv-external" checked={form.external} onChange={() => set('external', true)} />
            인터넷의 외부 서비스
          </label>
        </fieldset>
      )}

      {/^http:\/\//i.test(form.baseUrl) && (
        <div className="adm-alert warning">
          이 주소는 일반 HTTP 라서 질문과 답이 암호화되지 않은 채 네트워크를 지나요. https:// 를 쓰거나 (Ollama 앞에 TLS 프록시를 두세요), 같은 서버에서 돌아간다면 보안 › 네트워크에서 일반 HTTP 예외로 추가하세요.
        </div>
      )}

      <div className="llm-tls">
        <button type="button" className="adm-link-btn" onClick={() => setShowTls((v) => !v)} aria-expanded={showTls}>
          {showTls ? '▾' : '▸'} TLS 인증서 (사내 CA, 상호 TLS)
        </button>
        {showTls && (
          <div className="adm-grid">
            <div className="adm-field">
              <label className="adm-label" htmlFor="srv-ca">
                신뢰할 CA 인증서 <span className="adm-optional">선택</span>
              </label>
              <textarea id="srv-ca" className="adm-input adm-textarea mono" rows={4} value={form.tlsCaPem} onChange={(e) => set('tlsCaPem', e.target.value)} placeholder="-----BEGIN CERTIFICATE-----" />
              <p className="adm-help">모델 서버의 인증서가 사내 CA 에서 발급된 경우.</p>
            </div>
            <div className="adm-field">
              <label className="adm-label" htmlFor="srv-cert">
                클라이언트 인증서 <span className="adm-optional">선택</span>
              </label>
              <textarea
                id="srv-cert"
                className="adm-input adm-textarea mono"
                rows={4}
                value={form.tlsClientCertPem}
                onChange={(e) => set('tlsClientCertPem', e.target.value)}
                placeholder="-----BEGIN CERTIFICATE-----"
                disabled={form.clearTlsClientKey}
              />
              <p className="adm-help">모델 서버가 인증서가 있는 요청만 받는 경우 (상호 TLS).</p>
            </div>
            <div className="adm-field">
              <label className="adm-label" htmlFor="srv-client-key">
                클라이언트 개인 키 <span className="adm-optional">선택</span>
              </label>
              <textarea
                id="srv-client-key"
                className="adm-input adm-textarea mono"
                rows={3}
                value={form.tlsClientKeyPem}
                onChange={(e) => set('tlsClientKeyPem', e.target.value)}
                placeholder={connection && connection.hasTlsClientKey ? '•••••••• 저장됨' : '-----BEGIN PRIVATE KEY-----'}
                disabled={form.clearTlsClientKey}
              />
              <p className="adm-help">암호화해서 저장하고 다시 보여 주지 않아요.</p>
              {connection && connection.hasTlsClientKey && (
                <label className="adm-radio">
                  <input type="checkbox" checked={form.clearTlsClientKey} onChange={(e) => set('clearTlsClientKey', e.target.checked)} />
                  클라이언트 인증서와 키 삭제
                </label>
              )}
            </div>
          </div>
        )}
      </div>

      {form.external && (
        <div className="adm-alert warning llm-external-note">
          <strong>데이터가 회사 밖으로 나가요.</strong> 이 연결의 모델이 쓰는 질문, 티켓 내용, 지식 자료 일부가 다음으로 전송돼요: {provider.external === 'always' ? provider.label : '이 서비스'}. 회사의 데이터 정책과 제공 업체 약관에서 허용하는지 확인하세요.
        </div>
      )}

      {test && test.ok && (
        <div className="adm-alert success" role="status">
          연결 시간: {formatLatency(test.latencyMs)} · {test.summary}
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
          <button type="button" className="adm-btn ghost" onClick={onCancel}>
            취소
          </button>
          <button type="submit" className="adm-btn primary" disabled={busy === 'save'}>
            {busy === 'save' ? '저장하는 중…' : isNew ? '연결 추가' : '저장'}
          </button>
        </div>
      </div>
    </form>
  );
}
