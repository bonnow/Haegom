import { useEffect, useRef, useState } from 'react';

// ==========================================
// 2단계 인증 공용 조각 — 로그인 화면과 관리자 화면에서 같이 쓴다
// (styles/mfa.css 의 .mfa-* 클래스만 사용해서 어느 카드 안에 넣어도 같은 모양)
// ==========================================

export function MfaCodeField({ id, value, onChange, label = '인증 앱의 코드', autoFocus = true, placeholder = '000000' }) {
  const ref = useRef(null);
  useEffect(() => {
    if (autoFocus && ref.current) ref.current.focus();
  }, [autoFocus]);

  return (
    <div className="mfa-field">
      <label className="mfa-label" htmlFor={id}>
        {label}
      </label>
      <input
        id={id}
        ref={ref}
        className="mfa-code-input"
        value={value}
        onChange={(e) => onChange(e.target.value.replace(/[^0-9a-zA-Z-]/g, '').slice(0, 24))}
        inputMode="numeric"
        autoComplete="one-time-code"
        placeholder={placeholder}
        spellCheck={false}
        required
      />
    </div>
  );
}

// QR + 수동 입력용 시크릿 + 코드 확인
export function MfaEnrollPanel({ enrollment, code, onCodeChange, disabled }) {
  const [showSecret, setShowSecret] = useState(false);
  if (!enrollment) return null;

  return (
    <div className="mfa-enroll">
      <ol className="mfa-steps">
        <li>
          <strong>인증 앱을 여세요</strong>
          <span>Microsoft Authenticator, Google Authenticator, 1Password, Authy 등 TOTP 앱이면 모두 돼요.</span>
        </li>
        <li>
          <strong>이 코드를 찍으세요</strong>
          <div className="mfa-qr" dangerouslySetInnerHTML={{ __html: enrollment.qrSvg }} />
          <button type="button" className="mfa-link-btn" onClick={() => setShowSecret((v) => !v)}>
            {showSecret ? '설정 키 숨기기' : "찍을 수 없나요? 키를 직접 입력하세요"}
          </button>
          {showSecret && (
            <div className="mfa-secret">
              <code>{enrollment.secret.match(/.{1,4}/g).join(' ')}</code>
              <span className="mfa-secret-meta">
                {enrollment.algorithm} · {enrollment.digits} 자리 · {enrollment.period}초 · 계정 {enrollment.account}
              </span>
            </div>
          )}
        </li>
        <li>
          <strong>앱에 보이는 6자리 코드를 입력하세요</strong>
          <MfaCodeField id="mfa-enroll-code" value={code} onChange={onCodeChange} label="" autoFocus={!disabled} />
        </li>
      </ol>
    </div>
  );
}

// 등록 직후 한 번만 보여주는 복구 코드
export function RecoveryCodesPanel({ codes, account, onAcknowledge, acknowledgeLabel = '코드를 저장했어요' }) {
  const [copied, setCopied] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  if (!codes || codes.length === 0) return null;

  const text = `해곰 복구 코드${account ? ` — ${account}` : ''}\n\n코드 하나는 한 번만 쓸 수 있어요.\n\n${codes.join('\n')}\n\n`;

  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  }

  function download() {
    const url = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'haegom-recovery-codes.txt';
    link.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div className="mfa-recovery">
      <h3 className="mfa-recovery-title">복구 코드를 저장하세요</h3>
      <p className="mfa-recovery-desc">
        한 번만 보여요. 휴대폰을 잃어버렸을 때 코드 하나로 한 번 로그인할 수 있어요. 나만 볼 수 있는 곳에 두세요. 비밀번호 관리 앱이나 금고 안 봉투 같은 곳.
      </p>
      <ul className="mfa-recovery-list">
        {codes.map((c) => (
          <li key={c}>
            <code>{c}</code>
          </li>
        ))}
      </ul>
      <div className="mfa-recovery-actions">
        <button type="button" className="mfa-secondary-btn" onClick={copy}>
          {copied ? '복사했어요' : '복사'}
        </button>
        <button type="button" className="mfa-secondary-btn" onClick={download}>
          내려받기
        </button>
      </div>
      {onAcknowledge && (
        <>
          <label className="mfa-check">
            <input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} />
            <span>안전한 곳에 보관했어요</span>
          </label>
          <button type="button" className="mfa-primary-btn" disabled={!confirmed} onClick={onAcknowledge}>
            {acknowledgeLabel}
          </button>
        </>
      )}
    </div>
  );
}
