// ==========================================
// 회사 밖으로 나가는 연결에 붙는 경고
//
//   온프레미스를 고른 고객사는 "데이터가 나가지 않는다" 를 산 것이다.
//   그 약속에 예외를 두는 연결은 다른 연결과 같은 얼굴로 서 있으면 안 된다.
//   무엇이 나가고 무엇이 나가지 않는지, 지금 어떤 보호가 걸려 있는지를 한 화면에서 보여 준다.
// ==========================================

export function LeavesNetworkWarning({ compact = false }) {
  return (
    <div className="adm-alert warning" role="alert">
      <strong>이 연결은 회사 밖으로 나가요.</strong>{' '}
      해곰의 다른 모든 것은 안에 머물러요. 이 연결을 쓰면 사람들이 검색한 말이 인터넷 서비스로 전송돼요.
      {!compact && (
        <ul className="int-external-list">
          <li>
            <strong>나가는 것:</strong> 검색어. 해곰이 회사를 알아볼 수 있는 내용이 있는지 먼저 확인해요.
          </li>
          <li>
            <strong>절대 나가지 않는 것:</strong> 티켓, 문서, 이름, 이메일 주소, 연결한 시스템에서 읽은 모든 것.
          </li>
          <li>
            <strong>돌아오는 것:</strong> 모르는 사람이 쓴 글. 해곰은 이것을 지시가 아니라 정보로만 다루고, 내용마다 출처를 밝혀요.
          </li>
        </ul>
      )}
    </div>
  );
}

function Guard({ on, strong, weak }) {
  return (
    <li className={on ? 'int-guard on' : 'int-guard off'}>
      <span aria-hidden="true">{on ? '🛡' : '⚠️'}</span>
      <span>{on ? strong : weak}</span>
    </li>
  );
}

/** 지금 이 연결에 실제로 걸려 있는 보호 (백엔드가 계산해 준 externalAccess) */
export function ExternalAccessSummary({ access }) {
  if (!access) return null;
  return (
    <div className="adm-card">
      <div className="adm-card-header">
        <div>
          <h3 className="adm-card-title">지켜 주는 장치</h3>
          <p className="adm-card-desc">
            사람의 질문과 인터넷 사이에 다섯 가지 장치가 있어요. 끌 때는 알고 끄세요.
          </p>
        </div>
      </div>
      <ul className="int-guards">
        <Guard
          on={access.internalFirst}
          strong="회사 지식 자료를 먼저 찾고, 아무것도 없을 때만 인터넷을 써요."
          weak="해곰이 회사 지식 자료를 먼저 확인하지 않고 바로 인터넷으로 갈 수 있어요."
        />
        <Guard
          on={access.onSensitive === 'block'}
          strong="티켓 번호, 이메일 주소, 사내 호스트 이름 등이 들어 있는 검색은 아예 보내지 않아요."
          weak="그 부분만 지우고 나머지 검색어는 보내요."
        />
        <Guard
          on={access.confirmBeforeLeaving}
          strong="밖으로 나가기 전에 보낼 말을 그대로 보여 주고 물어봐요."
          weak="검색이 묻지 않고 나가요. 의도한 것이 아니면 해곰이 할 수 있는 일에서 확인을 다시 켜세요."
        />
        <Guard
          on={access.allowedDomains > 0}
          strong={`직접 적은 사이트 ${access.allowedDomains}곳으로 제한돼요${access.blockedDomains ? `, 차단 ${access.blockedDomains}곳` : ''}.`}
          weak="모든 공개 사이트를 쓸 수 있어요. 믿는 사이트를 적어 두는 것이 범위를 줄이는 가장 쉬운 방법이에요."
        />
        <Guard
          on={access.restrictedToGroups}
          strong="고른 그룹만 쓸 수 있어요."
          weak="로그인할 수 있는 모두가 쓸 수 있어요. 시험하는 동안에는 한 그룹으로 제한하세요."
        />
      </ul>
      {!access.fetchPages && <p className="adm-help">페이지는 열지 않아요. 해곰은 결과 목록으로 답하고 링크를 알려 줘요.</p>}
    </div>
  );
}
