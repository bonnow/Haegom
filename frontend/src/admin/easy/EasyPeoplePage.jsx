import { Link } from 'react-router-dom';
import { useEasyOverview } from './useEasyOverview';
import LanAccessCard from './LanAccessCard';
import OutsideAccessCard from './OutsideAccessCard';
import PeopleCard from './PeopleCard';

// ==========================================
// 쉬운 설정 > 직원 — 누가 들어올 수 있는지
//   사람을 초대하고 내보내는 일은 여기서, 회사 계정(SSO) 연결은 세부 설정(Authentication)에서 한다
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
        <p className="adm-page-desc">누가 해곰을 쓰는지 보고, 초대하고, 내보내요.</p>
      </header>

      <PeopleCard />

      <section className="adm-card">
        <h2 className="adm-card-title">회사 계정으로 로그인</h2>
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
            <p className="adm-card-desc">
              회사에 Microsoft 365 나 Google Workspace 같은 회사 계정이 있으면 그것으로 로그인하게 연결할 수 있어요. 그러면 초대하지 않아도 되고, 퇴사해 회사
              계정이 없어지면 해곰에도 자동으로 못 들어와요. 없으면 위의 초대만으로 충분해요.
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
      <OutsideAccessCard />
    </div>
  );
}
