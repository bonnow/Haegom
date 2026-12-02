import { useEffect, useState } from 'react';
import { api, getErrorMessage } from '../../lib/api';
import { formatNumber } from '../components/llm/llmFormat';

// ==========================================
// 관리자 > Data & Storage
//   PostgreSQL 연결 상태 · 저장 공간 · 보관 정책 · 정리 작업 · 이전 버전(JSON) 가져오기 결과
// ==========================================

const CHAT_FIELDS = [
  {
    key: 'activeDays',
    label: '대화 전체 보관',
    unit: 'days',
    help: '마지막 메시지부터 세요. 이 기간이 지나면 대화를 요약하고 메시지는 삭제해요.',
  },
  {
    key: 'summaryDays',
    label: '요약 보관',
    unit: 'days',
    help: '역시 마지막 메시지부터 세요. 대화 전체 보관 기간 이상이어야 해요.',
  },
  {
    key: 'maxConversationsPerUser',
    label: '한 사람당 대화 수',
    unit: 'max',
    help: "넘으면 보관 기간 안이어도 가장 오래된 대화부터 삭제해요.",
  },
];

const OTHER_FIELDS = [
  { key: 'playgroundDays', label: '관리자 시험 대화', unit: 'days', help: '연결 › 해곰 › 해곰 써 보기에서 나눈 대화.' },
  { key: 'toolActivityDays', label: '동작 활동 기록', unit: 'days', help: '해곰이 부른 모든 동작의 기록 (연결 › 활동).' },
  { key: 'usageDays', label: '모델 사용 통계', unit: 'days', help: '하루 요청, 토큰, 비용 합계 (AI 모델 › 사용량).' },
  { key: 'auditDays', label: '보안 감사 기록', unit: 'days', help: '로그인과 보안 설정 변경 (보안 › 감사 기록). 최소 180일.' },
  { key: 'storageWarningGb', label: '데이터베이스가 이보다 커지면 알리기', unit: 'GB', help: '이 화면에 보이고 서버 로그에 남아요.' },
];

const REPORT_LINES = [
  ['summarized', '대화 요약', '대화 요약'],
  ['deletedSummaries', '기간이 지난 요약 삭제', '기간이 지난 요약 삭제'],
  ['deletedOverLimit', 'conversation over the per-person limit deleted', 'conversations over the per-person limit deleted'],
  ['deletedPlayground', '관리자 시험 대화 삭제', '관리자 시험 대화 삭제'],
  ['deletedEmpty', '빈 대화 삭제', '빈 대화 삭제'],
  ['deletedActivity', '동작 활동 기록 삭제', '동작 활동 기록 삭제'],
  ['deletedUsageRows', '사용 통계 삭제', '사용 통계 삭제'],
  ['deletedSessions', 'expired sign-in session removed', 'expired sign-in sessions removed'],
  ['deletedAudit', '기간이 지난 감사 기록 삭제', '기간이 지난 감사 기록 삭제'],
];

const CATEGORY_COLORS = {
  conversations: '#2563eb',
  activity: '#7c3aed',
  usage: '#0891b2',
  sessions: '#65a30d',
  security: '#dc2626',
  vectors: '#d97706',
  settings: '#a8a29e',
};

function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n >= 1024 ** 3) return `${(n / 1024 ** 3).toFixed(n >= 10 * 1024 ** 3 ? 0 : 1)} GB`;
  if (n >= 1024 ** 2) return `${(n / 1024 ** 2).toFixed(n >= 10 * 1024 ** 2 ? 0 : 1)} MB`;
  if (n >= 1024) return `${Math.round(n / 1024)} KB`;
  return `${n} B`;
}

function formatDateTime(value) {
  if (!value) return '—';
  return new Date(value).toLocaleString('ko-KR', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

function formatDate(value) {
  if (!value) return null;
  return new Date(value).toLocaleDateString('ko-KR', { year: 'numeric', month: 'short', day: 'numeric' });
}

function formatPeriod(days) {
  const n = Number(days);
  if (!n) return '—';
  if (n % 365 === 0) return n === 365 ? '1년' : `${n / 365} years`;
  return `${n}일`;
}

function plural(count, one, many) {
  return `${many} ${formatNumber(count)}개`;
}

function toForm(policy) {
  return {
    chats: {
      activeDays: String(policy.chats.activeDays),
      summaryDays: String(policy.chats.summaryDays),
      maxConversationsPerUser: String(policy.chats.maxConversationsPerUser),
    },
    playgroundDays: String(policy.playgroundDays),
    toolActivityDays: String(policy.toolActivityDays),
    usageDays: String(policy.usageDays),
    auditDays: String(policy.auditDays),
    storageWarningGb: String(policy.storageWarningGb),
  };
}

function fromForm(form) {
  const num = (v) => (String(v).trim() === '' ? NaN : Number(v));
  return {
    chats: {
      activeDays: num(form.chats.activeDays),
      summaryDays: num(form.chats.summaryDays),
      maxConversationsPerUser: num(form.chats.maxConversationsPerUser),
    },
    playgroundDays: num(form.playgroundDays),
    toolActivityDays: num(form.toolActivityDays),
    usageDays: num(form.usageDays),
    auditDays: num(form.auditDays),
    storageWarningGb: num(form.storageWarningGb),
  };
}

function sameForm(a, b) {
  return JSON.stringify(fromForm(a)) === JSON.stringify(fromForm(b));
}

// ---------- 데이터베이스 ----------
function DatabaseCard({ database }) {
  return (
    <div className="adm-card">
      <div className="adm-card-header">
        <div>
          <h3 className="adm-card-title">데이터베이스</h3>
          <p className="adm-card-desc">설정, 대화, 통계는 PostgreSQL 에 저장돼요.</p>
        </div>
        <span className={database.ready ? 'adm-badge success' : 'adm-badge warning'}>{database.ready ? '연결됨' : '시작하는 중'}</span>
      </div>
      <dl className="data-facts">
        <div>
          <dt>서버</dt>
          <dd>PostgreSQL {database.serverVersion || '—'}</dd>
        </div>
        <div>
          <dt>데이터베이스</dt>
          <dd>
            <code>{database.host || database.database}</code>
          </dd>
        </div>
        <div>
          <dt>연결</dt>
          <dd>
            {database.pool && Number.isFinite(database.pool.total)
              ? `열림 ${database.pool.total}, 대기 ${database.pool.idle}${database.pool.max ? ` · 최대 ${database.pool.max}` : ''}`
              : '—'}
            {database.pool && database.pool.waiting > 0 && <span className="data-warn-text"> · {database.pool.waiting} 대기 중</span>}
          </dd>
        </div>
        <div>
          <dt>벡터 검색</dt>
          <dd>
            {database.hasVector ? (
              <>
                <span className="adm-badge success">pgvector 켜짐</span> 대화 요약을 임베딩과 함께 저장해요.
              </>
            ) : (
              <>
                <span className="adm-badge neutral">pgvector 꺼짐</span> 요약을 글로만 보관해요. 임베딩을 추가하려면 <code>vector</code> 확장을 설치하고 다시 시작하세요.
              </>
            )}
          </dd>
        </div>
        <div>
          <dt>연결된 시각</dt>
          <dd>{formatDateTime(database.connectedAt)}</dd>
        </div>
      </dl>
    </div>
  );
}

// ---------- 저장 공간 ----------
// 행 수는 PostgreSQL 통계의 추정치라 작은 표에서는 0 으로 나올 수 있다 → 그럴 땐 기간만 보여준다
function rowsAndSince(category, one, many, empty) {
  const parts = [];
  if (category.rowsEstimate > 0) parts.push(`약 ${plural(category.rowsEstimate, one, many)}`);
  if (category.oldest) parts.push(`since ${formatDate(category.oldest)}`);
  return parts.length ? parts.join(' · ') : empty;
}

function categoryDetail(category) {
  switch (category.key) {
    case 'conversations': {
      const parts = [
        plural(category.active, '대화 전체', '대화 전체'),
        plural(category.summarized, '요약', '요약'),
        `${plural(category.people, '사람', '사람')}`,
      ];
      if (category.playground) parts.push(plural(category.playground, '관리자 시험', '관리자 시험'));
      return parts.join(' · ');
    }
    case 'activity':
      return rowsAndSince(category, 'record', 'records', '아직 기록이 없어요');
    case 'usage':
      return rowsAndSince(category, '하루치 기록', '하루치 기록', '아직 사용 내역이 없어요');
    case 'sessions':
      return plural(category.active, '로그인 세션', '로그인 세션');
    case 'security':
      return '암호화 키, 감사 기록, 서비스 토큰';
    case 'vectors':
      return '제안에 쓰는 해결된 티켓과 필드 값';
    default:
      return '연결, 모델, 위젯';
  }
}

function StorageCard({ storage }) {
  const total = storage.databaseBytes || 0;
  const tracked = storage.categories.reduce((sum, c) => sum + c.bytes, 0);
  const warnShare = storage.warningBytes ? Math.min(100, (total / storage.warningBytes) * 100) : 0;
  const scale = Math.max(tracked, 1);

  return (
    <div className="adm-card">
      <div className="adm-card-header">
        <div>
          <h3 className="adm-card-title">저장 공간</h3>
          <p className="adm-card-desc">인덱스를 포함한 디스크 크기예요. PostgreSQL 이 삭제된 자리를 다시 쓰기 때문에 전체 크기가 바로 줄지 않을 수 있어요.</p>
        </div>
      </div>

      <div className="data-total">
        <span className="data-total-value">{formatBytes(total)}</span>
        <span className="adm-help">/ {formatBytes(storage.warningBytes)} 알림 기준</span>
      </div>
      <div
        className={storage.overWarning ? 'data-meter over' : warnShare > 80 ? 'data-meter near' : 'data-meter'}
        role="meter"
        aria-label="알림 기준과 비교한 데이터베이스 크기"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(warnShare)}
      >
        <span style={{ width: `${Math.max(warnShare, total ? 1 : 0)}%` }} />
      </div>

      <div className="data-stack" aria-hidden="true">
        {storage.categories.map((c) =>
          c.bytes > 0 ? <span key={c.key} style={{ width: `${(c.bytes / scale) * 100}%`, background: CATEGORY_COLORS[c.key] }} /> : null
        )}
      </div>

      <ul className="data-categories">
        {storage.categories.map((c) => (
          <li key={c.key}>
            <span className="data-swatch" style={{ background: CATEGORY_COLORS[c.key] }} aria-hidden="true" />
            <span className="data-cat-main">
              <span className="data-cat-label">{c.label}</span>
              <span className="data-cat-detail">{categoryDetail(c)}</span>
            </span>
            <span className="data-cat-size">{formatBytes(c.bytes)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

// ---------- 보관 정책 ----------
function NumberField({ field, value, limits, onChange }) {
  const [min, max] = limits[field.key] || [];
  const id = `retention-${field.key}`;
  return (
    <div className="adm-field">
      <label className="adm-label" htmlFor={id}>
        {field.label}
      </label>
      <div className="data-number">
        <input id={id} className="adm-input" type="number" inputMode="numeric" min={min} max={max} step={1} value={value} onChange={(e) => onChange(e.target.value)} />
        <span className="data-unit">{field.unit}</span>
      </div>
      <p className="adm-help">{field.help}</p>
    </div>
  );
}

function RetentionTimeline({ activeDays, summaryDays }) {
  const a = Number(activeDays);
  const s = Number(summaryDays);
  if (!a || !s || s < a) return null;
  const share = Math.max(22, Math.min(78, (a / s) * 100));
  return (
    <div className="data-timeline" aria-label="시간이 지나면 대화는 어떻게 되나요">
      <div className="data-timeline-bar">
        <span className="full" style={{ width: `${share}%` }} title={`${formatPeriod(a)} 동안 대화 전체`}>
          전체 · {formatPeriod(a)}
        </span>
        <span className="summary" title={`${formatPeriod(s)} 까지 요약만`}>
          요약만 · {formatPeriod(s)}
        </span>
      </div>
      <div className="data-timeline-marks">
        <span>마지막 메시지</span>
        <span>삭제됨</span>
      </div>
    </div>
  );
}

function RetentionCard({ policy, defaults, limits, onSaved }) {
  const [form, setForm] = useState(() => toForm(policy));
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState(null);
  const saved = toForm(policy);
  const dirty = !sameForm(form, saved);
  const isDefault = sameForm(form, toForm(defaults));

  const setChat = (key, value) => {
    setForm((prev) => ({ ...prev, chats: { ...prev.chats, [key]: value } }));
    setMessage(null);
  };
  const setOther = (key, value) => {
    setForm((prev) => ({ ...prev, [key]: value }));
    setMessage(null);
  };

  const shorterThanBefore = Number(form.chats.activeDays) < policy.chats.activeDays || Number(form.chats.summaryDays) < policy.chats.summaryDays;

  async function handleSave(event) {
    event.preventDefault();
    setBusy(true);
    setMessage(null);
    try {
      const res = await api.put('/admin/data/retention', fromForm(form));
      onSaved(res.data);
      setForm(toForm(res.data));
      setMessage({ ok: true, text: '저장했어요. 다음 정리부터 새 기간을 써요.' });
    } catch (err) {
      setMessage({ ok: false, text: getErrorMessage(err, '보관 기간을 저장하지 못했어요.') });
    }
    setBusy(false);
  }

  return (
    <form className="adm-card" onSubmit={handleSave}>
      <div className="adm-card-header">
        <div>
          <h3 className="adm-card-title">보관 기간</h3>
          <p className="adm-card-desc">데이터 종류마다 정리해서 지우기 전까지 보관하는 기간.</p>
        </div>
        <div className="data-actions">
          <button type="button" className="adm-btn ghost" onClick={() => setForm(toForm(defaults))} disabled={busy || isDefault}>
            기본값 쓰기
          </button>
          <button type="submit" className="adm-btn primary" disabled={!dirty || busy}>
            {busy ? '저장하는 중…' : '저장'}
          </button>
        </div>
      </div>

      <h4 className="data-subhead">포털 대화</h4>
      <RetentionTimeline activeDays={form.chats.activeDays} summaryDays={form.chats.summaryDays} />
      <div className="adm-grid three data-chat-grid">
        {CHAT_FIELDS.map((field) => (
          <NumberField key={field.key} field={field} value={form.chats[field.key]} limits={limits} onChange={(v) => setChat(field.key, v)} />
        ))}
      </div>

      <h4 className="data-subhead">그 밖의 것</h4>
      <div className="adm-grid">
        {OTHER_FIELDS.map((field) => (
          <NumberField key={field.key} field={field} value={form[field.key]} limits={limits} onChange={(v) => setOther(field.key, v)} />
        ))}
      </div>

      {dirty && shorterThanBefore && (
        <div className="adm-alert warning" role="status">
          기간을 줄이면 이미 있는 데이터에도 적용돼요. 다음 정리 때 기간이 지난 것을 요약하거나 삭제해요.
        </div>
      )}
      {message && (
        <div className={message.ok ? 'adm-alert success' : 'adm-alert error'} role={message.ok ? 'status' : 'alert'}>
          {message.text}
        </div>
      )}
    </form>
  );
}

// ---------- 정리 작업 ----------
function CleanupCard({ lastRun, nextRunAt, onRun }) {
  const [running, setRunning] = useState(false);
  const [error, setError] = useState('');

  async function run() {
    setRunning(true);
    setError('');
    try {
      await onRun();
    } catch (err) {
      setError(getErrorMessage(err, '정리를 끝내지 못했어요.'));
    }
    setRunning(false);
  }

  const lines = lastRun ? REPORT_LINES.filter(([key]) => lastRun[key] > 0) : [];
  const durationSec = lastRun && lastRun.finishedAt ? Math.max(0, Math.round((Date.parse(lastRun.finishedAt) - Date.parse(lastRun.startedAt)) / 1000)) : null;

  return (
    <div className="adm-card">
      <div className="adm-card-header">
        <div>
          <h3 className="adm-card-title">정리</h3>
          <p className="adm-card-desc">
            한 시간마다 서버 한 대에서 실행돼요{nextRunAt ? ` — 다음 실행 예정: ${formatDateTime(nextRunAt)}` : ''}. 쓰고 있는 대화는 건드리지 않아요.
          </p>
        </div>
        <button type="button" className="adm-btn secondary" onClick={run} disabled={running}>
          {running ? '정리하는 중…' : '지금 정리하기'}
        </button>
      </div>

      {running && <p className="adm-help">요약할 대화가 많으면 몇 분 걸릴 수 있어요.</p>}
      {error && (
        <div className="adm-alert error" role="alert">
          {error}
        </div>
      )}

      {!lastRun ? (
        <div className="adm-empty">
          <strong>아직 실행된 적 없음</strong>
          <span>첫 정리는 서버가 시작되고 몇 분 뒤에 시작돼요.</span>
        </div>
      ) : (
        <div className="data-report">
          <div className="data-report-head">
            <span className={lastRun.ok ? 'adm-badge success' : 'adm-badge warning'}>{lastRun.ok ? '끝남' : '오류로 멈춤'}</span>
            <span className="adm-help">
              {formatDateTime(lastRun.startedAt)}
              {durationSec !== null ? ` · ${durationSec < 1 ? '1초 미만' : `${durationSec}s`}` : ''} ·{' '}
              {lastRun.trigger === 'manual' ? `${lastRun.by || '관리자'} 이(가) 실행` : '자동 실행'}
            </span>
          </div>
          {lines.length === 0 ? (
            <p className="adm-help">보관 기간이 지난 것이 없었어요.</p>
          ) : (
            <ul className="data-report-lines">
              {lines.map(([key, one, many]) => (
                <li key={key}>{plural(lastRun[key], one, many)}</li>
              ))}
            </ul>
          )}
          {lastRun.summaryFallbacks > 0 && (
            <p className="adm-help">
              {plural(lastRun.summaryFallbacks, '요약', '요약')}는 모델 없이 만들었어요 (모델을 며칠 동안 쓸 수 없었어요). 첫 질문과 마지막 답을 대신 썼어요.
            </p>
          )}
          {lastRun.summaryErrors > 0 && (
            <div className="adm-alert warning">
              {plural(lastRun.summaryErrors, '대화', '대화')}는 요약하지 못해서 다음에 다시 시도해요. AI 모델에서 답변 모델을 쓸 수 있는지 확인하세요.
            </div>
          )}
          {lastRun.notes && lastRun.notes.length > 0 && (
            <ul className="data-notes">
              {lastRun.notes.map((note, i) => (
                <li key={i}>{note}</li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

// ---------- 이전 버전 데이터 ----------
function ImportCard({ report }) {
  if (!report) return null;
  const parts = [
    report.documents && report.documents.length ? plural(report.documents.length, '설정 파일', '설정 파일') : null,
    report.widgetFiles ? plural(report.widgetFiles, '직접 만든 위젯 버전', '직접 만든 위젯 버전') : null,
    report.userLayouts ? plural(report.userLayouts, '개인 위젯 배치', '개인 위젯 배치') : null,
    report.usageRows ? plural(report.usageRows, '사용 통계', '사용 통계') : null,
    report.activityRows ? plural(report.activityRows, '동작 활동 기록', '동작 활동 기록') : null,
  ].filter(Boolean);
  if (parts.length === 0) return null;
  return (
    <div className="adm-card">
      <div className="adm-card-header">
        <div>
          <h3 className="adm-card-title">이전 버전에서 옮김</h3>
          <p className="adm-card-desc">
            옮긴 날: {formatDate(report.importedAt)} 이전 버전의 JSON 파일을 데이터베이스로 복사했어요: {parts.join(', ')}.
          </p>
        </div>
      </div>
      <p className="adm-help">
        원래 파일 (<code>auth.json</code>, <code>data/…</code>) 은 그대로 두었고 더 이상 읽지 않아요. 모두 옮겨졌는지 확인한 뒤 백업하고 지우세요.
      </p>
    </div>
  );
}

export default function DataStoragePage() {
  const [data, setData] = useState(null);
  const [loadError, setLoadError] = useState('');

  useEffect(() => {
    let cancelled = false;
    api
      .get('/admin/data')
      .then((res) => !cancelled && setData(res.data))
      .catch((err) => !cancelled && setLoadError(getErrorMessage(err, '데이터 설정을 불러오지 못했어요.')));
    return () => {
      cancelled = true;
    };
  }, []);

  async function runCleanup() {
    const res = await api.post('/admin/data/retention/run');
    const fresh = await api.get('/admin/data');
    setData({ ...fresh.data, lastRun: res.data.report });
  }

  return (
    <div className="adm-page wide">
      <header className="adm-page-header">
        <h2 className="adm-page-title">데이터 · 저장 공간</h2>
        <p className="adm-page-desc">해곰이 데이터를 어디에 두는지, 얼마나 쓰는지, 얼마나 오래 보관하는지.</p>
      </header>

      {loadError && <div className="adm-alert error">{loadError}</div>}
      {!data && !loadError && <p className="adm-help">불러오는 중…</p>}

      {data && (
        <>
          {data.storage.overWarning && (
            <div className="adm-alert warning" role="alert">
              데이터베이스 크기: {formatBytes(data.storage.databaseBytes)}, 알림 기준: {formatBytes(data.storage.warningBytes)} 초과. 아래 보관 기간을 줄이거나, 디스크에 여유가 있으면 알림 기준을 높이세요.
            </div>
          )}
          <div className="adm-two-col data-cols">
            <div className="data-col">
              <StorageCard storage={data.storage} />
              <DatabaseCard database={data.database} />
            </div>
            <div className="data-col">
              <CleanupCard lastRun={data.lastRun} nextRunAt={data.nextRunAt} onRun={runCleanup} />
              <ImportCard report={data.legacyImport} />
            </div>
          </div>
          <RetentionCard
            policy={data.policy}
            defaults={data.defaults}
            limits={data.limits}
            onSaved={(policy) =>
              setData((prev) => {
                const warningBytes = policy.storageWarningGb * 1024 ** 3;
                return { ...prev, policy, storage: { ...prev.storage, warningBytes, overWarning: prev.storage.databaseBytes > warningBytes } };
              })
            }
          />
        </>
      )}
    </div>
  );
}
