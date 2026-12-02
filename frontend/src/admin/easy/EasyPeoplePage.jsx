import { Link } from 'react-router-dom';
import { useEasyOverview } from './useEasyOverview';
import LanAccessCard from './LanAccessCard';

// ==========================================
// 쉬운 설정 > 직원 — 누가 들어올 수 있는지
//   계정을 만들고 바꾸는 일은 세부 설정(Authentication)에서 한다
// ==========================================
export default function EasyPeoplePage() {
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

  const { people } = data;

  return (
    <div className="adm-page easy-page">
      <header>
        <h1 className="adm-page-title">직원</h1>
        <p className="adm-page-desc">누가 해곰에 들어올 수 있는지 보여 드려요.</p>
      </header>

      <section className="adm-card">
        <h2 className="adm-card-title">관리자 {people.adminCount}명</h2>
        <p className="adm-card-desc">설정을 바꿀 수 있는 사람이에요. 관리자 계정은 아이디와 비밀번호로 들어와요.</p>
        <ul className="easy-people-list">
          {people.admins.map((a) => (
            <li key={a.username}>
              <strong>{a.displayName}</strong>
              <span>{a.username}</span>
            </li>
          ))}
        </ul>
        <div className="easy-actions">
          <Link to="/admin/auth" className="adm-btn secondary">
            관리자 추가 · 비밀번호 바꾸기
          </Link>
        </div>
      </section>

      <section className="adm-card">
        <h2 className="adm-card-title">직원 로그인</h2>
        {people.loginMethods.length > 0 ? (
          <>
            <p className="adm-card-desc">직원은 회사 계정으로 들어와요. 따로 계정을 만들어 줄 필요가 없어요.</p>
            <ul className="easy-people-list">
              {people.loginMethods.map((m) => (
                <li key={m.id}>
                  <strong>{m.name}</strong>
                  <span>회사 계정으로 로그인</span>
                </li>
              ))}
            </ul>
          </>
        ) : (
          <>
            <div className="adm-alert warning">아직 직원이 들어올 방법이 없어요. 지금은 관리자 계정으로만 쓸 수 있어요.</div>
            <p className="adm-card-desc easy-gap">
              혼자 쓰신다면 이대로도 괜찮아요. 직원도 쓰게 하려면 회사 계정(Microsoft 365, Google Workspace 등)으로 로그인하도록 연결해요. 그러면 직원이
              퇴사해 회사 계정이 없어질 때 해곰에도 자동으로 못 들어와요.
            </p>
          </>
        )}
        <div className="easy-actions">
          <Link to="/admin/auth" className="adm-btn secondary">
            회사 계정 로그인 연결하기
          </Link>
        </div>
      </section>

      <LanAccessCard />
    </div>
  );
}
