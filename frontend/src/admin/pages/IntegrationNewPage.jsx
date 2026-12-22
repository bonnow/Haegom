import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, getErrorMessage } from '../../lib/api';
import ConnectionForm from '../components/integrations/ConnectionForm';
import { LeavesNetworkWarning } from '../components/integrations/LeavesNetworkNotice';

// ==========================================
// 관리자 > Integrations > 새 연결 (/admin/integrations/new/:type)
// ==========================================
export default function IntegrationNewPage() {
  const { type } = useParams();
  const navigate = useNavigate();
  const [connector, setConnector] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let cancelled = false;
    api
      .get('/admin/integrations')
      .then((res) => {
        if (cancelled) return;
        const found = res.data.connectors.find((c) => c.type === type);
        if (found) setConnector(found);
        else setError('지원하지 않는 종류의 시스템이에요.');
      })
      .catch((err) => !cancelled && setError(getErrorMessage(err, '연결을 불러오지 못했어요.')));
    return () => {
      cancelled = true;
    };
  }, [type]);

  return (
    <div className="adm-page">
      <header className="adm-page-header">
        <Link to="/admin/integrations" className="adm-back-link">
          ← 연결
        </Link>
        {connector && (
          <div className="adm-title-row">
            <span className="int-icon large" aria-hidden="true">
              {connector.icon}
            </span>
            <h2 className="adm-page-title">연결 {connector.label}</h2>
          </div>
        )}
        {connector && <p className="adm-page-desc">{connector.description}</p>}
      </header>

      {error && <div className="adm-alert error">{error}</div>}
      {connector && connector.leavesNetwork && <LeavesNetworkWarning />}
      {!connector && !error && <p className="adm-help">불러오는 중…</p>}

      {connector && (
        <div className="adm-card">
          {connector.docsHint && (
            <div className="int-hint">
              <strong>시작하기 전에</strong>
              <p>{connector.docsHint}</p>
            </div>
          )}
          <ConnectionForm
            connector={connector}
            integration={null}
            onSaved={(saved) => navigate(`/admin/integrations/${encodeURIComponent(saved.id)}`, { replace: true })}
            onCancel={() => navigate('/admin/integrations')}
          />
          {connector.actions.length > 0 && (
            <div className="int-preview-tools">
              <span className="adm-section-title">연결하면 해곰이 할 수 있는 일</span>
              <ul className="int-tool-preview">
                {connector.actions.map((action) => (
                  <li key={action.name}>
                    <span className={action.risk === 'write' ? 'int-risk write' : 'int-risk read'}>{action.risk === 'write' ? '변경' : '읽기'}</span>
                    {action.label}
                  </li>
                ))}
              </ul>
              <p className="adm-help">연결한 뒤에 동작을 끄거나 확인을 받게 할 수 있어요 (해곰이 할 수 있는 일 › 동작). 데이터를 바꾸는 동작은 기본으로 사람에게 먼저 물어요.</p>
            </div>
          )}
          {connector.customActions && (
            <p className="adm-help int-preview-tools">연결한 뒤에 해곰이 할 수 있는 일 › 동작에서 동작(API 호출)을 정의해요.</p>
          )}
        </div>
      )}
    </div>
  );
}
