import { useEffect, useMemo, useState } from 'react';
import { api, getErrorMessage } from '../../../lib/api';

// ------------------------------------------
// 점수판 (Score board)
//
//   "이 티켓을 학습 재료로 쓸 만한가" 를 무엇을 보고 판단하는지, 몇 점부터 담는지를
//   관리자가 눈으로 보고 고치는 화면. 기준을 손댄 다음 [Test] 를 누르면
//   실제 ServiceNow 데이터로 몇 건이 남는지 저장 전에 확인할 수 있다.
// ------------------------------------------

function bandWidth(count, total) {
  if (!total) return 0;
  return Math.round((count / total) * 100);
}

function SampleList({ title, help, rows }) {
  if (!rows || rows.length === 0) return null;
  return (
    <details className="sb-details">
      <summary>
        {title} ({rows.length})
      </summary>
      <p className="adm-help">{help}</p>
      <ul className="sb-samples">
        {rows.map((s) => (
          <li key={s.number}>
            <span className="mono">{s.number}</span>
            <span className="sb-sample-title">{s.title || '—'}</span>
            <span className="sb-sample-score">{s.score}</span>
          </li>
        ))}
      </ul>
    </details>
  );
}

function Summary({ data, threshold, title }) {
  if (!data) return null;
  const total = data.fetched || 0;
  const keptPct = total ? Math.round((data.kept / total) * 100) : 0;
  return (
    <div className="sb-summary">
      <div className="sb-summary-head">
        <strong>{title}</strong>
        <span className={keptPct < 40 ? 'sb-kept low' : 'sb-kept'}>
          {data.kept} / {total} 보관 ({keptPct}%)
        </span>
      </div>
      {keptPct < 40 && total > 0 && (
        <p className="sb-warn">
          가져온 것의 절반 이상이 기준에 못 미쳤어요. 종료 메모가 너무 짧게 쓰이고 있거나 기준이 너무 높아요.
        </p>
      )}
      <ul className="sb-bands">
        {(data.bands || []).map((b) => {
          const inside = Number(b.label.split('–')[0]) >= threshold;
          return (
            <li key={b.label}>
              <span className="sb-band-label">{b.label}</span>
              <span className="sb-band-track">
                <span className={inside ? 'sb-band-fill in' : 'sb-band-fill'} style={{ width: `${bandWidth(b.count, total)}%` }} />
              </span>
              <span className="sb-band-count">{b.count}</span>
            </li>
          );
        })}
      </ul>
      <p className="adm-help">
        평균 {data.scores ? data.scores.avg : 0} · 최저 {data.scores ? data.scores.min : 0} · 최고 {data.scores ? data.scores.max : 0}
        {data.dropped ? ` · 기준 미달 ${data.dropped.belowThreshold} · 반복 증상 ${data.dropped.duplicate}` : ''}
        {data.dropped && data.dropped.noEmbedding ? ` · 임베딩 없음 ${data.dropped.noEmbedding}` : ''}
      </p>
      {data.criteria && (
        <table className="adm-table sb-criteria-table">
          <thead>
            <tr>
              <th scope="col">기준</th>
              <th scope="col">평균</th>
              <th scope="col">0점</th>
            </tr>
          </thead>
          <tbody>
            {data.criteria.map((c) => (
              <tr key={c.key}>
                <td>{c.label}</td>
                <td>{c.avg}%</td>
                <td>{c.zero}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {data.samples && (
        <div className="sb-lists">
          <SampleList
            title="아깝게 탈락한 것"
            help="기준에 못 미친 것 중 가장 나은 것들. 쓸 만해 보이면 기준을 낮추세요."
            rows={data.samples.nearMiss}
          />
          <SampleList
            title="통과한 것 중 가장 약한 것"
            help="간신히 통과한 것들. 부실해 보이면 기준을 높이세요."
            rows={data.samples.weakest}
          />
        </div>
      )}
    </div>
  );
}

export function ScoreBoard({ onClose }) {
  const [definition, setDefinition] = useState(null);
  const [draft, setDraft] = useState(null);
  const [saved, setSaved] = useState(null);
  const [lastRun, setLastRun] = useState(null);
  const [preview, setPreview] = useState(null);
  const [busy, setBusy] = useState(false);
  const [testing, setTesting] = useState(false);
  const [message, setMessage] = useState(null);

  useEffect(() => {
    let cancelled = false;
    api
      .get('/golden-score')
      .then((res) => {
        if (cancelled) return;
        setDefinition(res.data.definition);
        setDraft(res.data.settings);
        setSaved(res.data.settings);
        setLastRun(res.data.lastRun);
      })
      .catch((err) => !cancelled && setMessage({ ok: false, text: getErrorMessage(err, '채점 규칙을 불러오지 못했어요.') }));
    return () => {
      cancelled = true;
    };
  }, []);

  const totalWeight = useMemo(() => {
    if (!draft || !definition) return 0;
    return definition.criteria.reduce((n, c) => n + (draft.criteria[c.key] ? draft.criteria[c.key].weight : 0), 0);
  }, [draft, definition]);

  if (!draft || !definition) {
    return (
      <div className="sb-panel">
        {message ? <div className="adm-alert error">{message.text}</div> : <p className="adm-help">채점 규칙을 불러오는 중…</p>}
      </div>
    );
  }

  const dirty = JSON.stringify(draft) !== JSON.stringify(saved);
  const setCriterion = (key, patch) => setDraft({ ...draft, criteria: { ...draft.criteria, [key]: { ...draft.criteria[key], ...patch } } });

  async function handleSave() {
    setBusy(true);
    setMessage(null);
    try {
      const res = await api.post('/golden-score', draft);
      setDraft(res.data.settings);
      setSaved(res.data.settings);
      setMessage({ ok: true, text: '저장했어요. 다음 동기화부터 이 규칙으로 모아요. 해곰이 찾는 자료를 다시 만들려면 동기화를 실행하세요.' });
    } catch (err) {
      setMessage({ ok: false, text: getErrorMessage(err, '채점 규칙을 저장하지 못했어요.') });
    }
    setBusy(false);
  }

  async function handleTest() {
    setTesting(true);
    setMessage(null);
    setPreview(null);
    try {
      const res = await api.post('/golden-score/preview', { settings: draft });
      setPreview(res.data);
    } catch (err) {
      setMessage({ ok: false, text: getErrorMessage(err, 'ServiceNow 에서 티켓을 읽지 못했어요.') });
    }
    setTesting(false);
  }

  return (
    <div className="sb-panel">
      <div className="sb-head">
        <div>
          <h4 className="sb-title">채점표</h4>
          <p className="adm-help">
            해결된 인시던트는 모으기 전에 100점 만점으로 채점해요. 기준 이상인 티켓만 해곰이 참고하는 사례가 돼요.
          </p>
        </div>
        <div className="sb-head-actions">
          <button type="button" className="adm-btn secondary" onClick={handleTest} disabled={testing}>
            {testing ? '채점하는 중…' : '실제 티켓으로 시험'}
          </button>
          <button type="button" className="adm-btn primary" onClick={handleSave} disabled={!dirty || busy}>
            {busy ? '저장하는 중…' : '저장'}
          </button>
          <button type="button" className="adm-btn ghost small" onClick={onClose} aria-label="채점표 닫기">
            ✕
          </button>
        </div>
      </div>

      <div className="sb-bar">
        <label className="sb-bar-main">
          <span className="sb-label">이 점수 이상인 티켓만 모으기</span>
          <input
            type="range"
            min="0"
            max="100"
            value={draft.threshold}
            onChange={(e) => setDraft({ ...draft, threshold: Number(e.target.value) })}
            aria-label="기준 점수"
          />
          <output className="sb-threshold">{draft.threshold}</output>
        </label>
        <label className="sb-bar-side">
          <span className="sb-label">최근</span>
          <input
            className="adm-input sb-num"
            type="number"
            min="50"
            max="20000"
            value={draft.limit}
            onChange={(e) => setDraft({ ...draft, limit: Number(e.target.value) })}
          />
          <span className="adm-help">개 티켓 보기</span>
        </label>
        <label className="sb-check">
          <input type="checkbox" checked={draft.dedupe} onChange={(e) => setDraft({ ...draft, dedupe: e.target.checked })} />
          <span>반복되는 증상은 가장 좋은 것만 남기기</span>
        </label>
      </div>

      <ul className="sb-criteria">
        {definition.criteria.map((c) => {
          const entry = draft.criteria[c.key];
          const share = totalWeight ? Math.round((entry.weight / totalWeight) * 100) : 0;
          return (
            <li key={c.key} className={entry.weight ? 'sb-criterion' : 'sb-criterion off'}>
              <div className="sb-criterion-main">
                <strong>{c.label}</strong>
                <p className="adm-help">{c.help}</p>
                {c.tunables.length > 0 && (
                  <div className="sb-tunables">
                    {c.tunables.map((t) => (
                      <label key={t.key}>
                        <span>{t.label}</span>
                        <input
                          className="adm-input sb-num"
                          type="number"
                          min={t.min}
                          max={t.max}
                          value={entry[t.key]}
                          onChange={(e) => setCriterion(c.key, { [t.key]: Number(e.target.value) })}
                        />
                        <span className="adm-help">{t.unit}</span>
                      </label>
                    ))}
                  </div>
                )}
                {c.phrases && (
                  <label className="sb-phrases">
                    <span className="adm-help">종료 메모가 이 문구뿐이면 점수가 없어요. 팀에서 습관처럼 쓰는 문구를 추가하세요.</span>
                    <textarea
                      className="adm-input"
                      rows={2}
                      value={entry.phrases.join(', ')}
                      onChange={(e) => setCriterion(c.key, { phrases: e.target.value.split(',') })}
                      onBlur={(e) => setCriterion(c.key, { phrases: e.target.value.split(',').map((p) => p.trim()).filter(Boolean) })}
                      aria-label="상투 문구"
                    />
                  </label>
                )}
                {c.key === 'actionableDetail' && (
                  <p className="adm-help sb-signals">자세한 내용으로 인정: {definition.signals.map((s) => s.label).join(' · ')}</p>
                )}
              </div>
              <div className="sb-weight">
                <input
                  className="adm-input sb-num"
                  type="number"
                  min="0"
                  max="100"
                  value={entry.weight}
                  onChange={(e) => setCriterion(c.key, { weight: Number(e.target.value) })}
                  aria-label={`${c.label} weight`}
                />
                <span className="sb-share">{share}% (점수 비중)</span>
                <span className="sb-share-track">
                  <span className="sb-share-fill" style={{ width: `${share}%` }} />
                </span>
              </div>
            </li>
          );
        })}
      </ul>

      {preview && (
        <Summary
          data={preview}
          threshold={draft.threshold}
          title={`최근 해결된 티켓 ${preview.limit}개를 채점했어요${preview.capped ? ' (미리 보기는 최대 300개까지 봐요)' : ''}`}
        />
      )}
      {!preview && lastRun && (
        <Summary data={lastRun} threshold={lastRun.threshold} title={`마지막 동기화 — ${new Date(lastRun.at).toLocaleString()}`} />
      )}
      {!preview && !lastRun && <p className="adm-help sb-empty">아직 모은 것이 없어요. “실제 티켓으로 시험” 을 눌러 티켓 점수를 확인해 보세요.</p>}

      {message && (
        <div className={message.ok ? 'adm-alert success' : 'adm-alert error'} role={message.ok ? 'status' : 'alert'}>
          {message.text}
        </div>
      )}
    </div>
  );
}
