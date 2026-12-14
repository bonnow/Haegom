import { useEasyOverview } from './useEasyOverview';
import PeopleCard from './PeopleCard';

// ==========================================
// 설정 › 구성원 › 구성원 · 초대 — 누가 들어올 수 있는지
//   사람을 초대하고 내보내는 일은 여기서, 회사 계정(SSO) 연결은 로그인 · 2단계 인증에서 한다
//   (다른 기기에서 여는 주소는 시스템 › 접속 주소로 옮겼다)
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


  return (
    <div className="adm-page easy-page">
      <header>
        <h1 className="adm-page-title">구성원 · 초대</h1>
        <p className="adm-page-desc">누가 해곰을 쓰는지 보고, 초대하고, 내보내요.</p>
      </header>

      <PeopleCard />
    </div>
  );
}
