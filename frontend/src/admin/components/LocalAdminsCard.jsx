import { useState } from 'react';
import { api, getErrorMessage } from '../../lib/api';

const EMPTY_FORM = { username: '', displayName: '', email: '', password: '' };

// 연동 시스템(ServiceNow 등)은 이메일로 그 사람의 레코드를 찾는다 → 로컬 계정에도 이메일을 둔다
export default function LocalAdminsCard({ admins, currentUsername, onChanged }) {
  const [adding, setAdding] = useState(false);
  const [form, setForm] = useState(EMPTY_FORM);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [pendingDelete, setPendingDelete] = useState(null);
  const [pendingMfaReset, setPendingMfaReset] = useState(null);
  const [editing, setEditing] = useState(null); // { username, email }

  async function handleAdd(e) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const res = await api.post('/admin/auth/local-admins', form);
      onChanged(res.data);
      setForm(EMPTY_FORM);
      setAdding(false);
    } catch (err) {
      setError(getErrorMessage(err, '관리자를 추가하지 못했어요.'));
    }
    setBusy(false);
  }

  async function handleSaveEmail(e) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const res = await api.put(`/admin/auth/local-admins/${encodeURIComponent(editing.username)}`, { email: editing.email });
      onChanged(res.data);
      setEditing(null);
    } catch (err) {
      setError(getErrorMessage(err, '이메일 주소를 저장하지 못했어요.'));
    }
    setBusy(false);
  }

  // 인증 앱을 잃어버린 사람을 위한 초기화. 관리자도 시크릿은 볼 수 없고 지우기만 할 수 있다.
  async function handleResetMfa(username) {
    if (pendingMfaReset !== username) {
      setPendingMfaReset(username);
      return;
    }
    setBusy(true);
    setError('');
    try {
      const res = await api.delete(`/admin/auth/local-admins/${encodeURIComponent(username)}/mfa`);
      onChanged(res.data);
    } catch (err) {
      setError(getErrorMessage(err, '2단계 인증을 초기화하지 못했어요.'));
    }
    setPendingMfaReset(null);
    setBusy(false);
  }

  async function handleDelete(username) {
    if (pendingDelete !== username) {
      setPendingDelete(username);
      return;
    }
    setBusy(true);
    setError('');
    try {
      const res = await api.delete(`/admin/auth/local-admins/${encodeURIComponent(username)}`);
      onChanged(res.data);
    } catch (err) {
      setError(getErrorMessage(err, '관리자를 삭제하지 못했어요.'));
    }
    setPendingDelete(null);
    setBusy(false);
  }

  return (
    <div className="adm-card">
      <div className="adm-card-header">
        <div>
          <h3 className="adm-card-title">관리자 계정</h3>
          <p className="adm-card-desc">
            로그인 시스템과 상관없이 쓸 수 있는 비상용 계정이에요. 이메일 주소는 연결한 시스템에서 이 사람의 요청과 기록을 찾는 데 써요. 2단계 인증은 각자 설정하고, 휴대폰을 잃어버렸을 때만 초기화할 수 있어요.
          </p>
        </div>
        {!adding && (
          <button type="button" className="adm-btn secondary" onClick={() => setAdding(true)}>
            관리자 추가
          </button>
        )}
      </div>

      <ul className="adm-list">
        {admins.map((admin) => (
          <li key={admin.username} className="adm-list-row">
            <div className="adm-list-main">
              <strong>{admin.displayName}</strong>
              <span className="mono">{admin.username}</span>
              {admin.email ? (
                <span className="adm-list-email">{admin.email}</span>
              ) : (
                <span className="adm-list-email missing">이메일 없음 — 연결한 시스템에서 이 사람을 찾을 수 없어요</span>
              )}
            </div>
            {admin.mfa && admin.mfa.enrolled ? (
              <span className="adm-badge success" title={`남은 복구 코드: ${admin.mfa.recoveryCodesTotal}개 중 ${admin.mfa.recoveryCodesRemaining}개`}>
                2단계 인증 켜짐
              </span>
            ) : (
              <span className={admin.mfa && admin.mfa.required ? 'adm-badge warning' : 'adm-badge muted'}>
                {admin.mfa && admin.mfa.required ? '2단계 인증 설정 전' : '2단계 인증 꺼짐'}
              </span>
            )}
            <span className="adm-list-meta">추가한 날 {new Date(admin.createdAt).toLocaleDateString('ko-KR')}</span>
            <button type="button" className="adm-btn ghost small" onClick={() => setEditing({ username: admin.username, email: admin.email || '' })} disabled={busy}>
              {admin.email ? '이메일 바꾸기' : '이메일 추가'}
            </button>
            {admin.mfa && admin.mfa.enrolled && (
              <button type="button" className="adm-btn ghost small" onClick={() => handleResetMfa(admin.username)} disabled={busy}>
                {pendingMfaReset === admin.username ? '초기화 확인' : '2단계 인증 초기화'}
              </button>
            )}
            {admin.username === currentUsername ? (
              <span className="adm-badge neutral">나</span>
            ) : (
              <button
                type="button"
                className="adm-btn danger small"
                onClick={() => handleDelete(admin.username)}
                disabled={busy || admins.length <= 1}
              >
                {pendingDelete === admin.username ? '확인' : '삭제'}
              </button>
            )}
          </li>
        ))}
      </ul>

      {editing && (
        <form className="adm-inline-form" onSubmit={handleSaveEmail}>
          <div className="adm-field">
            <label className="adm-label" htmlFor="la-edit-email">
              이메일: <span className="mono">{editing.username}</span>
            </label>
            <input
              id="la-edit-email"
              className="adm-input"
              type="email"
              value={editing.email}
              onChange={(e) => setEditing({ ...editing, email: e.target.value })}
              placeholder="someone@company.com"
              autoComplete="off"
            />
            <p className="adm-help">연결한 시스템의 사용자 정보와 같아야 해요 (ServiceNow 는 sys_user 의 이메일). 비우면 삭제돼요.</p>
          </div>
          <div className="adm-editor-footer">
            <span className="adm-help">바로 적용돼요. 다시 로그인할 필요가 없어요.</span>
            <div className="adm-footer-right">
              <button type="button" className="adm-btn ghost" onClick={() => setEditing(null)}>
                취소
              </button>
              <button type="submit" className="adm-btn primary" disabled={busy}>
                저장
              </button>
            </div>
          </div>
        </form>
      )}

      {adding && (
        <form className="adm-inline-form" onSubmit={handleAdd}>
          <div className="adm-grid">
            <div className="adm-field">
              <label className="adm-label" htmlFor="la-username">
                아이디
              </label>
              <input
                id="la-username"
                className="adm-input"
                value={form.username}
                onChange={(e) => setForm({ ...form, username: e.target.value })}
                autoComplete="off"
                required
              />
            </div>
            <div className="adm-field">
              <label className="adm-label" htmlFor="la-display">
                이름
              </label>
              <input
                id="la-display"
                className="adm-input"
                value={form.displayName}
                onChange={(e) => setForm({ ...form, displayName: e.target.value })}
              />
            </div>
            <div className="adm-field">
              <label className="adm-label" htmlFor="la-email">
                이메일 <span className="adm-optional">선택</span>
              </label>
              <input
                id="la-email"
                className="adm-input"
                type="email"
                value={form.email}
                onChange={(e) => setForm({ ...form, email: e.target.value })}
                placeholder="someone@company.com"
                autoComplete="off"
              />
            </div>
            <div className="adm-field">
              <label className="adm-label" htmlFor="la-password">
                비밀번호
              </label>
              <input
                id="la-password"
                className="adm-input"
                type="password"
                minLength={12}
                autoComplete="new-password"
                value={form.password}
                onChange={(e) => setForm({ ...form, password: e.target.value })}
                required
              />
            </div>
          </div>
          <div className="adm-editor-footer">
            <span className="adm-help">비밀번호는 12자 이상이어야 해요.</span>
            <div className="adm-footer-right">
              <button type="button" className="adm-btn ghost" onClick={() => setAdding(false)}>
                취소
              </button>
              <button type="submit" className="adm-btn primary" disabled={busy}>
                추가
              </button>
            </div>
          </div>
        </form>
      )}

      {error && (
        <div className="adm-alert error" role="alert">
          {error}
        </div>
      )}
    </div>
  );
}
