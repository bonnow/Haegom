import { useEffect, useState } from 'react';
import { api, getErrorMessage } from '../../lib/api';
import { MfaCodeField, MfaEnrollPanel, RecoveryCodesPanel } from '../../auth/mfaPanels';

// ==========================================
// 관리자 > Authentication > 내 2단계 인증
//   본인만 켜고 끌 수 있다. 시크릿은 서버에도 암호화돼 저장되고 다른 관리자에게 보이지 않는다.
// ==========================================
export default function MyMfaCard({ username, onPolicyMayChange }) {
  const [status, setStatus] = useState(null);
  const [loadError, setLoadError] = useState('');
  // null | 'enroll' | 'codes' | 'regenerate' | 'disable'
  const [panel, setPanel] = useState(null);
  const [enrollment, setEnrollment] = useState(null);
  const [codes, setCodes] = useState(null);
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  useEffect(() => {
    let cancelled = false;
    api
      .get('/auth/mfa/status')
      .then((res) => {
        if (!cancelled) setStatus(res.data);
      })
      .catch((err) => {
        if (!cancelled) setLoadError(getErrorMessage(err, '2단계 인증 상태를 불러오지 못했어요.'));
      });
    return () => {
      cancelled = true;
    };
  }, []);

  function reset() {
    setPanel(null);
    setEnrollment(null);
    setCode('');
    setPassword('');
    setError('');
    setBusy(false);
  }

  function applyStatus(data) {
    const { recoveryCodes, ...rest } = data;
    setStatus(rest);
    if (onPolicyMayChange) onPolicyMayChange();
    return recoveryCodes;
  }

  async function startEnroll() {
    setBusy(true);
    setError('');
    try {
      const res = await api.post('/auth/mfa/enroll/start');
      setEnrollment(res.data);
      setPanel('enroll');
      setCode('');
    } catch (err) {
      setError(getErrorMessage(err, '설정을 시작하지 못했어요.'));
    }
    setBusy(false);
  }

  async function confirmEnroll(e) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const res = await api.post('/auth/mfa/enroll/confirm', { code });
      setCodes(applyStatus(res.data));
      setPanel('codes');
      setNotice('내 계정의 2단계 인증이 켜졌어요.');
      setCode('');
    } catch (err) {
      setError(getErrorMessage(err, "코드가 맞지 않아요. 다음 코드를 입력해 주세요."));
      setCode('');
    }
    setBusy(false);
  }

  async function regenerate(e) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const res = await api.post('/auth/mfa/recovery-codes', { code });
      setCodes(applyStatus(res.data));
      setPanel('codes');
      setNotice('새 복구 코드를 만들었어요. 이전 코드는 더 이상 쓸 수 없어요.');
      setCode('');
    } catch (err) {
      setError(getErrorMessage(err, '새 복구 코드를 만들지 못했어요.'));
    }
    setBusy(false);
  }

  async function disable(e) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const res = await api.post('/auth/mfa/disable', { password, code });
      applyStatus(res.data);
      setNotice('내 계정의 2단계 인증이 꺼졌어요.');
      reset();
    } catch (err) {
      setError(getErrorMessage(err, '끄지 못했어요.'));
      setBusy(false);
    }
  }

  if (loadError) {
    return (
      <div className="adm-card">
        <div className="adm-alert error">{loadError}</div>
      </div>
    );
  }
  if (!status) {
    return (
      <div className="adm-card">
        <p className="adm-help">불러오는 중…</p>
      </div>
    );
  }

  return (
    <div className="adm-card">
      <div className="adm-card-header">
        <div>
          <h3 className="adm-card-title">내 2단계 인증</h3>
          <p className="adm-card-desc">
            내 관리자 계정: <span className="mono">{username}</span>. 다른 누구도, 다른 관리자도 내 키를 볼 수 없어요. 휴대폰을 잃어버렸을 때 초기화만 할 수 있어요.
          </p>
        </div>
        <span className={status.enrolled ? 'adm-badge success' : status.required ? 'adm-badge warning' : 'adm-badge muted'}>
          {status.enrolled ? '켜짐' : status.required ? '필수 — 아직 설정 안 함' : '꺼짐'}
        </span>
      </div>

      {notice && (
        <div className="adm-alert success adm-notice">
          <span>{notice}</span>
          <button type="button" className="adm-btn ghost small" onClick={() => setNotice('')}>
            닫기
          </button>
        </div>
      )}

      {status.enrolled && panel === null && (
        <ul className="adm-kv">
          <li>
            <span>켠 날</span>
            <code>{status.enrolledAt ? new Date(status.enrolledAt).toLocaleString() : '—'}</code>
          </li>
          <li>
            <span>남은 복구 코드</span>
            <code>
              {status.recoveryCodesRemaining} / {status.recoveryCodesTotal}
            </code>
          </li>
        </ul>
      )}

      {status.enrolled && status.recoveryCodesRemaining <= 2 && panel === null && (
        <div className="adm-alert warning">
          복구 코드가 거의 다 떨어졌어요. 휴대폰을 잃어버려도 들어올 수 있게 새로 만들어 두세요.
        </div>
      )}

      {panel === 'codes' && (
        <RecoveryCodesPanel codes={codes} account={username} onAcknowledge={reset} acknowledgeLabel="완료" />
      )}

      {panel === 'enroll' && (
        <form className="adm-inline-form" onSubmit={confirmEnroll}>
          <MfaEnrollPanel enrollment={enrollment} code={code} onCodeChange={setCode} disabled={busy} />
          {error && (
            <div className="adm-alert error" role="alert">
              {error}
            </div>
          )}
          <div className="adm-editor-footer">
            <span className="adm-help">앱을 연결하면 복구 코드를 받아요.</span>
            <div className="adm-footer-right">
              <button type="button" className="adm-btn ghost" onClick={reset}>
                취소
              </button>
              <button type="submit" className="adm-btn primary" disabled={busy || code.length < 6}>
                {busy ? '확인하는 중…' : '켜기'}
              </button>
            </div>
          </div>
        </form>
      )}

      {panel === 'regenerate' && (
        <form className="adm-inline-form" onSubmit={regenerate}>
          <MfaCodeField id="mfa-regen-code" value={code} onChange={setCode} label="인증 앱의 현재 코드" />
          {error && (
            <div className="adm-alert error" role="alert">
              {error}
            </div>
          )}
          <div className="adm-editor-footer">
            <span className="adm-help">지금 있는 복구 코드는 바로 쓸 수 없게 돼요.</span>
            <div className="adm-footer-right">
              <button type="button" className="adm-btn ghost" onClick={reset}>
                취소
              </button>
              <button type="submit" className="adm-btn primary" disabled={busy || code.length < 6}>
                {busy ? '하는 중…' : '새 코드 만들기'}
              </button>
            </div>
          </div>
        </form>
      )}

      {panel === 'disable' && (
        <form className="adm-inline-form" onSubmit={disable}>
          <div className="adm-field">
            <label className="adm-label" htmlFor="mfa-off-password">
              내 비밀번호
            </label>
            <input
              id="mfa-off-password"
              className="adm-input"
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
            />
          </div>
          <MfaCodeField id="mfa-off-code" value={code} onChange={setCode} label="인증 앱의 현재 코드" autoFocus={false} />
          {error && (
            <div className="adm-alert error" role="alert">
              {error}
            </div>
          )}
          <div className="adm-editor-footer">
            <span className="adm-help">계정이 비밀번호만으로 보호돼요.</span>
            <div className="adm-footer-right">
              <button type="button" className="adm-btn ghost" onClick={reset}>
                취소
              </button>
              <button type="submit" className="adm-btn danger" disabled={busy || code.length < 6 || !password}>
                {busy ? '하는 중…' : '끄기'}
              </button>
            </div>
          </div>
        </form>
      )}

      {panel === null && (
        <div className="adm-editor-footer">
          <span className="adm-help">
            {status.required
              ? '관리자 계정은 정책상 필수예요.'
              : status.mode === 'optional'
                ? '관리자 계정은 선택이에요.'
                : '정책상 필수는 아니지만 켤 수 있어요.'}
          </span>
          <div className="adm-footer-right">
            {status.enrolled ? (
              <>
                <button type="button" className="adm-btn secondary" onClick={() => { setError(''); setCode(''); setPanel('regenerate'); }}>
                  새 복구 코드
                </button>
                <button
                  type="button"
                  className="adm-btn danger"
                  disabled={status.required}
                  title={status.required ? "정책상 2단계 인증이 필수라 끌 수 없어요" : undefined}
                  onClick={() => { setError(''); setCode(''); setPassword(''); setPanel('disable'); }}
                >
                  끄기
                </button>
              </>
            ) : (
              <button type="button" className="adm-btn primary" onClick={startEnroll} disabled={busy}>
                {busy ? '시작하는 중…' : '켜기'}
              </button>
            )}
          </div>
        </div>
      )}

      {error && panel === null && (
        <div className="adm-alert error" role="alert">
          {error}
        </div>
      )}
    </div>
  );
}
