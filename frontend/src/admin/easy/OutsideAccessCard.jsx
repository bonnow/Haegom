import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, getErrorMessage } from '../../lib/api';

// ==========================================
// 쉬운 설정 > 직원 — 사무실 밖에서도 쓰기 (https://회사.haegom.com)
//   이 PC 가 해곰 중계 서버로 연결을 걸어 두고, 밖에서는 그 주소로 들어온다 (backend/system/outsideAccess.js).
//   켜고 끄고 이름을 정하는 것은 주인만 한다.
// ==========================================
const STAGE = {
  connecting: '해곰 주소 서비스에 연결하는 중이에요…',
  certificate: '주소의 보안 인증서를 받는 중이에요. 보통 1분 안에 끝나요…',
};
const PROBLEM = {
  relay_unreachable: '해곰 주소 서비스에 닿지 못하고 있어요. 이 PC 의 인터넷 연결을 확인해 주세요. 연결되면 스스로 다시 붙어요.',
  relay_refused: '해곰 주소 서비스가 이 PC 의 연결을 받아 주지 않았어요. 주소 등록이 풀렸을 수 있어요. 껐다가 다시 켜 보세요.',
  relay_key: '해곰 주소 서비스를 확인하지 못해서 연결하지 않았어요. 껐다가 다시 켜 보세요.',
  certificate_failed: '보안 인증서를 받지 못했어요. 한 시간 뒤에 스스로 다시 해 봐요.',
};

const day = (iso) => {
  const d = new Date(iso);
  return `${d.getMonth() + 1}월 ${d.getDate()}일`;
};
const daysLeft = (iso) => Math.max(0, Math.ceil((new Date(iso).getTime() - Date.now()) / 86400000));

// 구독 상태 — 써 보는 중 / 구독 중 / 기간이 끝남. 결제를 받지 않는 서버(free)에서는 아무것도 안 보인다
function Billing({ billing, paying, busy, onSubscribe, onConfirm }) {
  if (!billing || billing.standing === 'free') return null;
  const s = billing.standing;
  const tone = s === 'expired' || s === 'stopped' ? 'warning' : 'info';
  return (
    <div className={`adm-alert ${tone} easy-outside-billing`} role="status">
      <p>
        {s === 'trial' && (
          <>
            <strong>써 보는 중이에요.</strong> {daysLeft(billing.trialEndsAt)}일 남았어요 ({day(billing.trialEndsAt)}까지). 그 뒤에도 쓰려면 구독해 주세요.
          </>
        )}
        {s === 'active' && (
          <>
            <strong>구독 중이에요.</strong>{' '}
            {billing.paidUntil ? (billing.cancels ? `${day(billing.paidUntil)}까지 쓸 수 있어요 (해지를 예약해 두었어요).` : `다음 결제일은 ${day(billing.paidUntil)}이에요.`) : ''}
          </>
        )}
        {s === 'expired' && (
          <>
            <strong>주소가 멈췄어요.</strong> 써 보는 기간이나 구독이 끝났어요. 구독하면 같은 주소로 바로 다시 열려요. 사무실 안에서는 그대로 쓸 수 있어요.
          </>
        )}
        {s === 'stopped' && (
          <>
            <strong>주소가 멈춰 있어요.</strong> 해곰에 문의해 주세요.
          </>
        )}
      </p>
      {(s === 'trial' || s === 'expired') && (
        <div className="easy-actions">
          <button type="button" className="adm-btn primary" onClick={onSubscribe} disabled={busy}>
            구독하기
          </button>
          {paying && (
            <button type="button" className="adm-btn secondary" onClick={onConfirm} disabled={busy}>
              결제를 마쳤어요 — 확인하기
            </button>
          )}
        </div>
      )}
      {paying && <p className="easy-outside-billing-note">결제는 새 창(결제 회사 Polar)에서 해요. 카드 번호는 해곰에 저장되지 않아요.</p>}
    </div>
  );
}

export default function OutsideAccessCard() {
  const [outside, setOutside] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [name, setName] = useState('');
  const [verdict, setVerdict] = useState(null); // { available, message }
  const [renaming, setRenaming] = useState(false);
  const [recovering, setRecovering] = useState(false);
  const [recovery, setRecovery] = useState({ name: '', code: '' });
  const [code, setCode] = useState(''); // 되찾기 코드 — 등록한 직후 한 번만 온다
  const [copied, setCopied] = useState(false);
  const checkSeq = useRef(0);

  const load = useCallback(() => {
    return api
      .get('/admin/easy/outside')
      .then((res) => {
        setOutside(res.data);
        setError('');
      })
      .catch((err) => setError(getErrorMessage(err, '불러오지 못했어요. 잠시 뒤 다시 열어 주세요.')));
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  // 켜져 있는 동안 상태를 다시 본다 — 준비되기 전에는 자주
  useEffect(() => {
    if (!outside || !outside.enabled) return undefined;
    const timer = setInterval(load, outside.stage === 'ready' ? 30000 : 3000);
    return () => clearInterval(timer);
  }, [outside, load]);

  // 이름을 치는 동안 쓸 수 있는지 알려 준다
  useEffect(() => {
    const wanted = name.trim().toLowerCase();
    if (!wanted) return undefined;
    const seq = ++checkSeq.current;
    const timer = setTimeout(() => {
      api
        .get('/admin/easy/outside/check', { params: { name: wanted } })
        .then((res) => seq === checkSeq.current && setVerdict(res.data))
        .catch((err) => seq === checkSeq.current && setVerdict({ available: false, message: getErrorMessage(err, '지금은 확인할 수 없어요.') }));
    }, 350);
    return () => clearTimeout(timer);
  }, [name]);

  function typeName(value) {
    setName(value);
    setVerdict(null);
  }

  async function send(request, fallback) {
    setBusy(true);
    setError('');
    try {
      const res = await request();
      setOutside(res.data);
      if (res.data.recoveryCode) setCode(res.data.recoveryCode);
      setRenaming(false);
      setRecovering(false);
      setName('');
      setVerdict(null);
    } catch (err) {
      setError(getErrorMessage(err, fallback));
    } finally {
      setBusy(false);
    }
  }
  const turnOn = (wanted) => send(() => api.put('/admin/easy/outside', { enabled: true, name: wanted }), '켜지 못했어요. 다시 시도해 주세요.');
  const turnOff = (release) => send(() => api.put('/admin/easy/outside', { enabled: false, release }), '끄지 못했어요. 다시 시도해 주세요.');
  const recover = () => send(() => api.post('/admin/easy/outside/recover', { name: recovery.name, recoveryCode: recovery.code }), '되찾지 못했어요. 다시 시도해 주세요.');

  // 구독하기 — 결제 화면(결제 회사 Polar)을 새 창으로 연다. 창은 누른 그 순간에 열어야 브라우저가 막지 않는다
  const [paying, setPaying] = useState(false);
  async function subscribe() {
    setError('');
    const tab = window.open('', '_blank');
    try {
      const res = await api.post('/admin/easy/outside/checkout');
      if (tab) tab.location = res.data.url;
      else window.location.assign(res.data.url);
      setPaying(true);
    } catch (err) {
      if (tab) tab.close();
      setError(getErrorMessage(err, '결제 화면을 열지 못했어요. 잠시 뒤에 다시 해 주세요.'));
    }
  }
  const confirmPaid = () => send(() => api.post('/admin/easy/outside/refresh'), '결제를 확인하지 못했어요. 잠시 뒤에 다시 해 주세요.').then(() => setPaying(false));

  async function copy(text) {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  }

  const typed = name.trim().toLowerCase();
  const nameField = (label) => (
    <div className="easy-outside-name">
      <label htmlFor="outside-name">{label}</label>
      <div className="easy-outside-input">
        <input id="outside-name" value={name} onChange={(e) => typeName(e.target.value)} placeholder="예: hanbit" autoComplete="off" autoCapitalize="none" spellCheck="false" maxLength={30} />
        <span>.{outside.domain}</span>
      </div>
      <p className={`easy-outside-verdict${typed && verdict ? (verdict.available ? ' ok' : ' no') : ''}`} aria-live="polite">
        {!typed ? '영어 소문자 · 숫자 · 하이픈으로 3~30자. 비워 두면 해곰이 임의 이름을 정해 줘요.' : !verdict ? '확인하는 중…' : verdict.message}
      </p>
    </div>
  );
  const blocked = busy || (typed && (!verdict || !verdict.available));

  return (
    <section className="adm-card easy-lan" id="outside-access">
      <h2 className="adm-card-title">사무실 밖에서도 쓰기</h2>
      <p className="adm-card-desc">집이나 외근 중에도 휴대폰으로 해곰을 열 수 있어요. 공유기 설정은 필요 없어요.</p>

      {error && (
        <div className="adm-alert error" role="alert">
          {error}
        </div>
      )}
      {!outside && !error && <p className="adm-card-desc">불러오는 중…</p>}
      {outside && !outside.available && <div className="adm-alert info">{outside.reason}</div>}

      {code && (
        <div className="adm-alert warning easy-outside-code" role="status">
          <strong>되찾기 코드를 적어 두세요. 지금 한 번만 보여 드려요.</strong>
          <p>이 PC 가 고장 나서 새 PC 에 해곰을 깔았을 때, 이 코드가 있어야 같은 주소를 다시 쓸 수 있어요.</p>
          <code>{code}</code>
          <div className="easy-actions">
            <button type="button" className="adm-btn secondary" onClick={() => copy(code)}>
              {copied ? '복사했어요' : '코드 복사'}
            </button>
            <button type="button" className="adm-btn secondary" onClick={() => setCode('')}>
              적어 뒀어요
            </button>
          </div>
        </div>
      )}

      {outside && outside.available && !outside.enabled && !recovering && (
        <>
          <ul className="easy-lan-notes">
            <li>이 PC 가 켜져 있고 인터넷에 연결되어 있는 동안에만 열려요.</li>
            <li>주고받는 내용은 이 PC 에서만 풀려요. 가운데서 이어 주는 해곰 주소 서비스는 내용을 볼 수 없어요.</li>
            <li>
              켜면 <strong>2단계 인증이 모두에게 필수</strong>가 돼요. 밖에서는 2단계 인증을 켠 계정만 들어올 수 있어요.
            </li>
            <li>주소 이름은 인터넷의 공개 기록에 남아요. 회사 이름을 드러내고 싶지 않으면 이름을 비워 두세요.</li>
          </ul>
          {!outside.myMfa && (
            <div className="adm-alert warning">
              지금 계정은 2단계 인증이 꺼져 있어요. <Link to="/account?tab=login">내 계정</Link>에서 먼저 켜 두면 밖에서 바로 들어올 수 있어요.
            </div>
          )}
          {outside.address ? (
            <>
              <p className="easy-lan-step">
                쓰던 주소 <code>{outside.address}</code> 가 남아 있어요.
              </p>
              <div className="easy-actions">
                <button type="button" className="adm-btn primary" onClick={() => turnOn('')} disabled={busy}>
                  {busy ? '켜는 중…' : '같은 주소로 다시 켜기'}
                </button>
                <button type="button" className="adm-btn secondary" onClick={() => turnOff(true)} disabled={busy}>
                  주소 돌려주기
                </button>
              </div>
            </>
          ) : (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (!blocked) turnOn(typed);
              }}
            >
              {nameField('쓰고 싶은 주소 이름')}
              <div className="easy-actions">
                <button type="submit" className="adm-btn primary" disabled={blocked}>
                  {busy ? '켜는 중…' : '켜기'}
                </button>
                <button type="button" className="adm-btn secondary" onClick={() => setRecovering(true)} disabled={busy}>
                  PC 를 바꿨어요
                </button>
              </div>
            </form>
          )}
        </>
      )}

      {outside && outside.available && !outside.enabled && recovering && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            recover();
          }}
        >
          <p className="easy-lan-step">예전 PC 에서 쓰던 주소 이름과, 그때 적어 둔 되찾기 코드를 넣어 주세요.</p>
          <div className="easy-outside-name">
            <label htmlFor="recover-name">쓰던 주소 이름</label>
            <div className="easy-outside-input">
              <input id="recover-name" value={recovery.name} onChange={(e) => setRecovery({ ...recovery, name: e.target.value })} autoComplete="off" autoCapitalize="none" required />
              <span>.{outside.domain}</span>
            </div>
            <label htmlFor="recover-code">되찾기 코드</label>
            <input id="recover-code" className="easy-outside-plain" value={recovery.code} onChange={(e) => setRecovery({ ...recovery, code: e.target.value })} placeholder="XXXXX-XXXXX-XXXXX-XXXXX" autoComplete="off" required />
          </div>
          <div className="easy-actions">
            <button type="submit" className="adm-btn primary" disabled={busy}>
              {busy ? '되찾는 중…' : '주소 되찾기'}
            </button>
            <button type="button" className="adm-btn secondary" onClick={() => setRecovering(false)} disabled={busy}>
              돌아가기
            </button>
          </div>
        </form>
      )}

      {outside && outside.available && outside.enabled && (
        <>
          {outside.stage === 'ready' ? (
            <div className="easy-lan-open">
              {outside.qr && <img className="easy-lan-qr" src={outside.qr} alt={`${outside.url} 로 가는 QR 코드`} width="168" height="168" />}
              <div className="easy-lan-how">
                <p className="easy-lan-step">어디서든 이 주소로 열려요. 휴대폰 카메라로 QR 을 찍어도 돼요.</p>
                <p className="easy-lan-url">
                  <a href={outside.url} target="_blank" rel="noopener noreferrer">
                    {outside.url}
                  </a>
                </p>
                <div className="easy-actions">
                  <button type="button" className="adm-btn secondary" onClick={() => copy(outside.url)}>
                    {copied ? '복사했어요' : '주소 복사'}
                  </button>
                </div>
              </div>
            </div>
          ) : outside.stage === 'problem' ? (
            <div className="adm-alert warning">
              <code>{outside.address}</code> — {PROBLEM[outside.problem] || '연결에 문제가 있어요. 껐다가 다시 켜 보세요.'}
            </div>
          ) : (
            <div className="adm-alert info">
              <code>{outside.address}</code> — {STAGE[outside.stage]}
            </div>
          )}

          <Billing billing={outside.billing} paying={paying} busy={busy} onSubscribe={subscribe} onConfirm={confirmPaid} />

          {!outside.myMfa && (
            <div className="adm-alert warning">
              지금 계정은 2단계 인증이 꺼져 있어서 밖에서는 못 들어와요. <Link to="/account?tab=login">내 계정</Link>에서 켜 주세요.
            </div>
          )}

          {renaming ? (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (typed && !blocked) turnOn(typed);
              }}
            >
              {nameField('새 주소 이름')}
              <p className="easy-lan-alt">바꾸면 지금 주소로는 더 못 들어와요. 예전 이름은 90일 동안 다른 곳에 주지 않아요.</p>
              <div className="easy-actions">
                <button type="submit" className="adm-btn primary" disabled={!typed || blocked}>
                  {busy ? '바꾸는 중…' : '이 이름으로 바꾸기'}
                </button>
                <button type="button" className="adm-btn secondary" onClick={() => setRenaming(false)} disabled={busy}>
                  그만두기
                </button>
              </div>
            </form>
          ) : (
            <>
              <ul className="easy-lan-notes">
                <li>이 PC 가 꺼지거나 잠들면 밖에서 열리지 않아요.</li>
                <li>밖에서는 2단계 인증을 켠 계정만 들어올 수 있어요. 직원은 사무실 안에서 먼저 켜 둬야 해요.</li>
                <li>지금은 시험 운영 중이라 무료예요.</li>
              </ul>
              <div className="easy-actions">
                <button type="button" className="adm-btn secondary" onClick={() => setRenaming(true)} disabled={busy}>
                  주소 이름 바꾸기
                </button>
                <button type="button" className="adm-btn secondary" onClick={() => turnOff(false)} disabled={busy}>
                  {busy ? '끄는 중…' : '끄기'}
                </button>
              </div>
            </>
          )}
        </>
      )}
    </section>
  );
}
