import { useState } from 'react';
import { api, getErrorMessage } from '../../../lib/api';
import { formatSize } from './llmFormat';

const NAME_PLACEHOLDERS = {
  ollama: 'llama3.1:8b',
  openai: 'gpt-4o-mini',
  anthropic: 'claude-sonnet-4-5',
  gemini: 'gemini-2.5-flash',
  'azure-openai': 'my-gpt-4o',
};

function optionText(value) {
  return value === undefined || value === null ? '' : String(value);
}

function modelOptionLabel(m, isOllama) {
  if (isOllama) return `${m.name}${m.parameterSize ? ` · ${m.parameterSize}` : ''} · ${formatSize(m.sizeBytes)}`;
  return m.displayName && m.displayName !== m.name ? `${m.name} · ${m.displayName}` : m.name;
}

// 모델 추가/수정 — 연결에 있는 모델 중에서 고르고(또는 직접 입력) 용도·단가·옵션 지정
export default function ModelEditor({ model, models, connections, providers, statusById, onSaved, onCancel }) {
  const isNew = !model;
  const [form, setForm] = useState(() => ({
    connectionId: model ? model.connectionId : (connections[0] || {}).id || '',
    model: model ? model.model : '',
    displayName: model ? model.displayName : '',
    chat: model ? model.capabilities.includes('chat') : true,
    embedding: model ? model.capabilities.includes('embedding') : false,
    inputPrice: model && model.pricing ? optionText(model.pricing.inputPerMillion) : '',
    outputPrice: model && model.pricing ? optionText(model.pricing.outputPerMillion) : '',
    temperature: model ? optionText(model.options.temperature) : '',
    maxOutputTokens: model ? optionText(model.options.maxOutputTokens) : '',
    numCtx: model ? optionText(model.options.numCtx) : '',
    keepAlive: model && model.options.keepAlive ? model.options.keepAlive : '',
  }));
  const [detecting, setDetecting] = useState(false);
  const [manual, setManual] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const connection = connections.find((c) => c.id === form.connectionId) || {};
  const provider = providers.find((p) => p.type === connection.type) || providers[0];
  const isOllama = provider.type === 'ollama';
  const canList = provider.features.listModels;
  const nameLabel = provider.modelLabel;
  const status = statusById[form.connectionId];
  const registered = new Set(models.filter((m) => m.connectionId === form.connectionId).map((m) => m.model));
  const available = status && status.online ? status.installed.filter((m) => !registered.has(m.name)) : [];
  const supports = (capability) => provider.capabilities.includes(capability);

  function set(field, value) {
    setForm((prev) => ({ ...prev, [field]: value }));
  }

  async function pickModel(name) {
    set('model', name);
    if (!name) return;
    setDetecting(true);
    try {
      const res = await api.get(
        `/admin/llm/connections/${encodeURIComponent(form.connectionId)}/capabilities?model=${encodeURIComponent(name)}`
      );
      const caps = res.data.capabilities;
      setForm((prev) => ({ ...prev, model: name, chat: caps.includes('chat'), embedding: caps.includes('embedding') }));
    } catch {
      // 자동 감지 실패 시 사용자가 직접 선택
    }
    setDetecting(false);
  }

  function changeConnection(connectionId) {
    const next = connections.find((c) => c.id === connectionId) || {};
    const nextProvider = providers.find((p) => p.type === next.type) || providers[0];
    setManual(false);
    setForm((prev) => ({
      ...prev,
      connectionId,
      model: '',
      chat: nextProvider.capabilities.includes('chat'),
      embedding: false,
    }));
  }

  async function handleSubmit(event) {
    event.preventDefault();
    setSaving(true);
    setError('');
    const payload = {
      connectionId: form.connectionId,
      model: form.model.trim(),
      displayName: form.displayName,
      capabilities: [form.chat && supports('chat') && 'chat', form.embedding && supports('embedding') && 'embedding'].filter(Boolean),
      options: {
        temperature: form.temperature,
        maxOutputTokens: form.maxOutputTokens,
        ...(provider.features.localOptions ? { numCtx: form.numCtx, keepAlive: form.keepAlive } : {}),
      },
      pricing: { inputPerMillion: form.inputPrice, outputPerMillion: form.outputPrice },
    };
    try {
      const res = isNew
        ? await api.post('/admin/llm/models', payload)
        : await api.put(`/admin/llm/models/${encodeURIComponent(model.id)}`, payload);
      onSaved(res.data);
    } catch (err) {
      setError(getErrorMessage(err, '모델을 저장하지 못했어요.'));
      setSaving(false);
    }
  }

  // 목록을 못 받는 제공자(Azure)·오프라인 연결은 직접 입력
  const offline = Boolean(isNew && status && !status.online);
  const manualMode = !canList || manual || offline;
  const selectValue = manual || offline ? '__other__' : form.model;
  const noPrice = form.inputPrice === '' && form.outputPrice === '';

  return (
    <form className="llm-editor" onSubmit={handleSubmit}>
      <h4 className="llm-editor-title">{isNew ? '모델 추가' : `${model.displayName} 수정`}</h4>
      <div className="adm-grid">
        <div className="adm-field">
          <label className="adm-label" htmlFor="mdl-server">
            연결
          </label>
          <select
            id="mdl-server"
            className="adm-input"
            value={form.connectionId}
            onChange={(e) => changeConnection(e.target.value)}
            disabled={!isNew}
          >
            {connections.map((c) => {
              const p = providers.find((x) => x.type === c.type);
              return (
                <option key={c.id} value={c.id}>
                  {c.name} · {p ? p.label : c.type}
                </option>
              );
            })}
          </select>
          {offline && canList && <p className="adm-field-error">이 연결은 오프라인이에요. 모델 이름을 직접 입력하세요.</p>}
        </div>

        <div className="adm-field">
          <label className="adm-label" htmlFor="mdl-name">
            {nameLabel}
          </label>
          {isNew && canList && (
            <select
              id="mdl-name"
              className="adm-input"
              value={selectValue}
              onChange={(e) => {
                if (e.target.value === '__other__') {
                  setManual(true);
                  set('model', '');
                } else {
                  setManual(false);
                  pickModel(e.target.value);
                }
              }}
            >
              <option value="">{isOllama ? '설치된 모델 고르기' : '모델 고르기'}</option>
              {available.map((m) => (
                <option key={m.name} value={m.name}>
                  {modelOptionLabel(m, isOllama)}
                </option>
              ))}
              <option value="__other__">기타 (이름 입력)…</option>
            </select>
          )}
          {isNew && manualMode && (
            <input
              id={canList ? undefined : 'mdl-name'}
              className={canList ? 'adm-input mono llm-other-input' : 'adm-input mono'}
              aria-label={canList ? nameLabel : undefined}
              value={form.model}
              onChange={(e) => set('model', e.target.value)}
              onBlur={(e) => e.target.value.trim() && pickModel(e.target.value.trim())}
              placeholder={NAME_PLACEHOLDERS[provider.type]}
            />
          )}
          {!isNew && <input id="mdl-name" className="adm-input mono" value={form.model} disabled />}
          {provider.modelHelp && <p className="adm-help">{provider.modelHelp}</p>}
        </div>

        <div className="adm-field">
          <label className="adm-label" htmlFor="mdl-display">
            이름
          </label>
          <input
            id="mdl-display"
            className="adm-input"
            value={form.displayName}
            onChange={(e) => set('displayName', e.target.value)}
            placeholder={form.model.trim() || 'Llama 3.1 8B'}
          />
        </div>

        <fieldset className="adm-fieldset">
          <legend className="adm-label">쓰임새 {detecting && <span className="adm-optional">확인하는 중…</span>}</legend>
          <label className="adm-radio">
            <input type="checkbox" checked={form.chat && supports('chat')} onChange={(e) => set('chat', e.target.checked)} disabled={!supports('chat')} />
            답변 (글 쓰기)
          </label>
          <label className={supports('embedding') ? 'adm-radio' : 'adm-radio disabled'}>
            <input
              type="checkbox"
              checked={form.embedding && supports('embedding')}
              onChange={(e) => set('embedding', e.target.checked)}
              disabled={!supports('embedding')}
            />
            임베딩 (검색 · 동기화)
            {!supports('embedding') && <span className="adm-optional">제공하지 않음: {provider.label}</span>}
          </label>
        </fieldset>
      </div>

      <fieldset className="adm-fieldset llm-pricing">
        <legend className="adm-label">
          100만 토큰당 가격 (USD) <span className="adm-optional">선택</span>
        </legend>
        <div className="adm-grid">
          <div className="adm-field">
            <label className="adm-label subtle" htmlFor="mdl-price-in">
              입력
            </label>
            <div className="llm-money">
              <span aria-hidden="true">$</span>
              <input
                id="mdl-price-in"
                className="adm-input"
                type="number"
                min="0"
                step="any"
                inputMode="decimal"
                value={form.inputPrice}
                onChange={(e) => set('inputPrice', e.target.value)}
                placeholder="0.00"
              />
            </div>
          </div>
          <div className="adm-field">
            <label className="adm-label subtle" htmlFor="mdl-price-out">
              출력
            </label>
            <div className="llm-money">
              <span aria-hidden="true">$</span>
              <input
                id="mdl-price-out"
                className="adm-input"
                type="number"
                min="0"
                step="any"
                inputMode="decimal"
                value={form.outputPrice}
                onChange={(e) => set('outputPrice', e.target.value)}
                placeholder="0.00"
              />
            </div>
          </div>
        </div>
        <p className="adm-help">
          {connection.external && noPrice
            ? "제공 업체의 가격표에서 가격을 옮겨 적으면 사용량에서 비용을 추정해요. 없으면 이 모델은 비용이 표시되지 않아요."
            : '사용량 탭에서 비용을 추정하는 데 써요. 토큰 비용이 없는 자체 운영 모델은 비워 두세요.'}
        </p>
      </fieldset>

      <details className="llm-advanced">
        <summary>고급 옵션</summary>
        <div className="adm-grid">
          <div className="adm-field">
            <label className="adm-label" htmlFor="mdl-temp">
              Temperature
            </label>
            <input
              id="mdl-temp"
              className="adm-input"
              type="number"
              step="0.1"
              min="0"
              max={provider.type === 'anthropic' ? 1 : 2}
              value={form.temperature}
              onChange={(e) => set('temperature', e.target.value)}
              placeholder="모델 기본값"
            />
            <p className="adm-help">요청에서 따로 정하지 않으면 써요.</p>
          </div>
          <div className="adm-field">
            <label className="adm-label" htmlFor="mdl-max-out">
              최대 출력 토큰
            </label>
            <input
              id="mdl-max-out"
              className="adm-input"
              type="number"
              min="1"
              step="1"
              value={form.maxOutputTokens}
              onChange={(e) => set('maxOutputTokens', e.target.value)}
              placeholder="요청 기본값"
            />
            <p className="adm-help">답변 길이와 비용을 제한해요. 추론 모델은 생각하는 데 쓴 것도 여기에 포함돼요.</p>
          </div>
          {provider.features.localOptions && (
            <>
              <div className="adm-field">
                <label className="adm-label" htmlFor="mdl-ctx">
                  컨텍스트 길이 (토큰)
                </label>
                <input
                  id="mdl-ctx"
                  className="adm-input"
                  type="number"
                  min="256"
                  value={form.numCtx}
                  onChange={(e) => set('numCtx', e.target.value)}
                  placeholder="모델 기본값"
                />
              </div>
              <div className="adm-field">
                <label className="adm-label" htmlFor="mdl-keep">
                  메모리에 유지
                </label>
                <input
                  id="mdl-keep"
                  className="adm-input mono"
                  value={form.keepAlive}
                  onChange={(e) => set('keepAlive', e.target.value)}
                  placeholder="5m"
                />
                <p className="adm-help">요청 뒤에 Ollama 가 모델을 올려 두는 시간. 예: 30m, 1h, -1 (항상).</p>
              </div>
            </>
          )}
        </div>
      </details>

      {error && (
        <div className="adm-alert error" role="alert">
          {error}
        </div>
      )}

      <div className="adm-editor-footer">
        <span />
        <div className="adm-footer-right">
          <button type="button" className="adm-btn ghost" onClick={onCancel}>
            취소
          </button>
          <button type="submit" className="adm-btn primary" disabled={saving || !form.model.trim()}>
            {saving ? '저장하는 중…' : isNew ? '모델 추가' : '저장'}
          </button>
        </div>
      </div>
    </form>
  );
}
