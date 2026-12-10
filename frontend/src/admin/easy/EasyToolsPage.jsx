import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api, getErrorMessage } from '../../lib/api';
import { useEasyOverview } from './useEasyOverview';
import SearchCard from './SearchCard';
import MailSetupCard from './MailSetupCard';
import BookingMailCard from './BookingMailCard';

// 연결 종류를 쉬운 말로 (없으면 서버가 준 설명을 그대로 쓴다)
const PLAIN = {
  servicenow: 'IT 요청·티켓 관리',
  jira: '업무·이슈 관리',
  confluence: '사내 문서',
  m365: '메일·일정·파일 (Outlook, OneDrive)',
  slack: '메신저',
  teams: '메신저·회의',
  google: 'Gmail · Google 캘린더',
  rest: '그 밖의 시스템 (주소를 직접 넣어 연결)',
  websearch: '인터넷 검색',
};

// ==========================================
// 쉬운 설정 > 업무 도구
//   켜고 끄기는 여기서, 주소·권한·동작별 설정은 세부 설정(Integrations)에서
// ==========================================
export default function EasyToolsPage() {
  const { data, error, reload } = useEasyOverview();
  const [busyId, setBusyId] = useState('');
  const [actionError, setActionError] = useState('');
  const [params] = useSearchParams();
  const connected = params.get('connected');
  const connectError = params.get('connect_error');

  async function toggle(item) {
    setBusyId(item.id);
    setActionError('');
    try {
      await api.put(`/admin/integrations/${encodeURIComponent(item.id)}/enabled`, { enabled: !item.enabled });
      await reload();
    } catch (err) {
      setActionError(getErrorMessage(err, '바꾸지 못했어요. 다시 시도해 주세요.'));
    } finally {
      setBusyId('');
    }
  }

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

  const { tools } = data;

  return (
    <div className="adm-page easy-page">
      <header>
        <h1 className="adm-page-title">업무 도구</h1>
        <p className="adm-page-desc">연결해 두면 해곰이 그 도구에서 찾아보고, 대신 처리해요. 되돌리기 어려운 일은 실행 전에 꼭 확인받아요.</p>
      </header>

      {connected === 'google' && (
        <div className="adm-alert success" role="status">
          Google 이 연결됐어요. 이제 해곰에게 메일과 일정을 물어볼 수 있어요.
        </div>
      )}
      {connectError && (
        <div className="adm-alert error" role="alert">
          {connectError === 'denied' ? 'Google 로그인을 취소하셨어요.' : connectError === 'scope' ? '메일과 캘린더 권한을 모두 허용해야 연결돼요.' : connectError === 'not_configured' ? 'Google 연결이 아직 준비되지 않았어요.' : 'Google 에 연결하지 못했어요. 다시 시도해 주세요.'}
        </div>
      )}

      <MailSetupCard />

      <BookingMailCard />

      <SearchCard onChanged={reload} />

      <section className="adm-card">
        <h2 className="adm-card-title">연결된 도구</h2>
        {tools.items.length === 0 ? (
          <p className="adm-card-desc">아직 연결된 도구가 없어요. 아래에서 쓰고 계신 것을 골라 주세요.</p>
        ) : (
          <ul className="easy-tool-list">
            {tools.items.map((item) => (
              <li key={item.id} className="easy-tool-row">
                <span className="easy-tool-icon" aria-hidden="true">
                  {item.icon}
                </span>
                <span className="easy-tool-main">
                  <strong>{item.name}</strong>
                  <span>
                    {PLAIN[item.type] || item.typeLabel}
                    {item.leavesNetwork ? ' · 사무실 밖과 연결' : ''}
                  </span>
                </span>
                <Link to={`/admin/integrations/${encodeURIComponent(item.id)}`} className="adm-btn ghost small">
                  세부 설정
                </Link>
                <label className="adm-toggle easy-tool-toggle">
                  <input type="checkbox" checked={item.enabled} disabled={busyId === item.id} onChange={() => toggle(item)} />
                  <span className="adm-toggle-track" aria-hidden="true">
                    <span className="adm-toggle-thumb" />
                  </span>
                  <span className="adm-toggle-label">{item.enabled ? '사용 중' : '꺼짐'}</span>
                </label>
              </li>
            ))}
          </ul>
        )}
        {actionError && (
          <div className="adm-alert error" role="alert">
            {actionError}
          </div>
        )}
      </section>

      <section className="adm-card">
        <h2 className="adm-card-title">새로 연결하기</h2>
        <p className="adm-card-desc">고르면 연결 화면이 열려요. 주소와 로그인 정보만 넣으면 되고, 나머지 항목은 그대로 두셔도 돼요.</p>
        <div className="easy-tool-grid">
          {tools.available.filter((c) => c.type !== 'websearch').map((c) =>
            c.oauthSignIn ? (
              // 로그인 버튼으로 연결하는 도구 — 주소·토큰을 넣는 화면으로 보내지 않는다
              <a key={c.type} href={`/api/admin/easy/${encodeURIComponent(c.type)}/start?returnTo=${encodeURIComponent('/admin/easy/tools')}`} className="easy-tool-tile">
                <span className="easy-tool-icon" aria-hidden="true">
                  {c.icon}
                </span>
                <strong>{c.label}</strong>
                <span>{PLAIN[c.type] || c.description}</span>
                <span className="adm-badge success">로그인 한 번으로 연결</span>
              </a>
            ) : (
              <Link key={c.type} to={`/admin/integrations/new/${encodeURIComponent(c.type)}`} className="easy-tool-tile">
                <span className="easy-tool-icon" aria-hidden="true">
                  {c.icon}
                </span>
                <strong>{c.label}</strong>
                <span>{PLAIN[c.type] || c.description}</span>
                {c.leavesNetwork && <span className="adm-badge warning">사무실 밖과 연결</span>}
              </Link>
            )
          )}
        </div>
      </section>

      <p className="easy-expert-hint">
        동작을 하나씩 켜고 끄거나, 누가 쓸 수 있는지 정하려면 <Link to="/admin/integrations">세부 설정 (Integrations)</Link> 에서 할 수 있어요.
      </p>
    </div>
  );
}
