import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { api, getErrorMessage } from '../../lib/api';
import { integrationIcon } from '../../chat/integrationIcons';
import FlowTabs from '../components/flows/FlowTabs';
import { SOURCE_BADGE, STATUS_BADGE, groupByIntegration, relativeTime, flowIcon } from '../components/flows/flowFormat';

// 분류 칸의 상태 — 연결이 안 됐으면 못 쓰고, 연결됐으면 켜 둔 플로우 수로 본다
function groupState(group) {
  const on = group.flows.filter((f) => f.status === 'published').length;
  if (!group.connected) return { tone: 'idle', label: '연결 안 됨', on };
  if (on === 0) return { tone: 'off', label: '모두 꺼짐', on };
  if (on < group.flows.length) return { tone: 'part', label: '일부만 켜짐', on };
  return { tone: 'on', label: '동작 중', on };
}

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
  const [params, setParams] = useSearchParams();
  const picked = params.get('group') || '';
  const pick = (key) => setParams(key && key !== picked ? { group: key } : {}, { replace: true });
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

  // 분류(연결한 시스템)마다 칸 하나. 연결하지 않은 시스템도 칸으로 보여 준다 — 무엇이 쉬고 있는지 한눈에 보이게.
  const shown = useMemo(() => (data && data.skills) || [], [data]);
  const tiles = useMemo(() => groupByIntegration(shown), [shown]);
  const searching = query.trim().length > 0;

  const flows = useMemo(() => {
    if (!data) return [];
    const q = query.trim().toLowerCase();
    return shown.filter((s) => {
      if (filter !== 'all' && s.status !== filter) return false;
      if (!searching && ((s.integrationRefs || [])[0] ? s.integrationRefs[0].ref : 'general') !== picked) return false;
      if (!q) return true;
      return `${s.label} ${s.description} ${s.id}`.toLowerCase().includes(q);
    });
  }, [data, shown, filter, query, searching, picked]);

  const groups = useMemo(() => groupByIntegration(flows), [flows]);
  const connectable = useMemo(() => new Set(((data && data.available) || []).map((a) => a.type)), [data]);

  const counts = useMemo(() => {
    const all = searching ? shown : shown.filter((s) => ((s.integrationRefs || [])[0] ? s.integrationRefs[0].ref : 'general') === picked);
    return {
      all: all.length,
      published: all.filter((s) => s.status === 'published').length,
      draft: all.filter((s) => s.status === 'draft').length,
      disabled: all.filter((s) => s.status === 'disabled').length,
    };
  }, [shown, searching, picked]);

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
              플로우 하나는 해곰이 할 수 있는 일 하나예요. 순서와 사람에게 확인받는 곳이 정해져 있어요. 해곰은 맞는 플로우가 있으면 그것을 쓰고, 없으면 연결한 시스템의{' '}
              <Link to="/admin/flows/actions" className="adm-link">
                동작
              </Link>{' '}
              을 바로 써요. 아래에서 분류를 누르면 그 안의 플로우가 나와요.
            </p>
          </div>
          <button type="button" className="adm-btn primary" onClick={create} disabled={busy}>
            새 플로우
          </button>
        </div>
      </header>

      {error && <div className="adm-alert error">{error}</div>}

      <div className="skl-tiles" role="list">
        {tiles.map((group) => {
          const st = groupState(group);
          const runs = group.flows.reduce((n, f) => n + ((f.runStats && f.runStats.total) || 0), 0);
          const actions = (data.actionCounts || {})[group.type] || 0;
          return (
            <button key={group.key} type="button" role="listitem" className={`skl-tile ${st.tone}${!searching && picked === group.key ? ' picked' : ''}`} aria-pressed={!searching && picked === group.key} onClick={() => (setQuery(''), pick(group.key))}>
              <span className="skl-tile-top">
                <span className="int-icon small" aria-hidden="true">
                  {integrationIcon(group.type)}
                </span>
                <strong>{group.name}</strong>
              </span>
              <span className={`skl-tile-state ${st.tone}`}>
                <i aria-hidden="true" />
                {st.label}
              </span>
              <span className="adm-help">
                {st.tone === 'idle' ? `연결하면 플로우 ${group.flows.length}개를 쓸 수 있어요` : `플로우 ${group.flows.length}개 중 ${st.on}개 켜짐${actions ? ` · 동작 ${actions}개` : ''}`}
              </span>
              {st.tone !== 'idle' && <span className="adm-help">{runs ? `지난 7일 ${runs}회 실행` : '지난 7일 실행 없음'}</span>}
            </button>
          );
        })}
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

      {groups.length === 0 && (searching || picked) && (
        <div className="adm-card">
          <div className="adm-empty">
            <strong>맞는 플로우가 없어요</strong>
            <span>{searching ? '다른 말로 검색하거나 새로 만들어 보세요.' : '위에서 전체 · 켜짐 · 꺼짐을 바꿔 보세요.'}</span>
          </div>
        </div>
      )}
      {!searching && !picked && <p className="adm-help skl-tiles-hint">분류를 누르면 그 안의 플로우를 보고 켜고 끌 수 있어요.</p>}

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
              {!group.connected && connectable.has(group.type) && (
                <Link className="adm-btn ghost small" to={`/admin/integrations/new/${group.type}`}>
                  연결하기
                </Link>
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

    </div>
  );
}
