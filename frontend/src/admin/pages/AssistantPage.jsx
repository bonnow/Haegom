import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, getErrorMessage } from '../../lib/api';
import { Toggle } from '../components/ProviderEditor';
import IntegrationsTabs from '../components/integrations/IntegrationsTabs';
import AgentDiagnosis from '../components/integrations/AgentDiagnosis';
import { ModelNotice } from './IntegrationsPage';

function SettingsCard({ settings, chatModels, onSaved }) {
  const [form, setForm] = useState(settings);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState(null);
  const dirty = JSON.stringify(form) !== JSON.stringify(settings);

  const set = (field, value) => {
    setForm((prev) => ({ ...prev, [field]: value }));
    setMessage(null);
  };

  async function handleSave(event) {
    event.preventDefault();
    setBusy(true);
    setMessage(null);
    try {
      const res = await api.put('/admin/integrations/agent', {
        ...form,
        maxSteps: Number(form.maxSteps),
        maxResultChars: Number(form.maxResultChars),
        toolLimit: Number(form.toolLimit ?? 12),
      });
      onSaved(res.data);
      setForm(res.data);
      setMessage({ ok: true, text: '저장했어요. 다음 메시지부터 적용돼요.' });
    } catch (err) {
      setMessage({ ok: false, text: getErrorMessage(err, '설정을 저장하지 못했어요.') });
    }
    setBusy(false);
  }

  const model = chatModels && chatModels[0];

  return (
    <form className="adm-card" onSubmit={handleSave}>
      <div className="adm-card-header">
        <div>
          <h3 className="adm-card-title">해곰이 일하는 방식</h3>
          <p className="adm-card-desc">
            {model ? (
              <>
                생각하는 모델: <strong>{model.displayName}</strong> ({model.connectionName})
                {chatModels[1] ? `, 안 되면 ${chatModels[1].displayName}` : ''}. <Link to="/admin/models">AI 모델에서 바꾸기</Link>
              </>
            ) : (
              '아직 답변 모델을 고르지 않았어요.'
            )}
          </p>
        </div>
        <button type="submit" className="adm-btn primary" disabled={!dirty || busy}>
          {busy ? '저장하는 중…' : '저장'}
        </button>
      </div>

      <Toggle
        id="agent-enabled"
        checked={form.enabled}
        onChange={(v) => set('enabled', v)}
        label="연결한 시스템 쓰기"
        description="끄면 해곰이 AI 모델만으로 답하고 동작을 부르지 않아요."
      />

      <div className="adm-field">
        <label className="adm-label" htmlFor="agent-selection">
          모델에게 보여 줄 도구 수
        </label>
        <select id="agent-selection" className="adm-input" value={form.toolSelection || 'smart'} onChange={(e) => set('toolSelection', e.target.value)}>
          <option value="smart">질문에 맞는 것만 (추천)</option>
          <option value="all">매번 모든 도구</option>
        </select>
        <p className="adm-help">
          플로우와 동작이 수백 개면 전부 보내는 순간 사내 모델의 컨텍스트를 넘어서 엉뚱한 것을 고르기 시작해요. “질문에 맞는 것만” 은 질문을 각 도구 설명과 견주어 짧은 목록만 보내고, 모델이 필요할 때 쓸 수 있는 <code>find_tool</code> 검색도 함께 줘요. AI 모델에 임베딩 모델이 있어야 하고, 없으면 조용히 전부 보내요.
        </p>
      </div>

      <div className="adm-grid">
        <div className="adm-field">
          <label className="adm-label" htmlFor="agent-tool-limit">
            질문당 도구 수
          </label>
          <input
            id="agent-tool-limit"
            className="adm-input"
            type="number"
            min={4}
            max={40}
            value={form.toolLimit ?? 12}
            disabled={(form.toolSelection || 'smart') === 'all'}
            onChange={(e) => set('toolLimit', e.target.value)}
          />
          <p className="adm-help">작은 사내 모델은 10–15개가 좋아요. 큰 모델은 더 많아도 괜찮아요.</p>
        </div>
        <div className="adm-field">
          <label className="adm-label" htmlFor="agent-steps">
            질문당 동작 횟수
          </label>
          <input id="agent-steps" className="adm-input" type="number" min={1} max={15} value={form.maxSteps} onChange={(e) => set('maxSteps', e.target.value)} />
          <p className="adm-help">해곰이 답하기 전에 동작을 다시 부를 수 있는 횟수. 대부분 4–8 이 알맞고, 낮을수록 사내 모델에서 빨라요.</p>
        </div>
        <div className="adm-field">
          <label className="adm-label" htmlFor="agent-chars">
            동작 결과 크기 (글자 수)
          </label>
          <input id="agent-chars" className="adm-input" type="number" min={1000} max={50000} step={1000} value={form.maxResultChars} onChange={(e) => set('maxResultChars', e.target.value)} />
          <p className="adm-help">이보다 긴 결과는 모델에 닿기 전에 잘라요. 모델의 컨텍스트 길이보다 작게 두세요.</p>
        </div>
      </div>

      <div className="adm-field">
        <label className="adm-label" htmlFor="agent-instructions">
          추가 지시 <span className="adm-optional">선택</span>
        </label>
        <textarea
          id="agent-instructions"
          className="adm-input int-instructions"
          rows={4}
          value={form.instructions}
          onChange={(e) => set('instructions', e.target.value)}
          placeholder={'우리 회사는 Acme 입니다. IT 서비스 데스크는 내선 1234 입니다.\n하드웨어 문제는 인시던트를 열기 전에 항상 지식 자료를 먼저 검색합니다.'}
        />
        <p className="adm-help">모든 대화에 추가돼요. 회사 정보, 말투, 사람에게 넘길 때 등. 기본 규칙(결과를 지어내지 않기, 바꾸기 전에 묻기)은 항상 적용돼요.</p>
      </div>

      {message && (
        <div className={message.ok ? 'adm-alert success' : 'adm-alert error'} role={message.ok ? 'status' : 'alert'}>
          {message.text}
        </div>
      )}
    </form>
  );
}

// "쓰고 있는 동작" 과 "해곰 써 보기" 는 뺐다 (2026-12-14): 동작은 연결 › 플로우 · 동작에 이미 있고, 써 보기는 해곰 대화 화면 그 자체다.
export default function AssistantPage() {
  const [data, setData] = useState(null);
  const [loadError, setLoadError] = useState('');

  useEffect(() => {
    let cancelled = false;
    api
      .get('/admin/integrations/agent')
      .then((res) => !cancelled && setData(res.data))
      .catch((err) => !cancelled && setLoadError(getErrorMessage(err, '해곰 설정을 불러오지 못했어요.')));
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <div className="adm-page">
      <header className="adm-page-header">
        <h2 className="adm-page-title">해곰이 일하는 방식</h2>
        <p className="adm-page-desc">
          해곰은 질문을 읽고, 어떤 도구를 부를지 정하고, 연결한 시스템이 돌려준 내용으로 답해요.
        </p>
      </header>
      <IntegrationsTabs />
      {loadError && <div className="adm-alert error">{loadError}</div>}
      {!data && !loadError && <p className="adm-help">불러오는 중…</p>}
      {data && (
        <>
          <ModelNotice chatModels={data.chatModels} />
          <SettingsCard settings={data.settings} chatModels={data.chatModels} onSaved={(settings) => setData({ ...data, settings })} />
          <AgentDiagnosis diagnosis={data.diagnosis} />
        </>
      )}
    </div>
  );
}
