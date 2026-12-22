import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, getErrorMessage } from '../../lib/api';
import LocalUseCard from './LocalUseCard';

const PHASE_TEXT = {
  'engine-download': 'AI 를 돌릴 엔진을 받는 중이에요',
  'engine-start': 'AI 엔진을 켜는 중이에요',
  download: 'AI 모델을 내려받는 중이에요',
  'planner-model': '작업 반장을 받는 중이에요',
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
  return { tone: 'warning', title: '아직 AI 가 없어요', body: '아래에서 이 PC 의 AI 를 받거나, 바깥 AI 를 연결해 주세요.' };
}

// 작업 반장 한 줄: 지금 누가 일을 나누는지, 없으면 왜 없는지 (backend/llm/planner.js)
//   반장은 고르는 항목이 아니다 — 줄은 언제나 보인다 (2026-12-21)
function plannerLine(planner, { fetching = false } = {}) {
  if (!planner) return null;
  const { active, why, advice } = planner;
  if (active) {
    return {
      tone: 'success',
      badge: '나누는 중',
      text: `${active.external ? '연결한 AI' : '이 PC 의'} ${active.model} 이(가) 질문마다 누구에게 맡길지 정해요`,
    };
  }
  if (fetching) return { tone: 'warning', badge: '받는 중', text: '작업 반장을 받고 있어요. 다 받으면 바로 일을 나누기 시작해요.' };
  if (why === 'off' || why === 'fixed_mode' || why === 'env_off') return { tone: 'neutral', badge: '꺼짐', text: '꺼 두었어요. 연결한 AI 가 일의 순서도 직접 정해요.' };
  const seated = (planner.options || []).find((o) => !o.external && o.usable);
  if (why === 'no_external' && seated) {
    return { tone: 'success', badge: '준비됨', text: `${seated.name} · 지금은 이 PC 의 AI 가 전부 맡아요. 바깥 AI 를 연결하면 그때부터 일을 나눠요.` };
  }
  if (advice && advice.model) {
    return { tone: 'warning', badge: '없음', canGet: true, text: `아직 받지 않았어요 (${advice.model}${advice.sizeGb ? ` · 약 ${advice.sizeGb}GB` : ''}). 받으면 간단한 일은 이 PC 가, 나머지는 연결한 AI 가 하도록 해곰이 나눠요.` };
  }
  return { tone: 'neutral', badge: '없음', text: advice ? `${advice.label}. ${advice.summary}` : '연결한 AI 가 일의 순서도 직접 정해요.' };
}

// AI 목록 — 이 PC 에 받아 둔 모델과 연결한 바깥 AI 를 한 줄씩. 기본 AI 만 고른다 (2026-12-21)
function AiList({ list, hardware, running, fetchingPlanner, planner, onGetPlanner, onSetDefault, settingDefault }) {
  const head = plannerLine(planner, { fetching: fetchingPlanner });
  const helpers = list.filter((r) => !r.modelId);
  const brains = list.filter((r) => r.modelId);
  const hasDefault = brains.some((r) => r.isDefault);

  return (
    <section className="adm-card easy-connected">
      {!list.length && !running && <div className="adm-alert warning">아직 AI 가 없어요. 아래에서 이 PC 에 AI 를 받거나, 연결 › 바깥 AI 에서 연결해 주세요.</div>}

      {/* 위: 해곰이 알아서 쓰는 것 (작업 반장 · 검색용) — 읽기만 */}
      {(helpers.length > 0 || head) && (
        <>
          <p className="easy-legend">해곰이 알아서 쓰는 AI</p>
          <ul className="easy-ai-list">
            {!helpers.some((r) => r.roles.includes('작업 반장')) && head && (
              <li className="easy-ai-row">
                <span className="easy-ai-dot planner" aria-hidden="true" />
                <span className="easy-ai-main">
                  <strong>작업 반장</strong>
                  <span>{head.text}</span>
                </span>
                {head.canGet && !running ? (
                  <span className="easy-ai-actions">
                    <button type="button" className="adm-btn primary small" onClick={onGetPlanner}>
                      반장 받기
                    </button>
                  </span>
                ) : (
                  <span className={`adm-badge ${head.tone}`}>{head.badge}</span>
                )}
              </li>
            )}
            {helpers.map((r) => (
              <li key={r.key} className="easy-ai-row">
                <span className="easy-ai-dot inside" aria-hidden="true" />
                <span className="easy-ai-main">
                  <strong>{r.name}</strong>
                  <span>
                    {r.roles.includes('작업 반장') ? '질문마다 누구에게 맡길지 정해요' : '회사 자료를 찾을 때 써요'}
                    {r.maker ? ` · ${r.maker} (${r.country})` : ''} · 이 PC
                  </span>
                </span>
                {r.roles.map((role) => (
                  <span key={role} className="adm-badge neutral">
                    {role}
                  </span>
                ))}
                {r.roles.includes('작업 반장') && head && <span className={`adm-badge ${head.tone}`}>{head.badge}</span>}
              </li>
            ))}
          </ul>
        </>
      )}

      {/* 아래: 답하는 두뇌 — 기본만 고른다 */}
      <p className="easy-legend">두뇌 목록</p>
      <p className="adm-card-desc">“기본” 이 붙은 두뇌가 먼저 답해요. 대화창에서 질문마다 다른 두뇌를 고를 수도 있어요.</p>
      {list.length > 0 && !brains.length && <p className="adm-help">아직 답할 두뇌가 없어요. 아래에서 이 PC 에 받거나, 연결 › 바깥 AI 에서 연결해 주세요.</p>}
      <ul className="easy-ai-list">
        {brains.map((r) => {
          const outside = r.where === 'external';
          return (
            <li key={r.key} className="easy-ai-row">
              <span className={outside ? 'easy-ai-dot outside' : 'easy-ai-dot inside'} aria-hidden="true" />
              <span className="easy-ai-main">
                <strong>{r.name}</strong>
                <span>
                  {outside
                    ? `바깥 AI${r.searches ? ' · 인터넷 검색도 해요' : ''} · 내용을 회사 밖으로 보내요`
                    : `이 PC${r.maker ? ` · ${r.maker} (${r.country})` : ''} · ${r.modelId ? '내용이 밖으로 나가지 않아요' : r.roles.includes('작업 반장') ? '질문마다 누구에게 맡길지 정해요 · 해곰이 알아서 써요' : '해곰이 알아서 써요'}`}
                </span>
              </span>
              {r.isDefault ? (
                <span className="adm-badge success">기본</span>
              ) : (
                <span className="easy-ai-actions">
                  <button type="button" className="adm-btn ghost small" disabled={Boolean(settingDefault)} onClick={() => onSetDefault(r)}>
                    {settingDefault === r.key ? '바꾸는 중…' : '기본으로'}
                  </button>
                </span>
              )}
              {r.roles.map((role) => (
                <span key={role} className="adm-badge neutral">
                  {role}
                </span>
              ))}
            </li>
          );
        })}
      </ul>
      <p className="adm-help">
        ChatGPT · Claude · Gemini 같은 바깥 AI 를 더하거나 키를 바꾸려면 <Link to="/admin/easy/outside-ai">연결 › 바깥 AI</Link>.
      </p>
      {brains.length > 0 && !hasDefault && <p className="adm-help">기본 두뇌가 아직 없어요. 위에서 하나를 골라 주세요.</p>}
      <p className="adm-help">
        이 PC: 메모리 {hardware.memLabel} · {hardware.accelerated ? '그래픽 가속 있음' : '그래픽카드 없음'}
        {hardware.diskFreeGb !== null ? ` · 남은 저장 공간 ${Math.round(hardware.diskFreeGb)}GB` : ''} · {hardware.label}
      </p>
    </section>
  );
}

function percent(job) {
  if (!job || !job.total) return null;
  return Math.min(100, Math.round((job.completed / job.total) * 100));
}

// ==========================================
// 쉬운 설정 > AI
//   AI 목록 — 위: 해곰이 알아서 쓰는 AI (작업 반장 · 검색용), 아래: 두뇌 목록 (기본만 고른다)
//   바깥 AI 를 연결하고 키를 바꾸는 일은 연결 › 바깥 AI (OutsideAiPage.jsx) 에서 한다 (2026-12-21)
// ==========================================
export default function EasyAiPage() {
  const [view, setView] = useState(null);
  const [loadError, setLoadError] = useState('');

  // ① 로컬
  const [job, setJob] = useState(null);
  const [localError, setLocalError] = useState('');
  const pollRef = useRef(null);

  const [settingDefault, setSettingDefault] = useState('');
  const autoPlanner = useRef(false);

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

  async function startLocal(model) {
    setLocalError('');
    setJob(null);
    try {
      const res = await api.post('/admin/easy/ai/local', model ? { model } : {});
      setJob(res.data);
      watch(res.data.id);
    } catch (err) {
      setLocalError(getErrorMessage(err, '시작하지 못했어요. 다시 눌러 주세요.'));
    }
  }

  async function setDefault(row) {
    if (!row.modelId || row.isDefault) return;
    setSettingDefault(row.key);
    setLocalError('');
    try {
      await api.put('/admin/easy/ai/default', { modelId: row.modelId });
      await load();
    } catch (err) {
      setLocalError(getErrorMessage(err, '기본 AI 를 바꾸지 못했어요. 다시 눌러 주세요.'));
    } finally {
      setSettingDefault('');
    }
  }

  async function startPlanner() {
    setLocalError('');
    setJob(null);
    try {
      const res = await api.post('/admin/easy/ai/planner', {});
      setJob(res.data);
      watch(res.data.id);
    } catch (err) {
      setLocalError(getErrorMessage(err, '작업 반장을 받지 못했어요. 다시 눌러 주세요.'));
    }
  }

  useEffect(() => {
    if (!view || autoPlanner.current || job) return;
    const p = view.planner;
    const missing = p && !p.active && p.why === 'no_fit_model' && p.advice && p.advice.model;
    if (missing && view.current.local && view.current.local.ready && view.engine.online) {
      autoPlanner.current = true;
      startPlanner();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view, job]);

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

  const { hardware, current, engine, planner } = view;
  const running = Boolean(job && job.status === 'running');
  const now = running && !current.ready ? { tone: 'warning', title: 'AI 모델을 받고 있어요', body: '다 받으면 바로 쓸 수 있어요.' } : currentText(current);
  const pct = percent(job);
  const plannerJob = Boolean(job && job.title === '작업 반장');
  // 이 PC 사양에 맞는데 아직 받지 않은 모델만 — 받은 것은 위 AI 목록에 있다
  const moreLocal = (view.catalog || []).filter((c) => !(view.list || []).some((r) => r.where === 'local' && r.name === c.model));


  return (
    <div className="adm-page easy-page">
      <header>
        <h1 className="adm-page-title">AI 목록</h1>
        <p className="adm-page-desc">해곰이 쓰는 AI 를 한눈에 보고, 먼저 답할 기본 두뇌를 골라요.</p>
      </header>

      <AiList
        list={view.list || []}
        hardware={hardware}
        running={running}
        fetchingPlanner={running && plannerJob}
        planner={planner}
        onGetPlanner={startPlanner}
        onSetDefault={setDefault}
        settingDefault={settingDefault}
      />
      {now.tone === 'error' && (
        <div className="adm-alert error" role="status">
          <strong>{now.title}</strong>
          <p className="adm-alert-note">{now.body}</p>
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
          {plannerJob ? '작업 반장을 앉혔어요.' : '다 받았어요. 위 두뇌 목록에 보여요.'}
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

      {moreLocal.length > 0 && (
        <section className="adm-card">
          <h2 className="adm-card-title">이 PC 에 두뇌 더 받기</h2>
          <p className="adm-card-desc">
            이 PC 에서 도는 두뇌는 요금이 들지 않고, 내용이 밖으로 나가지 않아요. 이 장비로 돌릴 수 있는 것만 내려받을 수 있어요.
          </p>
          <p className="easy-hw-line">이 장비: {view.device ? view.device.label : hardware.memLabel}</p>
          <ul className="easy-ai-list">
            {moreLocal.map((c) => (
              <li key={c.model} className="easy-ai-row" style={c.fits ? undefined : { opacity: 0.55 }}>
                <span className="easy-ai-dot inside" aria-hidden="true" />
                <span className="easy-ai-main">
                  <strong>
                    {c.model}
                    {hardware.recommended && hardware.recommended.model === c.model && <span className="adm-badge success easy-inline-badge">이 컴퓨터에 추천</span>}
                  </strong>
                  <span>
                    {c.maker ? `${c.maker} (${c.country}) · ` : ''}약 {c.sizeGb}GB · {c.note}
                  </span>
                </span>
                {c.fits ? (
                  <span className="easy-ai-actions">
                    <button type="button" className="adm-btn primary small" onClick={() => startLocal(c.model)} disabled={running || !(engine.online || engine.managed)}>
                      내려받기
                    </button>
                  </span>
                ) : (
                  <span className="adm-badge neutral">{c.needs}</span>
                )}
              </li>
            ))}
          </ul>
          {!engine.online && engine.managed && !running && <p className="adm-help">AI 엔진은 버튼을 누르면 해곰이 알아서 {engine.state === 'missing' ? '받아서 ' : ''}켜요.</p>}
          {!engine.online && !engine.managed && (
            <div className="adm-alert warning">이 컴퓨터의 AI 엔진(Ollama)이 꺼져 있거나 설치되어 있지 않아요. 엔진을 켠 뒤 이 화면을 새로고침해 주세요.</div>
          )}
        </section>
      )}

      <LocalUseCard localUse={view.localUse} onChanged={load} />

      <p className="easy-expert-hint">
        어느 AI 에게 무슨 일을 맡길지 직접 정하려면 <Link to="/admin/models">모델을 직접 고르기</Link>.
      </p>
    </div>
  );
}
