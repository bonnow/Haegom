import { Fragment, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, getErrorMessage } from '../../../lib/api';
import TryAction from './TryAction';
import { groupActions } from './actionGroups';

function Switch({ checked, onChange, label, disabled }) {
  return (
    <label className={disabled ? 'adm-toggle int-switch disabled' : 'adm-toggle int-switch'}>
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} disabled={disabled} />
      <span className="adm-toggle-track" aria-hidden="true">
        <span className="adm-toggle-thumb" />
      </span>
      <span className="wg-sr-only">{label}</span>
    </label>
  );
}

// ==========================================
// 연결이 제공하는 action 목록: 어시스턴트가 직접 부를 수 있는지 / 실행 전 확인 / 직접 실행해 보기
// ==========================================
export default function ActionsCard({ integration, onSaved }) {
  const [draft, setDraft] = useState(integration.tools);
  const [tryName, setTryName] = useState(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState(null);

  const dirty = JSON.stringify(draft) !== JSON.stringify(integration.tools);

  function update(name, patch) {
    setDraft((prev) => ({ ...prev, [name]: { ...prev[name], ...patch } }));
    setMessage(null);
  }

  async function handleSave() {
    setBusy(true);
    setMessage(null);
    try {
      const res = await api.put(`/admin/integrations/${encodeURIComponent(integration.id)}/tools`, { tools: draft });
      onSaved(res.data);
      setDraft(res.data.tools);
      setMessage({ ok: true, text: '저장했어요. 다음 메시지부터 이 설정을 써요.' });
    } catch (err) {
      setMessage({ ok: false, text: getErrorMessage(err, '동작 설정을 저장하지 못했어요.') });
    }
    setBusy(false);
  }

  const unconfirmedWrites = integration.actions.filter((a) => a.risk === 'write' && draft[a.name] && draft[a.name].enabled && !draft[a.name].confirm);

  return (
    <div className="adm-card">
      <div className="adm-card-header">
        <div>
          <h3 className="adm-card-title">동작</h3>
          <p className="adm-card-desc">
            해곰이 할 수 있는 일: {integration.name}. <strong>직접 사용</strong> 은 해곰이 스스로 이 동작을 부를 수 있는지예요.{' '}
            <Link to="/admin/flows" className="adm-link">
              플로우
            </Link>{' '}
            는 어느 쪽이든 이 동작을 쓸 수 있어요. “먼저 묻기” 는 실행 전에 확인 카드를 보여 줘요.
          </p>
        </div>
        <button type="button" className="adm-btn primary" onClick={handleSave} disabled={!dirty || busy}>
          {busy ? '저장하는 중…' : '저장'}
        </button>
      </div>

      {integration.actions.length === 0 ? (
        <div className="adm-empty">
          <strong>아직 동작이 없어요</strong>
          <span>위에서 하나 만들면 해곰과 플로우가 부를 수 있어요.</span>
        </div>
      ) : (
        <div className="adm-table-wrap">
          <table className="adm-table int-tools-table">
            <thead>
              <tr>
                <th scope="col">동작</th>
                <th scope="col">권한</th>
                <th scope="col">직접 사용</th>
                <th scope="col">먼저 묻기</th>
                <th scope="col">
                  <span className="wg-sr-only">시험</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {groupActions(integration.actions, integration.groups).map((group) => (
                <Fragment key={group.id || 'all'}>
                  {group.label && (
                    <tr className="act-module-row">
                      <td colSpan={5}>
                        <strong>{group.label}</strong>
                        <span className="adm-help">
                          {' '}
                          · {group.actions.length} 동작
                          {group.description ? ` — ${group.description}` : ''}
                        </span>
                      </td>
                    </tr>
                  )}
              {group.actions.map((action) => {
                const state = draft[action.name] || { enabled: true, confirm: action.risk === 'write' };
                return (
                  <Fragment key={action.name}>
                    <tr className={state.enabled ? '' : 'int-row-off'}>
                      <td>
                        <strong>{action.label}</strong>
                        <span className="adm-table-sub">{action.description}</span>
                        <span className="adm-table-sub mono">{action.name}</span>
                      </td>
                      <td>
                        <span className={action.risk === 'write' ? 'int-risk write' : 'int-risk read'}>{action.risk === 'write' ? '데이터를 바꿈' : '데이터를 읽음'}</span>
                      </td>
                      <td>
                        <Switch checked={state.enabled} onChange={(v) => update(action.name, { enabled: v })} label={`해곰이 ${action.label} 을(를) 직접 부를 수 있게`} />
                      </td>
                      <td>
                        <Switch
                          checked={state.enabled && state.confirm}
                          onChange={(v) => update(action.name, { confirm: v })}
                          label={`${action.label} 전에 묻기`}
                          disabled={!state.enabled}
                        />
                      </td>
                      <td className="adm-table-actions">
                        <button type="button" className="adm-btn ghost small" onClick={() => setTryName(tryName === action.name ? null : action.name)}>
                          시험
                        </button>
                      </td>
                    </tr>
                    {tryName === action.name && (
                      <tr className="llm-try-row-wrap">
                        <td colSpan={5}>
                          <TryAction integration={integration} action={action} onClose={() => setTryName(null)} />
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {unconfirmedWrites.length > 0 && (
        <div className="adm-alert warning">
          <strong>{unconfirmedWrites.map((a) => a.label).join(', ')}</strong> 은(는) 묻지 않고 실행돼요. 다른 시스템의 내용(메일, 티켓, 위키)이 해곰을 속여 이 동작을 부르게 할 수 있어요 — 해가 없는 동작이 아니면 “먼저 묻기” 를 켜 두세요.
        </div>
      )}
      {message && (
        <div className={message.ok ? 'adm-alert success' : 'adm-alert error'} role={message.ok ? 'status' : 'alert'}>
          {message.text}
        </div>
      )}
    </div>
  );
}
