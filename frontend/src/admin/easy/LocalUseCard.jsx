import { useState } from 'react';
import { api, getErrorMessage } from '../../lib/api';

// 이 PC 를 어떻게 쓰나요? — 이 PC 의 AI 를 메모리에 얼마나 오래 둘지를 숫자 대신 쓰임새로 고른다 (backend/llm/localUse.js)
const CHOICES = [
  { id: 'dedicated', title: '해곰 전용이에요', note: 'AI 를 계속 올려 둬요. 언제 물어도 바로 답하기 시작해요. 메모리를 계속 써요.' },
  { id: 'shared', title: '다른 일도 같이 해요', note: '30분 동안 안 쓰면 AI 를 내려요. 쉬었다 물으면 처음 한 번은 다시 올리느라 느려요.' },
  { id: 'saver', title: '메모리를 아껴 주세요', note: '5분 동안 안 쓰면 AI 를 내려요.' },
];

export default function LocalUseCard({ localUse, onChanged }) {
  const [saving, setSaving] = useState('');
  const [error, setError] = useState('');
  if (!localUse || !localUse.models || localUse.models.length === 0) return null;

  async function choose(use) {
    if (use === localUse.use || saving) return;
    setSaving(use);
    setError('');
    try {
      await api.put('/admin/easy/ai/local-use', { use });
      await onChanged();
    } catch (err) {
      setError(getErrorMessage(err));
    } finally {
      setSaving('');
    }
  }

  const picked = saving || localUse.use;
  return (
    <section className="adm-card" id="local-use">
      <h2 className="adm-card-title">이 PC 를 어떻게 쓰나요?</h2>
      <p className="adm-card-desc">이 PC 의 AI 를 메모리에 얼마나 오래 올려 둘지 정해요. 올라와 있으면 바로 답하고, 내려가 있으면 다시 올리느라 몇 초에서 수십 초가 더 걸려요.</p>
      <div className="voice-engine" role="radiogroup" aria-label="이 PC 를 어떻게 쓰나요?">
        {CHOICES.map((c) => (
          <label key={c.id}>
            <input type="radio" name="local-use" value={c.id} checked={picked === c.id} disabled={Boolean(saving)} onChange={() => choose(c.id)} />
            <span>
              <strong>{c.title}</strong>
              <small>{c.note}</small>
            </span>
          </label>
        ))}
      </div>
      <ul className="local-use-now" aria-label="지금 상태">
        {localUse.models.map((m) => (
          <li key={m.name}>
            <span className={`local-use-dot${m.loaded ? ' on' : ''}`} aria-hidden="true" />
            {m.name} — {m.loaded ? `지금 메모리에 올라와 있어요${m.gb ? ` · ${m.gb}GB` : ''}` : '내려가 있어요. 다음 질문은 올리느라 조금 더 걸려요'}
          </li>
        ))}
      </ul>
      {error && (
        <div className="adm-alert error" role="alert">
          {error}
        </div>
      )}
    </section>
  );
}
