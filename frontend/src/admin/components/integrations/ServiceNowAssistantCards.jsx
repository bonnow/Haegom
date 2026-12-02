import { useEffect, useState } from 'react';
import { api, getErrorMessage } from '../../../lib/api';
import { ScoreBoard } from './ScoreBoard';

const FIELD_TYPES = [
  { value: '', label: '글자' },
  { value: 'choice', label: '선택 목록' },
  { value: 'reference', label: '참조' },
];

function cleanMapping(mapping) {
  const out = {};
  for (const [table, fields] of Object.entries(mapping)) {
    out[table] = fields
      .filter((f) => f.key.trim())
      .map((f) => {
        const field = { key: f.key.trim(), label: f.label.trim() || f.key.trim() };
        if (f.type) field.type = f.type;
        if (f.type === 'reference' && f.target_table) field.target_table = f.target_table.trim();
        return field;
      });
  }
  return out;
}

function toDraft(mapping) {
  const out = {};
  for (const [table, fields] of Object.entries(mapping || {})) {
    out[table] = (fields || []).map((f) => ({ key: f.key || f.name || '', label: f.label || '', type: f.type || '', target_table: f.target_table || '' }));
  }
  return out;
}

// ------------------------------------------
// 필드 매핑: ServiceNow 폼의 "AI 추천" 버튼이 채우는 필드
// ------------------------------------------
export function FieldMappingCard() {
  const [saved, setSaved] = useState(null);
  const [draft, setDraft] = useState(null);
  const [table, setTable] = useState('');
  const [newTable, setNewTable] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState(null);

  useEffect(() => {
    let cancelled = false;
    api
      .get('/mapping')
      .then((res) => {
        if (cancelled) return;
        const d = toDraft(res.data);
        setSaved(d);
        setDraft(d);
        setTable(Object.keys(d)[0] || '');
      })
      .catch((err) => !cancelled && setMessage({ ok: false, text: getErrorMessage(err, '필드 연결 정보를 불러오지 못했어요.') }));
    return () => {
      cancelled = true;
    };
  }, []);

  if (!draft) {
    return (
      <div className="adm-card">
        <h3 className="adm-card-title">필드 제안</h3>
        {message ? <div className="adm-alert error">{message.text}</div> : <p className="adm-help">불러오는 중…</p>}
      </div>
    );
  }

  const dirty = JSON.stringify(cleanMapping(draft)) !== JSON.stringify(cleanMapping(saved));
  const fields = draft[table] || [];
  const setFields = (next) => setDraft({ ...draft, [table]: next });
  const setField = (i, patch) => setFields(fields.map((f, n) => (n === i ? { ...f, ...patch } : f)));

  function addTable(event) {
    event.preventDefault();
    const name = newTable.trim();
    if (!/^[a-z][a-z0-9_]{1,79}$/.test(name)) {
      setMessage({ ok: false, text: 'ServiceNow 테이블 이름을 쓰세요. 예: problem, sc_req_item.' });
      return;
    }
    if (!draft[name]) setDraft({ ...draft, [name]: [{ key: '', label: '', type: '', target_table: '' }] });
    setTable(name);
    setNewTable('');
    setMessage(null);
  }

  async function handleSave() {
    setBusy(true);
    setMessage(null);
    try {
      const body = cleanMapping(draft);
      await api.post('/mapping', body);
      const d = toDraft(body);
      setSaved(d);
      setDraft(d);
      if (!d[table]) setTable(Object.keys(d)[0] || '');
      setMessage({ ok: true, text: '저장했어요. 이제 ServiceNow 의 이 테이블들에 AI 버튼이 보여요.' });
    } catch (err) {
      setMessage({ ok: false, text: getErrorMessage(err, '필드 연결 정보를 저장하지 못했어요.') });
    }
    setBusy(false);
  }

  return (
    <div className="adm-card">
      <div className="adm-card-header">
        <div>
          <h3 className="adm-card-title">필드 제안</h3>
          <p className="adm-card-desc">
            AI 가 ServiceNow 양식에서 채우는 필드예요. 선택 목록과 참조 필드는 인스턴스의 실제 값과 맞춰요.
          </p>
        </div>
        <button type="button" className="adm-btn primary" onClick={handleSave} disabled={!dirty || busy}>
          {busy ? '저장하는 중…' : '저장'}
        </button>
      </div>

      <div className="int-table-tabs" role="tablist" aria-label="ServiceNow 테이블">
        {Object.keys(draft).map((name) => (
          <button key={name} type="button" role="tab" aria-selected={table === name} className={table === name ? 'int-table-tab active' : 'int-table-tab'} onClick={() => setTable(name)}>
            <span className="mono">{name}</span>
            <span className="int-count">{draft[name].filter((f) => f.key).length}</span>
          </button>
        ))}
        <form className="int-add-table" onSubmit={addTable}>
          <input aria-label="테이블 이름" className="adm-input mono" value={newTable} onChange={(e) => setNewTable(e.target.value)} placeholder="테이블 추가…" />
        </form>
      </div>

      {table && (
        <>
          <div className="adm-table-wrap">
            <table className="adm-table int-mapping-table">
              <thead>
                <tr>
                  <th scope="col">필드 이름</th>
                  <th scope="col">표시 이름</th>
                  <th scope="col">종류</th>
                  <th scope="col">참조 테이블</th>
                  <th scope="col">
                    <span className="wg-sr-only">삭제</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {fields.map((field, i) => (
                  <tr key={i}>
                    <td>
                      <input aria-label="필드 이름" className="adm-input mono" value={field.key} onChange={(e) => setField(i, { key: e.target.value })} placeholder="category" />
                    </td>
                    <td>
                      <input aria-label="표시 이름" className="adm-input" value={field.label} onChange={(e) => setField(i, { label: e.target.value })} placeholder="분류" />
                    </td>
                    <td>
                      <select aria-label="종류" className="adm-input" value={field.type} onChange={(e) => setField(i, { type: e.target.value })}>
                        {FIELD_TYPES.map((t) => (
                          <option key={t.value} value={t.value}>
                            {t.label}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td>
                      <input
                        aria-label="참조 테이블"
                        className="adm-input mono"
                        value={field.target_table}
                        onChange={(e) => setField(i, { target_table: e.target.value })}
                        placeholder={field.type === 'reference' ? 'cmdb_ci_service' : '—'}
                        disabled={field.type !== 'reference'}
                      />
                    </td>
                    <td className="adm-table-actions">
                      <button type="button" className="adm-btn ghost small" onClick={() => setFields(fields.filter((_, n) => n !== i))} aria-label={`${field.key || 'field'} 삭제`}>
                        ✕
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="adm-editor-footer">
            <button type="button" className="adm-btn secondary small" onClick={() => setFields([...fields, { key: '', label: '', type: '', target_table: '' }])}>
              필드 추가
            </button>
            <button
              type="button"
              className="adm-btn danger small"
              onClick={() => {
                const next = { ...draft };
                delete next[table];
                setDraft(next);
                setTable(Object.keys(next)[0] || '');
              }}
            >
              테이블 삭제 {table}
            </button>
          </div>
        </>
      )}
      {message && (
        <div className={message.ok ? 'adm-alert success' : 'adm-alert error'} role={message.ok ? 'status' : 'alert'}>
          {message.text}
        </div>
      )}
    </div>
  );
}

// ------------------------------------------
// Data Sync: 해결된 인시던트 / 선택값을 벡터로 저장 (+ 일정)
// ------------------------------------------
const JOBS = [
  {
    key: 'goldenData',
    endpoint: '/sync-golden-data',
    title: '해결된 인시던트',
    description: '잘 처리된 인시던트는 찾아볼 수 있는 사례가 돼서, 비슷한 문제를 어떻게 해결했는지 알려 줄 수 있어요. 무엇이 잘 처리된 것인지는 채점표가 정해요.',
    options: [
      { value: 'manual', label: '직접 실행할 때만' },
      { value: 'daily', label: '매일 자정' },
      { value: 'weekly', label: '매주 일요일 새벽 2시' },
    ],
  },
  {
    key: 'choiceFields',
    endpoint: '/sync-fields-data',
    title: '선택 값',
    description: '위 선택 목록 필드의 값이에요. AI 가 지어내지 않고 실제 값에서 골라요.',
    options: [
      { value: 'manual', label: '직접 실행할 때만' },
      { value: 'hourly', label: '매시간' },
      { value: 'daily', label: '매일 자정' },
    ],
  },
];

export function DataSyncCard() {
  const [board, setBoard] = useState(false); // 점수판 열림 여부
  const [schedule, setSchedule] = useState(null);
  const [savedSchedule, setSavedSchedule] = useState(null);
  const [running, setRunning] = useState({});
  const [results, setResults] = useState({});
  const [message, setMessage] = useState(null);

  useEffect(() => {
    let cancelled = false;
    api
      .get('/schedule')
      .then((res) => {
        if (cancelled) return;
        setSchedule(res.data);
        setSavedSchedule(res.data);
      })
      .catch(() => !cancelled && setSchedule({ goldenData: 'weekly', choiceFields: 'daily' }));
    return () => {
      cancelled = true;
    };
  }, []);

  async function run(job) {
    setRunning((prev) => ({ ...prev, [job.key]: true }));
    setResults((prev) => ({ ...prev, [job.key]: null }));
    try {
      const res = await api.post(job.endpoint);
      const report = res.data.report;
      // 골든 데이터는 "몇 건 담았나" 보다 "가져온 것 중 몇 건이 기준을 넘었나" 가 중요하다
      const text = report
        ? `${report.fetched}개 중 ${report.kept}개 저장 — 나머지는 ${report.threshold}점 미만이에요.`
        : `${res.data.count}개 저장했어요.`;
      setResults((prev) => ({ ...prev, [job.key]: { ok: true, text } }));
    } catch (err) {
      setResults((prev) => ({ ...prev, [job.key]: { ok: false, text: getErrorMessage(err, '동기화하지 못했어요.') } }));
    }
    setRunning((prev) => ({ ...prev, [job.key]: false }));
  }

  async function saveSchedule() {
    setMessage(null);
    try {
      await api.post('/save-schedule', schedule);
      setSavedSchedule(schedule);
      setMessage({ ok: true, text: '일정을 저장했어요.' });
    } catch (err) {
      setMessage({ ok: false, text: getErrorMessage(err, '일정을 저장하지 못했어요.') });
    }
  }

  const dirty = schedule && savedSchedule && JSON.stringify(schedule) !== JSON.stringify(savedSchedule);

  return (
    <div className="adm-card">
      <div className="adm-card-header">
        <div>
          <h3 className="adm-card-title">데이터 동기화</h3>
          <p className="adm-card-desc">AI 모델에서 정한 임베딩 모델을 써요. 그 모델을 바꾸면 둘 다 다시 실행하세요.</p>
        </div>
        <button type="button" className="adm-btn primary" onClick={saveSchedule} disabled={!dirty}>
          일정 저장
        </button>
      </div>
      <ul className="int-sync">
        {JOBS.map((job) => (
          <li key={job.key} className="int-sync-row">
            <div className="adm-list-main">
              <strong>{job.title}</strong>
              <p className="adm-help">{job.description}</p>
              {results[job.key] && <p className={results[job.key].ok ? 'int-sync-result ok' : 'int-sync-result error'}>{results[job.key].text}</p>}
            </div>
            <select aria-label={`${job.title} schedule`} className="adm-input int-sync-select" value={schedule ? schedule[job.key] : ''} onChange={(e) => setSchedule({ ...schedule, [job.key]: e.target.value })} disabled={!schedule}>
              {job.options.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
            {job.key === 'goldenData' ? (
              <button type="button" className="adm-btn ghost" onClick={() => setBoard((open) => !open)} aria-expanded={board}>
                {board ? '채점표 숨기기' : '채점표 고치기'}
              </button>
            ) : (
              <span />
            )}
            <button type="button" className="adm-btn secondary" onClick={() => run(job)} disabled={running[job.key]}>
              {running[job.key] ? '동기화하는 중…' : '지금 실행'}
            </button>
          </li>
        ))}
      </ul>
      {board && <ScoreBoard onClose={() => setBoard(false)} />}
      {message && (
        <div className={message.ok ? 'adm-alert success' : 'adm-alert error'} role={message.ok ? 'status' : 'alert'}>
          {message.text}
        </div>
      )}
    </div>
  );
}
