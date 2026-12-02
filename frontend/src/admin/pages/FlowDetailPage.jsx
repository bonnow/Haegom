import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, getErrorMessage } from '../../lib/api';
import StepsEditor from '../components/flows/StepsEditor';
import InputsEditor from '../components/flows/InputsEditor';
import StepInspector from '../components/flows/StepInspector';
import TestPanel from '../components/flows/TestPanel';
import { SCHEDULE_EVERY, SOURCE_BADGE, STATUS_BADGE, WEEKDAYS, describeTrigger, relativeTime } from '../components/flows/flowFormat';

const TABS = [
  ['basics', '기본'],
  ['inputs', '입력'],
  ['flow', '단계'],
  ['access', '쓸 수 있는 사람'],
  ['versions', '버전'],
];

// ==========================================
// Admin > Flow & Action > one flow — the step editor
// ==========================================
// 언제 도는가 — 사람이 물어볼 때, 또는 정해진 시각에 알아서
function TriggerEditor({ trigger, readOnly, onChange }) {
  const scheduled = trigger.mode === 'schedule';
  const set = (changes) => onChange({ ...trigger, ...changes });

  return (
    <div className="skl-field">
      <span className="skl-field-label">실행되는 때</span>
      <div className="skl-modes">
        <label className={`skl-mode ${!scheduled ? 'active' : ''}`}>
          <input type="radio" checked={!scheduled} disabled={readOnly} onChange={() => onChange({ mode: 'chat' })} />
          <span>
            <strong>사람이 요청할 때</strong>
            <span className="adm-help">해곰이 대화에서 이 플로우를 고르고 입력을 채워요.</span>
          </span>
        </label>
        <label className={`skl-mode ${scheduled ? 'active' : ''}`}>
          <input
            type="radio"
            checked={scheduled}
            disabled={readOnly}
            onChange={() => onChange({ mode: 'schedule', every: 'day', atHour: 8, atMinute: 0, weekday: 1 })}
          />
          <span>
            <strong>정해진 시간에</strong>
            <span className="adm-help">지켜보는 사람 없이 서버가 실행해요. 무언가를 찾아보고 관련된 사람에게 알려 줘요.</span>
          </span>
        </label>
      </div>

      {scheduled && (
        <>
          <div className="skl-grid-2">
            <label className="skl-field">
              <span>얼마나 자주</span>
              <select value={trigger.every || 'day'} disabled={readOnly} onChange={(e) => set({ every: e.target.value })}>
                {SCHEDULE_EVERY.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>
            {trigger.every === 'week' && (
              <label className="skl-field">
                <span>요일</span>
                <select value={trigger.weekday ?? 1} disabled={readOnly} onChange={(e) => set({ weekday: Number(e.target.value) })}>
                  {WEEKDAYS.map((day, index) => (
                    <option key={day} value={index}>
                      {day}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {trigger.every !== 'hour' && (
              <label className="skl-field">
                <span>시각</span>
                <input
                  type="time"
                  value={`${String(trigger.atHour ?? 8).padStart(2, '0')}:${String(trigger.atMinute ?? 0).padStart(2, '0')}`}
                  disabled={readOnly}
                  onChange={(e) => {
                    const [hour, minute] = e.target.value.split(':');
                    set({ atHour: Number(hour), atMinute: Number(minute) });
                  }}
                />
              </label>
            )}
            {trigger.every === 'hour' && (
              <label className="skl-field">
                <span>분</span>
                <input
                  type="number"
                  min={0}
                  max={59}
                  value={trigger.atMinute ?? 0}
                  disabled={readOnly}
                  onChange={(e) => set({ atMinute: Number(e.target.value) })}
                />
              </label>
            )}
          </div>
          <span className="adm-help">
            {describeTrigger(trigger)}, 서버의 시간대 기준이에요. 확인 카드에 답할 사람이 없어서 예약 플로우에는 확인 카드를 넣을 수 없어요. 로그인한 사람 없이 실행되니 {'{{user.…}}'} 은 비어 있고 그룹 제한도 적용되지 않아요. 마지막은 이 단계로 끝내세요:
            <strong> 사람들에게 알리기</strong> 
          </span>
        </>
      )}
    </div>
  );
}

export default function FlowDetailPage() {
  const { id } = useParams();
  const navigate = useNavigate();

  const [flow, setFlow] = useState(null);
  const [catalog, setCatalog] = useState([]);
  const [report, setReport] = useState(null);
  const [versions, setVersions] = useState([]);
  const [tab, setTab] = useState('flow');
  const [selectedId, setSelectedId] = useState(null);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [testing, setTesting] = useState(false);

  const load = useCallback(() => {
    Promise.all([api.get(`/admin/skills/${encodeURIComponent(id)}`), api.get('/admin/skills/actions')])
      .then(([one, actions]) => {
        setFlow(one.data.skill);
        setReport(one.data.report);
        setCatalog(actions.data.integrations);
        setDirty(false);
      })
      .catch((err) => setError(getErrorMessage(err, '이 플로우를 불러오지 못했어요.')));
  }, [id]);

  useEffect(load, [load]);

  useEffect(() => {
    if (tab !== 'versions' || !flow) return;
    api
      .get(`/admin/skills/${encodeURIComponent(id)}/versions`)
      .then((res) => setVersions(res.data.versions))
      .catch(() => setVersions([]));
  }, [tab, id, flow]);

  const readOnly = Boolean(flow && flow.source === 'builtin');

  const patch = (changes) => {
    setFlow((prev) => ({ ...prev, ...changes }));
    setDirty(true);
    setNotice('');
  };
  const patchDefinition = (changes) => patch({ definition: { ...flow.definition, ...changes } });

  const selectedStep = useMemo(() => {
    if (!flow || !selectedId) return null;
    return (flow.definition.steps || []).find((s) => s.id === selectedId) || null;
  }, [flow, selectedId]);

  const updateStep = (next) => {
    const steps = flow.definition.steps.map((s) => (s.id === selectedId ? next : s));
    patchDefinition({ steps });
    if (next.id !== selectedId) setSelectedId(next.id);
  };

  const save = async () => {
    setBusy(true);
    setError('');
    try {
      const res = await api.put(`/admin/skills/${encodeURIComponent(id)}`, {
        label: flow.label,
        icon: flow.icon,
        description: flow.description,
        allowedGroups: flow.allowedGroups,
        definition: flow.definition,
      });
      setFlow(res.data.skill);
      setReport(res.data.report);
      setDirty(false);
      setNotice('초안으로 저장했어요.');
    } catch (err) {
      setError(getErrorMessage(err, '저장하지 못했어요.'));
    }
    setBusy(false);
  };

  const publish = async () => {
    setBusy(true);
    setError('');
    try {
      if (dirty) {
        await api.put(`/admin/skills/${encodeURIComponent(id)}`, {
          label: flow.label,
          icon: flow.icon,
          description: flow.description,
          allowedGroups: flow.allowedGroups,
          definition: flow.definition,
        });
      }
      const res = await api.post(`/admin/skills/${encodeURIComponent(id)}/publish`);
      setFlow(res.data.skill);
      setReport(res.data.report);
      setDirty(false);
      setNotice(`v${res.data.skill.version} 으로 게시했어요. 이제 해곰이 쓸 수 있어요.`);
    } catch (err) {
      setError(getErrorMessage(err, '게시하지 못했어요.'));
      if (err.response && err.response.data && err.response.data.report) setReport(err.response.data.report);
    }
    setBusy(false);
  };

  const duplicate = async () => {
    setBusy(true);
    try {
      const res = await api.post('/admin/skills', { from: id });
      navigate(`/admin/flows/${encodeURIComponent(res.data.id)}`);
    } catch (err) {
      setError(getErrorMessage(err, '복제하지 못했어요.'));
      setBusy(false);
    }
  };

  const remove = async () => {
    setBusy(true);
    try {
      await api.delete(`/admin/skills/${encodeURIComponent(id)}`);
      navigate('/admin/flows');
    } catch (err) {
      setError(getErrorMessage(err, '삭제하지 못했어요.'));
      setBusy(false);
    }
  };

  if (error && !flow) {
    return (
      <div className="adm-page wide">
        <div className="adm-alert error">{error}</div>
        <Link to="/admin/flows" className="adm-link">
          ← 플로우 목록으로
        </Link>
      </div>
    );
  }
  if (!flow) {
    return (
      <div className="adm-page wide">
        <p className="adm-help">불러오는 중…</p>
      </div>
    );
  }

  const status = STATUS_BADGE[flow.status] || STATUS_BADGE.draft;
  const source = SOURCE_BADGE[flow.source] || SOURCE_BADGE.custom;

  return (
    <div className="adm-page wide skl-editor">
      <div className="skl-editor-bar">
        <div className="skl-editor-id">
          <Link to="/admin/flows" className="adm-link">
            플로우
          </Link>
          <span aria-hidden="true">/</span>
          <strong>{flow.label}</strong>
          <span className={`adm-badge ${status.tone}`}>{status.label}</span>
          <span className={`adm-badge ${source.tone}`}>{source.label}</span>
          {dirty && <span className="adm-badge info">저장하지 않은 변경</span>}
          <span className="adm-help">v{flow.version}</span>
        </div>
        <div className="skl-editor-actions">
          {readOnly ? (
            <button type="button" className="adm-btn primary" onClick={duplicate} disabled={busy}>
              복제해서 고치기
            </button>
          ) : (
            <>
              <button type="button" className="adm-btn ghost" onClick={() => setTesting((v) => !v)} disabled={busy}>
                시험
              </button>
              <button type="button" className="adm-btn ghost" onClick={save} disabled={busy || !dirty}>
                초안 저장
              </button>
              <button type="button" className="adm-btn primary" onClick={publish} disabled={busy}>
                게시
              </button>
            </>
          )}
        </div>
      </div>

      {readOnly && (
        <div className="adm-alert">
          기본 제공 플로우라서 원래대로 유지되고 제품 업데이트를 받아요. <strong>복제해서 고치기</strong> 를 누르면 내 사본이 만들어지고, 업그레이드해도 덮어쓰지 않아요.
        </div>
      )}
      {flow.originUpdated && <div className="adm-alert warning">이 사본의 원본인 기본 제공 플로우가 그 뒤에 업데이트됐어요.</div>}
      {!flow.ready && !flow.moduleOff && (
        <div className="adm-alert warning">
          이 플로우는 아직 연결하지 않은 시스템을 써요. <Link to="/admin/integrations">연결하면</Link> 바로 동작해요.
        </div>
      )}
      {flow.moduleOff && (
        <div className="adm-alert warning">
          이 플로우는 연결에서 꺼져 있는 모듈을 써요. 여기서 모듈을 켜세요:{' '}
          <Link to="/admin/integrations">연결</Link> 바로 동작해요.
        </div>
      )}
      {error && <div className="adm-alert error">{error}</div>}
      {notice && <div className="adm-alert success">{notice}</div>}

      {report && (report.errors.length > 0 || report.warnings.length > 0) && (
        <div className={`adm-alert ${report.errors.length ? 'error' : 'warning'}`}>
          <strong>{report.errors.length ? '게시 전에 고쳐야 할 것' : '확인해 볼 것'}</strong>
          <ul className="skl-report">
            {report.errors.map((message, i) => (
              <li key={`e${i}`}>{message}</li>
            ))}
            {report.warnings.map((message, i) => (
              <li key={`w${i}`} className="warn">
                {message}
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="skl-tabs wide" role="tablist">
        {TABS.map(([value, label]) => (
          <button key={value} type="button" role="tab" aria-selected={tab === value} className={tab === value ? 'active' : ''} onClick={() => setTab(value)}>
            {label}
            {value === 'inputs' && <span className="skl-tab-count">{(flow.definition.inputs || []).length}</span>}
            {value === 'flow' && <span className="skl-tab-count">{(flow.definition.steps || []).length}</span>}
          </button>
        ))}
      </div>

      <div className="skl-editor-body">
        <div className="skl-main adm-card">
          {tab === 'basics' && (
            <div className="skl-section">
              <label className="skl-field">
                <span>이름</span>
                <input type="text" value={flow.label} disabled={readOnly} onChange={(e) => patch({ label: e.target.value })} />
              </label>
              <label className="skl-field">
                <span>아이콘</span>
                <input type="text" className="skl-icon-input" value={flow.icon || ''} placeholder="🖥️" disabled={readOnly} onChange={(e) => patch({ icon: e.target.value })} />
              </label>
              <label className="skl-field">
                <span>해곰이 이 플로우를 써야 할 때</span>
                <textarea
                  rows={4}
                  value={flow.description || ''}
                  disabled={readOnly}
                  placeholder="예: 새 IT 장비를 요청할 때. 고장 신고에는 쓰지 않음."
                  onChange={(e) => patch({ description: e.target.value })}
                />
                <span className="adm-help">
                  무엇에 쓰는지, <em>그리고</em> 무엇에 쓰지 않는지 적으세요.
                </span>
              </label>
              <TriggerEditor
                trigger={(flow.definition && flow.definition.trigger) || { mode: 'chat' }}
                readOnly={readOnly}
                onChange={(trigger) => patchDefinition({ trigger })}
              />

              {!readOnly && flow.source !== 'builtin' && (
                <button type="button" className="adm-btn danger ghost" onClick={remove} disabled={busy}>
                  이 플로우 삭제
                </button>
              )}
            </div>
          )}

          {tab === 'inputs' && <InputsEditor definition={flow.definition} readOnly={readOnly} onChange={(inputs) => patchDefinition({ inputs })} />}

          {tab === 'flow' && (
            <StepsEditor
              definition={flow.definition}
              catalog={catalog}
              selectedId={selectedId}
              readOnly={readOnly}
              onSelect={setSelectedId}
              onChange={(steps) => patchDefinition({ steps })}
            />
          )}

          {tab === 'access' && (
            <div className="skl-section">
              <label className="skl-field">
                <span>쓸 수 있는 그룹</span>
                <textarea
                  rows={3}
                  disabled={readOnly}
                  value={(flow.allowedGroups || []).join('\n')}
                  placeholder="비우면 모두"
                  onChange={(e) => patch({ allowedGroups: e.target.value.split('\n').map((g) => g.trim()).filter(Boolean) })}
                />
                <span className="adm-help">한 줄에 SSO 그룹 하나. 연결한 시스템 자체의 그룹 제한은 이와 별개로 계속 적용돼요.</span>
              </label>
              <div className="skl-refs">
                <span className="skl-field-label">이 플로우가 쓰는 시스템</span>
                <ul>
                  {(flow.integrationRefs || []).map((ref) => (
                    <li key={ref.ref}>
                      <strong>{ref.name}</strong>
                      <span className={`adm-badge ${ref.connected ? 'success' : 'warning'}`}>{ref.connected ? '연결됨' : '연결 안 됨'}</span>
                    </li>
                  ))}
                  {(flow.integrationRefs || []).length === 0 && <li className="adm-help">아직 없음</li>}
                </ul>
              </div>
            </div>
          )}

          {tab === 'versions' && (
            <div className="skl-section">
              <h3 className="adm-card-title">게시한 버전</h3>
              {versions.length === 0 && <p className="adm-help">아직 게시하지 않았어요.</p>}
              <ul className="skl-versions">
                {versions.map((version) => (
                  <li key={version.version}>
                    <strong>v{version.version}</strong>
                    <span className="adm-help">
                      {relativeTime(version.publishedAt)} 수정한 사람: {version.publishedBy || '알 수 없음'}
                    </span>
                    {!readOnly && version.version !== flow.version && (
                      <button
                        type="button"
                        className="adm-btn ghost small"
                        disabled={busy}
                        onClick={async () => {
                          setBusy(true);
                          try {
                            const res = await api.post(`/admin/skills/${encodeURIComponent(id)}/rollback`, { version: version.version });
                            setFlow(res.data.skill);
                            setNotice(`v${version.version} 으로 되돌렸어요.`);
                          } catch (err) {
                            setError(getErrorMessage(err, '되돌리지 못했어요.'));
                          }
                          setBusy(false);
                        }}
                      >
                        되돌리기
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>

        {tab === 'flow' && (
          <StepInspector step={selectedStep} definition={flow.definition} catalog={catalog} readOnly={readOnly} onChange={updateStep} onSelect={setSelectedId} />
        )}
        {testing && tab !== 'flow' && <TestPanel flow={flow} onClose={() => setTesting(false)} />}
      </div>

      {testing && tab === 'flow' && (
        <div className="adm-card">
          <TestPanel flow={flow} onClose={() => setTesting(false)} />
        </div>
      )}
    </div>
  );
}
