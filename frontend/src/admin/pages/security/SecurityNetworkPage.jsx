import { useEffect, useState } from 'react';
import { api, getErrorMessage } from '../../../lib/api';
import { Toggle } from '../../components/ProviderEditor';
import { SecurityHeader } from './SecurityTabs';

// ==========================================
// 관리자 > Security > Network
//   외부 호출 HTTPS 강제 · 예외 호스트 · 접속 대상 허용 목록 · 다른 오리진(CORS) 허용
// ==========================================

const toText = (list) => (list || []).join('\n');
const toList = (text) =>
  String(text || '')
    .split(/[\n,]/)
    .map((s) => s.trim())
    .filter(Boolean);

function toForm(policy) {
  return {
    requireHttps: policy.transport.requireHttps,
    allowHttpHosts: toText(policy.transport.allowHttpHosts),
    egressMode: policy.egress.mode,
    allowedHosts: toText(policy.egress.allowedHosts),
    allowedOrigins: toText(policy.cors.allowedOrigins),
  };
}

export default function SecurityNetworkPage() {
  const [policy, setPolicy] = useState(null);
  const [transport, setTransport] = useState([]);
  const [form, setForm] = useState(null);
  const [error, setError] = useState('');
  const [message, setMessage] = useState(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    Promise.all([api.get('/admin/security/policy'), api.get('/admin/security')])
      .then(([p, overview]) => {
        setPolicy(p.data.policy);
        setForm(toForm(p.data.policy));
        setTransport(overview.data.transport);
      })
      .catch((err) => setError(getErrorMessage(err, '네트워크 정책을 불러오지 못했어요.')));
  }, []);

  const set = (key, value) => {
    setForm((prev) => ({ ...prev, [key]: value }));
    setMessage(null);
  };
  const dirty = policy && form && JSON.stringify(form) !== JSON.stringify(toForm(policy));

  async function save(event) {
    event.preventDefault();
    setBusy(true);
    setMessage(null);
    try {
      const res = await api.put('/admin/security/policy', {
        transport: { requireHttps: form.requireHttps, allowHttpHosts: toList(form.allowHttpHosts) },
        egress: { mode: form.egressMode, allowedHosts: toList(form.allowedHosts) },
        cors: { allowedOrigins: toList(form.allowedOrigins) },
      });
      setPolicy(res.data.policy);
      setForm(toForm(res.data.policy));
      setTransport(res.data.transport);
      setMessage({ ok: true, text: '저장했어요. 모든 앱 서버에 몇 초 안에 적용돼요.' });
    } catch (err) {
      setMessage({ ok: false, text: getErrorMessage(err, '정책을 저장하지 못했어요.') });
    }
    setBusy(false);
  }

  return (
    <div className="adm-page wide">
      <SecurityHeader>해곰이 데이터를 보낼 수 있는 곳과, 해곰 밖의 브라우저 중 API 를 부를 수 있는 곳.</SecurityHeader>
      {error && <div className="adm-alert error">{error}</div>}
      {!form && !error && <p className="adm-help">불러오는 중…</p>}
      {form && (
        <form className="sec-stack" onSubmit={save}>
          <div className="adm-card">
            <div className="adm-card-header">
              <div>
                <h3 className="adm-card-title">암호화된 연결만</h3>
                <p className="adm-card-desc">AI 모델 서버와 연결한 모든 시스템에 적용돼요. 연결을 저장할 때와 부를 때마다 확인해요.</p>
              </div>
            </div>
            <Toggle
              id="require-https"
              checked={form.requireHttps}
              onChange={(v) => set('requireHttps', v)}
              label="HTTPS 필수 (TLS 1.2 이상)"
              description="아래에 적힌 호스트가 아니면 일반 http:// 주소는 거절해요."
            />
            <div className="adm-field">
              <label className="adm-label" htmlFor="http-hosts">
                일반 HTTP 예외
              </label>
              <textarea id="http-hosts" className="adm-input adm-textarea mono" rows={3} value={form.allowHttpHosts} onChange={(e) => set('allowHttpHosts', e.target.value)} placeholder={'localhost\n127.0.0.1'} />
              <p className="adm-help">한 줄에 하나: 호스트 이름, IP 주소 또는 *.domain. 같은 컴퓨터의 서비스에만 쓰세요. 다른 서버는 앞에 TLS 를 두세요.</p>
            </div>

            <div className="adm-table-wrap">
              <table className="adm-table">
                <thead>
                  <tr>
                    <th>연결</th>
                    <th>주소</th>
                    <th>TLS</th>
                  </tr>
                </thead>
                <tbody>
                  {transport
                    .filter((t) => !t.error)
                    .map((t) => (
                      <tr key={`${t.kind}-${t.id}`}>
                        <td>
                          {t.name}
                          <span className="adm-table-sub">{t.kind === 'model' ? 'AI 모델 서버' : '연결'}</span>
                        </td>
                        <td>
                          <code>{t.url || '—'}</code>
                        </td>
                        <td>
                          {t.blocked ? (
                            <span className="adm-badge danger">차단 — 일반 HTTP</span>
                          ) : t.https ? (
                            <span className="adm-badge success">HTTPS{t.customCa ? ' · 사내 CA' : ''}{t.clientCert ? ' · 클라이언트 인증서' : ''}</span>
                          ) : (
                            <span className="adm-badge warning">일반 HTTP (예외)</span>
                          )}
                        </td>
                      </tr>
                    ))}
                </tbody>
              </table>
            </div>
          </div>

          <div className="adm-card">
            <div className="adm-card-header">
              <div>
                <h3 className="adm-card-title">밖으로 나가는 곳</h3>
                <p className="adm-card-desc">앱 서버가 연결할 수 있는 곳을 제한해서, 서버가 뚫리거나 도구 설정이 악의적이어도 아무 주소로나 데이터를 보낼 수 없게 해요. 클라우드 메타데이터와 link-local 주소는 항상 막아요.</p>
              </div>
            </div>
            <div className="int-filter" role="group" aria-label="나가는 방식">
              {[
                ['open', '어디든'],
                ['allowlist', '아래 목록만'],
              ].map(([value, label]) => (
                <button key={value} type="button" className={form.egressMode === value ? 'int-filter-btn active' : 'int-filter-btn'} aria-pressed={form.egressMode === value} onClick={() => set('egressMode', value)}>
                  {label}
                </button>
              ))}
            </div>
            <div className="adm-field sec-gap">
              <label className="adm-label" htmlFor="egress-hosts">
                허용한 곳
              </label>
              <textarea
                id="egress-hosts"
                className="adm-input adm-textarea mono"
                rows={4}
                value={form.allowedHosts}
                onChange={(e) => set('allowedHosts', e.target.value)}
                placeholder={'*.service-now.com\nllm.corp.local\n10.20.0.0/16'}
              />
              <p className="adm-help">호스트 이름, *.domain 패턴, IP 주소 또는 CIDR 범위. 서버의 방화벽 규칙이 같은 장치의 두 번째 방어선이에요.</p>
            </div>
          </div>

          <div className="adm-card">
            <div className="adm-card-header">
              <div>
                <h3 className="adm-card-title">다른 사이트의 브라우저</h3>
                <p className="adm-card-desc">ServiceNow 양식 스크립트가 브라우저에서 해곰을 직접 부를 때만 필요해요. 서비스 토큰으로 서버끼리 부르는 경우에는 필요 없어요.</p>
              </div>
            </div>
            <div className="adm-field">
              <label className="adm-label" htmlFor="origins">
                허용한 출처
              </label>
              <textarea id="origins" className="adm-input adm-textarea mono" rows={3} value={form.allowedOrigins} onChange={(e) => set('allowedOrigins', e.target.value)} placeholder="https://yourcompany.service-now.com" />
              <p className="adm-help">https:// 출처만, 한 줄에 하나. 해곰은 와일드카드로 답하지 않아요.</p>
            </div>
          </div>

          <div className="sec-savebar">
            {message && <div className={message.ok ? 'adm-alert success' : 'adm-alert error'}>{message.text}</div>}
            <button type="submit" className="adm-btn primary" disabled={!dirty || busy}>
              {busy ? '저장하는 중…' : '네트워크 정책 저장'}
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
