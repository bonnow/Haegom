import { useState } from 'react';
import Markdown from '../lib/Markdown';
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

function Sources({ sources, steps }) {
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
    <section className="agent-sources" aria-label="출처">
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

// 어시스턴트 답변 한 개: 사용한 도구 → 답변 → (필요하면) 실행 확인 카드
export default function AgentMessage({ message, busy, onConfirm, onAsk, isLast = false, trace = false }) {
  const steps = message.steps || [];
  const cards = message.cards || [];
  return (
    <div className="agent-message">
      {steps.length > 0 && (
        <ul className="agent-steps" aria-label="사용한 시스템">
          {steps.map((step, i) => (
            <StepChip key={i} step={step} trace={trace} />
          ))}
        </ul>
      )}
      {cards.length > 0 && (
        <ul className="agent-cards" aria-label="찾은 기록">
          {cards.map((card, i) => (
            <RecordCard key={i} card={card} />
          ))}
        </ul>
      )}
      {message.content && <Markdown text={message.content} className="agent-reply" sources={message.sources && message.sources.items} />}
      {message.sources && <Sources sources={message.sources} steps={steps} />}
      {message.content && <AnsweredBy who={message.answeredBy} />}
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
