import { useState } from 'react';
import { api, getErrorMessage } from '../../../lib/api';

// ==========================================
// Test run — a dry run by default: anything that changes data is not called,
// it only shows the arguments it would have sent
// ==========================================
export default function TestPanel({ flow, onClose }) {
  const askable = (flow.definition.inputs || []).filter((i) => i.fillBy === 'ai' || i.fillBy === 'user');
  const [values, setValues] = useState(() => Object.fromEntries(askable.map((i) => [i.key, i.default ?? ''])));
  const [dryRun, setDryRun] = useState(true);
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState(null);
  const [error, setError] = useState('');
  const [edits, setEdits] = useState({});

  const run = async () => {
    setBusy(true);
    setError('');
    setOutcome(null);
    setEdits({});
    try {
      const res = await api.post(`/admin/skills/${encodeURIComponent(flow.id)}/run`, { inputs: values, dryRun });
      setOutcome(res.data);
    } catch (err) {
      setError(getErrorMessage(err, '이 플로우를 실행하지 못했어요.'));
    }
    setBusy(false);
  };

  const decide = async (approve) => {
    setBusy(true);
    try {
      const res = await api.post(`/admin/skills/${encodeURIComponent(flow.id)}/run/confirm`, { runId: outcome.runId, approve, values: edits });
      setOutcome(res.data);
      setEdits({});
    } catch (err) {
      setError(getErrorMessage(err, '계속하지 못했어요.'));
    }
    setBusy(false);
  };

  return (
    <div className="skl-test">
      <div className="skl-test-head">
        <h3 className="adm-card-title">시험 실행</h3>
        <button type="button" className="skl-icon-btn" onClick={onClose} aria-label="닫기">
          ×
        </button>
      </div>

      <label className="skl-check strong">
        <input type="checkbox" checked={dryRun} disabled={busy} onChange={(e) => setDryRun(e.target.checked)} />
        <span>
          실제로는 아무것도 바꾸지 않기
          <span className="adm-help">읽는 동작은 실제로 실행돼요. 기록을 만들거나 바꾸는 동작은 보낼 값만 보여 줘요.</span>
        </span>
      </label>

      {askable.map((input) => (
        <label className="skl-field" key={input.key}>
          <span>
            {input.label || input.key}
            {input.required ? ' *' : ''}
          </span>
          <input type="text" value={values[input.key] ?? ''} disabled={busy} onChange={(e) => setValues({ ...values, [input.key]: e.target.value })} />
        </label>
      ))}

      <button type="button" className="adm-btn primary" onClick={run} disabled={busy}>
        {busy ? '실행하는 중…' : '실행'}
      </button>

      {error && <div className="adm-alert error">{error}</div>}

      {outcome && (
        <div className="skl-test-result">
          <ul className="skl-test-steps">
            {(outcome.steps || []).map((step, i) => (
              <li key={i} className={step.ok ? 'ok' : step.declined ? 'declined' : 'error'}>
                <span>{step.label}</span>
                <span className="adm-help">
                  {step.dryRun ? '실행 안 함 (시험)' : step.ok ? `${step.latencyMs} ms` : step.error}
                </span>
              </li>
            ))}
          </ul>

          {outcome.status === 'confirm' && outcome.confirm && (
            <div className="skl-test-confirm">
              <strong>{outcome.confirm.title}</strong>
              <dl>
                {(outcome.confirm.fields || []).map((field, i) => (
                  <div key={i}>
                    <dt>{field.label}</dt>
                    <dd>
                      {field.editable && field.field ? (
                        <input
                          type="text"
                          value={edits[field.field] ?? field.value ?? ''}
                          disabled={busy}
                          onChange={(e) => setEdits({ ...edits, [field.field]: e.target.value })}
                        />
                      ) : (
                        String(field.value ?? '')
                      )}
                    </dd>
                  </div>
                ))}
              </dl>
              {outcome.confirm.error && <div className="adm-alert error">{outcome.confirm.error}</div>}
              <div className="skl-test-actions">
                <button type="button" className="adm-btn ghost" onClick={() => decide(false)} disabled={busy}>
                  취소
                </button>
                <button type="button" className="adm-btn primary" onClick={() => decide(true)} disabled={busy}>
                  {outcome.confirm.confirmLabel || '승인'}
                </button>
              </div>
            </div>
          )}

          {outcome.status === 'done' && (
            <div className="adm-alert success">
              <strong>끝났어요.</strong> {outcome.message || '플로우가 메시지 없이 끝났어요.'}
            </div>
          )}
          {outcome.status === 'declined' && <div className="adm-alert warning">취소했어요 — 아무것도 바뀌지 않았어요.</div>}
          {(outcome.status === 'error' || outcome.status === 'need_input') && <div className="adm-alert error">{outcome.error}</div>}
        </div>
      )}
    </div>
  );
}
