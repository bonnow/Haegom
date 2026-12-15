import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, getErrorMessage } from '../../lib/api';

// ==========================================
// 설정 › 해곰 Pro
//   무료(이 PC · 사무실 안)와 Pro(사무실 밖 · 휴대폰)의 차이를 보여 주고, 구독해서 받은 코드를 넣는 곳.
//   구독은 웹 페이지에서 한다 → 코드가 메일로 온다 → 여기에 넣는다 (relay/billing.js).
//   가격: 사무실 한 곳에 월 9,900원, 직원 수와 상관없이 (2026-12-14 주인의 결정).
// ==========================================
export const PRO_PRICE = '월 9,900원';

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

  const b = outside && outside.billing;
  const pro = (outside && outside.pro) || {};
  const head = headline(outside);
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
        <p className="adm-page-desc">사무실 밖에서도, 휴대폰으로도 해곰을 쓰는 요금제예요. 사무실 한 곳에 {PRO_PRICE}, 직원이 몇 명이든 같아요.</p>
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
