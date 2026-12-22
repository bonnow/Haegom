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
  // 아래 넷은 해곰 쪽 Google 설정이 틀린 것 — 다시 눌러도 안 된다 (backend/easy/google.js 의 whyFailed)
  api_off: 'Google 쪽에서 Gmail 기능이 꺼져 있어요. Google Cloud 의 해곰 프로젝트에서 "Gmail API" 와 "Google Calendar API" 를 사용 설정한 뒤 다시 해 보세요.',
  client: '해곰에 넣은 Google 클라이언트 ID 나 보안 비밀이 맞지 않아요. Google Cloud 의 클라이언트 화면에서 다시 복사해 넣어 주세요.',
  redirect: 'Google 에 등록한 돌아올 주소가 맞지 않아요. 클라이언트의 승인된 리디렉션 URI 에 이 PC 의 주소가 들어 있는지 확인해 주세요.',
  grant: 'Google 이 준 확인 코드를 쓸 수 없었어요. 버튼을 다시 눌러 주세요.',
  blocked: '이 PC 의 보안 설정이 Google 로 나가는 길을 막고 있어요. 설정 › 보안에서 나가는 주소를 확인해 주세요.',
  domain: '회사 계정으로 로그인해 주세요. 개인 Gmail 은 연결할 수 없게 정해져 있어요.',
  company_mail: '우리 회사는 회사 메일로 연결해요. 아래에서 회사 메일을 연결해 주세요.',
  other_workspace: '우리 회사는 다른 방식으로 연결해요. 관리자에게 물어봐 주세요.',
};

// ------------------------------------------
// 다른 메일 (네이버 · 다음 · 회사 메일 …) — 서비스를 고르고 메일 주소와 비밀번호를 넣는다 (backend/easy/mail.js)
//   서버 주소는 해곰이 채운다. 메일 주소를 치면 서비스도 알아서 고른다 (naver.com → 네이버).
// ------------------------------------------
function OtherMail({ onChanged }) {
  const [data, setData] = useState(null);
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ provider: '', email: '', password: '', imapHost: '', smtpHost: '' });
  const [picked, setPicked] = useState(false); // 사람이 서비스를 직접 골랐으면 주소로 다시 짐작하지 않는다
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [confirming, setConfirming] = useState(false);

  useEffect(() => {
    let alive = true;
    api
      .get('/account/mail')
      .then((res) => alive && setData(res.data))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  if (!data) return null;
  const setup = data.setup || { mode: 'personal' };
  // 회사가 "회사 계정으로 로그인" 으로 정했으면 비밀번호로 연결하는 길은 보여 주지 않는다
  if (setup.mode === 'workspace' && !data.connected) return null;
  const company = setup.mode === 'company';
  const providers = data.providers || [];
  // 회사 메일: 서비스 · 서버는 회사가 정해 뒀다 — 비밀번호 칸의 이름과 안내만 받아 쓴다
  const provider = company ? { id: 'company', steps: setup.steps || [], passwordLabel: setup.passwordLabel, needsServers: false } : providers.find((p) => p.id === form.provider) || null;

  function setEmail(value) {
    const domain = (value.split('@')[1] || '').toLowerCase();
    const guess = picked ? null : providers.find((p) => (p.domains || []).includes(domain));
    setForm({ ...form, email: value, ...(guess ? { provider: guess.id } : {}) });
  }

  async function connect(e) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await api.post('/account/mail', form);
      setData(res.data);
      setOpen(false);
      setForm({ provider: '', email: '', password: '', imapHost: '', smtpHost: '' });
      onChanged();
    } catch (err) {
      const body = (err.response && err.response.data) || {};
      setError({ message: body.error || '연결하지 못했어요. 다시 해 주세요.', steps: body.steps || [] });
    }
    setBusy(false);
  }

  async function disconnect() {
    setBusy(true);
    try {
      const res = await api.delete('/account/mail');
      setData(res.data);
      setConfirming(false);
      onChanged();
    } catch (err) {
      setError({ message: getErrorMessage(err, '연결을 끊지 못했어요.'), steps: [] });
    }
    setBusy(false);
  }

  if (data.connected) {
    return (
      <div className="mail-connected" id="my-other-mail">
        <span className="mail-connected-dot" aria-hidden="true" />
        <span className="mail-connected-text">
          <strong>{data.connected.email}</strong>
          <small>
            {data.connected.provider} · {data.connected.calendar ? '메일 · 캘린더' : '메일만'}
            {data.connected.enabled ? '' : ' · 관리자가 꺼 두었어요'}
          </small>
        </span>
        {confirming ? (
          <span className="mail-confirm">
            <button type="button" className="adm-btn danger small" onClick={disconnect} disabled={busy}>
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
    );
  }

  if (!open) {
    return (
      <button type="button" className="mail-other-toggle" id="mail-other-open" onClick={() => setOpen(true)}>
        {company ? '회사 메일 연결하기' : '네이버 · 다음 · 회사 메일 연결하기'}
      </button>
    );
  }

  return (
    <form className="mail-other" id="mail-other-form" onSubmit={connect}>
      <label className="easy-field">
        <span>메일 주소</span>
        <input className="adm-input" id="mail-email" type="email" autoComplete="email" value={form.email} onChange={(e) => setEmail(e.target.value)} placeholder={company ? `예: hong@${setup.domain}` : '예: hong@naver.com'} required />
      </label>
      {!company && (
      <div className="mail-providers" role="radiogroup" aria-label="메일 서비스">
        {providers.map((p) => (
          <button
            key={p.id}
            type="button"
            role="radio"
            aria-checked={form.provider === p.id}
            className={form.provider === p.id ? 'mail-provider on' : 'mail-provider'}
            onClick={() => {
              setPicked(true);
              setForm({ ...form, provider: p.id });
            }}
          >
            {p.name}
          </button>
        ))}
      </div>
      )}
      {provider && (
        <>
          {provider.steps.length > 0 && (
            <div className="mail-steps">
              <strong>먼저 한 번만 해 주세요</strong>
              <ol>
                {provider.steps.map((step) => (
                  <li key={step}>{step}</li>
                ))}
              </ol>
            </div>
          )}
          {provider.needsServers && (
            <>
              <label className="easy-field">
                <span>받는 메일 서버 (IMAP)</span>
                <input className="adm-input" id="mail-imap" value={form.imapHost} onChange={(e) => setForm({ ...form, imapHost: e.target.value })} placeholder="예: imap.example.com" required />
              </label>
              <label className="easy-field">
                <span>보내는 메일 서버 (SMTP)</span>
                <input className="adm-input" id="mail-smtp" value={form.smtpHost} onChange={(e) => setForm({ ...form, smtpHost: e.target.value })} placeholder="예: smtp.example.com" required />
              </label>
            </>
          )}
          <label className="easy-field">
            <span>{provider.passwordLabel}</span>
            <input className="adm-input" id="mail-password" type="password" autoComplete="off" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} required />
          </label>
        </>
      )}
      {error && (
        <div className="adm-alert error" role="alert">
          {error.message}
        </div>
      )}
      <div className="profile-actions">
        <button type="submit" className="adm-btn primary" disabled={busy || !provider || !form.email || !form.password}>
          {busy ? '연결해 보는 중…' : '연결하기'}
        </button>
        <button type="button" className="adm-btn secondary" onClick={() => setOpen(false)} disabled={busy}>
          그만두기
        </button>
      </div>
      <p className="mail-note">
        비밀번호는 암호화해서 이 PC 에만 저장해요.{' '}
        {provider && provider.calendar ? '메일과 캘린더가 같이 연결돼요.' : provider ? '이 서비스는 메일만 연결돼요 (일정은 이 방식으로 열어 주지 않아요).' : ''}
      </p>
    </form>
  );
}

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
  // 회사가 다른 방식(회사 메일 · 다른 워크스페이스)을 골랐으면 Google 버튼은 보여 주지 않는다
  const googleOff = status.allowed === false;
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
      ) : !status.configured || googleOff ? null : !status.here ? (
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

      <OtherMail onChanged={() => {}} />
    </section>
  );
}
