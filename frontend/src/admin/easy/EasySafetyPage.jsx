import { Link } from 'react-router-dom';
import { useEasyOverview } from './useEasyOverview';

function Row({ ok, title, children, to, linkText }) {
  return (
    <li className="easy-safety-row">
      <span className={ok ? 'adm-badge success' : 'adm-badge warning'}>{ok ? '지켜지고 있어요' : '확인해 보세요'}</span>
      <span className="easy-safety-main">
        <strong>{title}</strong>
        <span>{children}</span>
      </span>
      {to && (
        <Link to={to} className="adm-btn ghost small">
          {linkText}
        </Link>
      )}
    </li>
  );
}

// ==========================================
// 쉬운 설정 > 안심 — 지금 어떤 보호가 걸려 있는지 쉬운 말로
//   값을 바꾸는 곳은 세부 설정(Security, Integrations)
// ==========================================
export default function EasySafetyPage() {
  const { data, error } = useEasyOverview();

  if (error) {
    return (
      <div className="adm-page easy-page">
        <div className="adm-alert error" role="alert">
          {error}
        </div>
      </div>
    );
  }
  if (!data) return <div className="adm-page easy-page easy-loading">불러오는 중…</div>;

  const { safety, ai } = data;
  const leaving = safety.toolsLeavingOffice;

  return (
    <div className="adm-page easy-page">
      <header>
        <h1 className="adm-page-title">안심</h1>
        <p className="adm-page-desc">해곰이 마음대로 하지 않도록, 그리고 회사 정보가 새지 않도록 걸려 있는 보호예요.</p>
      </header>

      <section className="adm-card">
        <ul className="easy-safety-list">
          <Row ok title="되돌리기 어려운 일은 실행 전에 확인받아요" to="/admin/integrations/assistant" linkText="동작별로 보기">
            만들기·바꾸기·보내기 같은 일은 무엇을 할지 먼저 보여 주고, 확인을 눌러야 실행해요.
          </Row>
          <Row ok={!safety.aiLeavesOffice} title="AI 에게 보내는 내용" to="/admin/easy/ai" linkText="AI 바꾸기">
            {safety.aiLeavesOffice
              ? `지금은 ${ai.connectionName} 을(를) 써서, 해곰에게 한 말과 업무 내용이 그 회사 서버로 전송돼요.`
              : ai.ready
                ? '이 컴퓨터 안의 AI 를 써서 사무실 밖으로 나가지 않아요.'
                : '아직 AI 가 준비되지 않았어요.'}
          </Row>
          <Row ok={leaving.length === 0} title="사무실 밖과 연결된 도구" to="/admin/easy/tools" linkText="도구 보기">
            {leaving.length ? `${leaving.join(', ')} — 이 도구를 쓸 때는 검색어 등이 밖으로 나가요.` : '없어요.'}
          </Row>
          <Row ok title="한 일은 모두 기록돼요" to="/admin/security/audit" linkText="기록 보기">
            누가 언제 무엇을 시켰고 설정을 바꿨는지 남아요. 기록은 지우거나 고칠 수 없게 보호돼요.
          </Row>
          <Row ok title="저장한 비밀번호와 키는 암호화돼요" to="/admin/security/encryption" linkText="자세히">
            연결할 때 넣은 비밀번호·키는 화면에 다시 보이지 않고, 암호화해서 보관해요.
          </Row>
          <Row ok={safety.httpsOnly} title="주고받는 내용은 암호화해서 보내요" to="/admin/security/network" linkText="자세히">
            {safety.httpsOnly ? '다른 시스템과는 암호화된 연결(HTTPS)로만 통신해요.' : '암호화되지 않은 연결이 허용되어 있어요.'}
          </Row>
          <Row ok={safety.outboundLimited} title="해곰이 접속할 수 있는 곳" to="/admin/security/network" linkText="제한하기">
            {safety.outboundLimited ? '허용한 곳에만 접속해요.' : '지금은 제한이 없어요. 허용한 곳에만 접속하도록 좁힐 수 있어요.'}
          </Row>
        </ul>
      </section>

      <p className="easy-expert-hint">
        암호화할 항목, 접속 허용 목록, 2단계 인증 같은 세부 보안은 <Link to="/admin/security">세부 설정 (Security)</Link> 에서 정할 수 있어요.
      </p>
    </div>
  );
}
