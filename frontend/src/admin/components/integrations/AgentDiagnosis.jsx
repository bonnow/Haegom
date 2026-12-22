import { Link } from 'react-router-dom';

// ==========================================
// "어시스턴트가 왜 아무 것도 안 부르지?" 를 화면에서 바로 알려 준다.
//   도구를 하나도 못 받는 이유는 대개 여섯 가지 중 하나다 — 그걸 순서대로 짚는다.
// ==========================================
function Line({ ok, warn, children }) {
  return (
    <li className={ok ? 'agd-ok' : warn ? 'agd-warn' : 'agd-bad'}>
      <span aria-hidden="true">{ok ? '✓' : warn ? '!' : '✕'}</span>
      <span>{children}</span>
    </li>
  );
}

export default function AgentDiagnosis({ diagnosis }) {
  if (!diagnosis) return null;

  const {
    assistantEnabled,
    connections,
    enabledConnections,
    actionsOffered,
    actionsForYou,
    flowsOffered,
    toolMode,
    toolCalling,
  } = diagnosis;

  const modeUsesActions = toolMode !== 'skills';
  const modeUsesFlows = toolMode !== 'actions';
  const offeredToYou = (modeUsesActions ? actionsForYou : 0) + (modeUsesFlows ? flowsOffered : 0);
  const healthy = assistantEnabled && offeredToYou > 0 && toolCalling.supported !== false;

  return (
    <div className={healthy ? 'adm-card agd' : 'adm-card agd agd-problem'}>
      <div className="adm-card-header">
        <div>
          <h3 className="adm-card-title">해곰이 실제로 무언가 할 수 있나요?</h3>
          <p className="adm-card-desc">
            {healthy
              ? `지금 내 계정으로 쓸 수 있는 도구는 ${offeredToYou}개예요.`
              : '아래의 무언가가 시스템 사용을 막고 있어요. 지금은 AI 모델만으로 답해요.'}
          </p>
        </div>
      </div>

      <ul className="agd-list">
        <Line ok={assistantEnabled}>
          {assistantEnabled ? (
            '“연결한 시스템 쓰기” 가 켜져 있어요.'
          ) : (
            <>
              <strong>“연결한 시스템 쓰기” 가 꺼져 있어요</strong> — 위에서 켜 주세요. 켜기 전에는 다른 설정이 소용없어요.
            </>
          )}
        </Line>

        <Line ok={enabledConnections > 0} warn={connections > 0 && enabledConnections === 0}>
          {enabledConnections > 0 ? (
            `연결 ${connections}개 중 ${enabledConnections}개를 해곰이 쓸 수 있어요.`
          ) : connections > 0 ? (
            <>
              모든 연결이 꺼져 있어요. 여기서 하나 켜세요: <Link to="/admin/integrations">연결</Link>.
            </>
          ) : (
            <>
              연결된 것이 없어요. 여기서 시스템을 추가하세요: <Link to="/admin/integrations">연결</Link>.
            </>
          )}
        </Line>

        <Line ok={actionsOffered > 0} warn={enabledConnections > 0 && actionsOffered === 0}>
          {actionsOffered > 0 ? (
            <>
              동작 {actionsOffered}개가 켜져 있어요:{' '}
              <Link to="/admin/flows/actions">해곰이 할 수 있는 일 › 동작</Link>.
            </>
          ) : (
            <>
              켜진 동작이 없어요: <strong>직접 사용</strong> . 여기서 켜세요:{' '}
              <Link to="/admin/flows/actions">해곰이 할 수 있는 일 › 동작</Link>.
            </>
          )}
        </Line>

        <Line ok={actionsForYou > 0 || actionsOffered === 0} warn={actionsOffered > 0 && actionsForYou === 0}>
          {actionsForYou === actionsOffered ? (
            '내 계정으로 모두 쓸 수 있어요.'
          ) : (
            <>
              <strong>
                {actionsOffered - actionsForYou} / {actionsOffered} 개는 내 계정에 보이지 않아요
              </strong>{' '}
              — 연결의 “쓸 수 있는 사람” 그룹 때문이에요. 관리자 계정은 SSO 그룹이 없어서 제한된 연결과 맞지 않아요. 시험하려면 그룹을 비우거나 SSO 로 로그인하세요.
            </>
          )}
        </Line>

        <Line ok={offeredToYou > 0} warn={toolMode === 'skills' && flowsOffered === 0}>
          {toolMode === 'skills' ? (
            <>
              방식: <strong>플로우만</strong> — 플로우 {flowsOffered}개가 게시되어 내가 쓸 수 있어요. 개별 동작은 제공되지 않아요.
            </>
          ) : toolMode === 'actions' ? (
            <>
              방식: <strong>동작만</strong> — 플로우는 제공되지 않아요.
            </>
          ) : (
            <>
              방식: <strong>플로우와 동작</strong> — 플로우 {flowsOffered}개,{' '}
              동작 {actionsForYou}개 제공. <Link to="/admin/flows">플로우에서 바꾸기</Link>
            </>
          )}
        </Line>

        <Line ok={offeredToYou > 0 && offeredToYou <= 25} warn={offeredToYou > 25}>
          {offeredToYou > 25 ? (
            <>
              <strong>{offeredToYou} 개의 도구는 AI 모델 하나에게 너무 많아요.</strong> 작은 사내 모델은 25개쯤부터 엉뚱한 도구를 고르거나, 부르는 대신 설명만 하기 시작해요. 방식을 이렇게 바꾸고{' '}
              <strong>플로우만</strong> , 필요 없는 플로우는 여기서 끄세요:{' '}
              <Link to="/admin/flows">플로우</Link>. 기본으로 53개가 들어 있고 대부분의 회사는 몇 개만 써요.
            </>
          ) : (
            `도구 ${offeredToYou}개 제공 — 사내 모델이 다루기 좋은 수예요.`
          )}
        </Line>

        <Line ok={toolCalling.supported !== false} warn={toolCalling.supported === null}>
          {toolCalling.supported === false ? (
            <>
              <strong>{toolCalling.displayName || '답변 모델'} 은(는) 도구를 부를 수 없어요.</strong> 대신 해곰이 JSON 으로 답하라고 시키는데, 작은 모델은 자주 틀려서 실제 조회 대신 글이나 코드가 나와요. 도구를 쓸 수 있는 모델을 여기서 고르세요: <Link to="/admin/models">AI 모델</Link> (Ollama 에서는 기능에 다음이 있는 모델: <code>tools</code> — llama3.1, mistral-nemo 등).
            </>
          ) : toolCalling.supported === null ? (
            <>
              확인하지 못했어요: {toolCalling.displayName || '답변 모델'} 의 도구 호출 지원 여부 — 지원한다고 보고 계속해요. 아무것도 찾아보지 않고 답한다면 이 부분을 의심해 보세요.
            </>
          ) : (
            <>{toolCalling.displayName} 은(는) 도구 호출을 지원해요.</>
          )}
        </Line>
      </ul>
    </div>
  );
}
