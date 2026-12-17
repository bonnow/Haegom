// 돈 적기 — 값은 그 통화의 가장 작은 단위로 온다 (원화는 원, 달러는 센트). relay/billing.js 와 같은 약속.
//   해곰 Pro 는 통화마다 값이 다를 수 있다 (한국은 원화, 그 밖은 달러). 구독한 통화 그대로 보여 준다.
const ZERO_DECIMAL = new Set(['krw', 'jpy', 'vnd', 'clp', 'pyg', 'ugx', 'xaf', 'xof', 'kmf', 'gnf', 'rwf', 'bif', 'djf', 'mga', 'vuv', 'xpf']);

/** money(9900, 'krw') → "9,900원" · money(990, 'usd') → "$9.90" · 값을 모르면 '' */
export function money(amount, currency = 'krw') {
  if (!Number.isFinite(amount)) return '';
  const code = String(currency || 'krw').toLowerCase();
  if (code === 'krw') return `${amount.toLocaleString('ko-KR')}원`;
  const value = ZERO_DECIMAL.has(code) ? amount : amount / 100;
  try {
    return new Intl.NumberFormat('ko-KR', { style: 'currency', currency: code.toUpperCase(), currencyDisplay: 'narrowSymbol' }).format(value);
  } catch {
    return `${value.toLocaleString('ko-KR')} ${code.toUpperCase()}`;
  }
}
