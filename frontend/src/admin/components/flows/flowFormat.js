// Shared display helpers for the flow screens
import { integrationIcon } from '../../../chat/integrationIcons';

export const STEP_META = {
  tool: { label: '동작', name: '동작', tone: 'neutral', help: '연결한 시스템의 동작 하나를 불러요. 동작은 플로우 · 동작 > 동작에서 관리해요.' },
  ai: { label: 'AI', name: 'AI 에게 묻기', tone: 'info', help: '요약, 분류, 초안 중 한 가지만. 결과는 {{vars.…}} 가 돼요. 동작을 부르지 않고 아무것도 바꾸지 않아요.' },
  notify: { label: '알림', name: '사람들에게 알리기', tone: 'ok', help: '목록의 모두에게 Slack(개인 메시지)이나 Teams(채널)로 메시지 하나를 보내요. 인원 제한이 있고, 반복은 아니에요.' },
  confirm: { label: '확인', name: '사람에게 묻기', tone: 'info', help: '무슨 일이 일어날지 보여 주고 확인을 기다려요. 승인하기 전에는 이 뒤가 실행되지 않아요.' },
  branch: { label: '조건', name: '조건', tone: 'warn', help: '조건이 맞으면 다른 단계로 건너가요.' },
  set: { label: '값', name: '값 정하기', tone: 'neutral', help: '입력과 앞선 결과로 값을 만들어요. {{vars.name}} 으로 써요.' },
  reply: { label: '답변', name: '답하고 끝내기', tone: 'ok', help: '해곰이 사람에게 하는 말. 플로우가 끝나요.' },
  stop: { label: '멈춤', name: '멈추기', tone: 'muted', help: '더 이상 아무것도 하지 않고 멈춰요.' },
};

export const FILL_BY_LABEL = {
  ai: 'AI 가 대화에서 채움',
  user: '사람이 직접 말해야 함',
  fixed: '고정 값 (AI 에게 숨김)',
  context: '로그인한 사람의 정보 (AI 에게 숨김)',
};

export const OPERATOR_LABEL = {
  eq: 'is',
  ne: '같지 않음',
  gt: '보다 큼',
  gte: '이상',
  lt: '보다 작음',
  lte: '이하',
  contains: 'contains',
  empty: '비어 있음',
  not_empty: '비어 있지 않음',
};

export const STATUS_BADGE = {
  published: { label: '게시됨', tone: 'success' },
  draft: { label: '초안', tone: 'neutral' },
  disabled: { label: '끄기', tone: 'muted' },
};

export const SOURCE_BADGE = {
  builtin: { label: '기본 제공', tone: 'muted' },
  forked: { label: '고친 사본', tone: 'warning' },
  custom: { label: '내가 만든 것', tone: 'neutral' },
};

export function flowIcon(flow) {
  if (flow.icon) return flow.icon;
  const first = (flow.integrationRefs || [])[0];
  return integrationIcon(first && first.type);
}

/** Group the list by connection (a flow using several is filed under the first) */
export function groupByIntegration(flows) {
  const groups = new Map();
  for (const flow of flows) {
    const refs = flow.integrationRefs || [];
    const key = refs.length ? refs[0].ref : 'general';
    if (!groups.has(key)) {
      groups.set(key, {
        key,
        name: refs.length ? refs[0].name : '일반',
        type: refs.length ? refs[0].type : null,
        connected: refs.length ? refs[0].connected : true,
        flows: [],
      });
    }
    groups.get(key).flows.push(flow);
  }
  // 어느 사무실에나 있는 일(kind:…)이 맨 위, 그다음 연결된 시스템
  const general = (g) => (String(g.key).startsWith('kind:') ? 2 : g.key === 'haegom' ? 1 : 0);
  return [...groups.values()].sort((a, b) => general(b) - general(a) || Number(b.connected) - Number(a.connected) || String(a.name || '').localeCompare(String(b.name || '')));
}

export function relativeTime(iso) {
  if (!iso) return '없음';
  const diff = Date.now() - new Date(iso).getTime();
  if (!Number.isFinite(diff)) return '없음';
  const minutes = Math.round(diff / 60000);
  if (minutes < 1) return '방금';
  if (minutes < 60) return `${minutes}분 전`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}시간 전`;
  return `${Math.round(hours / 24)}일 전`;
}

export function summarizeStep(step, catalog) {
  switch (step.type) {
    case 'tool': {
      const integration = (catalog || []).find((i) => i.id === step.integration || `type:${i.type}` === step.integration);
      const action = integration && integration.actions.find((a) => a.name === step.action);
      const count = Object.keys(step.arguments || {}).length;
      return `${integration ? integration.name : String(step.integration).replace(/^type:/, '')} · ${action ? action.label : step.action}${count ? ` · 전달 값 ${count}개` : ''}`;
    }
    case 'confirm': {
      const editable = (step.show || []).filter((s) => s.editable).length;
      return `${(step.show || []).length}개 표시${editable ? ` · ${editable}개 고칠 수 있음` : ''}`;
    }
    case 'branch':
      return (step.when || []).map((r) => `${r.left} ${OPERATOR_LABEL[r.op] || r.op} ${r.right ?? ''} → ${r.goto}`).join(' · ');
    case 'ai':
      return `${step.output === 'json' ? 'JSON' : '글자'} → vars.${step.saveAs || step.id}${step.instruction ? ` · ${String(step.instruction).slice(0, 60)}` : ''}`;
    case 'notify':
      return `${step.channel === 'auto' ? 'Slack 또는 Teams' : step.channel === 'slack' ? 'Slack 개인 메시지' : 'Teams 채널'} · 최대 ${step.maxRecipients || 25}명 · ${String(step.to || '').slice(0, 40)}`;
    case 'set':
      return Object.keys(step.assign || {}).map((k) => `vars.${k}`).join(', ');
    case 'reply':
    case 'stop':
      return String(step.message || '').slice(0, 90);
    default:
      return '';
  }
}

export function isWriteStep(step, catalog) {
  if (step.type !== 'tool') return false;
  const integration = (catalog || []).find((i) => i.id === step.integration || `type:${i.type}` === step.integration);
  const action = integration && integration.actions.find((a) => a.name === step.action);
  return Boolean(action && action.risk === 'write');
}

export function newStep(type, existingIds) {
  let n = 1;
  let id = `${type}_${n}`;
  while (existingIds.includes(id)) id = `${type}_${++n}`;
  const base = { id, type, label: '', onError: 'stop' };
  switch (type) {
    case 'tool':
      return { ...base, integration: '', action: '', arguments: {} };
    case 'ai':
      return { ...base, instruction: '', context: {}, output: 'text', saveAs: id, maxChars: 2000 };
    case 'notify':
      return { ...base, to: '', message: '', title: '', channel: 'auto', maxRecipients: 25 };
    case 'confirm':
      return { ...base, title: '실행 전에 확인', note: '', show: [], confirmLabel: '', onDecline: 'stop' };
    case 'branch':
      return { ...base, when: [{ left: '', op: 'not_empty', goto: '' }], else: '' };
    case 'set':
      return { ...base, assign: { value: '' } };
    case 'reply':
      return { ...base, message: '' };
    default:
      return { ...base, message: '' };
  }
}

/** The references this step is allowed to use */
export function buildSuggestions(definition, beforeStepId) {
  const out = [];
  for (const input of definition.inputs || []) {
    out.push({ value: `{{input.${input.key}}}`, hint: `입력 · ${input.label || input.key}` });
  }
  for (const step of definition.steps || []) {
    if (step.id === beforeStepId) break;
    if (step.type === 'tool') out.push({ value: `{{steps.${step.id}.result}}`, hint: `${step.label || step.id} 의 결과` });
    if (step.type === 'set') {
      for (const key of Object.keys(step.assign || {})) out.push({ value: `{{vars.${key}}}`, hint: `${step.label || step.id} 에서 정한 값` });
    }
    if (step.type === 'ai') {
      out.push({ value: `{{vars.${step.saveAs || step.id}}}`, hint: `${step.label || step.id} 에서 AI 가 쓴 내용` });
    }
  }
  out.push(
    { value: '{{user.email}}', hint: '로그인한 사람 · 이메일' },
    { value: '{{user.displayName}}', hint: '로그인한 사람 · 이름' },
    { value: '{{user.username}}', hint: '로그인한 사람 · 아이디' },
    { value: '{{now.date}}', hint: '오늘 (YYYY-MM-DD)' },
    { value: '{{now.iso}}', hint: '지금 (ISO)' }
  );
  return out;
}

export const SCHEDULE_EVERY = [
  { value: 'hour', label: '매시간' },
  { value: 'day', label: '매일' },
  { value: 'weekday', label: '평일마다' },
  { value: 'week', label: '일주일에 한 번' },
];

export const WEEKDAYS = ['일요일', '월요일', '화요일', '수요일', '목요일', '금요일', '토요일'];

/** 서버 skills/scheduler.js 의 describe() 와 같은 문장 */
export function describeTrigger(trigger) {
  if (!trigger || trigger.mode !== 'schedule') return '사람이 요청할 때';
  const at = `${String(trigger.atHour ?? 8).padStart(2, '0')}:${String(trigger.atMinute ?? 0).padStart(2, '0')}`;
  switch (trigger.every) {
    case 'hour':
      return `매시간 :${String(trigger.atMinute ?? 0).padStart(2, '0')}분`;
    case 'weekday':
      return `평일 ${at}`;
    case 'week':
      return `매주 ${WEEKDAYS[trigger.weekday ?? 1]} ${at}`;
    default:
      return `매일 ${at}`;
  }
}
