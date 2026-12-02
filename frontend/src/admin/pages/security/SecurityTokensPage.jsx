import { useEffect, useState } from 'react';
import { api, getErrorMessage } from '../../../lib/api';
import CopyField from '../../components/CopyField';
import { SecurityHeader, formatWhen } from './SecurityTabs';

// ==========================================
// 관리자 > Security > Service tokens
//   ServiceNow 등 시스템이 Haegom API 를 부를 때 쓰는 토큰 — 권한 범위·허용 네트워크·만료
// ==========================================

const STATUS = {
  active: 'adm-badge success',
  revoked: 'adm-badge muted',
  expired: 'adm-badge warning',
  tampered: 'adm-badge danger',
};

function CreateForm({ scopes, onCreated, onCancel }) {
  const [form, setForm] = useState({ name: '', scopes: Object.keys(scopes).slice(0, 1), allowedCidrs: '', expiresInDays: '365' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function submit(event) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      const res = await api.post('/admin/security/tokens', { ...form, expiresInDays: Number(form.expiresInDays), allowedCidrs: form.allowedCidrs });
      onCreated(res.data);
    } catch (err) {
      setError(getErrorMessage(err, '토큰을 만들지 못했어요.'));
    }
    setBusy(false);
  }

  return (
    <form className="adm-card" onSubmit={submit}>
      <div className="adm-card-header">
        <div>
          <h3 className="adm-card-title">새 서비스 토큰</h3>
          <p className="adm-card-desc">토큰은 한 번만 보여요. 부르는 시스템의 인증 정보 저장소에 넣어 두세요 (ServiceNow: password2 시스템 속성 또는 connection alias).</p>
        </div>
      </div>
      <div className="adm-grid">
        <div className="adm-field">
          <label className="adm-label" htmlFor="tok-name">
            이름
          </label>
          <input id="tok-name" className="adm-input" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="ServiceNow 운영" maxLength={60} required />
        </div>
        <div className="adm-field">
          <label className="adm-label" htmlFor="tok-exp">
            만료 기간
          </label>
          <div className="data-number">
            <input id="tok-exp" className="adm-input" type="number" min={1} max={730} value={form.expiresInDays} onChange={(e) => setForm({ ...form, expiresInDays: e.target.value })} />
            <span className="data-unit">일</span>
          </div>
        </div>
      </div>
      <fieldset className="adm-fieldset">
        <legend className="adm-label">부를 수 있는 것</legend>
        {Object.entries(scopes).map(([key, scope]) => (
          <label key={key} className="sec-check">
            <input
              type="checkbox"
              checked={form.scopes.includes(key)}
              onChange={(e) => setForm({ ...form, scopes: e.target.checked ? [...form.scopes, key] : form.scopes.filter((s) => s !== key) })}
            />
            <span>
              <strong>{scope.label}</strong>
              <span className="adm-help">{scope.description}</span>
            </span>
          </label>
        ))}
      </fieldset>
      <div className="adm-field">
        <label className="adm-label" htmlFor="tok-cidr">
          허용한 네트워크 <span className="adm-optional">추천</span>
        </label>
        <textarea id="tok-cidr" className="adm-input adm-textarea mono" rows={2} value={form.allowedCidrs} onChange={(e) => setForm({ ...form, allowedCidrs: e.target.value })} placeholder="10.20.30.0/24" />
        <p className="adm-help">부르는 시스템이 접속해 오는 IP 주소나 CIDR 범위 (사내 ServiceNow 는 MID Server). 비우면 모든 네트워크.</p>
      </div>
      {error && <div className="adm-alert error">{error}</div>}
      <div className="data-actions">
        <button type="button" className="adm-btn ghost" onClick={onCancel}>
          취소
        </button>
        <button type="submit" className="adm-btn primary" disabled={busy || !form.name.trim() || !form.scopes.length}>
          {busy ? '만드는 중…' : '토큰 만들기'}
        </button>
      </div>
    </form>
  );
}

export default function SecurityTokensPage() {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [creating, setCreating] = useState(false);
  const [created, setCreated] = useState(null);

  function load() {
    api
      .get('/admin/security/tokens')
      .then((res) => setData(res.data))
      .catch((err) => setError(getErrorMessage(err, '서비스 토큰을 불러오지 못했어요.')));
  }
  useEffect(load, []);

  async function revoke(token) {
    if (!window.confirm(`"${token.name}" 을(를) 폐기할까요? 이 토큰을 쓰는 호출은 바로 멈춰요.`)) return;
    try {
      await api.delete(`/admin/security/tokens/${token.id}`);
      load();
    } catch (err) {
      setError(getErrorMessage(err, '토큰을 폐기하지 못했어요.'));
    }
  }

  return (
    <div className="adm-page wide">
      <SecurityHeader>사람이 아니라 해곰을 부르는 시스템용 인증 정보예요. 예: ServiceNow 양식의 AI 버튼. 토큰마다 부를 수 있는 것과 부를 수 있는 곳이 제한돼요.</SecurityHeader>
      {error && <div className="adm-alert error">{error}</div>}

      {created && (
        <div className="adm-card sec-created">
          <div className="adm-card-header">
            <div>
              <h3 className="adm-card-title">지금 토큰을 복사하세요</h3>
              <p className="adm-card-desc">해곰은 토큰의 해시만 보관해서 다시 보여 줄 수 없어요. Authorization: Bearer &lt;token&gt; 헤더로 보내세요.</p>
            </div>
            <button type="button" className="adm-btn ghost small" onClick={() => setCreated(null)}>
              완료
            </button>
          </div>
          <CopyField label={created.info.name} value={created.token} />
        </div>
      )}

      {creating && data ? (
        <CreateForm
          scopes={data.scopes}
          onCancel={() => setCreating(false)}
          onCreated={(result) => {
            setCreated(result);
            setCreating(false);
            load();
          }}
        />
      ) : (
        <div>
          <button type="button" className="adm-btn primary" onClick={() => setCreating(true)} disabled={!data}>
            새 서비스 토큰
          </button>
        </div>
      )}

      {data && (
        <div className="adm-card">
          {data.tokens.length === 0 ? (
            <div className="adm-empty">
              <strong>서비스 토큰 없음</strong>
              <span>토큰을 만들기 전에는 /api/assist 가 로그인한 관리자에게만 답해요.</span>
            </div>
          ) : (
            <div className="adm-table-wrap">
              <table className="adm-table">
                <thead>
                  <tr>
                    <th>Token</th>
                    <th>허용</th>
                    <th>마지막 사용</th>
                    <th>만료</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {data.tokens.map((t) => (
                    <tr key={t.id}>
                      <td>
                        <strong>{t.name}</strong> <span className={STATUS[t.status]}>{t.status}</span>
                        <span className="adm-table-sub">
                          <code>{t.prefix}</code> · 만든 사람: {t.createdBy || '—'} , 위치: {formatWhen(t.createdAt)}
                        </span>
                      </td>
                      <td>
                        {t.scopes.map((s) => (data.scopes[s] ? data.scopes[s].label : s)).join(', ')}
                        <span className="adm-table-sub">{t.allowedCidrs.length ? t.allowedCidrs.join(', ') : '모든 네트워크'}</span>
                      </td>
                      <td>{formatWhen(t.lastUsedAt)}</td>
                      <td>{t.revokedAt ? `${formatWhen(t.revokedAt)} 폐기됨` : formatWhen(t.expiresAt)}</td>
                      <td className="adm-table-actions">
                        {!t.revokedAt && (
                          <button type="button" className="adm-btn danger small" onClick={() => revoke(t)}>
                            폐기
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
