import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api, getErrorMessage } from '../lib/api';

// ==========================================
// 내 메일 · 일정 — 사람마다 자기 것을 연결한다 (backend/easy/google.js)
//   버튼 하나: "Google 로 로그인". 아이디 · 비밀번호는 Google 화면에서 넣고, 해곰은 받지 않는다.
//   연결하면 "내 메일 찾아 줘", "오늘 일정 알려 줘" 가 되고, 해곰이 보내는 메일도 내 주소로 나간다.
// ==========================================
const START = `/api/account/google/start?returnTo=${encodeURIComponent('/account')}`;

const ERRORS = {
  not_configured: '아직 Google 연결을 쓸 수 없어요. 해곰을 설치한 분께 알려 주세요.',
  other_device: '메일 연결은 해곰이 깔려 있는 PC 에서 해 주세요. 한 번 연결하면 이 기기에서도 쓸 수 있어요.',
  denied: 'Google 화면에서 취소하셨어요. 다시 해 보려면 버튼을 눌러 주세요.',
  scope: '메일과 일정 권한을 모두 허용해야 해요. 다시 로그인하면서 체크를 모두 켜 주세요.',
  expired: '시간이 너무 지났어요. 다시 눌러 주세요.',
  state: '연결 중에 문제가 생겼어요. 다시 눌러 주세요.',
  no_refresh: 'Google 이 연결 정보를 주지 않았어요. 다시 눌러 주세요.',
  google: 'Google 에 연결하지 못했어요. 잠시 뒤에 다시 해 보세요.',
};

export default function MailCard() {
  const [params, setParams] = useSearchParams();
  const [status, setStatus] = useState(null);
  const [state, setState] = useState('loading'); // loading | ready | busy | failed
  const [error, setError] = useState('');
  const [confirming, setConfirming] = useState(false);
  // Google 에서 돌아왔을 때 주소에 붙어 오는 결과 — 한 번 읽고 주소에서 지운다
  const [arrived] = useState(() => ({ ok: params.get('connected') === 'google', error: params.get('connect_error') }));

  useEffect(() => {
    if (params.has('connected') || params.has('connect_error')) {
      const next = new URLSearchParams(params);
      next.delete('connected');
      next.delete('connect_error');
      setParams(next, { replace: true });
    }
    let alive = true;
    api
      .get('/account/google/status')
      .then((res) => {
        if (!alive) return;
        setStatus(res.data);
        setState('ready');
      })
      .catch(() => alive && setState('failed'));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function disconnect() {
    setState('busy');
    setError('');
    try {
      await api.delete('/account/google');
      const res = await api.get('/account/google/status');
      setStatus(res.data);
      setConfirming(false);
    } catch (err) {
      setError(getErrorMessage(err, '연결을 끊지 못했어요. 다시 시도해 주세요.'));
    }
    setState('ready');
  }

  if (state === 'loading') return null;
  if (state === 'failed' || !status) {
    return (
      <section className="adm-card">
        <h2 className="adm-card-title">내 메일 · 일정</h2>
        <p className="adm-card-desc">불러오지 못했어요. 화면을 새로 고쳐 주세요.</p>
      </section>
    );
  }

  const connected = status.connected;
  return (
    <section className="adm-card" id="my-mail">
      <h2 className="adm-card-title">내 메일 · 일정</h2>
      <p className="adm-card-desc">
        연결하면 해곰이 내 메일을 찾아 주고, 일정을 알려 주고, 내 주소로 메일을 보내요. 보내기 전에는 항상 확인을 받아요. 나만 쓸 수 있고, 사장님과
        관리자도 내 메일은 볼 수 없어요.
      </p>

      {arrived.ok && connected && (
        <div className="adm-alert success" role="status">
          연결했어요. 이제 "안 읽은 메일 정리해 줘" 라고 말해 보세요.
        </div>
      )}
      {arrived.error && !connected && (
        <div className="adm-alert error" role="alert">
          {ERRORS[arrived.error] || ERRORS.google}
        </div>
      )}
      {error && (
        <div className="adm-alert error" role="alert">
          {error}
        </div>
      )}

      {connected ? (
        <div className="mail-connected">
          <span className="mail-connected-dot" aria-hidden="true" />
          <span className="mail-connected-text">
            <strong>{connected.email}</strong>
            <small>Google 메일 · 캘린더{connected.enabled ? '' : ' · 관리자가 꺼 두었어요'}</small>
          </span>
          {confirming ? (
            <span className="mail-confirm">
              <button type="button" className="adm-btn danger small" onClick={disconnect} disabled={state === 'busy'}>
                연결 끊기
              </button>
              <button type="button" className="adm-btn secondary small" onClick={() => setConfirming(false)}>
                그만두기
              </button>
            </span>
          ) : (
            <button type="button" className="adm-btn ghost small" onClick={() => setConfirming(true)}>
              연결 끊기
            </button>
          )}
        </div>
      ) : !status.configured ? (
        <p className="mail-note">아직 Google 연결을 쓸 수 없어요. 해곰을 설치한 분이 한 번 준비해 두면 여기에 버튼이 생겨요.</p>
      ) : !status.here ? (
        <p className="mail-note">{ERRORS.other_device}</p>
      ) : (
        <>
          <a className="mail-google-btn" href={START}>
            <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true">
              <path fill="#4285F4" d="M17.64 9.2c0-.64-.06-1.25-.16-1.84H9v3.48h4.84a4.14 4.14 0 0 1-1.8 2.72v2.26h2.92c1.7-1.57 2.68-3.88 2.68-6.62z" />
              <path fill="#34A853" d="M9 18c2.43 0 4.47-.8 5.96-2.18l-2.92-2.26c-.8.54-1.84.86-3.04.86-2.34 0-4.32-1.58-5.03-3.7H.96v2.33A9 9 0 0 0 9 18z" />
              <path fill="#FBBC05" d="M3.97 10.72a5.4 5.4 0 0 1 0-3.44V4.95H.96a9 9 0 0 0 0 8.1l3.01-2.33z" />
              <path fill="#EA4335" d="M9 3.58c1.32 0 2.5.45 3.44 1.35l2.58-2.58A9 9 0 0 0 .96 4.95l3.01 2.33C4.68 5.16 6.66 3.58 9 3.58z" />
            </svg>
            Google 로 로그인
          </a>
          <p className="mail-note">Google 화면이 열리면 계정을 고르고 "허용" 을 누르면 끝나요. 비밀번호는 해곰이 받지 않아요.</p>
        </>
      )}
    </section>
  );
}
