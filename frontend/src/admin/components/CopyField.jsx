import { useState } from 'react';

// IdP에 등록해야 하는 값(Redirect URI, ACS URL 등)을 복사하기 쉽게 보여주는 필드
export default function CopyField({ label, value, href }) {
  const [copied, setCopied] = useState(false);

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      setCopied(false);
    }
  }

  return (
    <div className="adm-copy-field">
      <span className="adm-copy-label">{label}</span>
      <div className="adm-copy-row">
        {href ? (
          <a className="adm-copy-value" href={href} target="_blank" rel="noreferrer">
            {value}
          </a>
        ) : (
          <code className="adm-copy-value">{value}</code>
        )}
        <button type="button" className="adm-btn ghost small" onClick={handleCopy}>
          {copied ? '복사했어요' : '복사'}
        </button>
      </div>
    </div>
  );
}
