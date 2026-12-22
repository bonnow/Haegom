import { useState } from 'react';
import Markdown from '../lib/Markdown';
import { api } from '../lib/api';
import { integrationIcon } from './integrationIcons';

// 확인 카드에 보이는 값 이름 — 자주 나오는 것은 한국어로, 나머지는 영어 이름을 읽기 좋게만 바꾼다
const FIELD_LABELS = {
  query: '찾을 말',
  limit: '결과 수',
  url: '주소',
  to: '받는 사람',
  cc: '참조',
  from: '보낸 사람',
  subject: '제목',
  body: '내용',
  message: '내용',
  text: '내용',
  title: '제목',
  start: '시작',
  end: '끝',
  date: '날짜',
  attendees: '참석자',
  location: '장소',
  channel: '채널',
  description: '설명',
};

function humanize(key) {
  if (FIELD_LABELS[key]) return FIELD_LABELS[key];
  return String(key)
    .replace(/_/g, ' ')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/^\w/, (c) => c.toUpperCase());
}

function formatValue(value) {
  if (Array.isArray(value)) return value.join(', ');
  if (value && typeof value === 'object') return JSON.stringify(value);
  if (typeof value === 'boolean') return value ? '예' : '아니요';
  return String(value);
}

function StepChip({ step, trace }) {
  const [open, setOpen] = useState(false);
  const state = step.declined ? 'declined' : step.ok ? 'ok' : 'error';
  const mark = step.declined ? '–' : step.ok ? '✓' : '!';
  const title = step.declined ? '이 동작을 취소했어요' : step.ok ? `${step.latencyMs} ms 만에 완료` : step.error;
  const expandable = trace || (!step.ok && !step.declined && step.error);
  return (
    <li className={`agent-step ${state}`}>
      {(() => {
        const inner = (
          <>
            <span aria-hidden="true">{integrationIcon(step.integrationType)}</span>
            <span className="agent-step-text">
              {step.integration ? `${step.integration} · ` : ''}
              {step.label}
            </span>
            <span className="agent-step-mark" aria-label={state}>
              {mark}
            </span>
          </>
        );
        return expandable ? (
          <button type="button" className="agent-step-chip" onClick={() => setOpen(!open)} aria-expanded={open} title={title}>
            {inner}
          </button>
        ) : (
          <span className="agent-step-chip static" title={title}>
            {inner}
          </span>
        );
      })()}
      {open && (
        <div className="agent-step-detail">
          {!step.ok && step.error && <p className="agent-step-error">{step.error}</p>}
          {trace && step.arguments && Object.keys(step.arguments).length > 0 && (
            <>
              <span className="agent-step-label">전달 값</span>
              <pre>{JSON.stringify(step.arguments, null, 2)}</pre>
            </>
          )}
          {trace && step.result && (
            <>
              <span className="agent-step-label">모델에 보낸 결과</span>
              <pre>{step.result}</pre>
            </>
          )}
        </div>
      )}
    </li>
  );
}

// ------------------------------------------
// 레코드 카드
//   커넥터가 "이 레코드는 이렇게 보여라" 고 선언한 것만 온다 (backend/integrations/present.js).
//   모델이 문장으로 나열하던 것을 대신하므로, 모양이 매번 달라지지 않는다.
// ------------------------------------------
function RecordCard({ card }) {
  const body = (
    <>
      <div className="agent-card-head">
        {card.icon && (
          <span className="agent-card-icon" aria-hidden="true">
            {card.icon}
          </span>
        )}
        <div className="agent-card-heading">
          <strong className="agent-card-title">{card.title}</strong>
          {card.subtitle && <span className="agent-card-subtitle">{card.subtitle}</span>}
        </div>
        {card.badge && <span className="agent-card-badge">{card.badge}</span>}
      </div>
      {card.fields && card.fields.length > 0 && (
        <dl className="agent-card-fields">
          {card.fields.map((f, i) => (
            <div key={i}>
              <dt>{f.label}</dt>
              <dd>{f.value}</dd>
            </div>
          ))}
        </dl>
      )}
    </>
  );
  const className = `agent-card ${card.tone || 'neutral'}`;
  return card.url ? (
    <li>
      <a className={`${className} linked`} href={card.url} target="_blank" rel="noopener noreferrer">
        {body}
        <span className="agent-card-open" aria-hidden="true">
          ↗
        </span>
      </a>
    </li>
  ) : (
    <li>
      <div className={className}>{body}</div>
    </li>
  );
}

// ------------------------------------------
// 출처 — 어디 가서 찾았고 어디서 가져왔는지
//   회사 도구에서 읽어 온 것과 인터넷에서 찾은 것을 나눠 보여 준다.
//   인터넷 쪽은 번호가 답변 글의 [1] 과 같고, 본문까지 읽은 곳과 검색 결과에만 나온 곳을 구분한다.
// ------------------------------------------
const SOURCES_SHOWN = 4;

function Sources({ sources, steps, embedded = false }) {
  const [all, setAll] = useState(false);
  const items = (sources && sources.items) || [];
  const searches = (sources && sources.searches) || [];
  // 회사 도구: 이번 답변에서 실제로 읽어 온 곳 (인터넷 검색 · 플로우 제외, 실패한 것 제외)
  const internal = [];
  for (const step of steps || []) {
    if (!step.ok || step.declined || !step.integration) continue;
    if (step.integrationType === 'websearch' || step.integrationType === 'skill') continue;
    if (step.risk && step.risk !== 'read') continue;
    let row = internal.find((r) => r.name === step.integration);
    if (!row) internal.push((row = { name: step.integration, type: step.integrationType, what: [] }));
    if (step.label && !row.what.includes(step.label)) row.what.push(step.label);
  }
  if (!items.length && !searches.length) return null;
  const shown = all ? items : items.slice(0, SOURCES_SHOWN);
  return (
    <section className={embedded ? 'agent-sources embedded' : 'agent-sources'} aria-label="출처">
      <h4 className="agent-sources-title">출처</h4>
      {internal.length > 0 && (
        <p className="agent-sources-line">
          <span className="agent-sources-key">회사 도구</span>
          {internal.map((row, i) => (
            <span key={i} className="agent-sources-tool">
              <span aria-hidden="true">{integrationIcon(row.type)}</span> {row.name}
              {row.what.length > 0 && <span className="agent-sources-what"> · {row.what.join(', ')}</span>}
            </span>
          ))}
        </p>
      )}
      {searches.length > 0 && (
        <p className="agent-sources-line">
          <span className="agent-sources-key">인터넷에서 찾아본 말</span>
          {searches.map((q, i) => (
            <span key={i} className="agent-sources-query">
              {q}
            </span>
          ))}
        </p>
      )}
      {items.length === 0 ? (
        <p className="agent-sources-empty">찾아봤지만 쓸 만한 곳이 나오지 않았어요.</p>
      ) : (
        <ol className="agent-sources-list">
          {shown.map((item) => (
            <li key={item.n}>
              <a href={item.url} target="_blank" rel="noopener noreferrer">
                <span className="agent-sources-n">{item.n}</span>
                <span className="agent-sources-body">
                  <span className="agent-sources-name">{item.title}</span>
                  <span className="agent-sources-site">{item.site}</span>
                </span>
                <span className={`agent-sources-how ${item.read ? 'read' : ''}`}>{item.read ? '본문을 읽었어요' : '검색 결과'}</span>
              </a>
            </li>
          ))}
        </ol>
      )}
      {items.length > SOURCES_SHOWN && (
        <button type="button" className="agent-sources-more" onClick={() => setAll(!all)} aria-expanded={all}>
          {all ? '접기' : `${items.length - SOURCES_SHOWN}곳 더 보기`}
        </button>
      )}
      <p className="agent-sources-foot">인터넷에서 가져온 내용은 회사 자료가 아니에요. 중요한 내용은 눌러서 원문을 확인해 주세요.</p>
    </section>
  );
}

// 다음 한 걸음 — 누르면 그 문장이 그대로 다음 질문이 된다
function FollowUps({ items, disabled, onAsk }) {
  if (!items || items.length === 0 || !onAsk) return null;
  return (
    <div className="agent-followups">
      <span className="agent-followups-label">더 필요한 게 있나요?</span>
      <ul>
        {items.map((item, i) => (
          <li key={i}>
            <button type="button" className="agent-followup" onClick={() => onAsk(item.prompt, item.tool)} disabled={disabled}>
              {item.label}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

function EditableField({ field, value, disabled, onChange }) {
  const common = { id: `cf-${field.field}`, disabled, value: value === undefined || value === null ? '' : value, onChange: (e) => onChange(e.target.value) };
  if (field.type === 'select' && field.options && field.options.length) {
    return (
      <select {...common}>
        {field.options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label || o.value}
          </option>
        ))}
      </select>
    );
  }
  if (field.type === 'boolean') {
    return (
      <select {...common} value={String(value === true || value === 'true')}>
        <option value="true">예</option>
        <option value="false">아니요</option>
      </select>
    );
  }
  if (field.type === 'integer' || field.type === 'number') {
    return <input {...common} type="number" min={field.min} max={field.max} step={field.type === 'integer' ? 1 : 'any'} />;
  }
  if (field.type === 'text') return <textarea {...common} rows={3} />;
  return <input {...common} type="text" />;
}

// The confirm-before-running card
//   With fields (a flow) the person can edit the items the administrator marked editable
//   and approve the corrected values.
//   Without fields (a connector action called directly) the arguments are shown read-only.
function ConfirmCard({ pending, deciding, disabled, onDecide }) {
  const fields = Array.isArray(pending.fields) ? pending.fields : null;
  const args = fields ? [] : Object.entries(pending.arguments || {});
  const editable = (fields || []).filter((f) => f.editable && f.field);

  const [edits, setEdits] = useState(() => Object.fromEntries(editable.map((f) => [f.field, f.value === undefined || f.value === null ? '' : f.value])));
  const change = (key, value) => setEdits((prev) => ({ ...prev, [key]: value }));
  const changed = editable.some((f) => String(edits[f.field] ?? '') !== String(f.value ?? ''));

  const approve = () => onDecide(true, editable.length ? edits : undefined);

  return (
    <div className="agent-confirm" role="group" aria-label="동작 확인">
      <div className="agent-confirm-head">
        <span className="agent-confirm-icon" aria-hidden="true">
          {pending.skillIcon || integrationIcon(pending.integrationType)}
        </span>
        <div>
          <span className="agent-confirm-kicker">{pending.integration} · 확인이 필요해요</span>
          <strong className="agent-confirm-title">{pending.summary || pending.label}</strong>
        </div>
      </div>

      {pending.error && <p className="agent-confirm-error">{pending.error}</p>}

      {fields && fields.length > 0 && (
        <dl className="agent-confirm-args">
          {fields.map((field, i) => (
            <div key={field.field || `v${i}`} className={field.editable ? 'editable' : undefined}>
              <dt>{field.editable && field.field ? <label htmlFor={`cf-${field.field}`}>{field.label}</label> : field.label}</dt>
              <dd>
                {field.editable && field.field ? (
                  <EditableField field={field} value={edits[field.field]} disabled={disabled} onChange={(v) => change(field.field, v)} />
                ) : (
                  <>
                    {formatValue(field.value)}
                    {field.note && <span className="agent-confirm-note">{field.note}</span>}
                  </>
                )}
              </dd>
            </div>
          ))}
        </dl>
      )}

      {args.length > 0 && (
        <dl className="agent-confirm-args">
          {args.map(([key, value]) => (
            <div key={key}>
              <dt>{humanize(key)}</dt>
              <dd>{formatValue(value)}</dd>
            </div>
          ))}
        </dl>
      )}

      {pending.note && <p className="agent-confirm-hint">{pending.note}</p>}

      <div className="agent-confirm-actions">
        {changed && <span className="agent-confirm-changed">고쳤어요 — 실행 전에 새 값을 확인해요</span>}
        <button type="button" className="agent-btn ghost" onClick={() => onDecide(false)} disabled={disabled}>
          {deciding === 'decline' ? '취소하는 중…' : '취소'}
        </button>
        <button type="button" className="agent-btn primary" onClick={approve} disabled={disabled}>
          {deciding === 'approve' ? '실행하는 중…' : pending.confirmLabel || pending.label}
        </button>
      </div>
    </div>
  );
}

// 받침이 있으면 "이", 없으면 "가" (영어 이름 끝은 "가" 로)
function subjectParticle(name) {
  const last = String(name || '').trim().slice(-1);
  const code = last.charCodeAt(0) - 0xac00;
  if (code >= 0 && code <= 11171) return code % 28 ? '이' : '가';
  return '가';
}

// 누가 답했는지 — 해곰이 질문마다 AI 를 고르므로 답 밑에 작게 알려 준다
function AnsweredBy({ who }) {
  if (!who || !who.name) return null;
  const text = `${who.name} ${subjectParticle(who.name)} 답했어요`;
  return (
    <p className={`agent-answered ${who.where === 'external' ? 'outside' : 'inside'}`}>
      {text}
      {who.where === 'external' ? ' · 회사 밖 AI' : ''}
      {who.handedOver ? ' · 처음 고른 AI 가 못 해서 넘겼어요' : ''}
    </p>
  );
}

// ------------------------------------------
// 어떻게 답했는지 — 답 위에 한 줄로 접혀 있고, 누르면 펼쳐진다
//   일을 어떻게 나눴는지 → 누구에게 왜 맡겼는지 → 무엇을 했는지 → 어디서 가져왔는지(출처).
//   AI 의 속생각이 아니라 해곰이 실제로 한 일의 기록이다 (backend/agent/runner.js 의 processView).
//   예전에는 도구 칩이 답 위에, 출처가 답 아래에 늘 펼쳐져 있었다 — 답보다 그쪽이 더 커서 접었다 (2026-12-09).
// ------------------------------------------
const KIND_KO = {
  mail_search: '메일 찾기',
  send_mail: '메일 보내기',
  calendar_list: '일정 보기',
  calendar_create: '일정 넣기',
  files_search: '파일 찾기',
  message_send: '메신저로 보내기',
  work_system: '업무 시스템 보기',
  web_search: '인터넷에서 찾기',
  routine: '나중에 할 일로 맡겨 두기',
  think: '정리해서 쓰기',
  answer: '바로 답하기',
};

const CORRECTION_KO = {
  skipped_search: '찾아보지 않고 답하려 해서, 인터넷에서 찾아본 뒤 다시 답하게 했어요.',
  tool_name: '도구를 쓰지 않고 말로만 하려 해서, 실제로 하게 했어요.',
};

// 접힌 줄에 쓸 말: "인터넷 검색 1번 · 출처 5곳 · 8초"
function howSummary({ steps, sources, process, answeredBy }) {
  const parts = [];
  // 기억해 두기는 답 밑에 따로 보여 주므로 여기서는 세지 않는다
  const done = steps.filter((st) => !st.declined && st.label !== '기억해 두기');
  const counts = [];
  for (const st of done) {
    const name = st.integrationType === 'websearch' ? '인터넷 검색' : st.integration || st.label || '도구';
    const row = counts.find((c) => c.name === name);
    if (row) row.n += 1;
    else counts.push({ name, n: 1 });
  }
  for (const c of counts.slice(0, 3)) parts.push(`${c.name} ${c.n}번`);
  if (counts.length > 3) parts.push(`그 밖에 ${counts.length - 3}가지`);
  const items = (sources && sources.items) || [];
  if (items.length) parts.push(`출처 ${items.length}곳`);
  if (!parts.length) parts.push(answeredBy && answeredBy.where === 'external' ? `${answeredBy.name} 에게 맡겼어요` : '바로 답했어요');
  if (process && process.seconds >= 1) parts.push(`${Math.round(process.seconds)}초`);
  return parts.join(' · ');
}

function HowAnswered({ message, trace }) {
  const steps = message.steps || [];
  const { sources, process, answeredBy } = message;
  // 개발자 화면(trace)에서는 값과 결과를 보려고 여는 것이라 처음부터 펼쳐 둔다
  const [open, setOpen] = useState(Boolean(trace));
  const hasSources = Boolean(sources && ((sources.items && sources.items.length) || (sources.searches && sources.searches.length)));
  if (!steps.length && !hasSources && !process) return null;

  const failed = steps.filter((st) => !st.ok && !st.declined).length;
  const plan = (process && process.plan) || [];
  return (
    <div className={open ? 'agent-how open' : 'agent-how'}>
      <button type="button" className="agent-how-toggle" onClick={() => setOpen(!open)} aria-expanded={open}>
        <span className="agent-how-summary">{howSummary({ steps, sources, process, answeredBy })}</span>
        {failed > 0 && <span className="agent-how-warn">잘 안 된 것 {failed}개</span>}
        <span className="agent-how-caret" aria-hidden="true">
          ›
        </span>
      </button>
      {open && (
        <div className="agent-how-body">
          <ol className="agent-how-list">
            {plan.length > 0 && (
              <li>
                <strong>일 나누기</strong>
                <p>
                  {process.plannedBy === 'rule'
                    ? '간단한 말이라 해곰이 바로 정했어요.'
                    : `작업 반장${process.planner ? ` (${process.planner})` : ''} 이 이 순서로 하기로 했어요${process.planSeconds ? ` · ${process.planSeconds}초` : ''}.`}
                </p>
                <p className="agent-how-plan">
                  {plan.map((p, i) => (
                    <span key={i} title={p.note || undefined}>
                      {KIND_KO[p.kind] || p.kind}
                    </span>
                  ))}
                </p>
              </li>
            )}
            {answeredBy && answeredBy.name && (
              <li>
                <strong>맡긴 곳</strong>
                <p>
                  {answeredBy.name} · {answeredBy.where === 'external' ? '회사 밖 AI' : '이 PC 의 AI'}
                  {process && process.reasons && process.reasons.length > 0 ? ` — ${process.reasons.join(', ')}` : ''}
                  {answeredBy.handedOver ? ' · 처음 고른 AI 가 못 해서 넘겼어요' : ''}
                </p>
              </li>
            )}
            {process && process.timeline && process.timeline.length > 0 && (
              <li>
                <strong>걸린 시간</strong>
                <p>
                  모두 {process.seconds}초 —{' '}
                  {process.timeline
                    .map(
                      (t) =>
                        `${t.kind === 'plan' ? '순서 짜기' : t.kind === 'ai' ? 'AI 답' : '도구'}${t.name ? `(${t.name})` : ''} ${t.seconds}초` +
                        (t.read !== undefined ? ` [모델 올리기 ${t.load}초 · 읽기 ${t.read}초(${t.readTokens}토큰) · 쓰기 ${t.write}초(${t.writeTokens}토큰)]` : '')
                    )
                    .join(' · ')}
                </p>
              </li>
            )}
            {steps.length > 0 && (
              <li>
                <strong>한 일</strong>
                <ul className="agent-steps" aria-label="사용한 시스템">
                  {steps.map((step, i) => (
                    <StepChip key={i} step={step} trace={trace} />
                  ))}
                </ul>
              </li>
            )}
            {process && process.corrections && process.corrections.length > 0 && (
              <li>
                <strong>다시 시킨 것</strong>
                {process.corrections.map((kind) => (
                  <p key={kind}>{CORRECTION_KO[kind] || '답을 한 번 고쳐 쓰게 했어요.'}</p>
                ))}
              </li>
            )}
          </ol>
          {hasSources && <Sources sources={sources} steps={steps} embedded />}
          <p className="agent-how-foot">해곰이 실제로 한 일을 적은 기록이에요. AI 가 속으로 한 생각은 여기에 없어요.</p>
        </div>
      )}
    </div>
  );
}

// ------------------------------------------
// 기억했어요 — 이번 답을 하면서 해곰이 적어 둔 것. 묻지 않고 적는 대신 바로 취소할 수 있게 한다
//   (backend/agent/memory.js · 전체 목록은 내 계정 › 해곰이 기억하는 것)
// ------------------------------------------
function RememberedLine({ item }) {
  const [state, setState] = useState('kept'); // kept | removing | removed | failed
  async function undo() {
    setState('removing');
    try {
      await api.delete(`/agent/memory/${encodeURIComponent(item.id)}`);
      setState('removed');
    } catch {
      setState('failed');
    }
  }
  if (state === 'removed') return <li className="agent-remembered-item removed">기억하지 않기로 했어요.</li>;
  return (
    <li className="agent-remembered-item">
      <span className="agent-remembered-key">기억했어요</span>
      <span className="agent-remembered-text">{item.text}</span>
      <button type="button" className="agent-remembered-undo" onClick={undo} disabled={state === 'removing'}>
        {state === 'failed' ? '다시 시도' : '취소'}
      </button>
    </li>
  );
}

function Remembered({ items }) {
  if (!items || items.length === 0) return null;
  return (
    <ul className="agent-remembered" aria-label="기억해 둔 것">
      {items.map((item) => (
        <RememberedLine key={item.id} item={item} />
      ))}
    </ul>
  );
}

// 자주 되풀이하는 일 — 비슷한 메일을 세 번째 보냈을 때 한 번 권한다 (backend/agent/actions.js)
//   "저장해 두기" 를 누르면 대화로 부탁한 것과 같다: 해곰이 문구를 다듬어 확인 카드로 보여 준다
function SuggestAction({ suggestion, onAsk, busy }) {
  const [hidden, setHidden] = useState(false);
  if (!suggestion || hidden) return null;
  return (
    <div className="agent-suggest" role="note">
      <span>비슷한 메일을 {suggestion.count}번 보냈어요. 저장한 작업으로 만들어 둘까요?</span>
      <button
        type="button"
        disabled={busy || !onAsk}
        onClick={() => {
          setHidden(true);
          onAsk('방금 보낸 메일을 저장한 작업으로 만들어 줘. 사람마다 달라지는 이름 · 날짜 · 시간은 빈칸으로 바꿔서.');
        }}
      >
        저장해 두기
      </button>
      <button type="button" className="quiet" onClick={() => setHidden(true)}>
        괜찮아요
      </button>
    </div>
  );
}

// 답이 어땠는지 — 좋아요 / 별로예요 (backend/agent/quality.js)
//   별로예요를 누르면 까닭 한 줄과 "이 질문과 답을 개선용으로 보내기" 를 묻는다.
//   보내기를 고르지 않으면 관리자에게는 "별로였다" 는 것과 까닭만 간다. 질문과 답은 가지 않는다.
function Feedback({ turnId, question, answer }) {
  const [rating, setRating] = useState(null); // 'up' | 'down' | null
  const [asking, setAsking] = useState(false);
  const [reason, setReason] = useState('');
  const [share, setShare] = useState(false);
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [failed, setFailed] = useState(false);
  if (!turnId) return null;

  async function save(next, extra = {}) {
    setBusy(true);
    setFailed(false);
    try {
      await api.post('/agent/chat/feedback', { turnId, rating: next, ...extra });
      setRating(next);
      return true;
    } catch {
      setFailed(true);
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function up() {
    setAsking(false);
    setSent(false);
    await save(rating === 'up' ? null : 'up');
  }
  async function down() {
    if (rating === 'down') {
      setAsking(false);
      setSent(false);
      await save(null);
      return;
    }
    // 누르는 것만으로 먼저 남긴다 — 까닭을 안 적고 떠나도 "별로였다" 는 남는다
    if (await save('down')) setAsking(true);
  }
  async function submit(e) {
    e.preventDefault();
    const ok = await save('down', { reason, share, ...(share ? { question: question || '', answer: answer || '' } : {}) });
    if (ok) {
      setAsking(false);
      setSent(true);
    }
  }

  return (
    <div className="agent-feedback">
      <div className="agent-feedback-row">
        <button type="button" className={rating === 'up' ? 'agent-feedback-btn on' : 'agent-feedback-btn'} onClick={up} disabled={busy} aria-pressed={rating === 'up'}>
          좋아요
        </button>
        <button type="button" className={rating === 'down' ? 'agent-feedback-btn on' : 'agent-feedback-btn'} onClick={down} disabled={busy} aria-pressed={rating === 'down'}>
          별로예요
        </button>
        {sent && <span className="agent-feedback-note">고마워요. 고치는 데 쓸게요.</span>}
        {failed && <span className="agent-feedback-note">남기지 못했어요. 다시 눌러 주세요.</span>}
      </div>
      {asking && (
        <form className="agent-feedback-form" onSubmit={submit}>
          <input type="text" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} placeholder="무엇이 별로였나요? (안 적어도 돼요)" aria-label="무엇이 별로였나요" />
          <label className="agent-feedback-share">
            <input type="checkbox" checked={share} onChange={(e) => setShare(e.target.checked)} />
            <span>이 질문과 답을 개선용으로 보내기 — 관리자가 이 질문과 답을 볼 수 있어요. 고르지 않으면 내용은 보내지 않아요.</span>
          </label>
          <div className="agent-feedback-actions">
            <button type="submit" disabled={busy}>
              보내기
            </button>
            <button type="button" className="quiet" onClick={() => setAsking(false)} disabled={busy}>
              닫기
            </button>
          </div>
        </form>
      )}
    </div>
  );
}

// 어시스턴트 답변 한 개: 어떻게 답했는지(접힘) → 답변 → (필요하면) 실행 확인 카드
export default function AgentMessage({ message, busy, onConfirm, onAsk, isLast = false, trace = false, question = '' }) {
  const cards = message.cards || [];
  return (
    <div className="agent-message">
      <HowAnswered message={message} trace={trace} />
      {cards.length > 0 && (
        <ul className="agent-cards" aria-label="찾은 기록">
          {cards.map((card, i) => (
            <RecordCard key={i} card={card} />
          ))}
        </ul>
      )}
      {message.content && <Markdown text={message.content} className="agent-reply" sources={message.sources && message.sources.items} />}
      <Remembered items={message.remembered} />
      {isLast && <SuggestAction suggestion={message.suggestAction} onAsk={onAsk} busy={busy} />}
      {message.content && <AnsweredBy who={message.answeredBy} />}
      {message.content && !message.pending && <Feedback key={message.turnId} turnId={message.turnId} question={question} answer={message.content} />}
      {message.pending && (
        <ConfirmCard
          key={message.pending.id}
          pending={message.pending}
          deciding={message.deciding}
          disabled={busy}
          onDecide={(approve, values) => onConfirm(message.id, approve, values)}
        />
      )}
      {message.pendingDismissed && !message.pending && <p className="agent-note">실행하지 않았어요.</p>}
      {isLast && !message.pending && <FollowUps items={message.followUps} disabled={busy} onAsk={onAsk} />}
      {trace && message.debug && (
        <p className="agent-debug">
          {message.debug.mode === 'json' ? 'JSON 방식 (모델이 도구 호출을 못 함) · ' : ''}
          {message.debug.modelCalls} 모델 호출 · {message.debug.usage.promptTokens.toLocaleString()} 입력 /{' '}
          {message.debug.usage.completionTokens.toLocaleString()} 출력
          {message.debug.usage.costUsd > 0 ? ` · $${message.debug.usage.costUsd.toFixed(4)}` : ''} · {(message.debug.elapsedMs / 1000).toFixed(1)} s
          {message.debug.toolSelection && message.debug.toolSelection.mode === 'smart' && (
            <>
              {' '}
              ·{' '}
              <span title={message.debug.toolSelection.picked.map((p) => `${p.name} (${p.why})`).join('\n')}>
                {message.debug.toolSelection.offered} / {message.debug.toolSelection.total} 개 도구 제공
              </span>
            </>
          )}
        </p>
      )}
    </div>
  );
}
