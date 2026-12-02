import { useEffect, useMemo, useState } from 'react';
import { api, getErrorMessage } from '../../../lib/api';
import { formatNumber } from '../../components/llm/llmFormat';
import { SecurityHeader, formatWhen } from './SecurityTabs';

// ==========================================
// 관리자 > Security > Encryption
//   컬럼 암호화: 개인정보·자격증명은 항상 암호화(잠김), 본문·운영 기록은 관리자가 선택
// ==========================================

const CLASS_ORDER = ['credential', 'pii', 'content', 'operational'];
const CLASS_HELP = {
  credential: '항상 암호화해요.',
  pii: '항상 암호화해요. 소유자 ID 는 키를 쓴 해시로 저장해서 로그인한 사람의 기록을 찾을 수 있어요.',
  content: '기본으로 켜져 있어요. 다른 장치(예: 암호화된 디스크와 엄격한 DB 접근 관리)가 있을 때만 끄세요.',
  operational: '기본으로 꺼져 있어요. 오류 메시지나 단계 기록에 고객 데이터가 들어갈 수 있으면 켜세요.',
};

function Coverage({ status, enabled, immutable }) {
  if (!status) return <span className="adm-help">—</span>;
  if (status.error) return <span className="adm-help">세지 못함 ({status.error})</span>;
  if (!status.total) return <span className="adm-help">아직 데이터 없음</span>;
  const share = Math.round((status.encrypted / status.total) * 100);
  // 감사 로그는 체인 MAC 때문에 다시 암호화하지 않는다 (이전 키도 계속 보관)
  const done = enabled ? (immutable ? status.encrypted === status.total : status.currentKey === status.total) : status.encrypted === 0;
  return (
    <span className="sec-coverage">
      <span className={`sec-meter${done ? ' done' : ''}`} aria-hidden="true">
        <span style={{ width: `${share}%` }} />
      </span>
      <span className="adm-help">
        {formatNumber(status.encrypted)} / {formatNumber(status.total)} 암호화됨
        {enabled && !immutable && status.encrypted > status.currentKey ? ` · ${formatNumber(status.encrypted - status.currentKey)} on an older key` : ''}
      </span>
    </span>
  );
}

export default function SecurityEncryptionPage() {
  const [data, setData] = useState(null);
  const [draft, setDraft] = useState({});
  const [error, setError] = useState('');
  const [message, setMessage] = useState(null);
  const [busy, setBusy] = useState('');

  function load() {
    return api
      .get('/admin/security/encryption')
      .then((res) => {
        setData(res.data);
        setDraft(Object.fromEntries(res.data.columns.map((c) => [c.id, c.enabled])));
      })
      .catch((err) => setError(getErrorMessage(err, '암호화 설정을 불러오지 못했어요.')));
  }

  useEffect(() => {
    load();
  }, []);

  const groups = useMemo(() => {
    if (!data) return [];
    return CLASS_ORDER.map((cls) => ({ cls, info: data.classes[cls], columns: data.columns.filter((c) => c.class === cls) })).filter((g) => g.columns.length);
  }, [data]);

  const changes = data ? data.columns.filter((c) => !c.mandatory && draft[c.id] !== c.enabled) : [];
  const turningOff = changes.filter((c) => !draft[c.id]);

  async function save() {
    if (turningOff.length && !window.confirm(`${turningOff.map((c) => c.label).join(', ')} 을(를) 암호화하지 않고 저장할까요? 이미 있는 값은 데이터베이스에서 복호화돼요.`)) return;
    setBusy('save');
    setMessage(null);
    try {
      await api.put('/admin/security/encryption', { columns: Object.fromEntries(changes.map((c) => [c.id, draft[c.id]])) });
      setMessage({ ok: true, text: '저장했어요. 이미 있는 행은 뒤에서 바꾸는 중이고, 이 화면에서 진행 상황을 볼 수 있어요.' });
      setTimeout(load, 2500);
    } catch (err) {
      setMessage({ ok: false, text: getErrorMessage(err, '저장하지 못했어요.') });
    }
    setBusy('');
  }

  async function runNow() {
    setBusy('run');
    setMessage(null);
    try {
      await api.post('/admin/security/encryption/run');
      await load();
      setMessage({ ok: true, text: '끝났어요. 모든 열이 설정과 맞아요.' });
    } catch (err) {
      setMessage({ ok: false, text: getErrorMessage(err, '실행하지 못했어요.') });
    }
    setBusy('');
  }

  const last = data && data.maintenance.last;

  return (
    <div className="adm-page wide">
      <SecurityHeader>데이터베이스에서 어떤 데이터를 암호화할지 고르세요. 값은 해곰을 떠나기 전에 AES-256-GCM 으로 암호화돼서, 데이터베이스 파일·백업·복제본에는 암호문만 있어요.</SecurityHeader>
      {error && <div className="adm-alert error">{error}</div>}
      {!data && !error && <p className="adm-help">불러오는 중…</p>}
      {data && (
        <>
          <div className="adm-card">
            <div className="adm-card-header">
              <div>
                <h3 className="adm-card-title">설정 안에서 항상 암호화</h3>
                <p className="adm-card-desc">설정에 들어 있는 값이라 끌 수 없어요.</p>
              </div>
            </div>
            <ul className="sec-doc-fields">
              {data.documentFields.map((f) => (
                <li key={f.id}>
                  <span className="adm-badge success">암호화</span>
                  <div>
                    <strong>{f.label}</strong>
                    <span>{f.description}</span>
                  </div>
                </li>
              ))}
              <li>
                <span className="adm-badge success">해시</span>
                <div>
                  <strong>관리자 계정 비밀번호</strong>
                  <span>임의의 솔트와 scrypt — 읽을 수 있는 형태로는 저장하지 않아요.</span>
                </div>
              </li>
            </ul>
          </div>

          {groups.map((group) => (
            <div className="adm-card" key={group.cls}>
              <div className="adm-card-header">
                <div>
                  <h3 className="adm-card-title">{group.info.label}</h3>
                  <p className="adm-card-desc">{CLASS_HELP[group.cls]}</p>
                </div>
              </div>
              <div className="adm-table-wrap">
                <table className="adm-table sec-columns">
                  <thead>
                    <tr>
                      <th>데이터</th>
                      <th>저장 위치</th>
                      <th>이미 있는 행</th>
                      <th className="adm-table-actions">암호화</th>
                    </tr>
                  </thead>
                  <tbody>
                    {group.columns.map((c) => (
                      <tr key={c.id} className={draft[c.id] !== c.enabled ? 'selected' : undefined}>
                        <td>
                          <strong>{c.label}</strong>
                          <span className="adm-table-sub">{c.description}</span>
                        </td>
                        <td>
                          <code>
                            {c.table}.{c.column}
                          </code>
                          <span className="adm-table-sub">{c.method === 'keyed-hash' ? '키를 쓴 해시 (HMAC-SHA-256)' : 'AES-256-GCM'}</span>
                        </td>
                        <td>
                          <Coverage status={c.status} enabled={c.enabled} immutable={c.immutable} />
                        </td>
                        <td className="adm-table-actions">
                          {c.mandatory ? (
                            <span className="adm-badge neutral" title="개인 정보와 인증 정보에는 필수">
                              🔒 필수
                            </span>
                          ) : (
                            <label className="adm-toggle sec-inline-toggle" htmlFor={`enc-${c.id}`}>
                              <input id={`enc-${c.id}`} type="checkbox" checked={Boolean(draft[c.id])} onChange={(e) => setDraft((prev) => ({ ...prev, [c.id]: e.target.checked }))} />
                              <span className="adm-toggle-track" aria-hidden="true">
                                <span className="adm-toggle-thumb" />
                              </span>
                              <span className="sec-sr">암호화 {c.label}</span>
                            </label>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          ))}

          <div className="adm-card sec-sticky">
            <div className="adm-card-header">
              <div>
                <h3 className="adm-card-title">적용</h3>
                <p className="adm-card-desc">
                  {last
                    ? `마지막 자동 실행 ${formatWhen(last.finishedAt || last.startedAt)}${last.incomplete ? ' (다음 실행에서 계속)' : ''}${last.errors ? ` · ${last.errors} rows could not be read` : ''}.`
                    : '자동 작업은 시작 1분 뒤와 6시간마다 실행돼요.'}
                </p>
              </div>
              <div className="data-actions">
                <button type="button" className="adm-btn ghost" onClick={runNow} disabled={Boolean(busy)}>
                  {busy === 'run' ? '행을 바꾸는 중…' : '이미 있는 행 지금 바꾸기'}
                </button>
                <button type="button" className="adm-btn primary" onClick={save} disabled={!changes.length || Boolean(busy)}>
                  {busy === 'save' ? '저장하는 중…' : changes.length ? `변경 ${changes.length}개 저장` : '저장'}
                </button>
              </div>
            </div>
            {turningOff.length > 0 && (
              <div className="adm-alert warning">다음의 암호화를 끄면: {turningOff.map((c) => c.label).join(', ')} 데이터베이스에 접근할 수 있는 누구나 그 데이터를 읽을 수 있어요.</div>
            )}
            {message && <div className={message.ok ? 'adm-alert success' : 'adm-alert error'}>{message.text}</div>}
            {last && last.notes && last.notes.length > 0 && (
              <ul className="data-notes">
                {last.notes.slice(0, 5).map((n, i) => (
                  <li key={i}>{n}</li>
                ))}
              </ul>
            )}
          </div>
        </>
      )}
    </div>
  );
}
