import { useEffect, useState } from 'react';
import { api, getErrorMessage } from '../../lib/api';
import IntegrationsTabs from '../components/integrations/IntegrationsTabs';

// ==========================================
// 관리자 > Integrations > Directory
//   "인프라팀이 누구예요?" 에 어떻게 답할지의 기준 —
//   묻는 사람이 IT 담당자인지, 팀 연락 창구가 무엇인지를 어느 시스템에서 가져올지 고른다.
// ==========================================
export default function DirectoryPage() {
  const [data, setData] = useState(null);
  const [draft, setDraft] = useState(null);
  const [loadError, setLoadError] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState(null);

  useEffect(() => {
    let cancelled = false;
    api
      .get('/admin/integrations/directory')
      .then((res) => {
        if (cancelled) return;
        setData(res.data);
        setDraft({
          personSource: res.data.personSource,
          teamSource: res.data.teamSource,
          staffRoles: res.data.staffRoles.join(', '),
          staffGroups: res.data.staffGroups.join(', '),
        });
      })
      .catch((err) => {
        if (!cancelled) setLoadError(getErrorMessage(err, '주소록 설정을 불러오지 못했어요.'));
      });
    return () => {
      cancelled = true;
    };
  }, []);

  async function save() {
    setBusy(true);
    setMessage(null);
    try {
      const res = await api.put('/admin/integrations/directory', draft);
      setData(res.data);
      setMessage({ ok: true, text: '저장했어요.' });
    } catch (err) {
      setMessage({ ok: false, text: getErrorMessage(err, '저장하지 못했어요.') });
    }
    setBusy(false);
  }

  return (
    <div className="adm-page wide">
      <header className="adm-page-header">
        <h2 className="adm-page-title">주소록</h2>
        <p className="adm-page-desc">
          누구에게 연락해야 하는지 물으면 묻는 사람에 따라 답이 달라야 해요. IT 담당자에게는 이름을 알려 줄 수 있지만, 나머지 사람에게는 요청을 대신 올려 주는 편이 좋아요. 그 판단에 쓰는 정보를 여기서 정해요.
        </p>
      </header>

      <IntegrationsTabs />

      {loadError && <div className="adm-alert error">{loadError}</div>}
      {!data && !loadError && <p className="adm-help">불러오는 중…</p>}

      {data && data.candidates.length === 0 && (
        <div className="adm-alert warning">
          아직 사람을 찾아볼 수 있는 시스템이 연결되지 않았어요. 연결하기 전에는 모두를 일반 사용자로 보고, 해곰이 사람 이름을 알려 주는 대신 요청을 올려 주겠다고 해요.
        </div>
      )}

      {data && draft && (
        <>
          <div className="adm-card">
            <div className="adm-card-header">
              <div>
                <h3 className="adm-card-title">기준 시스템</h3>
                <p className="adm-card-desc">
                  지금은 보통 ServiceNow 에 이 정보가 있어요. 나중에 계정 관리 시스템(IAM)을 연결하면 그쪽으로 바꾸세요. 티켓 도구보다 정확해요.
                </p>
              </div>
              <button type="button" className="adm-btn primary" onClick={save} disabled={busy}>
                {busy ? '저장하는 중…' : '저장'}
              </button>
            </div>

            <label className="adm-label" htmlFor="dir-person">
              이 사람이 누구인지 (역할과 소속 팀)
            </label>
            <select
              id="dir-person"
              className="adm-input"
              value={draft.personSource}
              onChange={(e) => setDraft({ ...draft, personSource: e.target.value })}
            >
              <option value="">자동으로 고르기</option>
              {data.candidates.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
            <p className="adm-help">
              {data.effectivePersonSource ? `지금 ${data.effectivePersonSource.name} 을(를) 쓰고 있어요.` : '아직 쓸 것이 없어요.'}
            </p>

            <label className="adm-label" htmlFor="dir-team">
              팀에 연락하는 방법
            </label>
            <select
              id="dir-team"
              className="adm-input"
              value={draft.teamSource}
              onChange={(e) => setDraft({ ...draft, teamSource: e.target.value })}
            >
              <option value="">자동으로 고르기</option>
              {data.candidates.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
            <p className="adm-help">
              {data.effectiveTeamSource ? `지금 ${data.effectiveTeamSource.name} 을(를) 쓰고 있어요.` : '아직 쓸 것이 없어요.'}
            </p>
          </div>

          <div className="adm-card">
            <div className="adm-card-header">
              <div>
                <h3 className="adm-card-title">IT 담당자로 보는 사람</h3>
                <p className="adm-card-desc">
                  여기에 맞는 사람에게는 팀에 누가 있는지 알려 줄 수 있어요. 나머지에게는 팀 공용 주소를 알려 주고 요청을 올려 주겠다고 해요. 사람 이름은 알려 주지 않아요. 알 수 없을 때는 일반 사용자로 봐요.
                </p>
              </div>
            </div>

            <label className="adm-label" htmlFor="dir-roles">
              역할 <span className="adm-optional">쉼표로 구분</span>
            </label>
            <input
              id="dir-roles"
              className="adm-input"
              type="text"
              value={draft.staffRoles}
              onChange={(e) => setDraft({ ...draft, staffRoles: e.target.value })}
              placeholder="itil, admin"
            />

            <label className="adm-label" htmlFor="dir-groups">
              또는 이 팀의 구성원 <span className="adm-optional">쉼표로 구분</span>
            </label>
            <input
              id="dir-groups"
              className="adm-input"
              type="text"
              value={draft.staffGroups}
              onChange={(e) => setDraft({ ...draft, staffGroups: e.target.value })}
              placeholder="Service Desk, Infrastructure"
            />
            <p className="adm-help">대소문자는 구분하지 않아요.</p>
          </div>

          {message && (
            <div className={message.ok ? 'adm-alert success' : 'adm-alert error'} role={message.ok ? 'status' : 'alert'}>
              {message.text}
            </div>
          )}
        </>
      )}
    </div>
  );
}
