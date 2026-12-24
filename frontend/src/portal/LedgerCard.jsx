import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, getErrorMessage } from '../lib/api';

// ==========================================
// 홈 › 챙김 장부 (backend/agent/ledger.js)
//   사장님이 하나씩 적지 않는다 — 해곰이 메일을 훑어보고 채운다: 답장 빠뜨린 메일, 보내기로 하고 안 보낸 것, 만기, 세금 기한.
//   사장님이 하는 것은 확인하고 단추를 누르는 것뿐이다.
//     · 앞 단추(답장 초안 쓰기 등) — 그 말이 대화로 간다 (onSend) 또는 입력 칸에 채워진다 (onFill). 보내기 전에는 늘 확인을 거친다.
//     · 했어요 — 장부에서 내린다.  · × — 챙기지 않는다 (다시 올라오지 않는다).
//   처음 한 번만: 메일 연결, 사업자 질문 세 개 (관리자에게만 묻는다).
// ==========================================
const SHOW = 6;

function agoText(iso) {
  if (!iso) return '';
  const mins = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000));
  if (mins < 2) return '방금';
  if (mins < 60) return `${mins}분 전에`;
  if (mins < 60 * 24) return `${Math.round(mins / 60)}시간 전에`;
  return `${Math.round(mins / 60 / 24)}일 전에`;
}

function Choice({ label, value, options, onChange }) {
  return (
    <div className="ledger-q" role="group" aria-label={label}>
      <span className="ledger-q-label">{label}</span>
      {options.map((o) => (
        <button key={String(o.value)} type="button" className={`ledger-pick${value === o.value ? ' on' : ''}`} aria-pressed={value === o.value} onClick={() => onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

function BusinessQuestions({ business, onSaved, onClose }) {
  const [type, setType] = useState(business.type);
  const [staff, setStaff] = useState(business.staff);
  const [vat, setVat] = useState(business.vat);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const ready = type && staff !== null && (type === 'corp' || vat);

  async function save() {
    setSaving(true);
    setError('');
    try {
      const res = await api.put('/agent/ledger/business', { type, staff, vat: type === 'corp' ? 'general' : vat });
      onSaved(res.data);
    } catch (err) {
      setError(getErrorMessage(err, '저장하지 못했어요.'));
    }
    setSaving(false);
  }

  return (
    <div className="ledger-setup">
      <p className="ledger-setup-title">세 가지만 알려 주시면 우리 회사에 해당하는 세금 기한만 골라 알려 드려요.</p>
      <Choice label="사업자" value={type} onChange={setType} options={[{ value: 'sole', label: '개인사업자' }, { value: 'corp', label: '법인' }]} />
      <Choice label="직원" value={staff} onChange={setStaff} options={[{ value: true, label: '있어요' }, { value: false, label: '없어요' }]} />
      {type !== 'corp' && <Choice label="부가세" value={vat} onChange={setVat} options={[{ value: 'general', label: '일반과세' }, { value: 'simple', label: '간이과세' }]} />}
      <div className="ledger-setup-actions">
        <button type="button" className="ledger-do" onClick={save} disabled={!ready || saving}>
          {saving ? '저장하는 중…' : '저장'}
        </button>
        {onClose && (
          <button type="button" className="ledger-link" onClick={onClose}>
            닫기
          </button>
        )}
      </div>
      {error && (
        <p className="ledger-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

export default function LedgerCard({ onSend, onFill }) {
  const [data, setData] = useState(null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [all, setAll] = useState(false);
  const [editBusiness, setEditBusiness] = useState(false);
  const [undo, setUndo] = useState(null); // 방금 내린 것 — 잘못 눌렀을 때 되돌린다

  const load = useCallback(() => {
    api
      .get('/agent/ledger')
      .then((res) => setData(res.data))
      .catch(() => {});
  }, []);
  useEffect(load, [load]);

  if (!data) return null;
  const { items, mail, business } = data;
  const askBusiness = Boolean(business && !business.answered);
  // 메일도 없고 물어볼 것도 없고 챙길 일도 없으면 자리를 차지하지 않는다
  if (!items.length && mail.connected && !askBusiness && !data.scannedAt) return null;

  async function call(tag, fn, fallback) {
    setBusy(tag);
    setError('');
    try {
      const res = await fn();
      setData(res.data);
      return true;
    } catch (err) {
      setError(getErrorMessage(err, fallback));
      return false;
    } finally {
      setBusy('');
    }
  }

  async function close(item, action) {
    const ok = await call(item.id, () => api.post(`/agent/ledger/items/${item.id}`, { action }), '처리하지 못했어요.');
    if (ok) setUndo({ id: item.id, title: item.title, action });
  }

  const shown = all ? items : items.slice(0, SHOW);

  return (
    <section className="ledger-card" aria-label="챙김 장부">
      <header className="ledger-head">
        <h2>
          챙김 장부 {items.length > 0 && <span className="ledger-count">{items.length}</span>}
        </h2>
        <span className="ledger-scanned">
          {data.scannedAt ? `${agoText(data.scannedAt)} 훑어봤어요` : mail.connected ? '아직 훑어보지 않았어요' : ''}
          {mail.connected && (
            <button type="button" className="ledger-link" onClick={() => call('scan', () => api.post('/agent/ledger/scan'), '훑어보지 못했어요.')} disabled={Boolean(busy)}>
              {busy === 'scan' ? '훑어보는 중…' : '지금 훑어보기'}
            </button>
          )}
        </span>
      </header>

      {!mail.connected && (
        <p className="ledger-hint">
          메일을 연결하면 답장 빠뜨린 메일, 보내기로 하고 안 보낸 것, 갱신 · 결제 날짜를 해곰이 알아서 찾아 둬요. <Link to="/account?tab=mail">메일 연결하기</Link>
        </p>
      )}
      {mail.connected && mail.failed && <p className="ledger-hint warn">지난번에는 메일을 읽지 못했어요. 메일 연결을 확인해 주세요. <Link to="/account?tab=mail">메일 연결 보기</Link></p>}
      {mail.connected && !mail.failed && mail.noSentBox && <p className="ledger-hint warn">보낸편지함을 찾지 못해서, 답장했는지와 약속을 지켰는지는 아직 알 수 없어요. 만기만 챙기고 있어요.</p>}

      {(askBusiness || editBusiness) && (
        <BusinessQuestions
          business={business}
          onSaved={(next) => {
            setData(next);
            setEditBusiness(false);
          }}
          onClose={editBusiness && !askBusiness ? () => setEditBusiness(false) : null}
        />
      )}

      {items.length > 0 ? (
        <ul className="ledger-list">
          {shown.map((item) => (
            <li key={item.id} className={`ledger-item tone-${item.tone}`}>
              <div className="ledger-what">
                <span className="ledger-kind">{item.kindName}</span>
                <span className="ledger-title">{item.title}</span>
                {item.when && <span className="ledger-when">{item.when}</span>}
                {item.detail && <span className="ledger-detail">{item.detail}</span>}
              </div>
              <div className="ledger-actions">
                {item.button && item.prompt && (
                  <button type="button" className="ledger-do" onClick={() => (item.fill ? onFill(item.prompt) : onSend(item.prompt))} disabled={Boolean(busy)}>
                    {item.button}
                  </button>
                )}
                <button type="button" className="ledger-done" onClick={() => close(item, 'done')} disabled={Boolean(busy)}>
                  했어요
                </button>
                <button type="button" className="ledger-skip" onClick={() => close(item, 'dismiss')} disabled={Boolean(busy)} aria-label={`${item.title} — 챙기지 않을래요`} title="챙기지 않을래요 (다시 올라오지 않아요)">
                  ×
                </button>
              </div>
            </li>
          ))}
        </ul>
      ) : (
        mail.connected && data.scannedAt && <p className="ledger-empty">지금은 챙길 일이 없어요.</p>
      )}

      {items.length > SHOW && (
        <button type="button" className="ledger-link" onClick={() => setAll(!all)}>
          {all ? '접기' : `${items.length - SHOW}개 더 보기`}
        </button>
      )}

      {undo && (
        <p className="ledger-undo">
          ‘{undo.title}’ {undo.action === 'done' ? '을(를) 내렸어요.' : '은(는) 이제 챙기지 않아요.'}{' '}
          <button
            type="button"
            className="ledger-link"
            onClick={async () => {
              const ok = await call(undo.id, () => api.post(`/agent/ledger/items/${undo.id}`, { action: 'reopen' }), '되돌리지 못했어요.');
              if (ok) setUndo(null);
            }}
          >
            되돌리기
          </button>
        </p>
      )}
      {error && (
        <p className="ledger-error" role="alert">
          {error}
        </p>
      )}

      <footer className="ledger-foot">
        {mail.canSend && (
          <label className="ledger-toggle">
            <input type="checkbox" checked={data.remindByMail} onChange={(e) => call('mail', () => api.put('/agent/ledger/settings', { remindByMail: e.target.checked }), '바꾸지 못했어요.')} />
            출근 날 아침에 내 메일로도 알려 주기
          </label>
        )}
        {business && business.answered && !editBusiness && (
          <button type="button" className="ledger-link" onClick={() => setEditBusiness(true)}>
            사업자 정보 고치기
          </button>
        )}
        <span className="ledger-tip">카톡 · 전화로 한 약속은 해곰이 볼 수 없어요. “금요일까지 견적서 보내기로 했어” 처럼 말해 주면 적어 둘게요.</span>
      </footer>
    </section>
  );
}
