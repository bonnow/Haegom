import { useEffect, useState } from 'react';
import { api, getErrorMessage } from '../lib/api';

// ==========================================
// 내 프로필 — 해곰이 나를 어떻게 부르고, 어떤 말투로, 무엇을 알고 시작할지 본인이 적는 곳
//   본인만 보고 고친다 (backend/agent/profile.js). 다 비워 두면 해곰은 예전처럼 답한다.
// ==========================================
const EMPTY = { callMe: '', work: '', tone: '', length: '', notes: '' };

export default function ProfileCard() {
  const [form, setForm] = useState(EMPTY);
  const [saved, setSaved] = useState(EMPTY);
  const [choices, setChoices] = useState({ tones: [], lengths: [], limits: { callMe: 20, work: 200, notes: 300 } });
  const [state, setState] = useState('loading'); // loading | ready | saving | failed
  const [error, setError] = useState('');
  const [done, setDone] = useState(false);

  function take(data) {
    const p = { ...EMPTY, ...(data.profile || {}) };
    const picked = { callMe: p.callMe, work: p.work, tone: p.tone, length: p.length, notes: p.notes };
    setForm(picked);
    setSaved(picked);
    setChoices({ tones: data.tones || [], lengths: data.lengths || [], limits: data.limits || choices.limits });
  }

  useEffect(() => {
    let alive = true;
    api
      .get('/agent/profile')
      .then((res) => {
        if (!alive) return;
        take(res.data);
        setState('ready');
      })
      .catch(() => alive && setState('failed'));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const set = (key) => (e) => {
    setDone(false);
    setForm({ ...form, [key]: e.target.value });
  };
  const dirty = Object.keys(EMPTY).some((key) => form[key] !== saved[key]);

  async function save(e) {
    e.preventDefault();
    setState('saving');
    setError('');
    try {
      const res = await api.put('/agent/profile', { profile: form });
      take(res.data);
      setDone(true);
    } catch (err) {
      setError(getErrorMessage(err, '저장하지 못했어요. 다시 시도해 주세요.'));
    }
    setState('ready');
  }

  if (state === 'loading') return null;
  if (state === 'failed') {
    return (
      <section className="adm-card">
        <h2 className="adm-card-title">내 프로필</h2>
        <p className="adm-card-desc">불러오지 못했어요. 화면을 새로 고쳐 주세요.</p>
      </section>
    );
  }

  const { limits } = choices;
  return (
    <section className="adm-card" id="my-profile">
      <h2 className="adm-card-title">내 프로필</h2>
      <p className="adm-card-desc">
        여기 적어 두면 해곰이 매번 이것을 알고 시작해요. 나만 보고 고칠 수 있고, 사장님과 관리자도 볼 수 없어요. 비워 둬도 괜찮아요.
      </p>
      <form className="easy-invite-form profile-form" onSubmit={save}>
        <label className="easy-field">
          <span>해곰이 나를 부르는 이름</span>
          <input className="adm-input" id="profile-callme" value={form.callMe} onChange={set('callMe')} maxLength={limits.callMe} placeholder="예: 김 과장님" />
        </label>
        <label className="easy-field">
          <span>내가 하는 일</span>
          <input className="adm-input" id="profile-work" value={form.work} onChange={set('work')} maxLength={limits.work} placeholder="예: 영업 — 거래처 견적과 납품 일정을 챙겨요" />
        </label>
        <label className="easy-field">
          <span>말투</span>
          <select className="adm-input" id="profile-tone" value={form.tone} onChange={set('tone')}>
            <option value="">해곰이 알아서</option>
            {choices.tones.map((t) => (
              <option key={t.id} value={t.id}>
                {t.label}
              </option>
            ))}
          </select>
        </label>
        <label className="easy-field">
          <span>답 길이</span>
          <select className="adm-input" id="profile-length" value={form.length} onChange={set('length')}>
            <option value="">해곰이 알아서</option>
            {choices.lengths.map((t) => (
              <option key={t.id} value={t.id}>
                {t.label}
              </option>
            ))}
          </select>
        </label>
        <label className="easy-field">
          <span>그 밖에 알아 두면 좋은 것</span>
          <textarea
            className="adm-input"
            id="profile-notes"
            rows={3}
            value={form.notes}
            onChange={set('notes')}
            maxLength={limits.notes}
            placeholder={'예: 표보다 글로 정리해 주세요\n영어 메일은 번역도 같이 보여 주세요'}
          />
          <small className="profile-count">
            {form.notes.length} / {limits.notes}자
          </small>
        </label>
        <p className="profile-note">
          회사 밖 AI 가 답할 때는 이 내용도 함께 전달돼요. 주민등록번호, 건강, 급여 같은 내용은 적지 마세요.
        </p>
        {error && (
          <div className="adm-alert error" role="alert">
            {error}
          </div>
        )}
        <div className="profile-actions">
          <button type="submit" className="adm-btn primary" disabled={!dirty || state === 'saving'}>
            {state === 'saving' ? '저장하는 중…' : '프로필 저장하기'}
          </button>
          {done && !dirty && (
            <span className="profile-done" role="status">
              저장했어요. 다음 질문부터 적용돼요.
            </span>
          )}
        </div>
      </form>
    </section>
  );
}
