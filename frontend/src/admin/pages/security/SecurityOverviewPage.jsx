import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, getErrorMessage } from '../../../lib/api';
import { SecurityHeader, formatWhen } from './SecurityTabs';

// ==========================================
// 관리자 > Security > Overview
//   구간별 전송 암호화 · 키 계층 · 무결성 · DB 이중화 · 시작 점검 결과
// ==========================================

const SEVERITY = {
  critical: { badge: 'adm-badge danger', label: '심각' },
  warning: { badge: 'adm-badge warning', label: '주의' },
  info: { badge: 'adm-badge neutral', label: '정보' },
};

const KEK_SOURCES = {
  command: '외부 명령 (HSM / Vault / OS 키체인)',
  file: '키 파일',
  env: '환경 변수',
  'legacy-file': "이전 버전의 master.key",
  'legacy-env': "이전 버전의 HAEGOM_MASTER_KEY",
  generated: '자동으로 만든 개발용 키',
};

const PURPOSES = [
  { key: 'data', label: '데이터 키', help: '열과 연결 비밀 값을 암호화해요. 교체하면 이미 있는 값을 뒤에서 다시 암호화해요.' },
  { key: 'integrity', label: '무결성 키', help: '보안 설정, 서비스 토큰, 감사 기록에 서명해요.' },
  { key: 'session', label: '세션 키', help: '로그인 쿠키에 서명해요. 교체해도 사람들은 로그인된 채로 있어요.' },
  { key: 'index', label: '검색 해시 키', help: '조회를 위해 사람 ID 와 토큰을 해시해요. 대신 KEK 를 교체해서 보호해요.' },
];

function LinkRow({ title, ok, detail, note }) {
  return (
    <li className="sec-link">
      <span className={ok === true ? 'sec-dot ok' : ok === false ? 'sec-dot bad' : 'sec-dot unknown'} aria-hidden="true" />
      <div className="sec-link-main">
        <strong>{title}</strong>
        <span>{detail}</span>
        {note && <span className="sec-note">{note}</span>}
      </div>
    </li>
  );
}

function TransportCard({ data }) {
  const web = data.web;
  const dbTls = data.database.tls || {};
  const insecureOutbound = data.transport.filter((t) => !t.error && !t.https);
  const blocked = data.transport.filter((t) => t.blocked);
  const webOk = web.serverTls || web.trustProxy ? true : false;
  return (
    <div className="adm-card">
      <div className="adm-card-header">
        <div>
          <h3 className="adm-card-title">전송 중 암호화</h3>
          <p className="adm-card-desc">직원 데이터가 지나는 모든 구간은 TLS 1.2 이상이어야 해요.</p>
        </div>
        <span className="adm-badge neutral">최소 {web.minVersion.replace('TLSv', 'TLS ')}</span>
      </div>
      <ul className="sec-links">
        <LinkRow
          title="브라우저 ↔ 해곰"
          ok={webOk}
          detail={
            web.serverTls
              ? `해곰이 HTTPS 로 제공${web.serverClientAuth ? ' · 리버스 프록시가 클라이언트 인증서를 내야 해요' : ''}`
              : web.trustProxy
                ? '해곰 앞의 리버스 프록시에서 TLS 가 끝나요'
                : '일반 HTTP — 해곰을 TLS 리버스 프록시 뒤에 두거나 TLS_CERT_FILE / TLS_KEY_FILE 을 설정하세요'
          }
          note={web.requestSecure ? '이 화면은 HTTPS 로 불러왔어요.' : '이 화면은 HTTPS 로 불러오지 않았어요.'}
        />
        <LinkRow
          title="해곰 ↔ PostgreSQL"
          ok={dbTls.ssl ? dbTls.mode === 'verify-full' || dbTls.mode === 'verify-ca' : data.database.connection.allLoopback ? null : false}
          detail={dbTls.ssl ? `${dbTls.version} · ${dbTls.cipher} · 인증서 확인: ${dbTls.mode}` : `암호화 안 됨${data.database.connection.allLoopback ? ' (이 서버의 데이터베이스)' : ''}`}
          note={data.database.connection.clientCert ? '해곰이 클라이언트 인증서로 로그인해요.' : null}
        />
        <LinkRow
          title="해곰 ↔ AI 모델과 연결한 시스템"
          ok={blocked.length ? false : insecureOutbound.length ? null : true}
          detail={
            insecureOutbound.length
              ? `일반 HTTP 연결 ${insecureOutbound.length}개: ${insecureOutbound.map((t) => t.name).join(', ')}`
              : '모든 연결이 HTTPS 를 써요'
          }
          note={blocked.length ? `${blocked.length}개가 HTTPS 정책으로 차단됨 — 네트워크 참고.` : null}
        />
      </ul>
    </div>
  );
}

function KeysCard({ keys, onRotated }) {
  const [busy, setBusy] = useState('');
  const [message, setMessage] = useState(null);

  async function rotate(purpose, label) {
    if (!window.confirm(`${label.toLowerCase()} 을(를) 교체할까요? 이미 있는 데이터는 계속 읽을 수 있고, 감사 기록에 남아요.`)) return;
    setBusy(purpose);
    setMessage(null);
    try {
      const res = await api.post(`/admin/security/keys/${purpose}/rotate`);
      onRotated(res.data.keys);
      setMessage({ ok: true, text: `${label} rotated.${purpose === 'data' ? ' 이미 있는 값을 뒤에서 다시 암호화하는 중이에요.' : ''}` });
    } catch (err) {
      setMessage({ ok: false, text: getErrorMessage(err, '키를 교체하지 못했어요.') });
    }
    setBusy('');
  }

  const source = keys.kekSource || {};
  return (
    <div className="adm-card">
      <div className="adm-card-header">
        <div>
          <h3 className="adm-card-title">암호화 키</h3>
          <p className="adm-card-desc">데이터 키는 감싼 형태로만 데이터베이스에 있어요. 푸는 키(KEK)는 데이터베이스에 들어가지 않아요.</p>
        </div>
      </div>
      <dl className="data-facts">
        <div>
          <dt>키 암호화 키 (KEK)</dt>
          <dd>
            {KEK_SOURCES[source.type] || source.type} <code>{keys.kekId}</code>
            {source.permissionProblem && <span className="data-warn-text"> · {source.permissionProblem}</span>}
          </dd>
        </div>
      </dl>
      <ul className="sec-keys">
        {PURPOSES.map((p) => {
          const info = keys.purposes[p.key];
          return (
            <li key={p.key}>
              <div className="sec-key-main">
                <strong>
                  {p.label} <span className="adm-badge neutral">v{info.activeVersion}</span>
                </strong>
                <span>{p.help}</span>
                <span className="sec-note">
                  사용 시작 {formatWhen(info.activeSince)}
                  {info.retired ? ` · 읽기용으로 보관한 이전 버전 ${info.retired}개` : ''}
                </span>
              </div>
              {info.rotatable && (
                <button type="button" className="adm-btn secondary small" onClick={() => rotate(p.key, p.label)} disabled={Boolean(busy)}>
                  {busy === p.key ? '교체하는 중…' : '교체'}
                </button>
              )}
            </li>
          );
        })}
      </ul>
      {message && <div className={message.ok ? 'adm-alert success' : 'adm-alert error'}>{message.text}</div>}
    </div>
  );
}

function IntegrityCard({ integrity, audit }) {
  const locked = integrity.tampered.length > 0;
  return (
    <div className="adm-card">
      <div className="adm-card-header">
        <div>
          <h3 className="adm-card-title">변조 감지</h3>
          <p className="adm-card-desc">보안 설정과 감사 기록에는 서명이 있어요. 데이터베이스에서 직접 바꾼 것은 감지해서 쓰지 않아요.</p>
        </div>
        <span className={locked || !audit.ok ? 'adm-badge danger' : 'adm-badge success'}>{locked || !audit.ok ? '확인 필요' : '정상'}</span>
      </div>
      {locked && (
        <div className="adm-alert error" role="alert">
          해곰 밖에서 바뀌어서 잠긴 것: <strong>{integrity.tampered.join(', ')}</strong>. 서버에서 다음을 실행하고 <code>node security/cli.js verify</code>, 값을 살펴본 뒤 정당한 변경일 때만 다시 봉인하세요.
        </div>
      )}
      <dl className="data-facts">
        <div>
          <dt>서명된 설정</dt>
          <dd>{integrity.protectedKeys.join(', ')}</dd>
        </div>
        <div>
          <dt>감사 기록 사슬</dt>
          <dd>
            {audit.error
              ? audit.error
              : audit.ok
                ? `최근 ${audit.checked}개 항목 확인함`
                : `다음 항목에서 끊김: ${audit.brokenIds.slice(0, 5).join(', ')} — 항목이 바뀌거나 지워졌어요`}{' '}
            <Link to="/admin/security/audit">감사 기록 열기</Link>
          </dd>
        </div>
      </dl>
    </div>
  );
}

function DatabaseCard({ database, node }) {
  const multi = database.hosts.length > 1;
  return (
    <div className="adm-card">
      <div className="adm-card-header">
        <div>
          <h3 className="adm-card-title">데이터베이스 이중화</h3>
          <p className="adm-card-desc">해곰은 주 서버에 쓰고, 대기 서버가 승격되면 자동으로 바꿔요.</p>
        </div>
        <span className={database.primary ? 'adm-badge success' : 'adm-badge warning'}>{database.primary ? '주 서버 연결됨' : '주 서버 없음'}</span>
      </div>
      <dl className="data-facts">
        <div>
          <dt>서버</dt>
          <dd>
            {database.hosts.map((h) => (
              <code key={h} className={database.current.startsWith(h) ? 'sec-host current' : 'sec-host'}>
                {h}
                {database.current.startsWith(h) ? ' · 기본' : ''}
              </code>
            ))}
            {!multi && <span className="adm-help"> 주소가 하나예요. 자동으로 넘어가게 하려면 DATABASE_HOSTS 나 가상 IP 를 쓰세요.</span>}
          </dd>
        </div>
        <div>
          <dt>서버 전환</dt>
          <dd>{database.failovers ? `이 서버가 시작된 뒤 ${database.failovers}회 · 마지막 ${formatWhen(database.lastFailoverAt)}` : '이 서버가 시작된 뒤 없음'}</dd>
        </div>
        <div>
          <dt>이 앱 서버</dt>
          <dd>
            <code>{node}</code>
          </dd>
        </div>
      </dl>
    </div>
  );
}

function FindingsCard({ preflight }) {
  const order = { critical: 0, warning: 1, info: 2 };
  const findings = [...preflight.findings].sort((a, b) => order[a.severity] - order[b.severity]);
  return (
    <div className="adm-card">
      <div className="adm-card-header">
        <div>
          <h3 className="adm-card-title">시작할 때 점검</h3>
          <p className="adm-card-desc">
            {preflight.strict ? '운영 모드: 심각한 항목이 남아 있으면 서버가 시작되지 않아요.' : '개발 모드: 주의로만 보여요. 운영 모드(NODE_ENV=production)에서는 심각한 항목이 있으면 시작되지 않아요.'}
          </p>
        </div>
        <span className={findings.some((f) => f.severity === 'critical') ? 'adm-badge danger' : findings.length ? 'adm-badge warning' : 'adm-badge success'}>
          {findings.length ? `${findings.length} to review` : '문제 없음'}
        </span>
      </div>
      {findings.length === 0 ? (
        <p className="adm-help">고칠 것이 없어요.</p>
      ) : (
        <ul className="sec-findings">
          {findings.map((f) => (
            <li key={f.id}>
              <span className={SEVERITY[f.severity].badge}>{SEVERITY[f.severity].label}</span>
              <div>
                <strong>{f.title}</strong>
                <span>{f.fix}</span>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export default function SecurityOverviewPage() {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let cancelled = false;
    api
      .get('/admin/security')
      .then((res) => !cancelled && setData(res.data))
      .catch((err) => !cancelled && setError(getErrorMessage(err, '보안 상태를 불러오지 못했어요.')));
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <div className="adm-page wide">
      <SecurityHeader>데이터가 오갈 때와 저장될 때 어떻게 보호되는지, 해곰 모르게 바뀐 것이 있는지.</SecurityHeader>
      {error && <div className="adm-alert error">{error}</div>}
      {!data && !error && <p className="adm-help">불러오는 중…</p>}
      {data && (
        <>
          <FindingsCard preflight={data.preflight} />
          <div className="adm-two-col data-cols">
            <div className="data-col">
              <TransportCard data={data} />
              <DatabaseCard database={data.database} node={data.node} />
            </div>
            <div className="data-col">
              <IntegrityCard integrity={data.integrity} audit={data.audit} />
              <KeysCard keys={data.keys} onRotated={(keys) => setData((prev) => ({ ...prev, keys }))} />
            </div>
          </div>
        </>
      )}
    </div>
  );
}
