// 커스텀 위젯 상태 뱃지
export function statusBadge(widget) {
  if (widget.status === 'published') return { className: 'adm-badge success', label: `사용 중 · v${widget.publishedVersion}` };
  if (widget.status === 'unpublished') return { className: 'adm-badge muted', label: '게시 전' };
  return { className: 'adm-badge neutral', label: '초안' };
}

export function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`;
}
