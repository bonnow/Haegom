import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, getErrorMessage } from '../../lib/api';
import { money } from '../../lib/money';

// ==========================================
// 설정 › 해곰 Pro
//   무료(이 PC · 사무실 안)와 Pro(사무실 밖 · 휴대폰)의 차이를 보여 주고, 구독해서 받은 코드를 넣는 곳.
//   구독은 웹 페이지에서 한다 → 코드가 메일로 온다 → 여기에 넣는다 (relay/billing.js).
//   가격 (2026-12-15 주인의 결정): 기능은 같고, 사무실 밖에서 쓰는 사람 수에 따라 세 단계.
//     Pro 10 (10명까지 · 월 9,900원) · Pro 25 (25명까지 · 19,900원) · Pro 50 (50명까지 · 29,900원). 연 결제는 열 달 값.
//     사무실 안에서만 쓰는 사람은 세지 않는다. 밖에서 쓸 사람은 설정 › 직원에서 주인이 켠다.
//   단계 바꾸기: 올리면 바로 바뀌고 남은 기간의 차액이 지금 결제된다 (확인한 뒤에만). 내리면 다음 결제부터.
//     실제 결제는 중계 서버가 결제 회사에 시킨다 — 이 PC 에는 결제 열쇠가 없다.
// ==========================================
export const PRO_PRICE = '월 9,900원부터';
// 구독하기 전에 보여 주는 표 — 한국(원화) 값. 구독한 뒤에는 서버가 알려 준 단계와 값을 그 구독의 통화로 보여 준다
//   (통화마다 값이 다를 수 있다: 한국은 원화, 그 밖은 달러 — 2026-12-16 결정)
const TIERS = [
  { id: 'pro10', name: 'Pro 10', seats: 10, price: 9900, yearPrice: 99000 },
  { id: 'pro25', name: 'Pro 25', seats: 25, price: 19900, yearPrice: 199000 },
  { id: 'pro50', name: 'Pro 50', seats: 50, price: 29900, yearPrice: 299000 },
];
const won = (n) => money(n, 'krw');

const ROWS = [
  ['이 PC 와 사무실 안에서 쓰기', true, true],
  ['직원 계정 · 메일 · 일정 · 저장한 작업', true, true],
  ['사무실 밖 · 휴대폰에서 쓰기 (회사.haegom.com)', false, true],
  ['휴대폰에서 말로 시키기', false, true],
  ['새 버전 알림 · 먼저 답해 드리는 문의', false, true],
];

const day = (iso) => {
  const d = new Date(iso);
  return `${d.getMonth() + 1}월 ${d.getDate()}일`;
};
const daysLeft = (iso) => Math.max(0, Math.ceil((new Date(iso).getTime() - Date.now()) / 86400000));

function headline(outside) {
  const b = outside && outside.billing;
  const pro = (outside && outside.pro) || {};
  const hasAddress = Boolean(outside && outside.enabled);
  if (pro.charges === false) return { tone: 'pro', title: '모든 기능을 쓸 수 있어요', body: '이 주소 서비스는 요금을 받지 않아요.' };
  if (b && b.standing === 'active') return { tone: 'pro', title: '해곰 Pro 를 쓰고 있어요', body: b.paidUntil ? `${day(b.paidUntil)}까지 쓸 수 있고, 구독하는 동안 저절로 이어져요.` : '구독하는 동안 계속 쓸 수 있어요.' };
  if (b && b.standing === 'trial') return { tone: 'trial', title: `Pro 를 써 보는 중이에요 — ${daysLeft(b.trialEndsAt)}일 남았어요`, body: `${day(b.trialEndsAt)}까지 쓸 수 있어요. 그 뒤에도 쓰려면 구독하고 받은 코드를 넣어 주세요.` };
  if (b && b.standing === 'stopped') return { tone: 'ended', title: 'Pro 가 멈춰 있어요', body: '해곰에 문의해 주세요.' };
  if (b && b.standing === 'expired') return { tone: 'ended', title: 'Pro 가 끝났어요', body: '사무실 밖 주소가 멈췄어요. 사무실 안에서는 그대로 쓸 수 있어요. 구독하고 코드를 넣으면 같은 주소로 바로 다시 열려요.' };
  if (pro.bought && !hasAddress) return { tone: 'pro', title: 'Pro 가 켜졌어요 — 이제 주소를 정해 주세요', body: '사무실 밖에서 해곰을 열 주소(회사.haegom.com)를 정하면 바로 쓸 수 있어요.', next: true };
  if (pro.charges === null || pro.charges === undefined) return { tone: 'free', title: '지금은 무료로 쓰고 있어요', body: 'Pro 를 구독하고 받은 코드를 넣으면 사무실 밖에서도, 휴대폰으로도 쓸 수 있어요.', offline: true };
  return { tone: 'free', title: '지금은 무료로 쓰고 있어요', body: 'Pro 를 구독하고 받은 코드를 넣으면 사무실 밖에서도, 휴대폰으로도 쓸 수 있어요.' };
}

export default function ProPage() {
  const [outside, setOutside] = useState(null);
  const [error, setError] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [confirmUp, setConfirmUp] = useState(null); // 올리기 전에 확인받는 것: 서버가 알려 준 needs
  const [planNote, setPlanNote] = useState('');

  const load = useCallback(() => {
    api
      .get('/admin/easy/outside')
      .then((res) => setOutside(res.data))
      .catch((err) => setError(getErrorMessage(err, '불러오지 못했어요.')));
  }, []);
  useEffect(load, [load]);

  async function submit(event) {
    event.preventDefault();
    if (!code.trim() || busy) return;
    setBusy(true);
    setError('');
    setDone(false);
    try {
      const res = await api.post('/admin/easy/outside/license', { code: code.trim() });
      setOutside(res.data);
      setCode('');
      setDone(true);
    } catch (err) {
      setError(getErrorMessage(err, '코드를 확인하지 못했어요. 잠시 뒤에 다시 해 주세요.'));
    } finally {
      setBusy(false);
    }
  }

  // 단계 고르기. 더 큰 단계는 서버가 먼저 "얼마" 를 돌려주고 (409), 확인 카드에서 눌러야 바뀐다
  async function choosePlan(plan, confirm = false) {
    if (busy) return;
    setBusy(true);
    setError('');
    setPlanNote('');
    try {
      const res = await api.post('/admin/easy/outside/plan', { plan: plan.id, ...(confirm ? { confirm: true } : {}) });
      setOutside(res.data);
      setConfirmUp(null);
      const now = res.data.billing || {};
      if (now.pendingTier) setPlanNote(`다음 결제부터 ${now.pendingTier.name} 로 바뀌어요. 그때까지는 ${now.tier.name} 그대로예요.`);
      else if (confirm) setPlanNote(`${plan.name} 로 바꿨어요.`);
      else setPlanNote(`${now.tier ? now.tier.name : plan.name} 를 그대로 써요.`);
    } catch (err) {
      const body = (err.response && err.response.data) || {};
      if (body.code === 'upgrade_needed' && body.needs) setConfirmUp(body.needs);
      else {
        setConfirmUp(null);
        setError(getErrorMessage(err, '단계를 바꾸지 못했어요. 잠시 뒤에 다시 해 주세요.'));
      }
    } finally {
      setBusy(false);
    }
  }

  const b = outside && outside.billing;
  const pro = (outside && outside.pro) || {};
  const head = headline(outside);
  const tier = b && b.standing === 'active' ? b.tier : null; // 단계가 있는 구독
  const yearly = Boolean(b && b.interval === 'year');
  // 값은 그 구독의 통화로 온다. 서버가 값을 모르면(그 통화의 값이 없는 단계) 비워 둔다
  const priceOf = (t) => {
    const text = money(yearly ? t.yearPrice : t.price, t.currency);
    return text ? `${yearly ? '연' : '월'} ${text}` : '';
  };
  const isPro = Boolean((b && b.standing === 'active') || (pro.bought && !(outside && outside.enabled)));
  const buyUrl = pro.buyUrl;
  // 코드 넣는 곳: 아직 Pro 가 아닐 때는 언제나 보여 준다 — 해곰 Pro 서버에 닿지 못해도 어디에 넣는지는 보여야 한다.
  //   요금을 받지 않는 주소 서비스(charges === false)에서만 숨긴다.
  const showCode = Boolean(outside) && pro.charges !== false && !isPro && !(b && b.standing === 'stopped');
  const offline = Boolean(head.offline);
  const hasAddress = Boolean(outside && outside.enabled);

  return (
    <div className="adm-page easy-page pro-page">
      <header>
        <h1 className="adm-page-title">
          해곰 <span className="pro-badge">Pro</span>
        </h1>
        <p className="adm-page-desc">사무실 밖에서도, 휴대폰으로도 해곰을 쓰는 요금제예요. 사무실 한 곳에 {PRO_PRICE} — 밖에서 쓰는 사람 수에 따라 정해져요. 사무실 안에서만 쓰는 사람은 세지 않아요.</p>
      </header>

      {outside && (
        <section className={`adm-card pro-now ${head.tone}`} aria-live="polite">
          <h2 className="pro-now-title">{head.title}</h2>
          <p className="pro-now-body">{head.body}</p>
          {isPro && pro.codeHint && <p className="pro-now-code">넣은 코드: ····{pro.codeHint}</p>}
          {head.next && (
            <div className="easy-actions">
              <Link className="adm-btn primary" to="/admin/access#outside-access">
                주소 정하러 가기
              </Link>
            </div>
          )}
          {!outside.available && <p className="pro-now-body">{outside.reason}</p>}
          {outside.available && offline && <p className="pro-now-body">지금은 해곰 Pro 서버에 닿지 않아요. 코드는 서버에 닿아야 확인할 수 있어요. 이 PC 의 인터넷 연결을 확인해 주세요.</p>}
        </section>
      )}

      {tier && (
        <section className="adm-card" id="pro-tier">
          <h2 className="adm-card-title">단계</h2>
          <p className="adm-card-desc">
            지금 <strong>{tier.name}</strong> 이고, 사무실 밖에서도 쓰는 사람은{' '}
            <strong>
              {b.seatsUsed === null ? '?' : b.seatsUsed}명 / {tier.seats}명
            </strong>
            이에요. 밖에서 쓸 사람은 <Link to="/admin/easy/people">구성원 · 초대</Link>에서 켜고 꺼요. 기능은 어느 단계나 같아요.
          </p>
          {b.pendingTier && (
            <div className="adm-alert info" role="status">
              다음 결제부터 {b.pendingTier.name}
              {priceOf(b.pendingTier) ? `(${priceOf(b.pendingTier)})` : ''}로 바뀌어요.{' '}
              <button type="button" className="adm-link-btn" disabled={busy} onClick={() => choosePlan(tier)}>
                내리지 않고 {tier.name} 그대로 쓰기
              </button>
            </div>
          )}
          <ul className="pro-tiers">
            {(b.tiers.length ? b.tiers : TIERS).map((t) => {
              const current = t.id === tier.id;
              const bigger = t.seats > tier.seats;
              const tooSmall = !current && !bigger && b.seatsUsed !== null && b.seatsUsed > t.seats;
              const pending = Boolean(b.pendingTier && b.pendingTier.id === t.id);
              return (
                <li key={t.id} className={current ? 'pro-tier current' : 'pro-tier'}>
                  <div className="pro-tier-name">
                    <strong>{t.name}</strong>
                    {current && <span className="adm-badge success">지금</span>}
                    {pending && <span className="adm-badge neutral">다음 결제부터</span>}
                  </div>
                  <div className="pro-tier-seats">밖에서 {t.seats}명까지</div>
                  <div className="pro-tier-price">{priceOf(t)}</div>
                  {!current && !pending && b.canChangeTier && (
                    <button type="button" className="adm-btn secondary small" disabled={busy || tooSmall} onClick={() => choosePlan(t)}>
                      {bigger ? '이 단계로 올리기' : '다음 결제부터 내리기'}
                    </button>
                  )}
                  {tooSmall && <small className="adm-help">지금 {b.seatsUsed}명이 밖에서 써요. 먼저 사람을 줄여 주세요.</small>}
                </li>
              );
            })}
          </ul>
          {confirmUp && (
            <div className="easy-person-confirm upgrade" role="alertdialog" aria-label={`${confirmUp.plan.name} 로 올리기`}>
              <p>
                <strong>{confirmUp.plan.name}</strong>({confirmUp.plan.seats}명까지 · {confirmUp.interval === 'year' ? '연' : '월'} {money(confirmUp.price, confirmUp.currency)})로 바로 바뀌어요. 이번 결제 기간의 남은 날만큼인{' '}
                <strong>약 {money(confirmUp.chargeNow, confirmUp.currency)}</strong>이 구독에 등록한 카드로 지금 결제돼요. 정확한 금액은 결제 회사가 계산해서 영수증으로 보내요.
              </p>
              <div className="easy-actions">
                <button type="button" className="adm-btn primary" disabled={busy} onClick={() => choosePlan(confirmUp.plan, true)}>
                  {busy ? '바꾸는 중…' : '올리기'}
                </button>
                <button type="button" className="adm-btn secondary" disabled={busy} onClick={() => setConfirmUp(null)}>
                  그만두기
                </button>
              </div>
            </div>
          )}
          {planNote && (
            <div className="adm-alert success" role="status">
              {planNote}
            </div>
          )}
          {!b.canChangeTier && <p className="adm-help">이 구독은 여기서 단계를 바꿀 수 없어요. 해곰에 문의해 주세요.</p>}
          <p className="adm-help">올리면 바로 바뀌고 남은 기간의 차액만 결제돼요. 내리면 다음 결제부터 바뀌어요. 50명이 넘으면 해곰에 문의해 주세요.</p>
        </section>
      )}

      <section className="adm-card">
        <h2 className="adm-card-title">무료와 Pro</h2>
        <table className="pro-table">
          <thead>
            <tr>
              <th scope="col">할 수 있는 일</th>
              <th scope="col">무료</th>
              <th scope="col">
                Pro <small>{PRO_PRICE}</small>
              </th>
            </tr>
          </thead>
          <tbody>
            {ROWS.map(([label, free, pro]) => (
              <tr key={label}>
                <th scope="row">{label}</th>
                <td>{free ? <span className="pro-yes">✓</span> : <span className="pro-no">—</span>}</td>
                <td>{pro ? <span className="pro-yes">✓</span> : <span className="pro-no">—</span>}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="adm-help">해곰 본체는 무료이고 계속 무료예요. Pro 는 해곰이 운영하는 주소 서비스를 쓰는 값이에요.</p>
        {!tier && (
          <>
            <h3 className="easy-subtitle">Pro 의 단계 — 사무실 밖에서도 쓰는 사람 수</h3>
            <ul className="pro-tiers">
              {TIERS.map((t) => (
                <li key={t.id} className="pro-tier">
                  <div className="pro-tier-name">
                    <strong>{t.name}</strong>
                  </div>
                  <div className="pro-tier-seats">밖에서 {t.seats}명까지</div>
                  <div className="pro-tier-price">
                    월 {won(t.price)} <small>· 연 {won(t.yearPrice)}</small>
                  </div>
                </li>
              ))}
            </ul>
            <p className="adm-help">기능은 어느 단계나 같아요. 쓰다가 사람이 늘면 해곰 안에서 단계를 올릴 수 있어요.</p>
          </>
        )}
      </section>

      {showCode && (
        <section className="adm-card" id="pro-code">
          <h2 className="adm-card-title">Pro 시작하기</h2>
          <ol className="pro-steps">
            <li>
              <strong>구독해요.</strong> 결제하면 코드가 메일로 와요.
              <div className="easy-actions">
                {buyUrl ? (
                  <a className="adm-btn primary" href={buyUrl} target="_blank" rel="noopener noreferrer">
                    Pro 구독하러 가기 ({PRO_PRICE})
                  </a>
                ) : (
                  <span className="adm-help">{offline ? '해곰 Pro 서버에 닿으면 여기에 구독 단추가 나와요.' : '구독 페이지를 준비하고 있어요.'}</span>
                )}
              </div>
            </li>
            <li>
              <strong>받은 코드를 넣어요.</strong>
              <form className="pro-code-form" onSubmit={submit}>
                <input value={code} onChange={(e) => setCode(e.target.value)} placeholder="메일로 받은 코드" aria-label="해곰 Pro 코드" autoComplete="off" spellCheck="false" />
                <button type="submit" className="adm-btn primary" disabled={busy || !code.trim() || !outside.available}>
                  {busy ? '확인하는 중…' : '코드 넣기'}
                </button>
              </form>
            </li>
            <li className={hasAddress ? '' : 'later'}>
              <strong>사무실 밖에서 열 주소를 정해요.</strong> 회사.haegom.com 같은 주소예요. {hasAddress ? '이미 정해 두셨어요.' : '코드를 넣으면 바로 정할 수 있어요.'}
              {hasAddress && (
                <div className="easy-actions">
                  <Link className="adm-btn secondary" to="/admin/access#outside-access">
                    주소 보러 가기
                  </Link>
                </div>
              )}
            </li>
          </ol>
          <p className="adm-help">코드 하나는 사무실 한 곳에서 써요. 결제는 결제 회사(Polar)의 화면에서 하고, 카드 번호는 해곰에 저장되지 않아요.</p>
        </section>
      )}

      {done && isPro && (
        <div className="adm-alert success" role="status">
          Pro 가 켜졌어요. 고마워요!
        </div>
      )}
      {showCode && (
        <p className="adm-help">
          PC 를 바꿨나요? <Link to="/admin/access?recover=1#outside-access">쓰던 주소 되찾기</Link>
        </p>
      )}
      {error && (
        <div className="adm-alert error" role="alert">
          {error}
        </div>
      )}
    </div>
  );
}
