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
          <h3 className="adm-card-title">말투 · 일하는 방식</h3>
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

      {/* 도구를 몇 개 보여 줄지 · 몇 번까지 부를지 · 결과를 얼마나 길게 받을지는 화면에서 뺐다 (2026-12-14) — 기본값이 맞고, 사람이 정할 일이 아니다. 값은 그대로 저장된다 */}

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

// "쓰고 있는 동작" 과 "해곰 써 보기" 는 뺐다 (2026-12-14): 동작은 연결 › 해곰이 할 수 있는 일에 이미 있고, 써 보기는 해곰 대화 화면 그 자체다.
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
        <h2 className="adm-page-title">말투 · 일하는 방식</h2>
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
