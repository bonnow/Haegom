import { Link } from 'react-router-dom';
import { useEasyOverview } from './useEasyOverview';

function aiLine(ai) {
  if (ai.state === 'ready' && ai.where === 'both') return '간단한 일은 이 PC, 어려운 일은 바깥 AI — 해곰이 골라요';
  if (ai.state === 'ready') return ai.where === 'local' ? '이 PC 안에서 돌아가요' : `${(ai.externals || []).map((e) => e.name).join(', ') || ai.connectionName} 을(를) 쓰고 있어요`;
  if (ai.state === 'engine_offline') return 'AI 엔진이 꺼져 있어요';
  if (ai.state === 'model_missing') return 'AI 모델을 아직 받지 않았어요';
  return '아직 AI 가 없어요';
}

function hardwareLine(hw) {
  const parts = [`메모리 ${hw.memLabel}`];
  if (hw.cpuCount) parts.push(`CPU ${hw.cpuCount}코어`);
  parts.push(hw.accelerated ? '그래픽 가속 있음' : '그래픽카드 없음');
  if (hw.diskFreeGb !== null) parts.push(`남은 저장 공간 ${Math.round(hw.diskFreeGb)}GB`);
  return parts.join(' · ');
}

// ==========================================
// 쉬운 설정 > 홈 — "지금 준비됐나, 다음에 뭘 하면 되나" 한 화면
// ==========================================
export default function EasyHomePage() {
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

  const { checklist, ai, tools, people, safety, hardware } = data;
  const next = checklist.steps.find((s) => s.id === checklist.nextId);

  return (
    <div className="adm-page easy-page">
      <header>
        <h1 className="adm-page-title">안녕하세요, 주인님</h1>
        <p className="adm-page-desc">해곰이 일할 준비가 됐는지 한눈에 보여 드려요.</p>
      </header>

      {checklist.ready ? (
        <section className="easy-hero ready">
          <div>
            <h2>준비됐어요</h2>
            <p>이제 해곰에게 말로 일을 맡겨 보세요.</p>
          </div>
          <Link to="/" className="adm-btn primary easy-big-btn">
            해곰에게 말 걸기
          </Link>
        </section>
      ) : (
        <section className="easy-hero">
          <div>
            <h2>다음 할 일: {next ? next.title : '설정 마무리'}</h2>
            <p>{next && next.detail ? next.detail : '아래 순서대로 하나씩 하면 돼요.'}</p>
          </div>
          <Link to="/welcome" className="adm-btn primary easy-big-btn">
            이어서 설정하기
          </Link>
        </section>
      )}

      <section className="adm-card">
        <h2 className="adm-card-title">
          처음 설정 {checklist.doneCount}/{checklist.total}
        </h2>
        <ol className="easy-steps">
          {checklist.steps.map((step, index) => (
            <li key={step.id} className={step.done ? 'easy-step done' : 'easy-step'}>
              <span className="easy-step-mark" aria-hidden="true">
                {step.done ? '✓' : index + 1}
              </span>
              <span className="easy-step-text">
                <Link to={step.to}>{step.title}</Link>
                {step.detail && !step.done && <span className="easy-step-detail">{step.detail}</span>}
              </span>
              <span className={step.done ? 'adm-badge success' : step.optional ? 'adm-badge muted' : 'adm-badge neutral'}>
                {step.done ? '완료' : step.optional ? '선택' : '할 일'}
              </span>
            </li>
          ))}
        </ol>
      </section>

      <section className="easy-tiles">
        <Link to="/admin/easy/ai" className="easy-tile">
          <span className="easy-tile-label">AI</span>
          <strong>{ai.ready ? ai.name : '준비 안 됨'}</strong>
          <span>{aiLine(ai)}</span>
        </Link>
        <Link to="/admin/easy/tools" className="easy-tile">
          <span className="easy-tile-label">업무 도구</span>
          <strong>{tools.enabled}개 연결됨</strong>
          <span>{tools.enabled ? tools.items.filter((i) => i.enabled).map((i) => i.name).slice(0, 3).join(', ') : '연결하면 해곰이 대신 처리해요'}</span>
        </Link>
        <Link to="/admin/easy/people" className="easy-tile">
          <span className="easy-tile-label">구성원</span>
          <strong>함께 쓰는 사람 {people.adminCount + (people.memberCount || 0)}명</strong>
          <span>
            {people.loginMethods.length
              ? `회사 계정 로그인: ${people.loginMethods.map((m) => m.name).join(', ')}`
              : people.memberCount
                ? `주인 · 관리자 ${people.adminCount}명, 직원 ${people.memberCount}명`
                : '직원을 초대할 수 있어요'}
          </span>
        </Link>
        <Link to="/admin/easy/safety" className="easy-tile">
          <span className="easy-tile-label">안심</span>
          <strong>{safety.aiLeavesOffice ? '바깥 AI 사용 중' : '사무실 안에서 처리'}</strong>
          <span>되돌리기 어려운 일은 실행 전에 확인받아요</span>
        </Link>
      </section>

      <section className="adm-card">
        <h2 className="adm-card-title">이 컴퓨터</h2>
        <p className="easy-hw-line">{hardwareLine(hardware)}</p>
        <p className="adm-card-desc">
          <strong>{hardware.label}.</strong> {hardware.summary}
        </p>
      </section>
    </div>
  );
}
