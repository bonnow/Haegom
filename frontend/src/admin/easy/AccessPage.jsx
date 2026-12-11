import LanAccessCard from './LanAccessCard';
import OutsideAccessCard from './OutsideAccessCard';

// ==========================================
// 설정 › 시스템 › 접속 주소 — 이 PC 말고 어디에서 해곰을 열 수 있는지
//   사무실 안(같은 와이파이)과 사무실 밖(회사.haegom.com)
// ==========================================
export default function AccessPage() {
  return (
    <div className="adm-page easy-page">
      <header>
        <h1 className="adm-page-title">접속 주소</h1>
        <p className="adm-page-desc">이 PC 말고 다른 기기에서 해곰을 여는 주소예요. 사무실 안과 밖을 따로 켜고 꺼요.</p>
      </header>
      <LanAccessCard />
      <OutsideAccessCard />
    </div>
  );
}
