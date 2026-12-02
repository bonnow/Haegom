import { useCallback, useEffect, useState } from 'react';
import { api, getErrorMessage } from '../../lib/api';

// ==========================================
// 쉬운 설정 > 직원 — 사무실 다른 기기에서도 쓰기
//   같은 와이파이 · 랜에 있는 다른 PC 와 휴대폰에서 해곰을 연다 (backend/system/lanAccess.js).
//   켜기 전에 한계를 먼저 보여 준다: http 라서 같은 와이파이의 다른 사람이 엿볼 수 있고, 사무실 밖에서는 안 된다.
// ==========================================
export default function LanAccessCard() {
  const [lan, setLan] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);

  const load = useCallback(() => {
    return api
      .get('/admin/easy/lan')
      .then((res) => {
        setLan(res.data);
        setError('');
      })
      .catch((err) => setError(getErrorMessage(err, '불러오지 못했어요. 잠시 뒤 다시 열어 주세요.')));
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  // 켜져 있는 동안에는 주소가 바뀌었는지 가끔 다시 본다 (공유기가 이 PC 주소를 바꿀 수 있다)
  useEffect(() => {
    if (!lan || !lan.enabled) return undefined;
    const timer = setInterval(load, 30000);
    return () => clearInterval(timer);
  }, [lan, load]);

  async function toggle(enabled) {
    setBusy(true);
    setError('');
    try {
      const res = await api.put('/admin/easy/lan', { enabled });
      setLan(res.data);
    } catch (err) {
      setError(getErrorMessage(err, enabled ? '켜지 못했어요. 다시 시도해 주세요.' : '끄지 못했어요. 다시 시도해 주세요.'));
    } finally {
      setBusy(false);
    }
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

  const main = lan && lan.addresses && lan.addresses[0];
  const others = lan && lan.addresses ? lan.addresses.slice(1) : [];

  return (
    <section className="adm-card easy-lan">
      <h2 className="adm-card-title">사무실 다른 기기에서도 쓰기</h2>
      <p className="adm-card-desc">같은 와이파이나 랜에 있는 다른 PC 와 휴대폰에서 해곰을 열 수 있어요.</p>

      {error && (
        <div className="adm-alert error" role="alert">
          {error}
        </div>
      )}

      {!lan && !error && <p className="adm-card-desc">불러오는 중…</p>}

      {lan && !lan.available && <div className="adm-alert info">{lan.reason}</div>}

      {lan && lan.available && !lan.enabled && (
        <>
          <ul className="easy-lan-notes">
            <li>이 PC 가 켜져 있는 동안에만 열려요.</li>
            <li>사무실 밖에서는 열리지 않아요.</li>
            <li>
              주소가 <code>http</code> 라서, 같은 와이파이를 쓰는 다른 사람이 주고받는 내용을 엿볼 수 있어요. 손님용 와이파이와 나뉜 사무실 와이파이에서만 켜 주세요.
            </li>
          </ul>
          <div className="easy-actions">
            <button type="button" className="adm-btn primary" onClick={() => toggle(true)} disabled={busy}>
              {busy ? '켜는 중…' : '켜기'}
            </button>
          </div>
        </>
      )}

      {lan && lan.available && lan.enabled && (
        <>
          {main ? (
            <div className="easy-lan-open">
              {lan.qr && <img className="easy-lan-qr" src={lan.qr} alt={`${main.url} 로 가는 QR 코드`} width="168" height="168" />}
              <div className="easy-lan-how">
                <p className="easy-lan-step">휴대폰 카메라로 QR 을 찍거나, 다른 기기의 브라우저에 이 주소를 넣어 주세요.</p>
                <p className="easy-lan-url">
                  <a href={main.url} target="_blank" rel="noopener noreferrer">
                    {main.url}
                  </a>
                </p>
                <div className="easy-actions">
                  <button type="button" className="adm-btn secondary" onClick={() => copy(main.url)}>
                    {copied ? '복사했어요' : '주소 복사'}
                  </button>
                </div>
                {(others.length > 0 || lan.nameUrl) && (
                  <p className="easy-lan-alt">
                    안 열리면 이 주소도 해 보세요:{' '}
                    {[...others.map((a) => a.url), lan.nameUrl].filter(Boolean).map((url) => (
                      <code key={url}>{url}</code>
                    ))}
                  </p>
                )}
              </div>
            </div>
          ) : (
            <div className="adm-alert warning">
              {lan.problem === 'no_network'
                ? '이 PC 가 와이파이나 랜에 연결되어 있지 않아요. 연결하면 30초 안에 주소가 나와요.'
                : `이 PC 의 랜 주소로 문을 열지 못했어요.${lan.error ? ` (${lan.error})` : ''} 해곰을 껐다 켠 뒤 다시 해 보세요.`}
            </div>
          )}

          <ul className="easy-lan-notes">
            <li>다른 기기와 이 PC 가 같은 와이파이 · 랜에 있어야 해요.</li>
            <li>공유기가 이 PC 의 주소를 바꾸면 위 주소도 바뀌어요. 안 열리면 이 화면에서 주소를 다시 확인해 주세요.</li>
            {lan.platform === 'win32' && <li>윈도우가 “액세스 허용” 을 물으면 “개인 네트워크” 에 체크하고 허용해 주세요.</li>}
            {lan.platform === 'darwin' && <li>맥이 “들어오는 네트워크 연결을 허용하겠습니까?” 를 물으면 허용해 주세요.</li>}
            <li>지금은 관리자 계정으로만 로그인할 수 있어요. 직원 계정은 곧 추가돼요.</li>
            <li>주소가 http 라서 같은 와이파이의 다른 사람이 내용을 엿볼 수 있어요. 손님용 와이파이에서는 꺼 주세요.</li>
          </ul>
          <div className="easy-actions">
            <button type="button" className="adm-btn secondary" onClick={() => toggle(false)} disabled={busy}>
              {busy ? '끄는 중…' : '끄기'}
            </button>
          </div>
        </>
      )}
    </section>
  );
}
