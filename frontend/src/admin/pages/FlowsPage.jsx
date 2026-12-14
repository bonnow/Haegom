import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api, getErrorMessage } from '../../lib/api';
import { integrationIcon } from '../../chat/integrationIcons';
import FlowTabs from '../components/flows/FlowTabs';
import { SOURCE_BADGE, STATUS_BADGE, groupByIntegration, relativeTime, flowIcon } from '../components/flows/flowFormat';

const TOOL_MODE_COPY = {
  skills: { label: '플로우만', desc: '해곰이 아래 플로우만 실행할 수 있어요. 가장 예측하기 쉬워요. 플로우가 흔한 요청을 다 다루게 되면 추천해요.' },
  both: { label: '플로우와 동작', desc: '해곰이 플로우를 먼저 쓰고, 맞는 플로우가 없으면 동작 하나를 직접 부를 수도 있어요.' },
  actions: { label: '동작만', desc: '예전 방식: 해곰이 동작을 직접 골라요. 플로우는 제공되지 않아요.' },
};

function FlowRow({ flow, onToggle, busy }) {
  const status = STATUS_BADGE[flow.status] || STATUS_BADGE.draft;
  const source = SOURCE_BADGE[flow.source] || SOURCE_BADGE.custom;
  const stats = flow.runStats || {};
  return (
    <li>
      <div className="skl-row">
        <Link to={`/admin/flows/${encodeURIComponent(flow.id)}`} className="skl-row-main">
          <span className="int-icon" aria-hidden="true">
            {flowIcon(flow)}
          </span>
          <span className="skl-row-text">
            <span className="skl-row-title">
              <strong>{flow.label}</strong>
              <span className={`adm-badge ${source.tone}`}>{source.label}</span>
              {flow.status === 'draft' && <span className="adm-badge neutral">초안</span>}
              {flow.trigger && flow.trigger.mode === 'schedule' && (
                <span className="adm-badge info" title={flow.triggerLabel}>
                  ⏰ {flow.triggerLabel || '예약됨'}
                </span>
              )}
              {!flow.ready && <span className="adm-badge warning">{flow.moduleOff ? '모듈 꺼짐' : '연결 필요'}</span>}
              {flow.originUpdated && <span className="adm-badge warning">원본 업데이트됨</span>}
            </span>
            <span className="skl-row-desc">{flow.description || '설명 없음 — 해곰이 언제 써야 할지 알려면 설명이 필요해요.'}</span>
            <span className="adm-help">
              {flow.stepCount} 단계 · {flow.inputCount} 입력 · v{flow.version}
            </span>
          </span>
        </Link>

        <span className="skl-row-stats">
          <strong>{stats.total || 0}</strong>
          <span className="adm-help">회 실행 / 7일</span>
          {stats.total > 0 && (
            <span className="adm-help">
              {stats.errors ? `실패 ${stats.errors} · ` : ''}
              {stats.declined ? `취소 ${stats.declined} · ` : ''}
              마지막 {relativeTime(stats.lastAt)}
            </span>
          )}
        </span>

        <label className="skl-toggle" title={flow.status === 'published' ? '켜짐 — 해곰이 실행할 수 있어요' : '꺼짐'}>
          <input
            type="checkbox"
            checked={flow.status === 'published'}
            disabled={busy}
            onChange={(e) => onToggle(flow, e.target.checked ? 'published' : 'disabled')}
          />
          <span aria-hidden="true" />
          <span className="skl-toggle-text">{status.label}</span>
        </label>
      </div>
    </li>
  );
}

// ==========================================
// Admin > Flow & Action > Flows — the list, grouped by connection
// ==========================================
export default function FlowsPage() {
  const navigate = useNavigate();
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [filter, setFilter] = useState('all');
  const [query, setQuery] = useState('');

  const load = useCallback(() => {
    api
      .get('/admin/skills')
      .then((res) => setData(res.data))
      .catch((err) => setError(getErrorMessage(err, '플로우를 불러오지 못했어요.')));
  }, []);

  useEffect(load, [load]);

  // 연결하지 않은 시스템(ServiceNow · Jira …)의 플로우는 목록에 늘어놓지 않는다 — 아래 "연결하면 바로 쓸 수 있어요" 에 이미 나온다.
  //   어느 사무실에나 있는 일(메일 · 일정)은 연결 전에도 보여 준다: 무엇을 할 수 있는지 알아야 연결한다.
  const shown = useMemo(() => {
    const skills = (data && data.skills) || [];
    return skills.filter((s) => {
      const first = (s.integrationRefs || [])[0];
      return !first || first.connected || String(first.ref).startsWith('kind:');
    });
  }, [data]);

  const flows = useMemo(() => {
    if (!data) return [];
    const q = query.trim().toLowerCase();
    return shown.filter((s) => {
      if (filter !== 'all' && s.status !== filter) return false;
      if (!q) return true;
      return `${s.label} ${s.description} ${s.id}`.toLowerCase().includes(q);
    });
  }, [data, shown, filter, query]);

  const groups = useMemo(() => groupByIntegration(flows), [flows]);

  const counts = useMemo(() => {
    const all = shown;
    return {
      all: all.length,
      published: all.filter((s) => s.status === 'published').length,
      draft: all.filter((s) => s.status === 'draft').length,
      disabled: all.filter((s) => s.status === 'disabled').length,
    };
  }, [shown]);

  const toggle = async (flow, status) => {
    setBusy(true);
    try {
      await api.put(`/admin/skills/${encodeURIComponent(flow.id)}/status`, { status });
      load();
    } catch (err) {
      setError(getErrorMessage(err, '상태를 바꾸지 못했어요.'));
    }
    setBusy(false);
  };

  const changeToolMode = async (toolMode) => {
    setBusy(true);
    try {
      await api.put('/admin/integrations/agent', { toolMode });
      setData((prev) => ({ ...prev, agent: { ...prev.agent, toolMode } }));
    } catch (err) {
      setError(getErrorMessage(err, '설정을 저장하지 못했어요.'));
    }
    setBusy(false);
  };

  const create = async () => {
    setBusy(true);
    try {
      const res = await api.post('/admin/skills', { label: '새 플로우', description: '' });
      navigate(`/admin/flows/${encodeURIComponent(res.data.id)}`);
    } catch (err) {
      setError(getErrorMessage(err, '플로우를 만들지 못했어요.'));
      setBusy(false);
    }
  };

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
        <div className="skl-header">
          <div>
            <h2 className="adm-page-title">플로우</h2>
            <p className="adm-page-desc">
              플로우 하나는 해곰이 직원을 위해 할 수 있는 일 하나예요. 단계의 순서, 만들어지는 기록, 사람에게 확인받는 지점이 정해져 있어요. 해곰은 플로우를 고르고, 이 서버가 여기 정한 대로 단계를 실행해요. 각 단계는 연결한 시스템의{' '}
              <Link to="/admin/flows/actions" className="adm-link">
                동작
              </Link>{' '}
              이에요.
            </p>
          </div>
          <button type="button" className="adm-btn primary" onClick={create} disabled={busy}>
            새 플로우
          </button>
        </div>
      </header>

      {error && <div className="adm-alert error">{error}</div>}

      <div className="adm-card">
        <div className="adm-card-header">
          <div>
            <h3 className="adm-card-title">해곰이 쓸 수 있는 것</h3>
            <p className="adm-card-desc">플로우가 있으면 해곰이 순서를 지어내지 않아요. 플로우를 고르고 입력만 채워요.</p>
          </div>
        </div>
        <div className="skl-modes">
          {['skills', 'both', 'actions'].map((mode) => (
            <label key={mode} className={`skl-mode ${data.agent.toolMode === mode ? 'active' : ''}`}>
              <input type="radio" name="toolMode" value={mode} checked={data.agent.toolMode === mode} disabled={busy} onChange={() => changeToolMode(mode)} />
              <span>
                <strong>{TOOL_MODE_COPY[mode].label}</strong>
                <span className="adm-help">{TOOL_MODE_COPY[mode].desc}</span>
              </span>
            </label>
          ))}
        </div>
      </div>

      <div className="skl-filters">
        <input type="search" className="skl-search" placeholder="플로우 검색" value={query} onChange={(e) => setQuery(e.target.value)} />
        <div className="skl-tabs" role="tablist">
          {[
            ['all', `전체 ${counts.all}`],
            ['published', `켜짐 ${counts.published}`],
            ['draft', `초안 ${counts.draft}`],
            ['disabled', `꺼짐 ${counts.disabled}`],
          ].map(([value, label]) => (
            <button key={value} type="button" role="tab" aria-selected={filter === value} className={filter === value ? 'active' : ''} onClick={() => setFilter(value)}>
              {label}
            </button>
          ))}
        </div>
      </div>

      {groups.length === 0 && (
        <div className="adm-card">
          <div className="adm-empty">
            <strong>맞는 플로우가 없어요</strong>
            <span>다른 말로 검색하거나 새로 만들어 보세요.</span>
          </div>
        </div>
      )}

      {groups.map((group) => (
        <div className="adm-card" key={group.key}>
          <div className="adm-card-header">
            <div className="skl-group-title">
              <span className="int-icon small" aria-hidden="true">
                {integrationIcon(group.type)}
              </span>
              <h3 className="adm-card-title">{group.name}</h3>
              <span className="adm-help">
                {group.flows.length} 플로우
              </span>
              {group.connected ? (
                <span className="adm-badge success">연결됨</span>
              ) : (
                <span className="adm-badge warning">연결 안 됨</span>
              )}
            </div>
            {group.type && (
              <Link to="/admin/flows/actions" className="adm-link">
                동작 보기 →
              </Link>
            )}
          </div>
          <ul className="skl-list">
            {group.flows.map((flow) => (
              <FlowRow key={flow.id} flow={flow} onToggle={toggle} busy={busy} />
            ))}
          </ul>
        </div>
      ))}

      {data.available.length > 0 && (
        <div className="adm-card">
          <div className="adm-card-header">
            <div>
              <h3 className="adm-card-title">연결하면 바로 쓸 수 있어요</h3>
              <p className="adm-card-desc">이 시스템들은 플로우가 함께 들어 있어요. 연결하면 위에 나타나고 바로 동작해요.</p>
            </div>
          </div>
          <div className="skl-available">
            {data.available.map((item) => (
              <div key={item.type} className="skl-available-item">
                <span className="int-icon" aria-hidden="true">
                  {item.icon}
                </span>
                <span>
                  <strong>{item.label}</strong>
                  <span className="adm-help">
                    {item.builtinSkills} 기본 제공 플로우
                  </span>
                </span>
                <Link className="adm-btn ghost" to={`/admin/integrations/new/${item.type}`}>
                  연결
                </Link>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
