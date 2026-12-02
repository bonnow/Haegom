// AI 모델 화면 공통 포맷터
const compact = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 });
const whole = new Intl.NumberFormat('en');

export function formatCompact(value) {
  return value >= 10000 ? compact.format(value) : whole.format(value || 0);
}

export function formatNumber(value) {
  return whole.format(value || 0);
}

export function formatSize(bytes) {
  if (!bytes) return '—';
  const gb = bytes / 1024 ** 3;
  return gb >= 1 ? `${gb.toFixed(1)} GB` : `${Math.round(bytes / 1024 ** 2)} MB`;
}

export function formatLatency(ms) {
  if (!ms) return '—';
  return ms >= 1000 ? `${(ms / 1000).toFixed(1)} s` : `${ms} ms`;
}

export const CAPABILITY_LABELS = { chat: '답변', embedding: '임베딩' };

// 사용량 화면에서 제공자 이름 표시 (관리 화면은 서버가 준 메타데이터 사용)
export const PROVIDER_SHORT = {
  ollama: 'Ollama',
  openai: 'OpenAI-compatible',
  anthropic: 'Anthropic',
  gemini: 'Gemini',
  'azure-openai': 'Azure OpenAI',
};

const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const usdWhole = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });

// 예상 비용: 1센트 미만은 "< $0.01", 100달러 이상은 정수
export function formatUsd(value) {
  if (!value) return '$0.00';
  if (value < 0.01) return '< $0.01';
  return value >= 100 ? usdWhole.format(value) : usd.format(value);
}

// 100만 토큰당 단가 (0.075 같은 값도 그대로)
export function formatPrice(value) {
  return `$${Number(value || 0).toLocaleString('en-US', { maximumFractionDigits: 4 })}`;
}
