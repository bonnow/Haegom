import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, getErrorMessage } from '../../lib/api';
import { money } from '../../lib/money';
import DevicesCard from '../../portal/DevicesCard';

// ==========================================
// 쉬운 설정 > 직원 — 함께 쓰는 사람
//   초대 링크 만들기, 역할 바꾸기, 잠그기, 내보내기, 비밀번호 다시 정하게 하기 (backend/auth/peopleRoutes.js)
//   여기서 보이는 것은 이름 · 메일 · 역할 · 상태뿐이다. 다른 사람의 대화는 주인도 볼 수 없다.
//
//   밖에서도 쓰기 (해곰 Pro 에 단계가 있을 때만 보인다 — 2026-12-15 결정):
//     주인이 사람마다 켠다. 켜 둔 사람 수가 해곰 Pro 의 단계(Pro 10 · 25 · 50)를 정한다.
//     자리가 없으면 서버가 "어느 단계로 · 얼마" 를 돌려준다 → 확인 카드에서 주인이 눌러야 단계가 오르고 켜진다.
// ==========================================
const per = (interval) => (interval === 'year' ? '연' : '월');
const RANK_LABELS = { owner: '주인', admin: '관리자', member: '직원' };
const MFA_CHOICES = [
  { value: 'off', label: '쓰지 않기', hint: '비밀번호만으로 들어와요.' },
  { value: 'optional', label: '각자 정하기', hint: '쓰고 싶은 사람만 내 계정에서 켜요.' },
  { value: 'required', label: '모두 쓰기', hint: '아직 안 켠 사람은 다음에 로그인할 때 휴대폰 인증 앱을 등록해요.' },
];

function daysLeft(iso) {
  const ms = Date.parse(iso) - Date.now();
  if (ms <= 0) return '곧 닫혀요';
  const hours = Math.ceil(ms / 3600000);
  return hours <= 24 ? `${hours}시간 남음` : `${Math.ceil(hours / 24)}일 남음`;
}

export default function PeopleCard() {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState({ email: '', displayName: '', rank: 'member' });
  const [created, setCreated] = useState(null); // 방금 만든 링크 (이 화면에서만 보인다)
  const [copied, setCopied] = useState(false);
  const [mailOn, setMailOn] = useState(true); // 초대 메일도 보내기 (내 메일이 연결되어 있을 때만 보인다)
  const [openRow, setOpenRow] = useState(null); // 관리 단추를 펼친 사람
  const [myDevices, setMyDevices] = useState(false); // 내 기기 등록 카드를 여기서 바로 펼친다
  const [confirmRemove, setConfirmRemove] = useState(null);
  const [notice, setNotice] = useState('');
  const [upgrade, setUpgrade] = useState(null); // 자리가 없어서 확인을 기다리는 것: { username, person, needs }

  const load = useCallback(() => {
    return api
      .get('/admin/people')
      .then((res) => {
        setData(res.data);
        setError('');
      })
      .catch((err) => setError(getErrorMessage(err, '불러오지 못했어요. 잠시 뒤 다시 열어 주세요.')));
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  // 서버에 일을 시키고, 돌아온 목록으로 화면을 바꾼다
  async function run(request, fallback, after) {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const res = await request();
      const { created: link, removed, ...rest } = res.data;
      if (rest.people) setData(rest);
      if (after) after({ link, removed });
    } catch (err) {
      setError(getErrorMessage(err, fallback));
    } finally {
      setBusy(false);
    }
  }

  function invite(e) {
    e.preventDefault();
    run(
      () => api.post('/admin/people/invites', { ...form, sendMail: Boolean(data.canMail && mailOn) }),
      '초대 링크를 만들지 못했어요. 다시 시도해 주세요.',
      ({ link }) => {
        setCreated(link);
        setCopied(false);
        setForm({ email: '', displayName: '', rank: 'member' });
      }
    );
  }

  // 기기 등록 링크 — 휴대폰을 바꿨거나, 밖에서 새 기기로 들어오려다 막힌 사람에게 (내 메일이 연결되어 있으면 메일로도 간다)
  function deviceLink(person) {
    run(
      () => api.post(`/admin/people/${encodeURIComponent(person.username)}/device-link`, { sendMail: Boolean(data.canMail) }),
      '기기 등록 링크를 만들지 못했어요. 다시 시도해 주세요.',
      ({ link }) => {
        setCreated(link);
        setCopied(false);
        setOpenRow(null);
      }
    );
  }
  function clearDevices(person) {
    run(() => api.delete(`/admin/people/${encodeURIComponent(person.username)}/devices`), '기기를 끊지 못했어요. 다시 시도해 주세요.', () => {
      setNotice(`${person.displayName} 님의 기기를 모두 끊었어요. 열려 있던 화면도 닫혔어요.`);
      setOpenRow(null);
    });
  }

  function resetLink(person) {
    run(
      () => api.post(`/admin/people/${encodeURIComponent(person.username)}/reset-link`),
      '링크를 만들지 못했어요. 다시 시도해 주세요.',
      ({ link }) => {
        setCreated(link);
        setCopied(false);
        setOpenRow(null);
      }
    );
  }

  function update(person, changes, message) {
    run(
      () => api.put(`/admin/people/${encodeURIComponent(person.username)}`, changes),
      '바꾸지 못했어요. 다시 시도해 주세요.',
      () => {
        setNotice(message);
        setOpenRow(null);
      }
    );
  }

  function resetMfa(person) {
    run(
      () => api.delete(`/admin/people/${encodeURIComponent(person.username)}/mfa`),
      '초기화하지 못했어요. 다시 시도해 주세요.',
      () => {
        setNotice(`${person.displayName} 님의 2단계 인증을 초기화했어요.`);
        setOpenRow(null);
      }
    );
  }

  function remove(person) {
    run(
      () => api.delete(`/admin/people/${encodeURIComponent(person.username)}`),
      '내보내지 못했어요. 다시 시도해 주세요.',
      () => {
        setNotice(`${person.displayName} 님을 내보냈어요. 계정과 대화를 지웠어요.`);
        setConfirmRemove(null);
        setOpenRow(null);
      }
    );
  }

  // 밖에서도 쓰기 켜고 끄기. confirmPlan: 확인 카드에서 주인이 누른 단계
  async function setOutside(person, enabled, confirmPlan = null) {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const res = await api.put(`/admin/people/${encodeURIComponent(person.username)}/outside`, { enabled, ...(confirmPlan ? { upgradeTo: confirmPlan } : {}) });
      setData(res.data);
      setUpgrade(null);
      const tier = res.data.outside && res.data.outside.tier;
      if (!enabled) setNotice(`${person.displayName} 님은 이제 사무실 안에서만 써요.`);
      else if (confirmPlan && tier && tier.id === confirmPlan) setNotice(`${tier.name} 로 바꾸고, ${person.displayName} 님이 밖에서도 쓸 수 있게 했어요.`);
      else setNotice(`${person.displayName} 님이 이제 사무실 밖에서도 쓸 수 있어요.`);
    } catch (err) {
      const body = (err.response && err.response.data) || {};
      if (body.code === 'upgrade_needed' && body.needs) setUpgrade({ username: person.username, person, needs: body.needs });
      else {
        setUpgrade(null);
        setError(getErrorMessage(err, '바꾸지 못했어요. 다시 시도해 주세요.'));
      }
    } finally {
      setBusy(false);
    }
  }

  function revoke(invite) {
    run(() => api.delete(`/admin/people/invites/${invite.id}`), '지우지 못했어요. 다시 시도해 주세요.', () => {
      if (created && created.id === invite.id) setCreated(null);
    });
  }

  function setMfaMode(mode) {
    setBusy(true);
    setError('');
    api
      .put('/admin/auth/mfa', { local: { mode } })
      .then(() => load())
      .catch((err) => setError(getErrorMessage(err, '바꾸지 못했어요. 다시 시도해 주세요.')))
      .finally(() => setBusy(false));
  }

  async function copy(text) {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  }

  if (!data) {
    return (
      <section className="adm-card">
        <h2 className="adm-card-title">함께 쓰는 사람</h2>
        {error ? (
          <div className="adm-alert error" role="alert">
            {error}
          </div>
        ) : (
          <p className="adm-card-desc">불러오는 중…</p>
        )}
      </section>
    );
  }

  const isOwner = data.me.rank === 'owner';
  const pendingInvites = data.invites.filter((i) => i.kind === 'invite');
  const pendingResets = data.invites.filter((i) => i.kind === 'reset');
  const devicesOn = Boolean(data.devices && data.devices.active); // 밖에서 쓰기가 켜져 있다 — 등록한 기기만 들어온다
  const seats = data.outside && data.outside.limited ? data.outside : null; // 사람마다 켜야 하는 구독일 때만
  const canSetOutside = Boolean(seats && data.me.canSetOutside);

  return (
    <>
      <section className="adm-card easy-people">
        <h2 className="adm-card-title">함께 쓰는 사람 {data.people.length}명</h2>
        <p className="adm-card-desc">
          주인과 관리자는 설정을 바꿀 수 있어요. 직원은 해곰에게 일을 맡기기만 해요. 다른 사람의 대화는 주인도 볼 수 없어요.
        </p>

        {seats && (
          <p className="easy-seats">
            사무실 밖에서도 쓰는 사람 <strong>{seats.used}명</strong>
            {seats.tier && (
              <>
                {' '}
                / {seats.tier.seats}명 · <Link to="/admin/pro">{seats.tier.name}</Link>
              </>
            )}
            {seats.pendingTier && <span> · 다음 결제부터 {seats.pendingTier.name}</span>}
            <small>{canSetOutside ? '초대한 사람은 자리가 남아 있으면 저절로 밖에서도 쓸 수 있어요. 아래에서 사람마다 끄고 켤 수 있고, 사무실 안에서만 쓰는 사람은 세지 않아요.' : '밖에서도 쓸 사람은 주인이 정해요.'}</small>
          </p>
        )}

        {error && (
          <div className="adm-alert error" role="alert">
            {error}
          </div>
        )}
        {notice && (
          <div className="adm-alert success" role="status">
            {notice}
          </div>
        )}

        <ul className="easy-person-list">
          {data.people.map((p) => {
            const open = openRow === p.username;
            const pendingReset = pendingResets.find((i) => i.username.toLowerCase() === p.username.toLowerCase());
            return (
              <li key={p.username} className={p.disabled ? 'easy-person disabled' : 'easy-person'}>
                <div className="easy-person-main">
                  <div className="easy-person-who">
                    <strong>
                      {p.displayName}
                      {p.self && <span className="easy-person-me"> (나)</span>}
                    </strong>
                    <span>{p.email || p.username}</span>
                  </div>
                  <div className="easy-person-tags">
                    <span className={p.rank === 'member' ? 'adm-badge muted' : 'adm-badge neutral'}>{RANK_LABELS[p.rank]}</span>
                    {p.disabled && <span className="adm-badge warning">잠김</span>}
                    {p.mfaEnrolled && <span className="adm-badge success">2단계 인증</span>}
                    {seats && p.outsideRequested && <span className="adm-badge warning">밖에서 쓰기를 요청했어요</span>}
                    {/* 내 기기는 내가 바로 등록한다 — 남에게 요청할 일이 아니다. 다른 사람의 요청은 아래 "기기 등록 링크 보내기" 로 답한다 */}
                    {devicesOn && p.deviceRequested && !p.self && <span className="adm-badge warning">기기 등록을 요청했어요</span>}
                    {devicesOn && p.self && (p.deviceRequested || p.devices === 0) && (
                      <button type="button" className="adm-btn primary small" onClick={() => setMyDevices(true)}>
                        밖에서 쓸 내 기기 등록하기
                      </button>
                    )}
                    {devicesOn && p.devices > 0 && <span className="adm-badge">기기 {p.devices}대</span>}
                    {pendingReset && <span className="adm-badge muted">비밀번호 링크 {daysLeft(pendingReset.expiresAt)}</span>}
                  </div>
                  {/* 주인은 언제나 밖에서 쓸 수 있다 — 끌 수 없는 체크 칸(회색)은 꺼진 것처럼 보여서, 켜져 있다는 표시로 바꿨다 */}
                  {seats && !p.disabled && p.outsideFixed && <span className="adm-badge success" title="주인은 언제나 밖에서 쓸 수 있어요">밖에서도 쓰기 켜짐</span>}
                  {seats && !p.disabled && !p.outsideFixed && (
                    <label className={!canSetOutside ? 'easy-outside-switch fixed' : 'easy-outside-switch'}>
                      <input type="checkbox" checked={p.outside} disabled={busy || !canSetOutside} onChange={(e) => setOutside(p, e.target.checked)} />
                      <span>밖에서도 쓰기</span>
                    </label>
                  )}
                  {p.canManage && (
                    <button
                      type="button"
                      className="adm-btn secondary small"
                      aria-expanded={open}
                      onClick={() => {
                        setOpenRow(open ? null : p.username);
                        setConfirmRemove(null);
                      }}
                    >
                      {open ? '닫기' : '관리'}
                    </button>
                  )}
                </div>

                {upgrade && upgrade.username === p.username && (
                  <div className="easy-person-confirm upgrade" role="alertdialog" aria-label={`${upgrade.needs.plan.name} 로 바꾸기`}>
                    {upgrade.needs.kind === 'keep' ? (
                      <p>
                        다음 결제부터 {upgrade.needs.from.name}({upgrade.needs.from.seats}명까지)로 내리기로 해 두셨어요. {p.displayName} 님을 켜면 밖에서 쓰는 분이 {seats.used + 1}명이 되어서, 내리지 않고{' '}
                        <strong>{upgrade.needs.plan.name}</strong>({per(upgrade.needs.interval)} {money(upgrade.needs.price, upgrade.needs.currency)})을 그대로 써요. 지금 더 결제되는 돈은 없어요.
                      </p>
                    ) : (
                      <p>
                        밖에서 쓰는 분이 {seats.used + 1}명이 돼요. {upgrade.needs.from.name}은 {upgrade.needs.from.seats}명까지라서, <strong>{upgrade.needs.plan.name}</strong>({upgrade.needs.plan.seats}명까지 · {per(upgrade.needs.interval)}{' '}
                        {money(upgrade.needs.price, upgrade.needs.currency)})로 바뀌어요. 이번 결제 기간의 남은 날만큼인 <strong>약 {money(upgrade.needs.chargeNow, upgrade.needs.currency)}</strong>이 구독에 등록한 카드로 지금 결제돼요. 정확한 금액은 결제 회사가 계산해서 영수증으로 보내요.
                      </p>
                    )}
                    <div className="easy-actions">
                      <button type="button" className="adm-btn primary" disabled={busy} onClick={() => setOutside(p, true, upgrade.needs.plan.id)}>
                        {busy ? '바꾸는 중…' : upgrade.needs.kind === 'keep' ? '그대로 쓰고 켜기' : '바꾸고 켜기'}
                      </button>
                      <button type="button" className="adm-btn secondary" disabled={busy} onClick={() => setUpgrade(null)}>
                        그만두기
                      </button>
                    </div>
                  </div>
                )}

                {open && confirmRemove !== p.username && (
                  <div className="easy-person-actions">
                    {!p.disabled && (
                      <button type="button" className="adm-btn secondary small" disabled={busy} onClick={() => resetLink(p)}>
                        비밀번호 다시 정하게 하기
                      </button>
                    )}
                    {devicesOn && !p.disabled && (
                      <button type="button" className="adm-btn secondary small" disabled={busy} onClick={() => deviceLink(p)}>
                        기기 등록 링크 보내기
                      </button>
                    )}
                    {devicesOn && p.devices > 0 && (
                      <button type="button" className="adm-btn secondary small" disabled={busy} onClick={() => clearDevices(p)}>
                        기기 모두 끊기
                      </button>
                    )}
                    {isOwner && p.rank === 'member' && (
                      <button
                        type="button"
                        className="adm-btn secondary small"
                        disabled={busy}
                        onClick={() => update(p, { rank: 'admin' }, `${p.displayName} 님을 관리자로 바꿨어요.`)}
                      >
                        관리자로 바꾸기
                      </button>
                    )}
                    {isOwner && p.rank === 'admin' && (
                      <button
                        type="button"
                        className="adm-btn secondary small"
                        disabled={busy}
                        onClick={() => update(p, { rank: 'member' }, `${p.displayName} 님을 직원으로 바꿨어요.`)}
                      >
                        직원으로 바꾸기
                      </button>
                    )}
                    {p.mfaEnrolled && (
                      <button type="button" className="adm-btn secondary small" disabled={busy} onClick={() => resetMfa(p)}>
                        2단계 인증 초기화
                      </button>
                    )}
                    <button
                      type="button"
                      className="adm-btn secondary small"
                      disabled={busy}
                      onClick={() =>
                        update(
                          p,
                          { disabled: !p.disabled },
                          p.disabled ? `${p.displayName} 님의 잠금을 풀었어요.` : `${p.displayName} 님을 잠갔어요. 지금 열어 둔 화면도 닫혀요.`
                        )
                      }
                    >
                      {p.disabled ? '잠금 풀기' : '잠그기'}
                    </button>
                    <button type="button" className="adm-btn danger small" disabled={busy} onClick={() => setConfirmRemove(p.username)}>
                      내보내기
                    </button>
                  </div>
                )}

                {open && confirmRemove === p.username && (
                  <div className="easy-person-confirm" role="alertdialog" aria-label={`${p.displayName} 님 내보내기`}>
                    <p>
                      {p.displayName} 님의 계정과 대화를 지워요. 되돌릴 수 없어요. 잠깐 못 들어오게만 하려면 잠그기를 쓰세요.
                    </p>
                    <div className="easy-actions">
                      <button type="button" className="adm-btn danger" disabled={busy} onClick={() => remove(p)}>
                        {busy ? '내보내는 중…' : '내보내기'}
                      </button>
                      <button type="button" className="adm-btn secondary" disabled={busy} onClick={() => setConfirmRemove(null)}>
                        그만두기
                      </button>
                    </div>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      </section>

      {/* 밖에서 쓸 내 기기 — 내 계정까지 찾아가지 않고 여기서 QR 을 찍어 등록한다 */}
      {myDevices && <DevicesCard />}

      <section className="adm-card easy-invite">
        <h2 className="adm-card-title">사람 초대하기</h2>
        {data.localLoginEnabled ? (
          <>
            <p className="adm-card-desc">메일 주소를 넣으면 초대 링크가 나와요. 받은 사람이 링크를 열어 이름과 비밀번호를 직접 정해요.</p>
            <form className="easy-invite-form" onSubmit={invite}>
              <label className="easy-field">
                <span>메일 주소</span>
                <input
                  className="adm-input"
                  type="email"
                  inputMode="email"
                  autoComplete="off"
                  placeholder="kim@company.com"
                  value={form.email}
                  onChange={(e) => setForm({ ...form, email: e.target.value })}
                  required
                />
              </label>
              <label className="easy-field">
                <span>이름 (안 넣어도 돼요)</span>
                <input
                  className="adm-input"
                  autoComplete="off"
                  placeholder="김민수"
                  value={form.displayName}
                  onChange={(e) => setForm({ ...form, displayName: e.target.value })}
                />
              </label>
              {data.me.canInviteAdmin && (
                <label className="easy-field">
                  <span>역할</span>
                  <select className="adm-input" value={form.rank} onChange={(e) => setForm({ ...form, rank: e.target.value })}>
                    <option value="member">직원 (해곰에게 일을 맡겨요)</option>
                    <option value="admin">관리자 (설정을 바꾸고 직원을 초대해요)</option>
                  </select>
                </label>
              )}
              {devicesOn && (
                <p className="adm-help easy-invite-rule">
                  밖에서는 <strong>등록한 기기에서만</strong> 들어올 수 있어요. 초대 링크를 연 기기가 자동으로 등록되니, 앞으로 쓸 휴대폰이나 PC 에서 열게 해 주세요. (한 사람에 {data.devices.max}대, {data.devices.days}일 안 쓰면 풀려요)
                </p>
              )}
              {data.canMail ? (
                <label className="easy-invite-mail">
                  <input type="checkbox" checked={mailOn} onChange={(e) => setMailOn(e.target.checked)} />
                  초대 메일도 보내기 <span className="adm-help">내 메일로, 정해진 안내 글과 링크가 가요.</span>
                </label>
              ) : (
                <p className="adm-help easy-invite-mail">
                  내 계정에서 메일을 연결해 두면 초대 메일을 바로 보낼 수 있어요. <a href="/account?tab=mail">내 계정 열기</a>
                </p>
              )}
              <div className="easy-actions">
                <button type="submit" className="adm-btn primary" disabled={busy || !form.email.trim()}>
                  {busy ? '만드는 중…' : data.canMail && mailOn ? '초대하기' : '초대 링크 만들기'}
                </button>
              </div>
            </form>
          </>
        ) : (
          <div className="adm-alert info">해곰 계정 로그인이 꺼져 있어서 초대할 수 없어요. 사람 › 로그인 방법에서 켤 수 있어요.</div>
        )}

        {created && (
          <div className="easy-invite-link" role="status">
            <h3>
              {created.kind === 'device' ? `${created.username} 님이 등록할 기기에서 이 링크를 열게 해 주세요` : created.kind === 'reset' ? `${created.username} 님에게 이 링크를 전해 주세요` : `${created.username} 님에게 이 링크를 보내 주세요`}
            </h3>
            {created.mail && created.mail.sent && <div className="adm-alert success">{created.username} 님에게 메일로 보냈어요. 아래 링크는 메일이 안 갔을 때를 위한 거예요.</div>}
            {created.mail && !created.mail.sent && <div className="adm-alert warning">{created.mail.reason} 아래 링크를 직접 전해 주세요.</div>}
            <div className="easy-lan-open">
              {created.qr && <img className="easy-lan-qr" src={created.qr} alt="링크로 가는 QR 코드" width="168" height="168" />}
              <div className="easy-lan-how">
                <p className="easy-invite-url">{created.link}</p>
                <div className="easy-actions">
                  <button type="button" className="adm-btn primary" onClick={() => copy(created.link)}>
                    {copied ? '복사했어요' : '링크 복사'}
                  </button>
                  <button type="button" className="adm-btn secondary" onClick={() => setCreated(null)}>
                    전했어요
                  </button>
                </div>
              </div>
            </div>
            {created.reach === 'this_pc' && (
              <div className="adm-alert warning">
                이 링크는 지금 이 컴퓨터에서만 열려요. 다른 PC 나 휴대폰에서 열게 하려면 아래 “사무실 다른 기기에서도 쓰기” 를 켠 뒤 링크를 다시 만들어 주세요.
              </div>
            )}
            <ul className="easy-lan-notes">
              {created.reach === 'office' && <li>이 PC 와 같은 와이파이 · 랜에 있는 기기에서 열려요.</li>}
              {created.reach === 'outside' && (
                <li>
                  <strong>이 링크를 연 기기가 등록돼요.</strong> 사무실 밖에서는 등록한 기기에서만 들어올 수 있으니, 앞으로 쓸 휴대폰이나 PC 에서 열게 해 주세요.
                </li>
              )}
              {created.kind === 'device' && <li>링크만으로 들어올 수는 없어요. 등록한 뒤 비밀번호로 로그인해요.</li>}
              <li>
                한 번만 쓸 수 있고, {created.kind === 'invite' ? '7일' : '24시간'} 뒤에 닫혀요.
              </li>
              <li>이 화면을 닫으면 링크를 다시 볼 수 없어요. 잃어버리면 새로 만들면 돼요 (예전 링크는 닫혀요).</li>
              {created.kind === 'reset' && <li>새 비밀번호를 정하면 그 사람이 열어 둔 다른 화면은 모두 닫혀요.</li>}
            </ul>
          </div>
        )}

        {pendingInvites.length > 0 && (
          <>
            <h3 className="easy-subtitle">아직 안 들어온 초대 {pendingInvites.length}건</h3>
            <ul className="easy-person-list">
              {pendingInvites.map((i) => (
                <li key={i.id} className="easy-person">
                  <div className="easy-person-main">
                    <div className="easy-person-who">
                      <strong>{i.displayName || i.username}</strong>
                      <span>
                        {i.displayName ? `${i.username} · ` : ''}
                        {daysLeft(i.expiresAt)}
                      </span>
                    </div>
                    <div className="easy-person-tags">
                      <span className={i.rank === 'member' ? 'adm-badge muted' : 'adm-badge neutral'}>{RANK_LABELS[i.rank]}</span>
                    </div>
                    {i.canManage && (
                      <button type="button" className="adm-btn secondary small" disabled={busy} onClick={() => revoke(i)}>
                        초대 지우기
                      </button>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          </>
        )}
      </section>

      <section className="adm-card">
        <h2 className="adm-card-title">2단계 인증</h2>
        <p className="adm-card-desc">
          비밀번호를 넣은 뒤 휴대폰 인증 앱의 숫자 6자리를 한 번 더 넣는 방식이에요. 비밀번호가 새어도 다른 사람이 못 들어와요.
        </p>
        <div className="easy-choice-list" role="radiogroup" aria-label="2단계 인증">
          {MFA_CHOICES.map((c) => (
            <label key={c.value} className={data.mfa.mode === c.value ? 'easy-choice selected' : 'easy-choice'}>
              <input type="radio" name="mfa-mode" value={c.value} checked={data.mfa.mode === c.value} disabled={busy} onChange={() => setMfaMode(c.value)} />
              <span>
                <strong>{c.label}</strong>
                <small>{c.hint}</small>
              </span>
            </label>
          ))}
        </div>
      </section>
    </>
  );
}
