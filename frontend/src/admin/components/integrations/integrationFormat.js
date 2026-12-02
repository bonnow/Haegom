// 연동 화면 공통 포맷터
export const RISK_LABELS = { read: '데이터를 읽음', write: '데이터를 바꿈' };

export const SOURCE_LABELS = { portal: '포털', playground: '관리자 시험', try: '시험' };

export function relativeTime(iso) {
  if (!iso) return '—';
  const diff = Date.now() - Date.parse(iso);
  if (!Number.isFinite(diff)) return '—';
  const minutes = Math.round(diff / 60000);
  if (minutes < 1) return '방금';
  if (minutes < 60) return `${minutes}분 전`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}시간 전`;
  const days = Math.round(hours / 24);
  return `${days}일 전`;
}

const dateTime = new Intl.DateTimeFormat('ko-KR', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });

export function formatDateTime(iso) {
  const t = Date.parse(iso);
  return Number.isFinite(t) ? dateTime.format(new Date(t)) : '—';
}

// 연결 목록에서 보여줄 주소 (커넥터마다 필드 이름이 다름)
export function endpointOf(integration) {
  const c = integration.config || {};
  if (integration.type === 'teams') return c.channelName ? `채널: ${c.channelName}` : 'Teams 채널 웹훅';
  if (integration.type === 'slack') return 'Slack 워크스페이스 (봇 토큰)';
  if (integration.type === 'm365') return c.tenantId ? `테넌트 ${c.tenantId}` : 'Microsoft Graph';
  return c.instanceUrl || c.siteUrl || c.baseUrl || '';
}

export function toolCounts(integration) {
  const states = Object.values(integration.tools || {});
  return {
    total: states.length,
    enabled: states.filter((s) => s.enabled).length,
    confirm: states.filter((s) => s.enabled && s.confirm).length,
  };
}
