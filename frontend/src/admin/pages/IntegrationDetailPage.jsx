import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, getErrorMessage } from '../../lib/api';
import { Toggle } from '../components/ProviderEditor';
import ConnectionForm from '../components/integrations/ConnectionForm';
import StatusPill from '../components/integrations/StatusPill';
import { DataSyncCard, FieldMappingCard } from '../components/integrations/ServiceNowAssistantCards';
import { endpointOf, relativeTime } from '../components/integrations/integrationFormat';
import { ExternalAccessSummary, LeavesNetworkWarning } from '../components/integrations/LeavesNetworkNotice';

function AccessCard({ integration, onSaved }) {
  const [groups, setGroups] = useState(integration.allowedGroups.join('\n'));
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState(null);
  const saved = integration.allowedGroups.join('\n');
  const dirty = groups.split(/[\n,]/).map((g) => g.trim()).filter(Boolean).join('\n') !== saved;

  async function handleSave() {
    setBusy(true);
    setMessage(null);
    try {
      const res = await api.put(`/admin/integrations/${encodeURIComponent(integration.id)}`, { name: integration.name, allowedGroups: groups });
      onSaved(res.data);
      setGroups(res.data.allowedGroups.join('\n'));
      setMessage({ ok: true, text: res.data.allowedGroups.length ? '저장했어요. 이제 이 그룹만 쓸 수 있어요.' : '저장했어요. 이제 모두 쓸 수 있어요.' });
    } catch (err) {
      setMessage({ ok: false, text: getErrorMessage(err, '저장하지 못했어요.') });
    }
    setBusy(false);
  }

  return (
    <div className="adm-card">
      <div className="adm-card-header">
        <div>
          <h3 className="adm-card-title">쓸 수 있는 사람</h3>
          <p className="adm-card-desc">이 시스템의 동작을 특정 SSO 그룹 사람만 쓰게 제한해요. 비우면 로그인할 수 있는 모두가 써요.</p>
        </div>
        <button type="button" className="adm-btn primary" onClick={handleSave} disabled={!dirty || busy}>
          {busy ? '저장하는 중…' : '저장'}
        </button>
      </div>
      <label className="adm-label" htmlFor="int-groups">
        그룹 <span className="adm-optional">한 줄에 하나</span>
      </label>
      <textarea id="int-groups" className="adm-input int-groups" rows={3} value={groups} onChange={(e) => setGroups(e.target.value)} placeholder={'IT-Staff\nService-Desk'} />
      <p className="adm-help">이름은 로그인 시스템이 보내는 그룹 값과 같아야 해요 (로그인 참고). 대소문자는 구분하지 않아요.</p>
      {message && (
        <div className={message.ok ? 'adm-alert success' : 'adm-alert error'} role={message.ok ? 'status' : 'alert'}>
          {message.text}
        </div>
      )}
    </div>
  );
}

// 누구의 권한으로 읽는가 (docs/permissions.md)
// "통합 계정" 은 원본 시스템의 ACL 을 확인하지 않는다는 뜻이므로, 화면에서 분명히 말한다
function IdentityCard({ integration, onSaved }) {
  const current = integration.identity;
  const [mode, setMode] = useState(current.mode);
  const [fallback, setFallback] = useState(current.whenNoDelegated);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState(null);
  const dirty = mode !== current.mode || fallback !== current.whenNoDelegated;
  const onlyServiceAvailable = current.supported.length < 2;

  async function handleSave() {
    setBusy(true);
    setMessage(null);
    try {
      const res = await api.put(`/admin/integrations/${encodeURIComponent(integration.id)}`, {
        name: integration.name,
        authMode: mode,
        whenNoDelegated: fallback,
      });
      onSaved(res.data);
      setMessage({ ok: true, text: '저장했어요.' });
    } catch (err) {
      setMessage({ ok: false, text: getErrorMessage(err, '저장하지 못했어요.') });
    }
    setBusy(false);
  }

  return (
    <div className="adm-card">
      <div className="adm-card-header">
        <div>
          <h3 className="adm-card-title">누구의 권한으로</h3>
          <p className="adm-card-desc">
            사람들은 이 시스템에 직접 로그인했을 때 보이는 만큼만 봐야 해요. 해곰이 읽을 때 누구의 이름으로 읽을지 정해요.
          </p>
        </div>
        <button type="button" className="adm-btn primary" onClick={handleSave} disabled={!dirty || busy}>
          {busy ? '저장하는 중…' : '저장'}
        </button>
      </div>

      {mode === 'service' && (
        <div className="adm-alert warning" role="alert">
          <strong>이 연결은 원래 시스템의 권한을 확인하지 않아요.</strong> 모두 연동 계정으로 읽기 때문에, 이 연결을 쓸 수 있는 사람은 그 계정이 보는 것을 다 볼 수 있어요. 모두가 봐도 되는 자료에만 쓰세요.
        </div>
      )}

      <label className="adm-label" htmlFor="int-auth-mode">
        읽는 계정
      </label>
      <select id="int-auth-mode" className="adm-input" value={mode} onChange={(e) => setMode(e.target.value)}>
        {current.supported.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
      {onlyServiceAvailable && (
        <p className="adm-help">
          이 시스템은 아직 사람마다 따로 읽는 기능이 없어서 연동 계정만 쓸 수 있어요.
        </p>
      )}

      {mode !== 'service' && (
        <>
          <label className="adm-label" htmlFor="int-auth-fallback">
            본인 권한이 아직 없는 사람은
          </label>
          <select id="int-auth-fallback" className="adm-input" value={fallback} onChange={(e) => setFallback(e.target.value)}>
            <option value="hide">숨기고 연결하라고 안내 (추천)</option>
            <option value="service">대신 연동 계정으로 읽기</option>
          </select>
          <p className="adm-help">
            {fallback === 'hide'
              ? "연동 계정으로 읽은 내용은 그 사람에게 전달되지 않아요."
              : '주의: 연동 계정이 보는 것을 보게 되는데, 본인 권한보다 많을 수 있어요.'}
          </p>
        </>
      )}

      {message && (
        <div className={message.ok ? 'adm-alert success' : 'adm-alert error'} role={message.ok ? 'status' : 'alert'}>
          {message.text}
        </div>
      )}
    </div>
  );
}

// action 자체(직접 호출 여부·확인·직접 만든 REST action)는 Flow & Action 탭에서 관리한다.
// 여기서는 몇 개가 켜져 있는지만 보여 주고 링크로 보낸다.
function ActionsSummaryCard({ integration, connector }) {
  const total = integration.actions.length;
  const direct = integration.actions.filter((a) => {
    const state = integration.tools[a.name];
    return !state || state.enabled !== false;
  }).length;
  const unconfirmed = integration.actions.filter((a) => {
    const state = integration.tools[a.name] || { enabled: true, confirm: a.risk === 'write' };
    return a.risk === 'write' && state.enabled && !state.confirm;
  }).length;

  return (
    <div className="adm-card">
      <div className="adm-card-header">
        <div>
          <h3 className="adm-card-title">동작</h3>
          <p className="adm-card-desc">
            {total === 0
              ? `아직 동작 없음${connector.customActions ? ' — REST 동작을 직접 정의할 수 있어요.' : '.'}`
              : `동작 ${total}개 · 해곰이 직접 부를 수 있는 것 ${direct}개${unconfirmed ? ` · ${unconfirmed} change data without asking` : ''}.`}{' '}
            각 동작이 할 수 있는 일{connector.customActions ? ', 그리고 직접 정의한 REST 동작은' : ''} 해곰이 할 수 있는 일에서 관리해요.
          </p>
        </div>
        <Link className="adm-btn secondary" to="/admin/flows/actions">
          동작 관리 →
        </Link>
      </div>
    </div>
  );
}

// ==========================================
// 관리자 > Integrations > 연결 상세 (/admin/integrations/:id)
//   연결(주소·인증·상태·접근 그룹)만 다룬다
// ==========================================
export default function IntegrationDetailPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const [integration, setIntegration] = useState(null);
  const [connector, setConnector] = useState(null);
  const [siblings, setSiblings] = useState([]);
  const [loadError, setLoadError] = useState('');
  const [status, setStatus] = useState(null);
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState('');
  const [confirmRemove, setConfirmRemove] = useState(false);

  const checkStatus = useCallback(() => {
    setStatus(null);
    api
      .post(`/admin/integrations/${encodeURIComponent(id)}/test`)
      .then((res) => setStatus(res.data))
      .catch((err) => setStatus({ ok: false, error: getErrorMessage(err, '확인 실패') }));
  }, [id]);

  useEffect(() => {
    let cancelled = false;
    api
      .get('/admin/integrations')
      .then((res) => {
        if (cancelled) return;
        const found = res.data.integrations.find((i) => i.id === id);
        if (!found) {
          setLoadError('이 연결은 더 이상 없어요.');
          return;
        }
        setIntegration(found);
        setSiblings(res.data.integrations.filter((i) => i.type === found.type && i.id !== found.id));
        setConnector(res.data.connectors.find((c) => c.type === found.type));
        checkStatus();
      })
      .catch((err) => !cancelled && setLoadError(getErrorMessage(err, '연결을 불러오지 못했어요.')));
    return () => {
      cancelled = true;
    };
  }, [id, checkStatus]);

  if (loadError) {
    return (
      <div className="adm-page wide">
        <Link to="/admin/integrations" className="adm-back-link">
          ← 연결
        </Link>
        <div className="adm-alert error">{loadError}</div>
      </div>
    );
  }
  if (!integration || !connector) {
    return (
      <div className="adm-page wide">
        <p className="adm-help">불러오는 중…</p>
      </div>
    );
  }

  async function setEnabled(enabled) {
    setError('');
    try {
      const res = await api.put(`/admin/integrations/${encodeURIComponent(integration.id)}/enabled`, { enabled });
      setIntegration(res.data);
    } catch (err) {
      setError(getErrorMessage(err, '설정을 바꾸지 못했어요.'));
    }
  }

  async function makePrimary() {
    setError('');
    try {
      await api.put(`/admin/integrations/${encodeURIComponent(integration.id)}/primary`);
      setIntegration({ ...integration, primary: true });
    } catch (err) {
      setError(getErrorMessage(err, '설정을 바꾸지 못했어요.'));
    }
  }

  async function handleRemove() {
    if (!confirmRemove) {
      setConfirmRemove(true);
      return;
    }
    setError('');
    try {
      await api.delete(`/admin/integrations/${encodeURIComponent(integration.id)}`);
      navigate('/admin/integrations', { replace: true });
    } catch (err) {
      setError(getErrorMessage(err, '연결을 삭제하지 못했어요.'));
      setConfirmRemove(false);
    }
  }

  const isServiceNow = integration.type === 'servicenow';
  const leavesNetwork = Boolean(integration.externalAccess);

  return (
    <div className="adm-page wide">
      <header className="adm-page-header">
        <Link to="/admin/integrations" className="adm-back-link">
          ← 연결
        </Link>
        <div className="int-detail-head">
          <div className="adm-title-row">
            <span className="int-icon large" aria-hidden="true">
              {connector.icon}
            </span>
            <div>
              <div className="adm-title-row">
                <h2 className="adm-page-title">{integration.name}</h2>
                <span className="adm-badge neutral">{connector.label}</span>
              </div>
              <p className="adm-page-desc mono int-endpoint">{endpointOf(integration)}</p>
            </div>
          </div>
          <div className="int-detail-toggle">
            <Toggle
              id="int-enabled"
              checked={integration.enabled}
              onChange={setEnabled}
              label="해곰이 쓸 수 있음"
              description={integration.enabled ? '이 연결의 동작을 대화와 플로우에서 쓸 수 있어요.' : '이 연결의 동작이 해곰에게 숨겨지고 플로우는 실패해요.'}
            />
          </div>
        </div>
      </header>

      {error && (
        <div className="adm-alert error" role="alert">
          {error}
        </div>
      )}

      {leavesNetwork && <LeavesNetworkWarning />}

      <div className="adm-card">
        <div className="adm-card-header">
          <div>
            <h3 className="adm-card-title">연결</h3>
            <div className="int-status-line">
              <StatusPill status={status} />
            </div>
            <p className="adm-help">
              {integration.stats.calls
                ? `최근 7일 동안 동작 ${integration.stats.calls}회${integration.stats.errors ? `, ${integration.stats.errors} failed` : ''} · 마지막 ${relativeTime(integration.stats.lastAt)} · `
                : '최근 7일 동안 동작 없음 · '}
              <Link to={`/admin/integrations/activity?integrationId=${encodeURIComponent(integration.id)}`}>활동 보기</Link>
            </p>
          </div>
          {!editing && (
            <div className="adm-footer-right">
              <button type="button" className="adm-btn ghost" onClick={checkStatus}>
                다시 시험
              </button>
              <button type="button" className="adm-btn secondary" onClick={() => setEditing(true)}>
                연결 수정
              </button>
            </div>
          )}
        </div>
        {editing && (
          <ConnectionForm
            connector={connector}
            integration={integration}
            onSaved={(saved) => {
              setIntegration(saved);
              setEditing(false);
              checkStatus();
            }}
            onCancel={() => setEditing(false)}
          />
        )}
      </div>

      <ActionsSummaryCard integration={integration} connector={connector} />
      {leavesNetwork && <ExternalAccessSummary access={integration.externalAccess} />}
      <IdentityCard integration={integration} onSaved={setIntegration} />
      <AccessCard integration={integration} onSaved={setIntegration} />

      {isServiceNow && (
        <>
          <div className="int-section-head">
            <h3 className="adm-card-title">ServiceNow 티켓 도우미</h3>
            <p className="adm-card-desc">ServiceNow 양식의 AI 버튼이 지난 티켓을 참고해서 필드 값과 해결 메모를 제안해요.</p>
          </div>
          {integration.primary ? (
            <>
              <FieldMappingCard />
              <DataSyncCard />
            </>
          ) : (
            <div className="adm-card adm-notice">
              <span>
                티켓 도우미가 쓰는 연결: {siblings.find((s) => s.primary) ? <strong>{siblings.find((s) => s.primary).name}</strong> : '다른 연결'}.
              </span>
              <button type="button" className="adm-btn secondary" onClick={makePrimary}>
                이 연결로 바꾸기
              </button>
            </div>
          )}
        </>
      )}

      <div className="adm-card int-danger">
        <div>
          <h3 className="adm-card-title">연결 삭제</h3>
          <p className="adm-card-desc">
            저장된 인증 정보와 동작 설정을 지워요. 다음 시스템 자체는 아무것도 바뀌지 않아요: {connector.label} 
            {isServiceNow && integration.primary ? ' 다른 ServiceNow 연결이 생기기 전까지 ServiceNow 티켓 도우미가 멈춰요.' : ''}
          </p>
        </div>
        <div className="adm-footer-right">
          {confirmRemove && (
            <button type="button" className="adm-btn ghost" onClick={() => setConfirmRemove(false)}>
              그대로 두기
            </button>
          )}
          <button type="button" className="adm-btn danger" onClick={handleRemove}>
            {confirmRemove ? `네, ${integration.name} 삭제` : '삭제'}
          </button>
        </div>
      </div>
    </div>
  );
}
