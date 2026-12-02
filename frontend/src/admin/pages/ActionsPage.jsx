import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, getErrorMessage } from '../../lib/api';
import FlowTabs from '../components/flows/FlowTabs';
import ActionsCard from '../components/actions/ActionsCard';
import AvailableActionsCard from '../components/actions/AvailableActionsCard';
import CustomActionsEditor from '../components/actions/CustomActionsEditor';

// ==========================================
// 관리자 > Flow & Action > Actions (/admin/flows/actions)
//   연결된 시스템이 제공하는 낱개 동작(action)을 한곳에서 관리한다.
//   아직 연결하지 않은 시스템의 action 도 목록으로 보여 준다 — flow 를 짜기 전에
//   "그 시스템으로 무엇을 할 수 있는지" 부터 알아야 하기 때문.
//   연결 자체(주소·인증·상태)는 Integrations 에서 설정한다.
// ==========================================
function matches(query, ...values) {
  if (!query) return true;
  return values.filter(Boolean).join(' ').toLowerCase().includes(query);
}

export default function ActionsPage() {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [query, setQuery] = useState('');
  const [onlyConnected, setOnlyConnected] = useState(false);

  const load = useCallback(() => {
    api
      .get('/admin/integrations')
      .then((res) => setData(res.data))
      .catch((err) => setError(getErrorMessage(err, '동작을 불러오지 못했어요.')));
  }, []);

  useEffect(load, [load]);

  const replaceIntegration = useCallback((saved) => {
    setData((prev) => (prev ? { ...prev, integrations: prev.integrations.map((i) => (i.id === saved.id ? saved : i)) } : prev));
  }, []);

  // 연결된 것 먼저, 그다음 아직 연결하지 않은 시스템
  const groups = useMemo(() => {
    if (!data) return [];
    const connected = [];
    const available = [];
    for (const connector of data.connectors) {
      const mine = data.integrations.filter((i) => i.type === connector.type);
      if (mine.length) mine.forEach((integration) => connected.push({ kind: 'connected', key: integration.id, connector, integration }));
      else available.push({ kind: 'available', key: `type:${connector.type}`, connector });
    }
    return [...connected, ...available];
  }, [data]);

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return groups.filter((group) => {
      if (onlyConnected && group.kind !== 'connected') return false;
      if (!q) return true;
      const name = group.kind === 'connected' ? group.integration.name : group.connector.label;
      if (matches(q, name, group.connector.label, group.connector.description)) return true;
      const actions = group.kind === 'connected' ? group.integration.actions : group.connector.actions;
      return (actions || []).some((a) => matches(q, a.name, a.label, a.description));
    });
  }, [groups, query, onlyConnected]);

  const totals = useMemo(() => {
    if (!data) return { on: 0, live: 0, waiting: 0, connections: 0 };
    let on = 0;
    let live = 0;
    for (const integration of data.integrations) {
      live += integration.actions.length;
      on += integration.actions.filter((a) => !integration.tools[a.name] || integration.tools[a.name].enabled !== false).length;
    }
    const connectedTypes = new Set(data.integrations.map((i) => i.type));
    const waiting = data.connectors.filter((c) => !connectedTypes.has(c.type)).reduce((sum, c) => sum + (c.actions || []).length, 0);
    return { on, live, waiting, connections: data.integrations.length };
  }, [data]);

  if (error && !data) {
    return (
      <div className="adm-page wide">
        <FlowTabs />
        <div className="adm-alert error">{error}</div>
      </div>
    );
  }
  if (!data) {
    return (
      <div className="adm-page wide">
        <FlowTabs />
        <p className="adm-help">불러오는 중…</p>
      </div>
    );
  }

  return (
    <div className="adm-page wide">
      <FlowTabs />

      <header className="adm-page-header">
        <div>
          <h2 className="adm-page-title">동작</h2>
          <p className="adm-page-desc">
            동작 하나는 해곰이 연결한 시스템에서 할 수 있는 일 하나예요. 티켓 조회, 요청 등록 같은 것.{' '}
            <Link to="/admin/flows" className="adm-link">
              플로우
            </Link>{' '}
            는 동작으로 만들어지고, 그곳 설정에 따라 해곰이 동작을 직접 부를 수도 있어요. 아직 연결하지 않은 시스템도 보여서 연결하면 무엇을 할 수 있는지 알 수 있어요. 주소, 인증 정보, 쓸 수 있는 사람은 여기서 관리해요:{' '}
            <Link to="/admin/integrations" className="adm-link">
              연결
            </Link>
            .
          </p>
        </div>
      </header>

      {error && <div className="adm-alert error">{error}</div>}

      {totals.connections === 0 && (
        <div className="adm-alert warning">
          아직 연결된 것이 없어서 이 동작들은 실행할 수 없어요. 아래는 각 시스템을 연결하면{' '}
          <em></em> 해곰이 할 수 있게 되는 일이에요.
        </div>
      )}

      <div className="skl-filters">
        <input type="search" className="skl-search" placeholder="동작 검색" value={query} onChange={(e) => setQuery(e.target.value)} />
        <label className="skl-check">
          <input type="checkbox" checked={onlyConnected} onChange={(e) => setOnlyConnected(e.target.checked)} />
          <span>연결한 시스템만</span>
        </label>
        <span className="adm-help">
          동작 {totals.live}개 중 {totals.on}개 켜짐 · 연결 {totals.connections}개
          {totals.waiting ? ` · 연결을 기다리는 ${totals.waiting}개` : ''}
        </span>
      </div>

      {visible.length === 0 && (
        <div className="adm-card">
          <div className="adm-empty">
            <strong>맞는 동작이 없어요</strong>
            <span>다른 말로 검색해 보세요{onlyConnected ? '. 또는 아직 연결하지 않은 시스템도 포함해 보세요' : ''}.</span>
          </div>
        </div>
      )}

      {visible.map((group) =>
        group.kind === 'connected' ? (
          <section key={group.key} className="act-group">
            <div className="int-section-head act-group-head">
              <span className="int-icon" aria-hidden="true">
                {group.connector.icon}
              </span>
              <div className="act-group-title">
                <h3 className="adm-card-title">{group.integration.name}</h3>
                <span className="adm-help">
                  {group.connector.label} · {group.integration.actions.length} 동작
                </span>
              </div>
              {!group.integration.enabled && <span className="adm-badge muted">연결 꺼짐</span>}
              <Link to={`/admin/integrations/${encodeURIComponent(group.integration.id)}`} className="adm-link">
                연결 설정 →
              </Link>
            </div>

            {!group.integration.enabled && (
              <div className="adm-alert warning">
                이 연결은 연결 설정에서 꺼져 있어서 동작이 해곰에게 전달되지 않아요. 이 동작을 쓰는 플로우는 실패해요.
              </div>
            )}

            {group.connector.customActions && <CustomActionsEditor integration={group.integration} onSaved={replaceIntegration} />}
            {/* REST 동작 목록이 바뀌면 편집 상태를 새로 시작 */}
            <ActionsCard
              key={group.integration.actions.map((a) => a.name).join('|')}
              integration={group.integration}
              onSaved={replaceIntegration}
            />
          </section>
        ) : (
          <section key={group.key} className="act-group">
            <div className="int-section-head act-group-head">
              <span className="int-icon" aria-hidden="true">
                {group.connector.icon}
              </span>
              <div className="act-group-title">
                <h3 className="adm-card-title">{group.connector.label}</h3>
                <span className="adm-help">
                  연결 안 됨 · 동작 {(group.connector.actions || []).length}개 사용 가능
                </span>
              </div>
              <span className="adm-badge neutral">연결 안 됨</span>
              <Link to={`/admin/integrations/new/${encodeURIComponent(group.connector.type)}`} className="adm-btn secondary small">
                연결 {group.connector.label}
              </Link>
            </div>
            <AvailableActionsCard connector={group.connector} />
          </section>
        )
      )}
    </div>
  );
}
