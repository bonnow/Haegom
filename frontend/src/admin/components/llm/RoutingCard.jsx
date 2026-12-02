import { useState } from 'react';
import { api, getErrorMessage } from '../../../lib/api';

const ROWS = [
  {
    purpose: 'chat',
    capability: 'chat',
    title: '해곰의 답변',
    help: '포털과 ServiceNow 에서 답변, 티켓 분석, 제안을 써요.',
  },
  {
    purpose: 'embedding',
    capability: 'embedding',
    title: '임베딩',
    help: '검색과 데이터 동기화를 위해 글을 벡터로 바꿔요. 바꾼 뒤에는 저장된 벡터가 맞도록 데이터 동기화를 다시 실행하세요.',
  },
];

function toDraft(routes) {
  return {
    chat: { modelId: routes.chat.modelId || '', fallbackModelId: routes.chat.fallbackModelId || '' },
    embedding: { modelId: routes.embedding.modelId || '', fallbackModelId: routes.embedding.fallbackModelId || '' },
  };
}

// 용도별 기본/예비 모델 선택
export default function RoutingCard({ routes, models, connections, onSaved }) {
  const [draft, setDraft] = useState(() => toDraft(routes));
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState(null);

  const connectionOf = (id) => connections.find((c) => c.id === id) || { name: id };
  const optionLabel = (m) => {
    const connection = connectionOf(m.connectionId);
    return `${m.displayName} — ${connection.name}${connection.external ? ' (외부)' : ''}`;
  };
  const isExternalModel = (modelId) => {
    const model = models.find((m) => m.id === modelId);
    return Boolean(model && connectionOf(model.connectionId).external);
  };
  const initial = toDraft(routes);
  const dirty = JSON.stringify(initial) !== JSON.stringify(draft);

  function set(purpose, field, value) {
    setDraft((prev) => ({ ...prev, [purpose]: { ...prev[purpose], [field]: value } }));
    setMessage(null);
  }

  async function handleSave() {
    setSaving(true);
    setMessage(null);
    try {
      const payload = Object.fromEntries(
        Object.entries(draft).map(([purpose, r]) => [purpose, { modelId: r.modelId || null, fallbackModelId: r.fallbackModelId || null }])
      );
      const res = await api.put('/admin/llm/routes', payload);
      onSaved(res.data.routes);
      setMessage(
        res.data.reindexRequired
          ? { type: 'warning', text: '저장했어요. 임베딩 모델이 바뀌었으니 데이터 동기화를 실행해서 새 모델의 벡터로 검색하게 하세요.' }
          : { type: 'success', text: '저장했어요. 새 요청부터 바로 이 모델을 써요.' }
      );
    } catch (err) {
      setMessage({ type: 'error', text: getErrorMessage(err, '저장하지 못했어요.') });
    }
    setSaving(false);
  }

  return (
    <div className="adm-card">
      <div className="adm-card-header">
        <div>
          <h3 className="adm-card-title">일마다 쓸 모델</h3>
          <p className="adm-card-desc">기본 모델의 연결이 실패하거나, 사용 한도에 걸리거나, 모델이 없으면 해곰이 예비 모델로 한 번 다시 시도해요.</p>
        </div>
        <button type="button" className="adm-btn primary" onClick={handleSave} disabled={!dirty || saving}>
          {saving ? '저장하는 중…' : '저장'}
        </button>
      </div>

      <div className="llm-routes">
        {ROWS.map((row) => {
          const options = models.filter((m) => m.capabilities.includes(row.capability));
          const value = draft[row.purpose];
          return (
            <div key={row.purpose} className="llm-route-row">
              <div className="llm-route-label">
                <strong>{row.title}</strong>
                <span className="adm-help">{row.help}</span>
              </div>
              <div className="adm-field">
                <label className="adm-label" htmlFor={`route-${row.purpose}`}>
                  기본값
                </label>
                <select
                  id={`route-${row.purpose}`}
                  className="adm-input"
                  value={value.modelId}
                  onChange={(e) => set(row.purpose, 'modelId', e.target.value)}
                >
                  <option value="">정하지 않음</option>
                  {options.map((m) => (
                    <option key={m.id} value={m.id}>
                      {optionLabel(m)}
                    </option>
                  ))}
                </select>
              </div>
              <div className="adm-field">
                <label className="adm-label" htmlFor={`route-${row.purpose}-fallback`}>
                  예비
                </label>
                <select
                  id={`route-${row.purpose}-fallback`}
                  className="adm-input"
                  value={value.fallbackModelId}
                  onChange={(e) => set(row.purpose, 'fallbackModelId', e.target.value)}
                  disabled={!value.modelId}
                >
                  <option value="">없음</option>
                  {options
                    .filter((m) => m.id !== value.modelId)
                    .map((m) => (
                      <option key={m.id} value={m.id}>
                        {optionLabel(m)}
                      </option>
                    ))}
                </select>
              </div>
              {(isExternalModel(value.modelId) || isExternalModel(value.fallbackModelId)) && (
                <p className="llm-route-external">
                  <span aria-hidden="true">▲</span> {row.purpose === 'chat' ? '질문과 티켓 내용' : '동기화한 기록의 글'} 이(가) 이 일을 위해 외부 서비스로 전송돼요.
                </p>
              )}
            </div>
          );
        })}
      </div>

      {message && (
        <div className={`adm-alert ${message.type}`} role={message.type === 'error' ? 'alert' : 'status'}>
          {message.text}
        </div>
      )}
    </div>
  );
}
