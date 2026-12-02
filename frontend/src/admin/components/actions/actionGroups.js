// 동작을 모듈(group)별로 묶는다 — ServiceNow 처럼 모듈이 나뉜 연결만. 그 밖에는 한 덩어리.
export function groupActions(actions, groups) {
  if (!groups || groups.length < 2) return [{ id: null, label: null, actions }];
  const out = groups.map((g) => ({ ...g, actions: actions.filter((a) => a.group === g.id) })).filter((g) => g.actions.length);
  const rest = actions.filter((a) => !groups.some((g) => g.id === a.group));
  if (rest.length) out.push({ id: 'other', label: '기타', description: '', actions: rest });
  return out;
}
