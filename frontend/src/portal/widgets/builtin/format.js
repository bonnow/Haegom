// 위젯에서 쓰는 날짜·시간 표기 (브라우저 로캘)
export function toDate(value) {
  if (!value) return null;
  // ServiceNow 는 'YYYY-MM-DD hh:mm:ss' 로 준다 — Safari 가 못 읽으므로 T 로 바꿔 준다
  const text = typeof value === 'string' && /^\d{4}-\d{2}-\d{2} /.test(value) ? value.replace(' ', 'T') : value;
  const parsed = new Date(text);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

export function relativeDay(value) {
  const date = toDate(value);
  if (!date) return '';
  const days = Math.round((Date.now() - date.getTime()) / 86400000);
  if (days <= 0) return '오늘';
  if (days === 1) return '어제';
  if (days < 7) return `${days}일 전`;
  return date.toLocaleDateString('ko-KR', { month: 'short', day: 'numeric' });
}

export function shortDate(value) {
  const date = toDate(value);
  return date ? date.toLocaleDateString('ko-KR', { month: 'short', day: 'numeric' }) : '';
}

export function shortTime(value) {
  const date = toDate(value);
  return date ? date.toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' }) : '';
}

export function dayKey(value) {
  const date = toDate(value);
  if (!date) return '';
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}
