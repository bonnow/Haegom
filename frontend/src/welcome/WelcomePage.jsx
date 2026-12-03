import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { api, getErrorMessage } from '../lib/api';
import { BrandMark } from '../brand/Brand';

// ==========================================
// 처음 시작하기 (/welcome) — 새 휴대폰을 켰을 때처럼
//   한 화면에 질문 하나. IT 용어 대신 "메일은 뭘 쓰세요?" 처럼 아는 말로 묻는다.
//   오래 걸리는 일(AI 내려받기)은 시작만 해 두고 다음 화면으로 넘어간다.
//   여기서 정한 것은 전부 설정에서 다시 바꿀 수 있다 — 같은 API(/api/admin/easy)를 쓴다.
// ==========================================
const STEPS = ['hello', 'local', 'subscription', 'mail', 'messenger', 'done'];

// 아는 이름으로 묻고, 연결할 수 있는 것(connector)과 아직 준비 중인 것을 구분한다
const MAIL = [
  { id: 'outlook', label: 'Outlook', sub: 'Microsoft 365', connector: 'm365' },
  { id: 'gmail', label: 'Gmail', sub: 'Google Workspace', signIn: 'google' },
  { id: 'works', label: '네이버웍스 · 하이웍스', sub: '회사 그룹웨어 메일' },
  { id: 'other', label: '다른 메일', sub: '네이버, 다음 등' },
];
const MESSENGER = [
  { id: 'teams', label: 'Teams', sub: 'Microsoft', connector: 'teams' },
  { id: 'slack', label: 'Slack', sub: '슬랙', connector: 'slack' },
  { id: 'kakao', label: '카카오톡', sub: '카카오워크 포함' },
  { id: 'other', label: '다른 메신저', sub: '네이버웍스, 잔디 등' },
];

// Google 로그인에서 돌아왔을 때의 안내
const CONNECT_ERRORS = {
  denied: 'Google 로그인을 취소하셨어요. 다시 눌러 주세요.',
  scope: '메일과 캘린더 권한을 모두 허용해야 연결돼요. 다시 로그인해서 체크를 모두 켜 주세요.',
  expired: '시간이 지나서 로그인이 끊겼어요. 다시 눌러 주세요.',
  state: '로그인을 확인하지 못했어요. 다시 눌러 주세요.',
  no_refresh: 'Google 이 연결 정보를 주지 않았어요. 다시 눌러 주세요.',
  not_configured: 'Google 연결이 아직 준비되지 않았어요.',
};
const GOOGLE_START = `/api/admin/easy/google/start?returnTo=${encodeURIComponent('/welcome?step=messenger&mail=gmail')}`;

function Dots({ index }) {
  return (
    <ol className="ob-dots" aria-label={`${STEPS.length}단계 중 ${index + 1}단계`}>
      {STEPS.map((id, i) => (
        <li key={id} className={i === index ? 'current' : i < index ? 'done' : undefined} />
      ))}
    </ol>
  );
}

function percent(job) {
  if (!job || !job.total) return null;
  return Math.min(100, Math.round((job.completed / job.total) * 100));
}

function Choices({ label, options, value, onChange }) {
  return (
    <div className="ob-tools" role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <button key={o.id} type="button" role="radio" aria-checked={value === o.id} className={value === o.id ? 'ob-tool selected' : 'ob-tool'} onClick={() => onChange(value === o.id ? '' : o.id)}>
          <strong>{o.label}</strong>
          <span>{o.sub}</span>
        </button>
      ))}
    </div>
  );
}

export default function WelcomePage() {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  // Google 로그인에 다녀오면 화면이 새로 열린다 — 주소에 적어 둔 자리에서 이어 간다
  const connectError = params.get('connect_error');
  const [step, setStep] = useState(() => (connectError ? STEPS.indexOf('mail') : Math.max(0, STEPS.indexOf(params.get('step') || 'hello'))));
  const [google, setGoogle] = useState({ configured: false, connected: null });
  const [ai, setAi] = useState(null); // GET /admin/easy/ai
  const [loadError, setLoadError] = useState('');

  const [job, setJob] = useState(null); // 이 컴퓨터용 AI 내려받기
  const [localAnswer, setLocalAnswer] = useState(''); // 'yes' | 'no'
  const [provider, setProvider] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [baseUrl, setBaseUrl] = useState('');
  const [modelName, setModelName] = useState('');
  const [externalName, setExternalName] = useState('');
  const [mail, setMail] = useState(() => (connectError || params.get('mail') === 'gmail' ? 'gmail' : ''));
  const [messenger, setMessenger] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(() => (connectError ? CONNECT_ERRORS[connectError] || 'Google 에 연결하지 못했어요. 다시 눌러 주세요.' : ''));
  const pollRef = useRef(null);

  const watch = useCallback((jobId) => {
    clearInterval(pollRef.current);
    pollRef.current = setInterval(async () => {
      try {
        const res = await api.get(`/admin/easy/ai/jobs/${jobId}`);
        setJob(res.data);
        if (res.data.status !== 'running') clearInterval(pollRef.current);
      } catch {
        clearInterval(pollRef.current);
      }
    }, 1500);
  }, []);

  useEffect(() => {
    let cancelled = false;
    api
      .get('/admin/easy/google/status')
      .then((res) => {
        if (!cancelled) setGoogle(res.data);
      })
      .catch(() => {});
    api
      .get('/admin/easy/ai')
      .then((res) => {
        if (cancelled) return;
        setAi(res.data);
        if (res.data.job) {
          setJob(res.data.job);
          setLocalAnswer('yes');
          watch(res.data.job.id);
        }
      })
      .catch((err) => {
        if (!cancelled) setLoadError(getErrorMessage(err, '불러오지 못했어요. 잠시 뒤 다시 열어 주세요.'));
      });
    return () => {
      cancelled = true;
      clearInterval(pollRef.current);
    };
  }, [watch]);

  const next = () => {
    setError('');
    setStep((s) => Math.min(s + 1, STEPS.length - 1));
  };
  const back = () => {
    setError('');
    setStep((s) => Math.max(s - 1, 0));
  };

  async function startLocal() {
    setBusy(true);
    setError('');
    try {
      const res = await api.post('/admin/easy/ai/local', {});
      setJob(res.data);
      setLocalAnswer('yes');
      watch(res.data.id);
      next(); // 받는 동안 다음 질문으로
    } catch (err) {
      setError(getErrorMessage(err, '시작하지 못했어요. 다시 눌러 주세요.'));
    } finally {
      setBusy(false);
    }
  }

  async function connectExternal(e) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const res = await api.post('/admin/easy/ai/external', { provider, apiKey, quality: 'fast', baseUrl, model: modelName });
      setApiKey('');
      setExternalName(res.data.connectionName);
      next();
    } catch (err) {
      setError(getErrorMessage(err, '연결하지 못했어요. 다시 시도해 주세요.'));
    } finally {
      setBusy(false);
    }
  }

  if (loadError) {
    return (
      <div className="ob-page">
        <div className="ob-card">
          <div className="adm-alert error" role="alert">
            {loadError}
          </div>
        </div>
      </div>
    );
  }

  const id = STEPS[step];
  const hw = ai ? ai.hardware : null;
  const localReady = Boolean(ai && ai.current.ready && (ai.current.where === 'local' || (ai.current.local && ai.current.local.ready)));
  // 엔진이 꺼져 있거나 없어도, 런처가 받아서 켜 줄 수 있으면(managed) 물어본다
  const canLocal = Boolean(ai && hw.recommended && (ai.engine.online || ai.engine.managed));
  const pct = percent(job);
  const chosen = ai && provider ? ai.external.find((p) => p.id === provider) : null;
  const mailPick = MAIL.find((m) => m.id === mail);
  const messengerPick = MESSENGER.find((m) => m.id === messenger);
  const toConnect = [mailPick, messengerPick].filter((p) => p && p.connector);
  const gmailConnected = Boolean(google.connected);
  const gmailCanSignIn = google.configured && !gmailConnected;
  // 가져온 AI: 방금 연결했거나, (Google 로그인에 다녀와 화면이 새로 열렸다면) 서버에 남아 있는 것
  const externalLine = externalName || (ai && ai.current.ready && (ai.current.externals || []).length ? ai.current.externals.map((e) => e.name).join(', ') : '');
  const pickLine = (pick) => {
    if (!pick) return '안 씀';
    if (pick.signIn) return gmailConnected ? `${pick.label} 연결됨` : `${pick.label}${google.configured ? ' (아직 연결 안 함)' : ' (준비 중)'}`;
    return `${pick.label}${pick.connector ? '' : ' (준비 중)'}`;
  };
  const downloading = Boolean(job && job.status === 'running');
  const aiSettled = Boolean(externalLine) || localReady || (job && job.status === 'success') || (ai && ai.current.ready);

  let localLine = '쓰지 않기';
  if (localReady && !job) localLine = '준비됨';
  else if (job && job.status === 'running') localLine = `받는 중${pct !== null ? ` ${pct}%` : ''}`;
  else if (job && job.status === 'success') localLine = '준비됨';
  else if (job && job.status === 'error') localLine = '받지 못했어요';

  return (
    <div className="ob-page">
      <div className="ob-card">
        <Dots index={step} />

        {id === 'hello' && (
          <section className="ob-step" aria-labelledby="ob-title">
            <BrandMark size={64} />
            <h1 id="ob-title" className="ob-title">
              주인님, 반가워요
            </h1>
            <p className="ob-lead">몇 가지만 여쭤볼게요. 답은 나중에 설정에서 모두 바꿀 수 있어요.</p>
            <div className="ob-actions">
              <button type="button" className="ob-primary" onClick={next} disabled={!ai}>
                {ai ? '시작하기' : '준비하는 중…'}
              </button>
            </div>
          </section>
        )}

        {id === 'local' && ai && (
          <section className="ob-step" aria-labelledby="ob-title">
            {localReady || downloading ? (
              <>
                <h1 id="ob-title" className="ob-title">
                  {downloading ? '이 컴퓨터에 AI 를 받고 있어요' : '이 컴퓨터에 AI 가 준비되어 있어요'}
                </h1>
                <p className="ob-lead">{downloading ? '받는 동안 다음으로 넘어가도 돼요.' : '회사 정보가 사무실 밖으로 나가지 않아요.'}</p>
                <div className="ob-actions">
                  <button type="button" className="ob-primary" onClick={next}>
                    계속
                  </button>
                </div>
              </>
            ) : canLocal ? (
              <>
                <h1 id="ob-title" className="ob-title">
                  이 컴퓨터에 AI 를 받아 둘까요?
                </h1>
                <p className="ob-lead">컴퓨터를 살펴봤는데, 이 컴퓨터 안에서 AI 를 돌릴 수 있어요.</p>
                <div className="ob-pick">
                  <strong>
                    메모리 {hw.memLabel}, {hw.accelerated ? '그래픽 가속 있음' : '그래픽카드 없음'}
                  </strong>
                  <span>
                    {hw.summary} 받는 크기는 약 {hw.recommended.sizeGb}GB 이고, 요금이 들지 않아요. 회사 정보가 사무실 밖으로 나가지 않아요.
                  </span>
                </div>
                {error && (
                  <div className="adm-alert error" role="alert">
                    {error}
                  </div>
                )}
                <div className="ob-actions">
                  <button type="button" className="ob-primary" onClick={startLocal} disabled={busy}>
                    {busy ? '시작하는 중…' : '네, 받을게요'}
                  </button>
                  <button
                    type="button"
                    className="ob-secondary"
                    onClick={() => {
                      setLocalAnswer('no');
                      next();
                    }}
                  >
                    아니요, 괜찮아요
                  </button>
                </div>
              </>
            ) : (
              <>
                <h1 id="ob-title" className="ob-title">
                  {hw.recommended ? '이 컴퓨터의 AI 엔진이 꺼져 있어요' : '이 컴퓨터로는 AI 를 직접 돌리기 어려워요'}
                </h1>
                <p className="ob-lead">
                  {hw.recommended ? '설치 프로그램을 다시 실행하면 켜져요. 지금은 넘어가고, ' : `메모리가 ${hw.memLabel} 라서 그래요. 괜찮아요, `}
                  다음 화면에서 구독 중인 AI 를 연결하면 바로 쓸 수 있어요.
                </p>
                <div className="ob-actions">
                  <button type="button" className="ob-primary" onClick={next}>
                    계속
                  </button>
                </div>
              </>
            )}
          </section>
        )}

        {id === 'subscription' && ai && (
          <form className="ob-step" aria-labelledby="ob-title" onSubmit={connectExternal}>
            <h1 id="ob-title" className="ob-title">
              구독 중인 AI 가 있나요?
            </h1>
            <p className="ob-lead">있으면 연결해 두세요. 더 똑똑하게 대답해요.</p>
            <div className="ob-providers" role="radiogroup" aria-label="구독 중인 AI">
              {ai.external.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  role="radio"
                  aria-checked={provider === p.id}
                  className={provider === p.id ? 'ob-chip selected' : 'ob-chip'}
                  onClick={() => {
                    setProvider(provider === p.id ? '' : p.id);
                    setError('');
                  }}
                >
                  {p.custom ? '다른 AI' : p.title.replace(/ \(.*\)$/, '')}
                </button>
              ))}
            </div>

            {chosen && (
              <>
                {chosen.custom && (
                  <>
                    <label className="ob-label" htmlFor="ob-url">
                      AI 주소
                    </label>
                    <input id="ob-url" className="ob-input" value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} placeholder="https://…/v1" autoComplete="off" spellCheck={false} required />
                    <label className="ob-label" htmlFor="ob-model">
                      모델 이름 <span className="ob-optional">비워도 돼요</span>
                    </label>
                    <input id="ob-model" className="ob-input" value={modelName} onChange={(e) => setModelName(e.target.value)} autoComplete="off" spellCheck={false} />
                  </>
                )}
                <label className="ob-label" htmlFor="ob-key">
                  키 붙여 넣기
                </label>
                <input id="ob-key" className="ob-input" type="password" value={apiKey} onChange={(e) => setApiKey(e.target.value)} placeholder={chosen.keyHint ? `${chosen.keyHint}…` : ''} autoComplete="off" spellCheck={false} required />
                <p className="ob-help">
                  {chosen.custom ? (
                    '주소와 키는 그 AI 회사의 안내(API)에서 찾을 수 있어요. OpenAI 와 같은 방식의 주소여야 해요. '
                  ) : (
                    <>
                      <a href={chosen.keyUrl} target="_blank" rel="noreferrer">
                        {chosen.title} 키 만드는 곳
                      </a>
                      에서 만들 수 있어요. 앱 구독과는 따로이고 쓴 만큼 요금이 나와요.{' '}
                    </>
                  )}
                  연결하면 해곰에게 한 말이 그 회사 서버로 전송돼요.
                </p>
              </>
            )}

            {error && (
              <div className="adm-alert error" role="alert">
                {error}
              </div>
            )}
            <div className="ob-actions">
              {chosen ? (
                <button type="submit" className="ob-primary" disabled={busy || !apiKey.trim()}>
                  {busy ? '키를 확인하는 중…' : '연결하기'}
                </button>
              ) : (
                <button type="button" className="ob-primary" onClick={next}>
                  없어요
                </button>
              )}
            </div>
            {chosen && (
              <button type="button" className="ob-skip" onClick={next}>
                나중에 하기
              </button>
            )}
          </form>
        )}

        {id === 'mail' && (
          <section className="ob-step" aria-labelledby="ob-title">
            <h1 id="ob-title" className="ob-title">
              회사 메일은 무엇을 쓰세요?
            </h1>
            <p className="ob-lead">연결해 두면 해곰이 메일을 찾아 주고, 대신 써 드려요.</p>
            <Choices
              label="회사 메일"
              options={MAIL}
              value={mail}
              onChange={(v) => {
                setMail(v);
                setError('');
              }}
            />
            {mail === 'gmail' && gmailConnected && <p className="ob-help">{google.connected.email} 계정이 연결되어 있어요.</p>}
            {mail === 'gmail' && gmailCanSignIn && <p className="ob-help">Google 화면에서 계정을 고르고 “허용” 을 누르면 끝나요. 메일과 캘린더를 해곰이 대신 볼 수 있게 돼요.</p>}
            {error && (
              <div className="adm-alert error" role="alert">
                {error}
              </div>
            )}
            <div className="ob-actions">
              {mail === 'gmail' && gmailCanSignIn ? (
                <>
                  <a className="ob-primary ob-link" href={GOOGLE_START}>
                    Google 로 로그인
                  </a>
                  <button type="button" className="ob-secondary" onClick={next}>
                    나중에 연결할게요
                  </button>
                </>
              ) : (
                <button type="button" className="ob-primary" onClick={next}>
                  {mail ? '계속' : '메일은 안 써요'}
                </button>
              )}
            </div>
          </section>
        )}

        {id === 'messenger' && (
          <section className="ob-step" aria-labelledby="ob-title">
            <h1 id="ob-title" className="ob-title">
              회사 메신저는요?
            </h1>
            <p className="ob-lead">연결해 두면 해곰이 대신 알려 주고, 사람을 찾아 줘요.</p>
            <Choices label="회사 메신저" options={MESSENGER} value={messenger} onChange={setMessenger} />
            <div className="ob-actions">
              <button type="button" className="ob-primary" onClick={next}>
                {messenger ? '계속' : '메신저는 안 써요'}
              </button>
            </div>
          </section>
        )}

        {id === 'done' && ai && (
          <section className="ob-step" aria-labelledby="ob-title">
            <BrandMark size={64} />
            <h1 id="ob-title" className="ob-title">
              {aiSettled ? '준비됐어요, 주인님' : '거의 다 됐어요'}
            </h1>

            <ul className="ob-summary">
              <li>
                <span>이 컴퓨터의 AI</span>
                <strong>{localLine}</strong>
              </li>
              <li>
                <span>구독 중인 AI</span>
                <strong>{externalLine ? `${externalLine} 연결됨` : '없음'}</strong>
              </li>
              <li>
                <span>메일</span>
                <strong>{pickLine(mailPick)}</strong>
              </li>
              <li>
                <span>메신저</span>
                <strong>{pickLine(messengerPick)}</strong>
              </li>
            </ul>

            {downloading && (
              <div className="ob-progress" role="status" aria-live="polite">
                <div className="easy-progress-track">
                  <div className={pct === null ? 'easy-progress-bar waiting' : 'easy-progress-bar'} style={pct === null ? undefined : { width: `${pct}%` }} />
                </div>
                <p className="ob-help">창을 닫아도 계속 받아요.</p>
              </div>
            )}
            {job && job.status === 'error' && (
              <div className="adm-alert error" role="alert">
                {job.error} 설정 &gt; AI 에서 다시 시도할 수 있어요.
              </div>
            )}
            {!aiSettled && !downloading && <p className="ob-help">아직 AI 가 없어서 해곰이 대답하지 못해요. 설정 &gt; AI 에서 언제든 정할 수 있어요.</p>}
            {[mailPick, messengerPick].some((p) => p && !p.connector && !(p.signIn && google.configured)) && <p className="ob-help">“준비 중” 인 것은 아직 연결할 수 없어요. 연결할 수 있게 되면 설정에 나타나요.</p>}

            <div className="ob-actions">
              {toConnect.length > 0 ? (
                <>
                  <button type="button" className="ob-primary" onClick={() => navigate(`/admin/integrations/new/${encodeURIComponent(toConnect[0].connector)}`)}>
                    {toConnect[0].label} 연결하러 가기
                  </button>
                  <button type="button" className="ob-secondary" onClick={() => navigate('/')}>
                    해곰에게 말 걸기
                  </button>
                </>
              ) : (
                <button type="button" className="ob-primary" onClick={() => navigate(aiSettled || downloading ? '/' : '/admin/easy/ai')}>
                  {aiSettled || downloading ? '해곰에게 말 걸기' : 'AI 정하러 가기'}
                </button>
              )}
            </div>
            <button type="button" className="ob-skip" onClick={() => navigate('/admin/easy')}>
              설정 열어 보기
            </button>
          </section>
        )}

        {step > 0 && id !== 'done' && (
          <button type="button" className="ob-back" onClick={back} aria-label="이전 단계">
            ← 이전
          </button>
        )}
        {localAnswer === 'yes' && downloading && id !== 'local' && id !== 'done' && (
          <p className="ob-status" role="status">
            이 컴퓨터에 AI 받는 중{pct !== null ? ` ${pct}%` : '…'}
          </p>
        )}
      </div>
    </div>
  );
}
