// ==========================================
// 내 계정 › 로그인 › 내 기기 — 사무실 밖에서는 등록한 기기만 들어온다 (backend/auth/devices.js)
//   등록한 기기 목록, 끊기, 새 기기를 등록할 QR (10분). 밖에서 쓰기가 꺼져 있으면 이 카드는 나오지 않는다.
// ==========================================
import { useCallback, useEffect, useState } from 'react';
import { api, getErrorMessage } from '../lib/api';

const VIA = { invite: '초대 링크로 등록', reset: '비밀번호 재설정 링크로 등록', link: '직접 추가', admin: '관리자가 보내 준 링크로 등록', mfa: '인증 앱으로 확인', login: '등록됨' };
const day = (iso) => new Date(iso).toLocaleDateString('ko-KR', { month: 'long', day: 'numeric' });
const daysLeft = (iso) => Math.max(0, Math.ceil((Date.parse(iso) - Date.now()) / 86400000));

export default function DevicesCard() {
  const [data, setData] = useState(null);
  const [link, setLink] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const load = useCallback(() => {
    api
      .get('/auth/devices')
      .then((res) => setData(res.data))
      .catch(() => setData({ active: false, devices: [] }));
  }, []);
  useEffect(() => {
    load();
  }, [load]);

  async function run(call, after) {
    setBusy(true);
    setError('');
    try {
      const res = await call();
      after(res.data);
    } catch (err) {
      setError(getErrorMessage(err, '하지 못했어요. 다시 시도해 주세요.'));
    }
    setBusy(false);
  }

  if (!data || !data.active) return null;
  const full = data.devices.length >= data.max;

  return (
    <section className="adm-card" id="devices">
      <h2 className="adm-card-title">내 기기</h2>
      <p className="adm-card-desc">
        사무실 밖에서는 <strong>등록한 기기에서만</strong> 들어올 수 있어요. 등록한 기기는 비밀번호만 넣으면 돼요. {data.max}대까지 등록할 수 있고, {data.days}일 동안 안 쓰면 등록이 풀려요.
      </p>
      {error && <div className="adm-alert error">{error}</div>}

      {data.devices.length === 0 ? (
        <p className="adm-help">아직 등록한 기기가 없어요. 밖에서 쓸 휴대폰이나 PC 를 아래에서 추가해 주세요.</p>
      ) : (
        <ul className="device-list">
          {data.devices.map((d) => (
            <li key={d.id} className="device-row">
              <div>
                <strong>{d.label}</strong>
                {d.current && <span className="adm-badge success">지금 이 기기</span>}
                <span className="adm-help">
                  {VIA[d.via] || '등록됨'} · {day(d.createdAt)} · 마지막으로 쓴 날 {day(d.lastSeenAt)}
                  {daysLeft(d.expiresAt) <= 14 && ` · ${daysLeft(d.expiresAt)}일 뒤에 풀려요`}
                </span>
              </div>
              <button type="button" className="adm-btn ghost small" disabled={busy} onClick={() => run(() => api.delete(`/auth/devices/${d.id}`), setData)}>
                끊기
              </button>
            </li>
          ))}
        </ul>
      )}

      {link ? (
        <div className="easy-invite-link" role="status">
          <h3>새 기기로 이 QR 을 찍어 주세요</h3>
          {/* 지금 이 PC · 이 브라우저를 밖 주소에서도 쓰려면 QR 을 찍을 수 없다 — 링크를 바로 연다 (밖 주소는 같은 PC 라도 따로 등록해야 한다) */}
          <p className="adm-help">
            지금 쓰는 이 브라우저를 등록하려면{' '}
            <a href={link.link} target="_blank" rel="noreferrer">
              여기를 눌러 바로 여세요
            </a>
            .
          </p>
          <div className="easy-lan-open">
            {link.qr && <img className="easy-lan-qr" src={link.qr} alt="기기 등록 링크로 가는 QR 코드" width="168" height="168" />}
            <div className="easy-lan-how">
              <p className="easy-invite-url">{link.link}</p>
              <ul className="easy-lan-notes">
                <li>10분 동안, 한 번만 쓸 수 있어요.</li>
                <li>링크를 연 기기가 등록돼요. 그 기기에서 비밀번호로 로그인하면 돼요.</li>
              </ul>
              <div className="easy-actions">
                <button
                  type="button"
                  className="adm-btn secondary"
                  onClick={() => {
                    setLink(null);
                    load();
                  }}
                >
                  다 했어요
                </button>
              </div>
            </div>
          </div>
        </div>
      ) : (
        <div className="easy-actions">
          <button type="button" className="adm-btn secondary" disabled={busy || full} onClick={() => run(() => api.post('/auth/devices/link'), setLink)}>
            기기 추가
          </button>
          {full && <span className="adm-help">{data.max}대가 찼어요. 안 쓰는 기기를 끊으면 추가할 수 있어요.</span>}
        </div>
      )}
    </section>
  );
}
