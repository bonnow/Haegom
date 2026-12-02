import { useState } from 'react';
import { api, getErrorMessage } from '../../../lib/api';
import { useWidgetData } from '../useWidgetData';
import { WidgetLoading, WidgetMessage, WidgetNeedsConnection, WidgetNotConfigured } from './WidgetStates';

// 홈에서 바로 티켓 한 건 올리기 — 버튼을 누른 것이 곧 확인이고, 서버 허용 목록의 동작만 실행된다
export default function QuickRequestWidget({ onStartChat }) {
  const { status, data } = useWidgetData('create_url');
  const [form, setForm] = useState({ title: '', description: '', urgency: '3' });
  const [busy, setBusy] = useState(false);
  const [created, setCreated] = useState(null);
  const [error, setError] = useState('');

  if (status === 'loading') return <WidgetLoading rows={3} />;
  if (status === 'not_configured') return <WidgetNotConfigured what="티켓 시스템" />;
  if (status === 'needs_connection') return <WidgetNeedsConnection message={data.message} />;

  if (created) {
    return (
      <WidgetMessage
        icon="✅"
        title={`${created.number || '요청'} 을(를) 올렸어요`}
        hint="진행 상황은 요청에서 알려 드릴게요."
        action={
          <button type="button" className="w-link-btn" onClick={() => setCreated(null)}>
            하나 더 올리기
          </button>
        }
      />
    );
  }

  async function submit(event) {
    event.preventDefault();
    if (!form.title.trim() || busy) return;
    setBusy(true);
    setError('');
    try {
      const res = await api.post('/widgets/actions/create_url/submit', form);
      setCreated(res.data.result || {});
      setForm({ title: '', description: '', urgency: '3' });
    } catch (err) {
      setError(getErrorMessage(err, "요청을 올리지 못했어요."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="w-form" onSubmit={submit}>
      <input
        className="w-input"
        type="text"
        maxLength={160}
        placeholder="무엇이 필요한가요? (한 줄)"
        value={form.title}
        onChange={(event) => setForm({ ...form, title: event.target.value })}
      />
      <textarea
        className="w-input w-textarea"
        maxLength={4000}
        rows={3}
        placeholder="도움이 될 내용 — 오류 메시지, 이미 해 본 것"
        value={form.description}
        onChange={(event) => setForm({ ...form, description: event.target.value })}
      />
      <div className="w-form-foot">
        <select className="w-input w-select" value={form.urgency} onChange={(event) => setForm({ ...form, urgency: event.target.value })}>
          <option value="3">급하지 않음</option>
          <option value="2">보통</option>
          <option value="1">급함</option>
        </select>
        <button type="submit" className="w-btn primary" disabled={!form.title.trim() || busy}>
          {busy ? '보내는 중…' : '올리기'}
        </button>
      </div>
      {error && <p className="w-inline-error">{error}</p>}
      {onStartChat && (
        <button type="button" className="w-link-btn subtle" onClick={() => onStartChat(form.title || '도움이 필요해요.')}>
          잘 모르겠나요? 해곰에게 물어보세요
        </button>
      )}
    </form>
  );
}
