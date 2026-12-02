import { Fragment } from 'react';
import { Link } from 'react-router-dom';
import { groupActions } from './actionGroups';

// ==========================================
// 아직 연결하지 않은 시스템의 action 목록 (읽기 전용)
//   연결하기 전에도 "이 시스템을 붙이면 무엇을 할 수 있는지" 를 볼 수 있게 한다.
//   여기서는 켜고 끌 것이 없다 — 연결이 생기면 그때 스위치가 붙는다.
// ==========================================
export default function AvailableActionsCard({ connector }) {
  const actions = connector.actions || [];

  return (
    <div className="adm-card act-available">
      <div className="adm-card-header">
        <div>
          <h3 className="adm-card-title">무엇 {connector.label} 을(를) 연결하면</h3>
          <p className="adm-card-desc">
            {connector.description}
            {connector.customActions
              ? ' 동작은 직접 정의해요. 목록은 비어 있고, 연결한 뒤에 만들어요.'
              : ' 연결하면 플로우와 해곰이 쓸 수 있어요.'}
          </p>
        </div>
        <Link className="adm-btn primary" to={`/admin/integrations/new/${encodeURIComponent(connector.type)}`}>
          연결
        </Link>
      </div>

      {actions.length === 0 ? (
        <div className="adm-empty">
          <strong>{connector.customActions ? '직접 정의해요' : '동작 없음'}</strong>
          <span>
            {connector.customActions
              ? '시스템을 연결한 다음, 해곰이 부를 수 있는 API 호출(방식, 경로, 매개변수)을 적어 주세요.'
              : '이 커넥터에는 아직 동작이 없어요.'}
          </span>
        </div>
      ) : (
        <div className="adm-table-wrap">
          <table className="adm-table int-tools-table">
            <thead>
              <tr>
                <th scope="col">동작</th>
                <th scope="col">권한</th>
                <th scope="col">연결하면</th>
              </tr>
            </thead>
            <tbody>
              {groupActions(actions, connector.groups).map((group) => (
                <Fragment key={group.id || 'all'}>
                  {group.label && (
                    <tr className="act-module-row">
                      <td colSpan={3}>
                        <strong>{group.label}</strong>
                        <span className="adm-help">
                          {' '}
                          · {group.actions.length} 동작
                          {group.description ? ` — ${group.description}` : ''}
                        </span>
                      </td>
                    </tr>
                  )}
              {group.actions.map((action) => (
                <tr key={action.name} className="int-row-off">
                  <td>
                    <strong>{action.label}</strong>
                    <span className="adm-table-sub">{action.description || `${connector.label} 의 일부예요.`}</span>
                    <span className="adm-table-sub mono">{action.name}</span>
                  </td>
                  <td>
                    <span className={action.risk === 'write' ? 'int-risk write' : 'int-risk read'}>
                      {action.risk === 'write' ? '데이터를 바꿈' : '데이터를 읽음'}
                    </span>
                  </td>
                  <td>
                    <span className="adm-help">{action.risk === 'write' ? '켜짐, 먼저 물음' : '켜짐'}</span>
                  </td>
                </tr>
              ))}
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {connector.docsHint && <p className="adm-help">{connector.docsHint}</p>}
    </div>
  );
}
