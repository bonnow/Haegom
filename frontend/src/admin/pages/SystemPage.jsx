import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, getErrorMessage } from '../../lib/api';

// ==========================================
// 관리자 > System (/admin/system)
//   "지금 무엇이 살아 있고, 무엇을 껐다 켤 수 있는가" 한 화면.
//   버튼이 없는 자리는 비워 두지 않고 왜 못 하는지 적는다 — 그래야 터미널로 가지 않는다.
// ==========================================
const REFRESH_MS = 15000;

const STATE_LABEL = {
  ok: '실행 중',
  warn: '확인 필요',
  down: '내려감',
  off: '꺼짐',
  unknown: '알 수 없음',
};

const OP_LABEL = { start: '시작', stop: '중지', restart: '다시 시작' };

function StateDot({ state }) {
  return (
    <span className={`sys-dot sys-${state}`} title={STATE_LABEL[state] || state} aria-label={STATE_LABEL[state] || state}>
      ●
    </span>
  );
}

function Component({ item, unitOps, busy, onUnit }) {
  const [open, setOpen] = useState(false);
  // 감독자가 이 서비스에 허용한 동작만 (설정에서 database 는 restart 만, 하는 식)
  const ops = unitOps.filter((op) => !item.allow || item.allow.includes(op));
  const controllable = item.controllable && ops.length > 0;

  return (
    <li className={`sys-row sys-row-${item.state}`}>
      <div className="sys-row-main">
        <StateDot state={item.state} />
        <div className="sys-row-text">
          <button type="button" className="sys-row-name" onClick={() => setOpen((v) => !v)} aria-expanded={open}>
            {item.label}
            {item.detail && item.detail.length > 0 && <span className="sys-caret">{open ? '▾' : '▸'}</span>}
          </button>
          <span className="sys-row-summary">{item.summary}</span>
        </div>
        <div className="sys-row-actions">
          {item.link && (
            <Link className="adm-link" to={item.link}>
              설정 →
            </Link>
          )}
          {controllable &&
            ops.map((op) => (
              <button
                key={op}
                type="button"
                className="adm-btn secondary small"
                disabled={busy}
                onClick={() => onUnit(item.unit, op, item.label)}
              >
                {OP_LABEL[op]}
              </button>
            ))}
        </div>
      </div>

      {open && item.detail && item.detail.length > 0 && (
        <dl className="sys-detail">
          {item.detail.map(([label, value]) => (
            <div key={label + value}>
              <dt>{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
      )}
    </li>
  );
}

export default function SystemPage() {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [note, setNote] = useState(null);
  const [busy, setBusy] = useState(false);
  const [restarting, setRestarting] = useState(false);
  const mounted = useRef(true);

  const load = useCallback((quiet) => {
    return api
      .get('/admin/system')
      .then((res) => {
        if (!mounted.current) return;
        setData(res.data);
        setError('');
        setRestarting(false);
      })
      .catch((err) => {
        if (!mounted.current) return;
        // 재시작 중에는 못 붙는 게 정상이다 — 소리내지 않는다
        if (!quiet) setError(getErrorMessage(err, '시스템 상태를 읽지 못했어요.'));
      });
  }, []);

  useEffect(() => {
    mounted.current = true;
    load();
    const timer = setInterval(() => load(true), REFRESH_MS);
    return () => {
      mounted.current = false;
      clearInterval(timer);
    };
  }, [load]);

  // 재시작을 누르면 서버가 잠깐 사라진다 — 다시 붙을 때까지 짧은 간격으로 두드린다
  useEffect(() => {
    if (!restarting) return undefined;
    const timer = setInterval(() => load(true), 2000);
    return () => clearInterval(timer);
  }, [restarting, load]);

  const runAction = async (action) => {
    if (action.confirm && !window.confirm(action.confirm)) return;
    setBusy(true);
    setNote(null);
    try {
      const res = await api.post(`/admin/system/actions/${encodeURIComponent(action.id)}`);
      setNote({ kind: 'ok', text: res.data.message });
      if (res.data.restarting) setRestarting(true);
      else await load();
    } catch (err) {
      setNote({ kind: 'error', text: getErrorMessage(err, '하지 못했어요.') });
    } finally {
      setBusy(false);
    }
  };

  const runUnit = async (unit, op, label) => {
    if (op !== 'start' && !window.confirm(`${label} 을(를) ${OP_LABEL[op]} 할까요? 내려가 있는 동안 이것을 쓰는 것은 모두 실패해요.`)) return;
    setBusy(true);
    setNote(null);
    try {
      const res = await api.post(`/admin/system/units/${encodeURIComponent(unit)}/${encodeURIComponent(op)}`);
      setNote({ kind: 'ok', text: res.data.message });
      await load();
    } catch (err) {
      setNote({ kind: 'error', text: getErrorMessage(err, '하지 못했어요.') });
    } finally {
      setBusy(false);
    }
  };

  if (error && !data) {
    return (
      <div className="adm-page wide">
        <div className="adm-alert error">{error}</div>
      </div>
    );
  }
  if (!data) {
    return (
      <div className="adm-page wide">
        <p className="adm-help">불러오는 중…</p>
      </div>
    );
  }

  const unhealthy = data.components.filter((c) => c.state === 'down').length;
  const unitOps = data.supervisor.connected ? data.unitOps : [];

  return (
    <div className="adm-page wide sys-page">
      <header className="adm-page-header">
        <div>
          <h2 className="adm-page-title">상태 · 켜고 끄기</h2>
          <p className="adm-page-desc">
            무엇이 돌아가고 있는지, 그리고 터미널 없이 켜고 끌 수 있는 것. 확인 간격: {REFRESH_MS / 1000} 초.
          </p>
        </div>
        <div className="sys-header-side">
          <span className="adm-help">마지막 확인 {new Date(data.checkedAt).toLocaleTimeString('ko-KR')}</span>
          <button type="button" className="adm-btn secondary" disabled={busy} onClick={() => load()}>
            지금 확인
          </button>
        </div>
      </header>

      {restarting && <div className="adm-alert warning">해곰이 다시 시작하는 중이에요. 이 화면은 저절로 돌아와요.</div>}
      {note && <div className={note.kind === 'ok' ? 'adm-alert success' : 'adm-alert error'}>{note.text}</div>}
      {unhealthy > 0 && !restarting && (
        <div className="adm-alert error">
          구성 요소 {unhealthy}개가 내려가 있어요. 아래에서 빨갛게 표시된 것을 열어 보세요. 무엇이 실패했는지 나와 있어요.
        </div>
      )}

      {data.supervisor.connected && data.supervisor.console && (
        <div className="adm-alert info sys-rescue">
          <strong>해곰 자체가 내려가면</strong>이 화면도 함께 내려가요. 관리 프로세스가 비상용 화면을 여기에 따로 띄워 둬요:{' '}
          <code>{data.supervisor.console}</code> — 상태와 시작/중지 버튼만 있고, 데이터베이스나 빌드가 필요 없어요. 서버 자체에서만 열리니 서버에서 직접 또는 SSH 터널로 접속하세요. 나중에 찾지 말고 지금 적어 두세요.
        </div>
      )}

      {data.groups.map((group) => (
        <section key={group.id} className="adm-card sys-group">
          <div className="adm-card-header">
            <div>
              <h3 className="adm-card-title">{group.label}</h3>
              <p className="adm-card-desc">{group.description}</p>
            </div>
          </div>
          <ul className="sys-list">
            {data.components
              .filter((c) => c.group === group.id)
              .map((item) => (
                <Component key={item.id} item={item} unitOps={unitOps} busy={busy} onUnit={runUnit} />
              ))}
          </ul>
        </section>
      ))}

      {!data.supervisor.connected && (
        <div className="adm-card sys-group">
          <div className="adm-card-header">
            <div>
              <h3 className="adm-card-title">다른 서비스 시작과 중지</h3>
              <p className="adm-card-desc">
                해곰은 일부러 권한을 거의 없이 실행돼서 PostgreSQL 이나 모델 서버를 직접 멈출 수 없어요. 작은 보조 프로세스(관리 프로세스)가 대신 하고, 설정에 적힌 서비스만 다뤄요.
              </p>
            </div>
          </div>
          <div className="adm-empty">
            <strong>이 서버에 관리 프로세스가 없어요</strong>
            <span>{data.supervisor.why}</span>
            <span className="adm-help">
              여기서 설치하세요: <code>deploy/supervisor/</code> — 참고: <code>docs/operations.md</code>. 없어도 이 화면의 다른 기능은 모두 동작하고, 다른 서비스의 시작 / 중지 / 다시 시작 버튼만 없어요. 관리 프로세스가 있으면 해곰이 내려가도 동작하는 비상용 화면도 생겨요.
            </span>
          </div>
        </div>
      )}

      <section className="adm-card sys-group">
        <div className="adm-card-header">
          <div>
            <h3 className="adm-card-title">유지 관리</h3>
            <p className="adm-card-desc">
              “껐다 켜면 되는” 문제는 대부분 앞의 몇 가지로 해결돼요. 이 프로세스 밖의 것은 바꾸지 않아요.
            </p>
          </div>
        </div>
        <ul className="sys-actions">
          {data.actions.map((action) => (
            <li key={action.id} className={action.tier === 'self' ? 'sys-action sys-action-self' : 'sys-action'}>
              <div className="sys-action-text">
                <strong>{action.label}</strong>
                <span>{action.description}</span>
                {!action.available && action.why && <span className="sys-action-why">{action.why}</span>}
              </div>
              <button
                type="button"
                className={action.danger ? 'adm-btn danger' : 'adm-btn secondary'}
                disabled={busy || !action.available}
                onClick={() => runAction(action)}
              >
                {action.label}
              </button>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
