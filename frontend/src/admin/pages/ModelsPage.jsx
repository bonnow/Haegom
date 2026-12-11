import { Fragment, useCallback, useEffect, useState } from 'react';
import { api, getErrorMessage } from '../../lib/api';
import ModelsTabs from '../components/llm/ModelsTabs';
import RoutingCard from '../components/llm/RoutingCard';
import RoutingModeCard from '../components/llm/RoutingModeCard';
import ServerRow from '../components/llm/ServerRow';
import ServerEditor from '../components/llm/ServerEditor';
import ModelEditor from '../components/llm/ModelEditor';
import TryModel from '../components/llm/TryModel';
import { CAPABILITY_LABELS, formatPrice } from '../components/llm/llmFormat';

// ==========================================
// 관리자 > AI Models
// ==========================================
export default function ModelsPage() {
  const [data, setData] = useState(null);
  const [loadError, setLoadError] = useState('');
  const [statusById, setStatusById] = useState({});
  const [serverEditor, setServerEditor] = useState(null); // null | { connection }
  const [modelEditor, setModelEditor] = useState(null); // null | { model }
  const [tryModelId, setTryModelId] = useState(null);
  const [rowError, setRowError] = useState('');
  const [confirmRemove, setConfirmRemove] = useState(null);

  const refreshStatus = useCallback((connections) => {
    connections.forEach((connection) => {
      setStatusById((prev) => ({ ...prev, [connection.id]: undefined }));
      api
        .get(`/admin/llm/connections/${encodeURIComponent(connection.id)}/status`)
        .then((res) => setStatusById((prev) => ({ ...prev, [connection.id]: res.data })))
        .catch(() => setStatusById((prev) => ({ ...prev, [connection.id]: { online: false, error: '상태 확인 실패', installed: [], running: [] } })));
    });
  }, []);

  useEffect(() => {
    let cancelled = false;
    api
      .get('/admin/llm')
      .then((res) => {
        if (cancelled) return;
        setData(res.data);
        refreshStatus(res.data.connections);
      })
      .catch((err) => {
        if (!cancelled) setLoadError(getErrorMessage(err, 'AI 모델 설정을 불러오지 못했어요.'));
      });
    return () => {
      cancelled = true;
    };
  }, [refreshStatus]);

  const refreshOne = useCallback(
    (connectionId) => {
      if (data) refreshStatus(data.connections.filter((c) => c.id === connectionId));
    },
    [data, refreshStatus]
  );

  if (loadError) {
    return (
      <div className="adm-page wide">
        <div className="adm-alert error">{loadError}</div>
      </div>
    );
  }
  if (!data) {
    return (
      <div className="adm-page wide">
        <p className="adm-help">불러오는 중…</p>
      </div>
    );
  }

  const connectionOf = (id) => data.connections.find((c) => c.id === id) || { id, name: id, type: '' };
  const providerOf = (type) => data.providers.find((p) => p.type === type);
  const routeLabels = (modelId) => {
    const labels = [];
    if (data.routes.chat.modelId === modelId) labels.push('답변 기본');
    if (data.routes.chat.fallbackModelId === modelId) labels.push('답변 예비');
    if (data.routes.embedding.modelId === modelId) labels.push('임베딩 기본');
    if (data.routes.embedding.fallbackModelId === modelId) labels.push('임베딩 예비');
    return labels;
  };

  function upsert(list, item) {
    return list.some((x) => x.id === item.id) ? list.map((x) => (x.id === item.id ? item : x)) : [...list, item];
  }

  function handleServerSaved(connection) {
    const connections = upsert(data.connections, connection);
    setData({ ...data, connections, legacy: null });
    setServerEditor(null);
    refreshStatus([connection]);
  }

  function handleModelSaved(model) {
    setData({ ...data, models: upsert(data.models, model), legacy: null });
    setModelEditor(null);
  }

  async function handleRemoveModel(model) {
    if (confirmRemove !== model.id) {
      setConfirmRemove(model.id);
      return;
    }
    setRowError('');
    try {
      await api.delete(`/admin/llm/models/${encodeURIComponent(model.id)}`);
      setData({ ...data, models: data.models.filter((m) => m.id !== model.id) });
    } catch (err) {
      setRowError(getErrorMessage(err, '모델을 삭제하지 못했어요.'));
    }
    setConfirmRemove(null);
  }

  const autoRouting = !data.routing || data.routing.mode !== 'fixed';
  // 해곰이 고르는 설치에서는 기본 모델이 없어도 된다
  const chatRouteMissing = !autoRouting && !data.routes.chat.modelId && !data.legacy;

  return (
    <div className="adm-page wide">
      <header className="adm-page-header">
        <h2 className="adm-page-title">모델 · 맡길 일</h2>
        <p className="adm-page-desc">
          해곰은 기본으로 내장 Ollama 서버에서 돌아가요. Ollama 서버를 더 연결하거나 외부 서비스(OpenAI 호환 API, Anthropic Claude, Google Gemini, Azure OpenAI)를 연결하세요. 답변은 기본으로 해곰이 질문마다 골라요.
        </p>
      </header>

      <ModelsTabs />

      {data.legacy && data.legacy.provider !== 'ollama' && (
        <div className="adm-alert warning">
          지금 답변에 쓰는 설정: {data.legacy.provider} config.json 의 설정 ({data.legacy.model}). 여기에 연결을 추가하면 바로 이 화면의 설정으로 바뀌니, 추가한 뒤 답변 모델을 골라 주세요.
        </div>
      )}
      {chatRouteMissing && (
        <div className="adm-alert error" role="alert">
          해곰의 답변에 쓸 모델을 고르지 않아서 해곰이 답할 수 없어요. 아래에서 고르세요.
        </div>
      )}

      <RoutingModeCard routing={data.routing} planner={data.planner} onSaved={(routing, planner) => setData({ ...data, routing, planner: planner || data.planner })} />

      <RoutingCard
        routes={data.routes}
        models={data.models}
        connections={data.connections}
        onSaved={(routes) => setData({ ...data, routes })}
      />

      <div className="adm-card">
        <div className="adm-card-header">
          <div>
            <h3 className="adm-card-title">모델</h3>
            <p className="adm-card-desc">해곰이 쓸 수 있는 모델이에요. 여기서 지워도 연결에서 삭제되지는 않아요.</p>
          </div>
          {!modelEditor && (
            <button type="button" className="adm-btn secondary" onClick={() => setModelEditor({ model: null })} disabled={data.connections.length === 0}>
              모델 추가
            </button>
          )}
        </div>

        {modelEditor && (
          <ModelEditor
            key={modelEditor.model ? modelEditor.model.id : 'new'}
            model={modelEditor.model}
            models={data.models}
            connections={data.connections}
            providers={data.providers}
            statusById={statusById}
            onSaved={handleModelSaved}
            onCancel={() => setModelEditor(null)}
          />
        )}

        {data.models.length === 0 ? (
          <div className="adm-empty">
            <strong>아직 모델이 없어요</strong>
            <span>연결 중 하나에서 모델을 추가하세요.</span>
          </div>
        ) : (
          <div className="adm-table-wrap">
            <table className="adm-table">
              <thead>
                <tr>
                  <th scope="col">모델</th>
                  <th scope="col">연결</th>
                  <th scope="col">쓰임새</th>
                  <th scope="col" className="num">
                    가격 / 100만 토큰
                  </th>
                  <th scope="col">사용 가능</th>
                  <th scope="col">
                    <span className="wg-sr-only">동작</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {data.models.map((model) => {
                  const status = statusById[model.connectionId];
                  const connection = connectionOf(model.connectionId);
                  const provider = providerOf(connection.type);
                  const listable = Boolean(provider && provider.features.listModels);
                  const isOllama = connection.type === 'ollama';
                  const installed =
                    status && status.online && listable
                      ? status.installed.some((m) => m.name === model.model || m.name === `${model.model}:latest`)
                      : null;
                  const labels = routeLabels(model.id);
                  return (
                    <Fragment key={model.id}>
                      <tr>
                        <td>
                          <strong>{model.displayName}</strong>
                          <span className="adm-table-sub mono">{model.model}</span>
                        </td>
                        <td>
                          {connection.name}
                          <span className="adm-table-sub">
                            {provider ? provider.label : connection.type}
                            {connection.external && <span className="adm-badge warning llm-inline-badge">외부</span>}
                          </span>
                        </td>
                        <td>
                          <div className="llm-badges">
                            {model.capabilities.map((c) => (
                              <span key={c} className="adm-badge neutral">
                                {CAPABILITY_LABELS[c]}
                              </span>
                            ))}
                          </div>
                          {labels.length > 0 && <span className="adm-table-sub">{labels.join(' · ')}</span>}
                        </td>
                        <td className="num">
                          {model.pricing ? (
                            <>
                              {formatPrice(model.pricing.inputPerMillion)} 입력
                              <span className="adm-table-sub">{formatPrice(model.pricing.outputPerMillion)} 출력</span>
                            </>
                          ) : (
                            <span className="adm-help" title="정한 가격 없음 — 사용량에 이 모델의 비용이 보이지 않아요">
                              —
                            </span>
                          )}
                        </td>
                        <td>
                          {installed === null && <span className="adm-help">{status && !status.online ? '오프라인' : '—'}</span>}
                          {installed === true && <span className="llm-status online">✓ {isOllama ? '설치됨' : '목록에 있음'}</span>}
                          {installed === false && isOllama && <span className="llm-status offline">▲ 설치 안 됨</span>}
                          {installed === false && !isOllama && (
                            <span className="adm-help" title="모델 목록에 이 이름이 없어요. 별칭이나 미세 조정 모델은 그래도 될 수 있으니 시험해 보세요.">
                              목록에 없음
                            </span>
                          )}
                        </td>
                        <td className="adm-table-actions">
                          <button type="button" className="adm-btn ghost small" onClick={() => setTryModelId(tryModelId === model.id ? null : model.id)}>
                            시험
                          </button>
                          <button type="button" className="adm-btn ghost small" onClick={() => setModelEditor({ model })}>
                            수정
                          </button>
                          <button
                            type="button"
                            className="adm-btn danger small"
                            onClick={() => handleRemoveModel(model)}
                            disabled={labels.length > 0}
                            title={labels.length > 0 ? '먼저 이 모델이 맡은 일에 다른 모델을 고르세요' : undefined}
                          >
                            {confirmRemove === model.id ? '확인' : '삭제'}
                          </button>
                        </td>
                      </tr>
                      {tryModelId === model.id && (
                        <tr className="llm-try-row-wrap">
                          <td colSpan={6}>
                            <TryModel model={model} onClose={() => setTryModelId(null)} />
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        {rowError && (
          <div className="adm-alert error" role="alert">
            {rowError}
          </div>
        )}
      </div>

      <div className="adm-card">
        <div className="adm-card-header">
          <div>
            <h3 className="adm-card-title">연결</h3>
            <p className="adm-card-desc">
              모델이 돌아가는 곳: 회사 네트워크의 Ollama 서버, 또는 API 키로 쓰는 외부 AI 서비스.
            </p>
          </div>
          <div className="adm-footer-right">
            <button type="button" className="adm-btn ghost" onClick={() => refreshStatus(data.connections)}>
              상태 새로 고침
            </button>
            {!serverEditor && (
              <button type="button" className="adm-btn secondary" onClick={() => setServerEditor({ connection: null })}>
                연결 추가
              </button>
            )}
          </div>
        </div>

        {serverEditor && (
          <ServerEditor
            key={serverEditor.connection ? serverEditor.connection.id : 'new'}
            connection={serverEditor.connection}
            providers={data.providers}
            onSaved={handleServerSaved}
            onCancel={() => setServerEditor(null)}
          />
        )}

        {data.connections.length === 0 ? (
          <div className="adm-empty">
            <strong>아직 연결이 없어요</strong>
            <span>내장 Ollama 서버(http://127.0.0.1:11434), 다른 Ollama 컴퓨터, 또는 외부 AI 서비스를 추가하세요.</span>
          </div>
        ) : (
          <ul className="llm-servers">
            {data.connections.map((connection) => (
              <ServerRow
                key={connection.id}
                connection={connection}
                provider={providerOf(connection.type)}
                status={statusById[connection.id]}
                usedBy={data.models.filter((m) => m.connectionId === connection.id).length}
                onEdit={() => setServerEditor({ connection })}
                onDeleted={(id) => setData({ ...data, connections: data.connections.filter((c) => c.id !== id) })}
                onRefresh={() => refreshOne(connection.id)}
              />
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
