import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, getErrorMessage } from '../../lib/api';
import LocalUseCard from './LocalUseCard';
import AiCostCard from '../components/llm/AiCostCard';

const PHASE_TEXT = {
  'engine-download': 'AI 를 돌릴 엔진을 받는 중이에요',
  'engine-start': 'AI 엔진을 켜는 중이에요',
  download: 'AI 모델을 내려받는 중이에요',
  'search-model': '검색용 모델을 받는 중이에요',
  finishing: '마무리하는 중이에요',
};

function currentText(ai) {
  const names = (ai.externals || []).map((e) => e.name).join(', ');
  if (ai.state === 'ready' && ai.where === 'both') {
    return {
      tone: 'success',
      title: `이 PC 의 AI 와 ${names} 을(를) 같이 써요`,
      body: '간단한 일은 이 PC 에서, 어려운 일은 바깥 AI 에게 — 해곰이 질문마다 골라요. 누가 답했는지는 답 밑에 보여 드려요.',
    };
  }
  if (ai.state === 'ready' && ai.where === 'local') {
    return { tone: 'success', title: '이 PC 안의 AI 를 쓰고 있어요', body: `${ai.name} · 질문 내용이 사무실 밖으로 나가지 않아요.` };
  }
  if (ai.state === 'ready') {
    const localNote =
      ai.local && ai.local.state === 'engine_offline'
        ? ' 이 PC 의 AI 엔진은 꺼져 있어요.'
        : ai.local && ai.local.state === 'model_missing'
          ? ' 이 PC 의 AI 는 아직 받지 않았어요.'
          : '';
    return { tone: 'warning', title: `${names || ai.connectionName} 을(를) 쓰고 있어요`, body: `질문 내용이 그 회사 서버로 전송돼요.${localNote}` };
  }
  if (ai.state === 'engine_offline') {
    return { tone: 'error', title: '이 PC 의 AI 엔진이 꺼져 있어요', body: '아래 “이 PC 에서 돌리기” 를 누르면 해곰이 엔진을 켜요. 쓰고 계신 AI 를 연결해도 돼요.' };
  }
  // 처음 설치하면 누구나 이 상태다 — 고장이 아니므로 빨간색으로 겁주지 않는다
  if (ai.state === 'model_missing') {
    return { tone: 'warning', title: 'AI 모델을 아직 받지 않았어요', body: '아래 “이 PC 에서 돌리기” 에서 받아 주세요.' };
  }
  return { tone: 'warning', title: '아직 AI 가 없어요', body: '아래 두 가지 중 하나, 또는 둘 다 해 주세요.' };
}

const LOCAL_STATE = {
  ready: { tone: 'success', text: '쓰는 중' },
  engine_offline: { tone: 'warning', text: '엔진이 꺼져 있어요' },
  model_missing: { tone: 'muted', text: '아직 받지 않았어요' },
};
const ABILITY_TEXT = ['다른 AI 가 없을 때만 맡아요', '간단한 일을 맡아요', '간단한 일과 보통 일을 맡아요', '대부분의 일을 맡아요'];

// 지금 연결되어 있는 AI — 이 PC 의 AI 와 바깥 AI 를 한 줄씩
// 작업 반장 한 줄: 지금 누가 일을 나누는지, 없으면 왜 없는지 (backend/llm/planner.js)
function plannerLine(planner) {
  if (!planner) return null;
  const { active, why, advice } = planner;
  if (active) {
    return {
      tone: 'success',
      badge: '나누는 중',
      text: `${active.external ? '연결한 AI' : '이 PC 의'} ${active.model} 이(가) 질문마다 누구에게 맡길지 정해요${active.measured === false ? ' · 아직 재 보지 않은 모델이에요' : ''}`,
    };
  }
  if (why === 'no_external') return null; // 바깥 AI 가 없으면 나눌 것이 없다 — 줄을 보이지 않는다
  if (why === 'off' || why === 'fixed_mode' || why === 'env_off') return { tone: 'neutral', badge: '꺼짐', text: '꺼 두었어요. 연결한 AI 가 일의 순서도 직접 정해요.' };
  // 맡길 만한 모델이 이 PC 에 없다 — 사양에 맞춰 안내한다
  if (advice && advice.model) {
    return { tone: 'warning', badge: '없음', text: `${advice.label}. 아래 ① 에서 ${advice.model} 을(를) 받으면 돼요. ${advice.summary}` };
  }
  return { tone: 'neutral', badge: '없음', text: advice ? `${advice.label}. ${advice.summary}` : '연결한 AI 가 일의 순서도 직접 정해요.' };
}

function ConnectedAi({ current, connected, running, onChangeKey, onDisconnect, busyId, planner }) {
  const head = plannerLine(planner);
  const [confirmId, setConfirmId] = useState(null);
  const local = current.local;
  const localState = running ? { tone: 'warning', text: '받는 중이에요' } : local ? LOCAL_STATE[local.state] || LOCAL_STATE.model_missing : null;
  const nothing = !local && !connected.length && !running;

  return (
    <section className="adm-card easy-connected">
      <h2 className="adm-card-title">연결된 AI</h2>
      <p className="adm-card-desc">간단한 일은 이 PC 에서, 어려운 일은 바깥 AI 에게 맡겨요. 누가 답했는지는 답 밑에 보여 드려요.</p>
      {nothing && <div className="adm-alert warning">아직 연결된 AI 가 없어요. 아래 ① 이나 ② 중 하나, 또는 둘 다 해 주세요.</div>}
      <ul className="easy-ai-list">
        {(local || running) && (
          <li className="easy-ai-row">
            <span className="easy-ai-dot inside" aria-hidden="true" />
            <span className="easy-ai-main">
              <strong>이 PC 의 AI</strong>
              <span>
                {local && local.ready ? `${local.name} · ${ABILITY_TEXT[local.ability] || ABILITY_TEXT[0]}` : '아래 ① 에서 받을 수 있어요'}
                {local && local.ready ? ' · 내용이 밖으로 나가지 않아요' : ''}
              </span>
            </span>
            {localState && <span className={`adm-badge ${localState.tone}`}>{localState.text}</span>}
          </li>
        )}
        {head && (
          <li className="easy-ai-row">
            <span className="easy-ai-dot planner" aria-hidden="true" />
            <span className="easy-ai-main">
              <strong>일 나누기 (작업 반장)</strong>
              <span>{head.text}</span>
            </span>
            <span className={`adm-badge ${head.tone}`}>{head.badge}</span>
          </li>
        )}
        {connected.map((c) => (
          <li key={c.id} className="easy-ai-row">
            <span className="easy-ai-dot outside" aria-hidden="true" />
            <span className="easy-ai-main">
              <strong>{c.name}</strong>
              <span>
                {c.models.some((m) => m.grade === 'fast') && c.models.some((m) => m.grade === 'smart')
                  ? '간단한 일용 · 어려운 일용 모델 둘 다'
                  : c.models.map((m) => m.model).join(', ')}
                {c.searches ? ' · 인터넷 검색도 할 수 있어요' : ''} · 회사 밖으로 보내요
              </span>
            </span>
            <span className="adm-badge success">연결됨</span>
            {confirmId === c.id ? (
              <span className="easy-ai-confirm">
                <span>{c.name} 키를 지울까요?</span>
                <button type="button" className="adm-btn danger small" disabled={busyId === c.id} onClick={() => onDisconnect(c).then(() => setConfirmId(null))}>
                  {busyId === c.id ? '끊는 중…' : '끊기'}
                </button>
                <button type="button" className="adm-btn secondary small" onClick={() => setConfirmId(null)}>
                  그만두기
                </button>
              </span>
            ) : (
              <span className="easy-ai-actions">
                <button type="button" className="adm-btn secondary small" onClick={() => onChangeKey(c)}>
                  키 바꾸기
                </button>
                <button type="button" className="adm-btn ghost small" onClick={() => setConfirmId(c.id)}>
                  연결 끊기
                </button>
              </span>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

function percent(job) {
  if (!job || !job.total) return null;
  return Math.min(100, Math.round((job.completed / job.total) * 100));
}

// ==========================================
// 쉬운 설정 > AI
//   ① 이 PC 에서 돌리기 — 사양을 보고 고른 모델을 버튼 하나로 받는다
//   ② 쓰고 있는 AI 연결하기 — 키를 붙여 넣으면 모델까지 알아서 고른다
//   어느 AI 에게 맡길지는 사용자가 고르지 않는다. 해곰이 질문마다 고른다 (backend/llm/router.js)
// ==========================================
export default function EasyAiPage() {
  const [view, setView] = useState(null);
  const [loadError, setLoadError] = useState('');

  // ① 로컬
  const [localModel, setLocalModel] = useState('');
  const [job, setJob] = useState(null);
  const [localError, setLocalError] = useState('');
  const pollRef = useRef(null);

  // ② 가져온 AI
  const [provider, setProvider] = useState('openai');
  const [apiKey, setApiKey] = useState('');
  const [connecting, setConnecting] = useState(false);
  const [externalError, setExternalError] = useState('');
  const [externalDone, setExternalDone] = useState('');
  const [disconnecting, setDisconnecting] = useState('');
  const formRef = useRef(null);

  const load = useCallback(() => {
    return api
      .get('/admin/easy/ai')
      .then((res) => {
        setView(res.data);
        setLoadError('');
        return res.data;
      })
      .catch((err) => {
        setLoadError(getErrorMessage(err, 'AI 설정을 불러오지 못했어요.'));
        return null;
      });
  }, []);

  const watch = useCallback(
    (jobId) => {
      clearInterval(pollRef.current);
      pollRef.current = setInterval(async () => {
        try {
          const res = await api.get(`/admin/easy/ai/jobs/${jobId}`);
          setJob(res.data);
          if (res.data.status !== 'running') {
            clearInterval(pollRef.current);
            load();
          }
        } catch {
          clearInterval(pollRef.current);
        }
      }, 1500);
    },
    [load]
  );

  useEffect(() => {
    load().then((data) => {
      // 다른 화면에 다녀와도 진행 중인 내려받기를 이어서 보여 준다
      if (data && data.job) {
        setJob(data.job);
        watch(data.job.id);
      }
    });
    return () => clearInterval(pollRef.current);
  }, [load, watch]);

  async function startLocal() {
    setLocalError('');
    setJob(null);
    try {
      const res = await api.post('/admin/easy/ai/local', localModel ? { model: localModel } : {});
      setJob(res.data);
      watch(res.data.id);
    } catch (err) {
      setLocalError(getErrorMessage(err, '시작하지 못했어요. 다시 눌러 주세요.'));
    }
  }

  async function connectExternal(e) {
    e.preventDefault();
    setExternalError('');
    setExternalDone('');
    setConnecting(true);
    try {
      const res = await api.post('/admin/easy/ai/external', { provider, apiKey });
      setApiKey('');
      setExternalDone(`${res.data.connectionName.replace(/\s*\(.*\)\s*$/, '')} 을(를) 연결했어요. 위 “연결된 AI” 에 보여요.`);
      load();
    } catch (err) {
      setExternalError(getErrorMessage(err, '연결하지 못했어요. 다시 시도해 주세요.'));
    } finally {
      setConnecting(false);
    }
  }

  function changeKey(c) {
    setProvider(c.providerId);
    setApiKey('');
    setExternalError('');
    setExternalDone('');
    if (formRef.current) formRef.current.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  async function disconnect(c) {
    setDisconnecting(c.id);
    setExternalError('');
    setExternalDone('');
    try {
      await api.delete(`/admin/easy/ai/external/${encodeURIComponent(c.id)}`);
      await load();
    } catch (err) {
      setExternalError(getErrorMessage(err, '끊지 못했어요. 다시 시도해 주세요.'));
    } finally {
      setDisconnecting('');
    }
  }

  if (loadError) {
    return (
      <div className="adm-page easy-page">
        <div className="adm-alert error" role="alert">
          {loadError}
        </div>
      </div>
    );
  }
  if (!view) return <div className="adm-page easy-page easy-loading">불러오는 중…</div>;

  const { hardware, current, engine, external, planner } = view;
  const connected = view.connected || [];
  const connectedIds = new Set(connected.map((c) => c.providerId));
  const choices = [hardware.recommended, ...hardware.alternatives].filter(Boolean);
  const selected = localModel || (hardware.recommended ? hardware.recommended.model : '');
  const running = Boolean(job && job.status === 'running');
  const now = running && !current.ready ? { tone: 'warning', title: 'AI 모델을 받고 있어요', body: '다 받으면 바로 쓸 수 있어요.' } : currentText(current);
  const pct = percent(job);
  const chosenProvider = external.find((p) => p.id === provider) || external[0];

  return (
    <div className="adm-page easy-page">
      <header>
        <h1 className="adm-page-title">연결한 AI</h1>
        <p className="adm-page-desc">가진 AI 를 연결만 해 두세요. 어느 AI 에게 맡길지는 해곰이 질문마다 골라요.</p>
      </header>

      <AiCostCard compact />

      <ConnectedAi current={current} connected={connected} running={running} onChangeKey={changeKey} onDisconnect={disconnect} busyId={disconnecting} planner={planner} />
      <LocalUseCard localUse={view.localUse} onChanged={load} />
      {now.tone === 'error' && (
        <div className="adm-alert error" role="status">
          <strong>{now.title}</strong>
          <p className="adm-alert-note">{now.body}</p>
        </div>
      )}

      <section className="adm-card">
        <h2 className="adm-card-title">① 이 PC 에서 돌리기</h2>
        <p className="adm-card-desc">직원 정보나 급여처럼 밖으로 나가면 안 되는 내용도 안심하고 맡길 수 있어요. 요금이 들지 않아요.</p>
        <p className="easy-hw-line">
          메모리 {hardware.memLabel} · {hardware.accelerated ? '그래픽 가속 있음' : '그래픽카드 없음'}
          {hardware.diskFreeGb !== null ? ` · 남은 저장 공간 ${Math.round(hardware.diskFreeGb)}GB` : ''}
        </p>
        <p className="adm-card-desc">
          <strong>{hardware.label}.</strong> {hardware.summary}
        </p>

        {choices.length > 0 && (
          <>
            <fieldset className="easy-choices" disabled={running}>
              <legend className="easy-legend">받을 모델</legend>
              {choices.map((c, index) => (
                <label key={c.model} className={selected === c.model ? 'easy-choice selected' : 'easy-choice'}>
                  <input type="radio" name="local-model" value={c.model} checked={selected === c.model} onChange={() => setLocalModel(c.model)} />
                  <span className="easy-choice-text">
                    <strong>
                      {c.title}
                      {index === 0 && <span className="adm-badge success easy-inline-badge">이 컴퓨터에 추천</span>}
                    </strong>
                    <span>{c.note}</span>
                    <span className="easy-choice-meta">
                      {c.model}
                      {c.maker ? ` · ${c.maker} (${c.country})` : ''} · 약 {c.sizeGb}GB 내려받기
                      {engine.models.includes(c.model) ? ' · 이미 받아 둠' : ''}
                    </span>
                  </span>
                </label>
              ))}
            </fieldset>

            {!engine.online && engine.managed && !running && (
              <p className="adm-help">AI 엔진은 버튼을 누르면 해곰이 알아서 {engine.state === 'missing' ? '받아서 ' : ''}켜요.</p>
            )}
            {!engine.online && !engine.managed && (
              <div className="adm-alert warning">
                이 컴퓨터의 AI 엔진(Ollama)이 꺼져 있거나 설치되어 있지 않아요. 엔진을 켠 뒤 이 화면을 새로고침해 주세요.
              </div>
            )}

            {running && (
              <div className="easy-progress" role="status" aria-live="polite">
                <div className="easy-progress-head">
                  <span>{PHASE_TEXT[job.phase] || '준비하는 중이에요'}</span>
                  {pct !== null && <span>{pct}%</span>}
                </div>
                <div className="easy-progress-track">
                  <div className={pct === null ? 'easy-progress-bar waiting' : 'easy-progress-bar'} style={pct === null ? undefined : { width: `${pct}%` }} />
                </div>
                <p className="adm-help">창을 닫아도 계속 받아요. 인터넷 속도에 따라 몇 분에서 수십 분 걸려요.</p>
              </div>
            )}
            {job && job.status === 'success' && (
              <div className="adm-alert success" role="status">
                준비됐어요. 이제 이 컴퓨터 안의 AI 로 답해요.
                {job.warning && <p className="adm-alert-note">{job.warning}</p>}
              </div>
            )}
            {job && job.status === 'error' && (
              <div className="adm-alert error" role="alert">
                {job.error}
              </div>
            )}
            {localError && (
              <div className="adm-alert error" role="alert">
                {localError}
              </div>
            )}

            <div className="easy-actions">
              <button type="button" className="adm-btn primary easy-big-btn" onClick={startLocal} disabled={running || !(engine.online || engine.managed)}>
                {running ? '받는 중…' : current.state === 'ready' && current.where === 'local' && current.model === selected ? '다시 확인하기' : '이 모델로 시작하기'}
              </button>
            </div>
          </>
        )}
      </section>

      <section className="adm-card" ref={formRef}>
        <h2 className="adm-card-title">② 바깥 AI 연결하기</h2>
        <p className="adm-card-desc">PC 사양과 상관없이 똑똑한 AI 를 쓸 수 있어요. 해곰은 이 PC 가 하기 어려운 일만 맡겨서, 쓴 만큼만 그 회사에 요금을 내요.</p>

        <form className="easy-form" onSubmit={connectExternal}>
          <div className="easy-provider-row" role="radiogroup" aria-label="연결할 AI">
            {external.map((p) => (
              <button
                key={p.id}
                type="button"
                role="radio"
                aria-checked={provider === p.id}
                className={provider === p.id ? 'adm-segment active easy-provider' : 'adm-segment easy-provider'}
                onClick={() => {
                  setProvider(p.id);
                  setExternalError('');
                  setExternalDone('');
                }}
              >
                {p.title}
                {connectedIds.has(p.id) && <span className="easy-provider-on">연결됨</span>}
              </button>
            ))}
          </div>

          <ol className="easy-howto">
            <li>
              <a href={chosenProvider.keyUrl} target="_blank" rel="noreferrer">
                {chosenProvider.title} 키 만드는 곳
              </a>
              을 열고 로그인해서 새 키를 만들어요.
            </li>
            <li>
              만든 키(<code>{chosenProvider.keyHint}…</code> 로 시작해요)를 복사해 아래에 붙여 넣어요.
            </li>
          </ol>
          <p className="adm-help">ChatGPT·Claude 앱의 월 구독과 이 키는 별개예요. 구독 중이어도 키는 따로 만들어야 하고, 쓴 만큼 요금이 나와요.</p>

          <label className="adm-label" htmlFor="easy-api-key">
            키
          </label>
          <input
            id="easy-api-key"
            className="adm-input"
            type="password"
            value={apiKey}
            onChange={(e) => setApiKey(e.target.value)}
            placeholder={`${chosenProvider.keyHint}…`}
            autoComplete="off"
            spellCheck={false}
            required
          />

          {/* "빠르게 / 똑똑하게" 는 묻지 않는다 — 두 급을 다 등록하고 해곰이 일에 따라 고른다 */}

          <div className="adm-alert warning">
            연결하면 해곰에게 한 말과 업무 내용이 {chosenProvider.title} 서버로 전송돼요. 주민등록번호·급여처럼 민감한 일은 ① 이 컴퓨터의 AI 로 처리하는 걸 권해요.
          </div>

          {externalError && (
            <div className="adm-alert error" role="alert">
              {externalError}
            </div>
          )}
          {externalDone && (
            <div className="adm-alert success" role="status">
              {externalDone}
            </div>
          )}

          <div className="easy-actions">
            <button type="submit" className="adm-btn primary easy-big-btn" disabled={connecting || !apiKey.trim()}>
              {connecting ? '키를 확인하는 중…' : connectedIds.has(provider) ? '새 키로 바꾸기' : '연결하기'}
            </button>
          </div>
        </form>
      </section>

      <p className="easy-expert-hint">
        어느 AI 에게 맡길지 직접 정하거나 사용량 · 단가를 보려면 위의 <Link to="/admin/models">모델 · 맡길 일</Link> 탭에서 할 수 있어요.
      </p>
    </div>
  );
}
