import { useCallback, useEffect, useState } from 'react';
import { api, getErrorMessage } from '../../lib/api';
import Markdown from '../../lib/Markdown';

// ==========================================
// 이 PC › 버전 · 업데이트 (backend/system/updates.js)
//   해곰은 알려 주기만 한다 — 스스로 받아 설치하지 않는다. 언제 할지는 사람이 고른다.
//   무엇이 바뀌었는지는 GitHub 에 가지 않고 여기서 바로 읽는다.
// ==========================================
const PROBLEM = {
  unreachable: '새 버전을 확인하지 못했어요. 이 PC 의 인터넷 연결을 확인한 뒤 다시 눌러 주세요.',
  not_found: '버전 목록을 찾지 못했어요. 아직 공개된 버전이 없을 수 있어요.',
};

function day(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  return `${d.getFullYear()}년 ${d.getMonth() + 1}월 ${d.getDate()}일`;
}
function when(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  return `${d.getMonth() + 1}월 ${d.getDate()}일 ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}
const megabytes = (bytes) => (bytes > 0 ? ` (${Math.max(1, Math.round(bytes / 1024 / 1024))}MB)` : '');

export default function UpdatesPage() {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');

  const load = useCallback(async () => {
    try {
      setData((await api.get('/admin/easy/updates')).data);
      setError('');
    } catch (err) {
      setError(getErrorMessage(err, '버전 정보를 불러오지 못했어요.'));
    }
  }, []);
  useEffect(() => {
    load();
  }, [load]);

  async function act(name, call) {
    setBusy(name);
    setError('');
    try {
      setData((await call()).data);
    } catch (err) {
      setError(getErrorMessage(err, '바꾸지 못했어요. 다시 시도해 주세요.'));
    }
    setBusy('');
  }
  const checkNow = () => act('check', () => api.post('/admin/easy/updates/check'));
  const choose = (name, body) => act(name, () => api.put('/admin/easy/updates', body));

  return (
    <div className="adm-page easy-page">
      <header>
        <h1 className="adm-page-title">버전 · 업데이트</h1>
        <p className="adm-page-desc">새 버전이 나오면 알려 드려요. 해곰이 스스로 설치하지는 않아요. 언제 할지는 직접 고르세요.</p>
      </header>

      {error && (
        <div className="adm-alert error" role="alert">
          {error}
        </div>
      )}
      {!data && !error && <p className="easy-loading">불러오는 중…</p>}

      {data && (
        <>
          <section className="adm-card">
            <h2 className="adm-card-title">
              지금 버전 {data.current}{' '}
              {data.upToDate ? <span className="adm-badge success">최신이에요</span> : <span className="adm-badge warning">새 버전 {data.latest}</span>}
            </h2>
            <p className="adm-card-desc">
              {data.checkedAt ? `마지막으로 확인한 때: ${when(data.checkedAt)}` : '아직 확인한 적이 없어요.'}
              {data.skipped ? ' · 이 버전은 건너뛰기로 했어요.' : ''}
              {data.snoozeUntil ? ` · ${day(data.snoozeUntil)}에 다시 알려 드려요.` : ''}
            </p>
            {data.problem && <p className="adm-help">{PROBLEM[data.problem] || PROBLEM.unreachable}</p>}
            <div className="easy-actions">
              <button type="button" className="adm-btn secondary small" onClick={checkNow} disabled={Boolean(busy)}>
                {busy === 'check' ? '확인하는 중…' : '지금 확인하기'}
              </button>
            </div>
          </section>

          {!data.upToDate && (
            <section className="adm-card">
              <h2 className="adm-card-title">무엇이 바뀌었나요</h2>
              <ul className="easy-release-list">
                {data.releases.map((r) => (
                  <li key={r.version} className="easy-release">
                    <div className="easy-release-head">
                      <strong>{r.version}</strong>
                      <span>{day(r.publishedAt)}</span>
                    </div>
                    {r.notes ? <Markdown text={r.notes} /> : <p className="adm-help">적어 둔 설명이 없어요.</p>}
                  </li>
                ))}
              </ul>

              <h3 className="easy-subtitle">언제 업데이트할까요</h3>
              {data.download ? (
                <p className="adm-card-desc">
                  설치 파일을 받아 실행하면 돼요. 대화와 설정은 그대로 남아요. 설치하는 동안에는 해곰이 잠깐 꺼지니, 쓰는 사람이 없을 때 해 주세요.
                </p>
              ) : (
                <p className="adm-card-desc">이 버전에는 이 PC 에 맞는 설치 파일이 아직 올라와 있지 않아요. 올라오면 여기에 받기 단추가 생겨요.</p>
              )}
              <div className="easy-actions">
                {data.download && (
                  <a className="adm-btn primary small" href={data.download.url} target="_blank" rel="noopener noreferrer">
                    지금 받기 — {data.download.name}
                    {megabytes(data.download.size)}
                  </a>
                )}
                <button type="button" className="adm-btn secondary small" onClick={() => choose('later1', { snoozeDays: 1 })} disabled={Boolean(busy)}>
                  내일 다시 알려 주기
                </button>
                <button type="button" className="adm-btn secondary small" onClick={() => choose('later7', { snoozeDays: 7 })} disabled={Boolean(busy)}>
                  일주일 뒤에
                </button>
                {data.skipped ? (
                  <button type="button" className="adm-btn ghost small" onClick={() => choose('unskip', { skip: false })} disabled={Boolean(busy)}>
                    건너뛰기 취소
                  </button>
                ) : (
                  <button type="button" className="adm-btn ghost small" onClick={() => choose('skip', { skip: true })} disabled={Boolean(busy)}>
                    이 버전은 건너뛰기
                  </button>
                )}
              </div>
            </section>
          )}

          <section className="adm-card">
            <h2 className="adm-card-title">확인하는 방식</h2>
            <label className="adm-toggle">
              <input type="checkbox" checked={data.auto} disabled={Boolean(busy)} onChange={(e) => choose('auto', { auto: e.target.checked })} />
              <span className="adm-toggle-track" aria-hidden="true">
                <span className="adm-toggle-thumb" />
              </span>
              <span className="adm-toggle-label">하루에 한 번 새 버전이 나왔는지 확인하기</span>
            </label>
            <p className="adm-help">
              GitHub 의 해곰 저장소({data.repo})에 버전 목록만 물어봐요. 이 PC 의 정보나 회사 자료는 보내지 않아요. 꺼 두면 "지금 확인하기" 를 누를 때만 확인해요.
            </p>
          </section>
        </>
      )}
    </div>
  );
}
