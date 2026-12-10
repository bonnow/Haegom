import { useEffect, useState } from 'react';
import { api, getErrorMessage } from '../../lib/api';

// ==========================================
// 회사 메일 방식 — 세 갈래 중 하나를 먼저 고르고, 고른 것에 맞는 칸만 채운다 (backend/easy/mailSetup.js)
//   여기서 정하는 것은 "직원에게 어떤 연결 화면을 보여 줄지" 다. 연결 자체는 직원이 내 계정에서 각자 한다.
// ==========================================
const BRANCHES = [
  { id: 'workspace', title: '회사 계정으로 로그인해요', desc: 'Google Workspace · Microsoft 365 · 네이버웍스를 써요', result: '직원은 로그인 버튼 하나로 메일과 일정이 연결돼요.' },
  { id: 'company', title: '회사 메일이 따로 있어요', desc: '회사 주소(@우리회사)로 된 메일 · 그룹웨어를 써요', result: '서버는 여기서 한 번 정하고, 직원은 메일 비밀번호만 넣어요.' },
  { id: 'personal', title: '각자 개인 메일을 써요', desc: '네이버 · 다음 · Gmail 같은 개인 메일로 일해요', result: '직원이 자기 메일 서비스를 골라 각자 연결해요.' },
];

const blank = { mode: '', vendor: '', wsDomain: '', service: '', coDomain: '', imapHost: '', smtpHost: '', smtpPort: '465' };

function toForm(setup) {
  const s = setup || {};
  return {
    ...blank,
    mode: s.mode || '',
    vendor: (s.workspace && s.workspace.vendor) || '',
    wsDomain: (s.workspace && s.workspace.domain) || '',
    service: (s.company && s.company.service) || '',
    coDomain: (s.company && s.company.domain) || '',
    imapHost: (s.company && s.company.service === 'custom' && s.company.imapHost) || '',
    smtpHost: (s.company && s.company.service === 'custom' && s.company.smtpHost) || '',
    smtpPort: String((s.company && s.company.smtpPort) || '465'),
  };
}

export default function MailSetupCard() {
  const [data, setData] = useState(null);
  const [form, setForm] = useState(blank);
  const [state, setState] = useState('loading'); // loading | ready | saving | failed
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    let alive = true;
    api
      .get('/admin/easy/mail-setup')
      .then((res) => {
        if (!alive) return;
        setData(res.data);
        setForm(toForm(res.data.setup));
        setState('ready');
      })
      .catch(() => alive && setState('failed'));
    return () => {
      alive = false;
    };
  }, []);

  if (state === 'loading') return null;
  if (state === 'failed' || !data) {
    return (
      <section className="adm-card">
        <h2 className="adm-card-title">메일 · 일정</h2>
        <p className="adm-card-desc">불러오지 못했어요. 화면을 새로 고쳐 주세요.</p>
      </section>
    );
  }

  const set = (patch) => {
    setSaved(false);
    setError('');
    setForm({ ...form, ...patch });
  };
  const vendor = data.workspaces.find((w) => w.id === form.vendor) || null;
  const service = data.companyServices.find((s) => s.id === form.service) || null;
  const canSave =
    form.mode === 'personal' ||
    (form.mode === 'workspace' && vendor && vendor.built) ||
    (form.mode === 'company' && service && form.coDomain.trim() && (!service.needsServers || (form.imapHost.trim() && form.smtpHost.trim())));

  async function save(e) {
    e.preventDefault();
    setState('saving');
    setError('');
    const setup =
      form.mode === 'workspace'
        ? { mode: 'workspace', workspace: { vendor: form.vendor, domain: form.wsDomain } }
        : form.mode === 'company'
          ? { mode: 'company', company: { service: form.service, domain: form.coDomain, imapHost: form.imapHost, smtpHost: form.smtpHost, smtpPort: Number(form.smtpPort) } }
          : { mode: 'personal' };
    try {
      const res = await api.put('/admin/easy/mail-setup', { setup });
      setData(res.data);
      setForm(toForm(res.data.setup));
      setSaved(true);
    } catch (err) {
      setError(getErrorMessage(err, '저장하지 못했어요. 다시 시도해 주세요.'));
    }
    setState('ready');
  }

  return (
    <section className="adm-card" id="mail-setup">
      <h2 className="adm-card-title">메일 · 일정</h2>
      <p className="adm-card-desc">우리 회사는 메일을 어떻게 쓰나요? 고른 것에 따라 직원이 보는 연결 화면이 달라져요. 연결은 직원이 내 계정에서 각자 하고, 남의 메일은 누구도 볼 수 없어요.</p>

      <form onSubmit={save}>
        <div className="mailsetup-branches" role="radiogroup" aria-label="회사 메일 방식">
          {BRANCHES.map((b) => (
            <button key={b.id} type="button" role="radio" aria-checked={form.mode === b.id} className={form.mode === b.id ? 'mailsetup-branch on' : 'mailsetup-branch'} onClick={() => set({ mode: b.id })}>
              <strong>{b.title}</strong>
              <span>{b.desc}</span>
            </button>
          ))}
        </div>

        {form.mode === 'workspace' && (
          <div className="mailsetup-form">
            <p className="mailsetup-result">{BRANCHES[0].result}</p>
            <div className="mail-providers" role="radiogroup" aria-label="쓰는 서비스">
              {data.workspaces.map((w) => (
                <button key={w.id} type="button" role="radio" aria-checked={form.vendor === w.id} className={form.vendor === w.id ? 'mail-provider on' : 'mail-provider'} onClick={() => set({ vendor: w.id })}>
                  {w.name}
                  {!w.built && ' · 준비 중'}
                </button>
              ))}
            </div>
            {vendor && !vendor.built && (
              <p className="mailsetup-warn">{vendor.name} 로그인은 아직 만들고 있어요. 그때까지는 “회사 메일이 따로 있어요” 나 “각자 개인 메일을 써요” 로 연결할 수 있어요.</p>
            )}
            {vendor && vendor.built && (
              <>
                <label className="easy-field">
                  <span>회사 메일 주소의 뒷부분 (선택)</span>
                  <input className="adm-input" id="mailsetup-ws-domain" value={form.wsDomain} onChange={(e) => set({ wsDomain: e.target.value })} placeholder="예: ourcompany.co.kr" />
                  <small className="mailsetup-hint">적어 두면 이 주소의 계정만 연결할 수 있어요. 개인 Gmail 로 잘못 연결하는 일을 막아요.</small>
                </label>
                {!vendor.ready && <p className="mailsetup-warn">이 PC 의 해곰에는 아직 Google 로그인이 준비되지 않았어요. 준비되기 전에는 직원 화면에 버튼이 보이지 않아요.</p>}
              </>
            )}
          </div>
        )}

        {form.mode === 'company' && (
          <div className="mailsetup-form">
            <p className="mailsetup-result">{BRANCHES[1].result}</p>
            <div className="mail-providers" role="radiogroup" aria-label="회사 메일 서비스">
              {data.companyServices.map((s) => (
                <button key={s.id} type="button" role="radio" aria-checked={form.service === s.id} className={form.service === s.id ? 'mail-provider on' : 'mail-provider'} onClick={() => set({ service: s.id })}>
                  {s.name}
                </button>
              ))}
            </div>
            {service && (
              <>
                <label className="easy-field">
                  <span>회사 메일 주소의 뒷부분</span>
                  <input className="adm-input" id="mailsetup-co-domain" value={form.coDomain} onChange={(e) => set({ coDomain: e.target.value })} placeholder="예: ourcompany.co.kr" required />
                </label>
                {service.needsServers && (
                  <>
                    <label className="easy-field">
                      <span>받는 메일 서버 (IMAP)</span>
                      <input className="adm-input" id="mailsetup-imap" value={form.imapHost} onChange={(e) => set({ imapHost: e.target.value })} placeholder="예: imap.ourcompany.co.kr" required />
                    </label>
                    <label className="easy-field">
                      <span>보내는 메일 서버 (SMTP)</span>
                      <input className="adm-input" id="mailsetup-smtp" value={form.smtpHost} onChange={(e) => set({ smtpHost: e.target.value })} placeholder="예: smtp.ourcompany.co.kr" required />
                    </label>
                    <label className="easy-field">
                      <span>보내는 서버 포트</span>
                      <select className="adm-input" id="mailsetup-smtp-port" value={form.smtpPort} onChange={(e) => set({ smtpPort: e.target.value })}>
                        <option value="465">465 (SSL)</option>
                        <option value="587">587 (TLS)</option>
                      </select>
                      <small className="mailsetup-hint">메일 서비스의 도움말에서 “IMAP / SMTP 설정” 을 찾으면 나와요. 보안 연결을 쓰는 곳만 돼요.</small>
                    </label>
                  </>
                )}
              </>
            )}
          </div>
        )}

        {form.mode === 'personal' && (
          <div className="mailsetup-form">
            <p className="mailsetup-result">{BRANCHES[2].result} 따로 정할 것은 없어요.</p>
          </div>
        )}

        {error && (
          <div className="adm-alert error" role="alert">
            {error}
          </div>
        )}
        {form.mode && (
          <div className="profile-actions mailsetup-actions">
            <button type="submit" className="adm-btn primary" disabled={!canSave || state === 'saving'}>
              {state === 'saving' ? '저장하는 중…' : '이렇게 정하기'}
            </button>
            {saved && (
              <span className="profile-done" role="status">
                저장했어요. 직원은 내 계정 › 내 메일 · 일정에서 연결해요.
              </span>
            )}
          </div>
        )}
      </form>
    </section>
  );
}
