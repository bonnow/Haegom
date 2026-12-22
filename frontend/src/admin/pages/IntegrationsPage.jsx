import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api, getErrorMessage } from '../../lib/api';
import IntegrationsTabs from '../components/integrations/IntegrationsTabs';
import StatusPill from '../components/integrations/StatusPill';
import { endpointOf, relativeTime, toolCounts } from '../components/integrations/integrationFormat';

export function ModelNotice({ chatModels }) {
  if (!chatModels) return null;
  if (chatModels.length === 0) {
    return (
      <div className="adm-alert error" role="alert">
        해곰의 답변에 쓸 모델을 고르지 않아서 해곰이 아직 이 시스템들을 쓸 수 없어요.{' '}
        <Link to="/admin/models">AI 모델에서 고르기</Link>.
      </div>
    );
  }
  const primary = chatModels[0];
  if (!primary.external) return null;
  return (
    <div className="adm-alert warning">
      <strong>동작 결과가 회사 밖으로 나가요.</strong> 답변을 만드는 모델: {primary.displayName} , 위치: {primary.connectionName}(외부 서비스). 해곰이 찾아본 티켓 내용, 일정 등의 데이터가 그곳으로 전송돼요. <Link to="/admin/models">모델 바꾸기</Link>
    </div>
  );
}

// ==========================================
// 관리자 > Integrations (연결 목록 + 추가할 시스템)
// ==========================================
export default function IntegrationsPage() {
  const navigate = useNavigate();
  const [data, setData] = useState(null);
  const [loadError, setLoadError] = useState('');
  const [statusById, setStatusById] = useState({});

  useEffect(() => {
    let cancelled = false;
    api
      .get('/admin/integrations')
      .then((res) => {
        if (cancelled) return;
        setData(res.data);
        res.data.integrations.forEach((integration) => {
          api
            .post(`/admin/integrations/${encodeURIComponent(integration.id)}/test`)
            .then((r) => !cancelled && setStatusById((prev) => ({ ...prev, [integration.id]: r.data })))
            .catch((err) => !cancelled && setStatusById((prev) => ({ ...prev, [integration.id]: { ok: false, error: getErrorMessage(err, '확인 실패') } })));
        });
      })
      .catch((err) => !cancelled && setLoadError(getErrorMessage(err, '연결을 불러오지 못했어요.')));
    return () => {
      cancelled = true;
    };
  }, []);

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

  const connectorOf = (type) => data.connectors.find((c) => c.type === type) || { label: type, icon: '🔧' };

  return (
    <div className="adm-page wide">
      <header className="adm-page-header">
        <h2 className="adm-page-title">모든 연결</h2>
        <p className="adm-page-desc">
          회사에서 이미 쓰는 시스템을 연결하세요. 해곰이 직원 대신 찾아보고 일을 처리하고, 무언가를 바꾸기 전에는 먼저 확인을 받아요.
        </p>
      </header>

      <IntegrationsTabs />
      <ModelNotice chatModels={data.chatModels} />

      <div className="adm-card">
        <div className="adm-card-header">
          <div>
            <h3 className="adm-card-title">연결한 시스템</h3>
            <p className="adm-card-desc">인증 정보는 이 서버에 암호화해서 저장해요. 각 시스템이 할 수 있는 일은 해곰이 할 수 있는 일 › 동작에서 정해요.</p>
          </div>
        </div>

        {data.integrations.length === 0 ? (
          <div className="adm-empty">
            <strong>아직 연결된 것이 없어요</strong>
            <span>아래에서 시스템을 골라 첫 연결을 만들어 보세요.</span>
          </div>
        ) : (
          <ul className="int-list">
            {data.integrations.map((integration) => {
              const connector = connectorOf(integration.type);
              const counts = toolCounts(integration);
              const status = statusById[integration.id];
              return (
                <li key={integration.id}>
                  <Link to={`/admin/integrations/${encodeURIComponent(integration.id)}`} className="int-row">
                    <span className="int-icon" aria-hidden="true">
                      {connector.icon}
                    </span>
                    <span className="int-row-main">
                      <span className="int-row-title">
                        <strong>{integration.name}</strong>
                        <span className="adm-badge neutral">{connector.label}</span>
                        {!integration.enabled && <span className="adm-badge muted">해곰에게 꺼짐</span>}
                        {integration.allowedGroups.length > 0 && <span className="adm-badge neutral">일부 그룹만</span>}
                        {integration.primary && integration.type === 'servicenow' && <span className="adm-badge success">티켓 도우미</span>}
                        {/* 밖으로 나가는 연결은 목록에서부터 다르게 보여야 한다 */}
                        {connector.leavesNetwork && <span className="int-leaves-badge">🌐 회사 밖으로 나감</span>}
                      </span>
                      <span className="int-row-sub mono">{endpointOf(integration)}</span>
                    </span>
                    <span className="int-row-meta">
                      <span>
                        {counts.enabled} / {counts.total} 개 동작 켜짐{counts.confirm ? ` · ${counts.confirm} ask first` : ''}
                      </span>
                      <span className="adm-help">
                        {integration.stats.calls
                          ? `7일 동안 ${integration.stats.calls}회${integration.stats.errors ? ` · 실패 ${integration.stats.errors}회` : ''} · 마지막 ${relativeTime(integration.stats.lastAt)}`
                          : '최근 7일 동안 쓰지 않음'}
                      </span>
                    </span>
                    <span className="int-row-status">
                      <StatusPill status={status} compact />
                    </span>
                    <span className="int-row-chevron" aria-hidden="true">
                      ›
                    </span>
                  </Link>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      <div className="adm-card">
        <div className="adm-card-header">
          <div>
            <h3 className="adm-card-title">시스템 추가</h3>
            <p className="adm-card-desc">같은 종류의 시스템을 여러 번 연결할 수 있어요. 예: Jira 사이트 두 개, 팀마다 Teams 채널 하나.</p>
          </div>
        </div>
        <div className="int-catalog">
          {data.connectors.map((connector) => (
            <button key={connector.type} type="button" className="int-catalog-item" onClick={() => navigate(`/admin/integrations/new/${connector.type}`)}>
              <span className="int-icon" aria-hidden="true">
                {connector.icon}
              </span>
              <span className="int-catalog-text">
                <span className="int-category">{connector.category}</span>
                <strong>{connector.label}</strong>
                <span>{connector.description}</span>
                {connector.leavesNetwork && <span className="int-leaves-badge">🌐 회사 밖으로 나감</span>}
              </span>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
