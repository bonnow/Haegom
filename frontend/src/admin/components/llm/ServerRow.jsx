import { useEffect, useState } from 'react';
import { api, getErrorMessage } from '../../../lib/api';
import { formatLatency, formatSize } from './llmFormat';

function StatusPill({ status }) {
  if (!status) return <span className="llm-status checking">확인하는 중…</span>;
  if (status.online) {
    return (
      <span className="llm-status online">
        <span aria-hidden="true">●</span> 온라인 · {status.summary} · {formatLatency(status.latencyMs)}
      </span>
    );
  }
  return (
    <span className="llm-status offline">
      <span aria-hidden="true">▲</span> 오프라인
    </span>
  );
}

// 모델 연결 한 줄: 상태, 사용 가능한/메모리 모델, (Ollama) 모델 내려받기
export default function ServerRow({ connection, provider, status, usedBy, onEdit, onDeleted, onRefresh }) {
  const [pullName, setPullName] = useState('');
  const [job, setJob] = useState(null);
  const [error, setError] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [showInstalled, setShowInstalled] = useState(false);

  const jobId = job && job.status === 'running' ? job.id : null;

  // 내려받기 진행률 폴링
  useEffect(() => {
    if (!jobId) return undefined;
    const timer = setInterval(() => {
      api
        .get(`/admin/llm/jobs/${jobId}`)
        .then((res) => {
          setJob(res.data);
          if (res.data.status === 'success') onRefresh();
        })
        .catch(() => {});
    }, 1000);
    return () => clearInterval(timer);
  }, [jobId, onRefresh]);

  async function handlePull(event) {
    event.preventDefault();
    setError('');
    try {
      const res = await api.post(`/admin/llm/connections/${encodeURIComponent(connection.id)}/pull`, { model: pullName.trim() });
      setJob(res.data);
    } catch (err) {
      setError(getErrorMessage(err, '다운로드를 시작하지 못했어요.'));
    }
  }

  async function handleDelete() {
    if (!confirmDelete) {
      setConfirmDelete(true);
      return;
    }
    setError('');
    try {
      await api.delete(`/admin/llm/connections/${encodeURIComponent(connection.id)}`);
      onDeleted(connection.id);
    } catch (err) {
      setError(getErrorMessage(err, '연결을 삭제하지 못했어요.'));
      setConfirmDelete(false);
    }
  }

  const percent = job && job.total ? Math.min(100, Math.round((job.completed / job.total) * 100)) : 0;
  const features = provider ? provider.features : {};
  const online = Boolean(status && status.online);
  const isOllama = connection.type === 'ollama';

  return (
    <li className="llm-server">
      <div className="llm-server-head">
        <div className="adm-list-main">
          <span className="llm-server-title">
            <strong>{connection.name}</strong>
            <span className="adm-badge neutral">{provider ? provider.label : connection.type}</span>
            {connection.external ? (
              <span className="adm-badge warning" title="질문이 회사 밖으로 전송돼요">
                외부
              </span>
            ) : (
              <span className="adm-badge muted">사내</span>
            )}
          </span>
          <span className="mono">
            {connection.baseUrl}
            {connection.apiVersion ? ` · api-version ${connection.apiVersion}` : ''}
          </span>
        </div>
        <StatusPill status={status} />
        <div className="adm-footer-right">
          <button type="button" className="adm-btn ghost small" onClick={onEdit}>
            수정
          </button>
          <button type="button" className="adm-btn danger small" onClick={handleDelete} disabled={usedBy > 0} title={usedBy > 0 ? '먼저 이 연결의 모델을 삭제하세요' : undefined}>
            {confirmDelete ? '확인' : '삭제'}
          </button>
        </div>
      </div>

      {status && !status.online && <p className="llm-server-error">{status.error}</p>}

      {online && (features.listModels || features.running) && (
        <div className="llm-server-meta">
          {features.listModels && (
            <button type="button" className="adm-inline-hint" onClick={() => setShowInstalled(!showInstalled)} aria-expanded={showInstalled}>
              {isOllama ? '설치된' : '쓸 수 있는'} 모델 {status.installed.length}개{' '}
              {showInstalled ? '▴' : '▾'}
            </button>
          )}
          {features.running && (
            <span className="adm-help">
              메모리에 올라온 모델: {status.running.length ? status.running.map((m) => m.name).join(', ') : '없음'}
            </span>
          )}
        </div>
      )}
      {online && !features.listModels && (
        <p className="adm-help llm-server-note">이 제공 업체는 API 키로 모델 목록을 알려 주지 않아요. 모델을 추가할 때 직접 입력하세요: {provider.modelLabel.toLowerCase()} </p>
      )}

      {showInstalled && online && (
        <ul className="llm-installed">
          {status.installed.map((m) => (
            <li key={m.name}>
              <span className="mono">{m.name}</span>
              <span className="adm-help">
                {isOllama
                  ? [m.parameterSize, m.quantization, formatSize(m.sizeBytes)].filter(Boolean).join(' · ')
                  : m.displayName || m.ownedBy || ''}
              </span>
            </li>
          ))}
        </ul>
      )}

      {online && features.pull && (
        <form className="llm-pull" onSubmit={handlePull}>
          <label className="adm-label" htmlFor={`pull-${connection.id}`}>
            모델 다운로드
          </label>
          <div className="llm-pull-row">
            <input
              id={`pull-${connection.id}`}
              className="adm-input mono"
              value={pullName}
              onChange={(e) => setPullName(e.target.value)}
              placeholder="예: llama3.1:8b 또는 snowflake-arctic-embed2"
              disabled={Boolean(jobId)}
            />
            <button type="submit" className="adm-btn secondary" disabled={!pullName.trim() || Boolean(jobId)}>
              {jobId ? '받는 중…' : '내려받기'}
            </button>
          </div>
          {job && (
            <div className="llm-pull-progress" role="status">
              {job.status === 'running' && (
                <>
                  <div className="llm-meter" aria-hidden="true">
                    <span style={{ width: `${percent}%` }} />
                  </div>
                  <span className="adm-help">
                    {job.model}: {job.phase || '시작하는 중'}
                    {job.total ? ` · ${percent}% / ${formatSize(job.total)}` : ''}
                  </span>
                </>
              )}
              {job.status === 'success' && <span className="adm-help">✓ {job.model} 다운로드했어요. 아래 모델에서 추가하세요.</span>}
              {job.status === 'error' && <span className="adm-field-error">{job.error}</span>}
            </div>
          )}
          <p className="adm-help">서버가 인터넷으로 Ollama 저장소(또는 사내 미러)에 닿을 수 있어야 해요.</p>
        </form>
      )}

      {error && (
        <div className="adm-alert error" role="alert">
          {error}
        </div>
      )}
    </li>
  );
}
