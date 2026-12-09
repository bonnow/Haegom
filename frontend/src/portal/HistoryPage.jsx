import { useEffect, useState } from 'react';
import { useNavigate, useOutletContext } from 'react-router-dom';
import { api, getErrorMessage } from '../lib/api';

const DAY = 24 * 60 * 60 * 1000;

function startOfDay(date) {
  const d = new Date(date);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

// 목록을 날짜 구간으로 묶는다: Today / Yesterday / Previous 7 days / Previous 30 days / 월별
function groupLabel(value, now) {
  const diff = Math.round((startOfDay(now) - startOfDay(value)) / DAY);
  if (diff <= 0) return '오늘';
  if (diff === 1) return '어제';
  if (diff < 7) return '지난 7일';
  if (diff < 30) return '지난 30일';
  return new Date(value).toLocaleDateString('ko-KR', { month: 'long', year: 'numeric' });
}

function groupItems(items) {
  const now = Date.now();
  const groups = [];
  for (const item of items) {
    const label = groupLabel(item.updatedAt, now);
    const last = groups[groups.length - 1];
    if (last && last.label === label) last.items.push(item);
    else groups.push({ label, items: [item] });
  }
  return groups;
}

function formatWhen(value) {
  const date = new Date(value);
  if (startOfDay(date) === startOfDay(Date.now())) return date.toLocaleTimeString('ko-KR', { hour: 'numeric', minute: '2-digit' });
  return date.toLocaleDateString('ko-KR', { month: 'short', day: 'numeric' });
}

function formatPeriod(days) {
  if (days % 365 === 0) return days === 365 ? '1년' : `${days / 365} years`;
  return `${days}일`;
}

// ==========================================
// 포털 > Chat history
//   내 대화 목록 · 검색 · 이어서 하기 · 삭제
//   보관 기간이 지난 대화는 요약만 남는다 (관리자 > Data & Storage 에서 기간 설정)
// ==========================================
export default function HistoryPage() {
  const { chat, inbox } = useOutletContext();
  // 해곰이 혼자 해 둔 일의 결과 중 아직 안 본 대화
  const fresh = new Set(((inbox && inbox.items) || []).map((n) => n.conversationId).filter(Boolean));
  const navigate = useNavigate();

  const [query, setQuery] = useState('');
  const [search, setSearch] = useState('');
  const [result, setResult] = useState({ search: null, items: [], nextBefore: null, retention: null, error: '' });
  const [loadingMore, setLoadingMore] = useState(false);
  const [confirming, setConfirming] = useState(null); // 대화 id 또는 'all'
  const [working, setWorking] = useState(null); // 여는 중/지우는 중인 대화 id
  const [actionError, setActionError] = useState('');

  // 입력을 멈추면 검색
  useEffect(() => {
    const timer = setTimeout(() => setSearch(query.trim()), 300);
    return () => clearTimeout(timer);
  }, [query]);

  useEffect(() => {
    let cancelled = false;
    api
      .get('/agent/conversations', { params: { q: search || undefined } })
      .then((res) => {
        if (!cancelled) setResult({ search, items: res.data.items, nextBefore: res.data.nextBefore, retention: res.data.retention, error: '' });
      })
      .catch((err) => {
        if (!cancelled) setResult((prev) => ({ ...prev, search, items: [], nextBefore: null, error: getErrorMessage(err, '대화를 불러오지 못했어요.') }));
      });
    return () => {
      cancelled = true;
    };
  }, [search]);

  const loading = result.search !== search;
  const groups = groupItems(result.items);

  async function loadMore() {
    setLoadingMore(true);
    try {
      const res = await api.get('/agent/conversations', { params: { q: search || undefined, before: result.nextBefore } });
      setResult((prev) => {
        const seen = new Set(prev.items.map((item) => item.id));
        return { ...prev, items: [...prev.items, ...res.data.items.filter((item) => !seen.has(item.id))], nextBefore: res.data.nextBefore };
      });
    } catch (err) {
      setActionError(getErrorMessage(err, '대화를 더 불러오지 못했어요.'));
    }
    setLoadingMore(false);
  }

  async function openConversation(item) {
    if (chat.busy || working) return;
    setActionError('');
    setWorking(item.id);
    try {
      await chat.open(item.id);
      // 열면 본 것이 된다 (서버가 적는다) — 표시를 지우려고 다시 받는다
      if (inbox && fresh.has(item.id)) inbox.refresh();
      navigate('/');
    } catch (err) {
      setActionError(getErrorMessage(err, '그 대화를 열지 못했어요.'));
      setWorking(null);
    }
  }

  async function removeConversation(id) {
    setActionError('');
    setWorking(id);
    try {
      await api.delete(`/agent/conversations/${encodeURIComponent(id)}`);
      if (chat.conversationId === id || (chat.archived && chat.archived.id === id)) chat.reset();
      setResult((prev) => ({ ...prev, items: prev.items.filter((item) => item.id !== id) }));
    } catch (err) {
      setActionError(getErrorMessage(err, '그 대화를 삭제하지 못했어요.'));
    }
    setConfirming(null);
    setWorking(null);
  }

  async function removeAll() {
    setActionError('');
    setWorking('all');
    try {
      await api.delete('/agent/conversations');
      chat.reset();
      setQuery('');
      setResult((prev) => ({ ...prev, items: [], nextBefore: null }));
    } catch (err) {
      setActionError(getErrorMessage(err, '대화를 삭제하지 못했어요.'));
    }
    setConfirming(null);
    setWorking(null);
  }

  const retention = result.retention;
  const nothingYet = !loading && !result.error && result.items.length === 0 && !search;

  return (
    <div className="hist-page">
      <header className="hist-header">
        <div>
          <h1 className="hist-title">대화 기록</h1>
          {retention && (
            <p className="hist-subtitle">
              대화 전체를 보관하는 기간: {formatPeriod(retention.activeDays)} (마지막 메시지 기준). 그 뒤에는 짧은 요약만 남아요. 요약 보관:{' '}
              {formatPeriod(retention.summaryDays)} (마지막 메시지 기준).
            </p>
          )}
        </div>
        {result.items.length > 0 && confirming !== 'all' && (
          <button type="button" className="agent-btn ghost small" onClick={() => setConfirming('all')} disabled={Boolean(working)}>
            모두 삭제
          </button>
        )}
      </header>

      {confirming === 'all' && (
        <div className="hist-confirm-all" role="alertdialog" aria-label="모든 대화 삭제">
          <span>기록의 모든 대화를 삭제할까요? 되돌릴 수 없어요.</span>
          <div className="hist-confirm-actions">
            <button type="button" className="agent-btn danger small" onClick={removeAll} disabled={working === 'all'}>
              {working === 'all' ? '삭제하는 중…' : '모두 삭제'}
            </button>
            <button type="button" className="agent-btn ghost small" onClick={() => setConfirming(null)} disabled={working === 'all'}>
              취소
            </button>
          </div>
        </div>
      )}

      {!nothingYet && (
        <div className="hist-search">
          <span className="hist-search-icon" aria-hidden="true">
            ⌕
          </span>
          <input type="search" aria-label="대화 검색" placeholder="내 대화에서 검색" value={query} onChange={(e) => setQuery(e.target.value)} />
        </div>
      )}

      {result.error && (
        <div className="agent-error" role="alert">
          {result.error}
        </div>
      )}
      {actionError && (
        <div className="agent-error" role="alert">
          {actionError}
        </div>
      )}

      {loading && result.search === null && <div className="hist-loading" aria-label="대화를 불러오는 중" />}

      {nothingYet && (
        <div className="hist-empty">
          <strong>아직 대화가 없어요</strong>
          <span>홈에서 무엇이든 물어보세요. 나눈 대화가 여기에 모여서 나중에 이어 갈 수 있어요.</span>
        </div>
      )}

      {!loading && !result.error && result.items.length === 0 && search && (
        <div className="hist-empty">
          <strong>맞는 대화가 없어요: “{search}”</strong>
          <span>다른 말로 검색해 보세요. 보관된 대화는 요약에서 찾아요.</span>
        </div>
      )}

      <div className={loading && result.search !== null ? 'hist-groups refetching' : 'hist-groups'}>
        {groups.map((group) => (
          <section key={group.label} className="hist-group" aria-label={group.label}>
            <h2 className="hist-group-label">{group.label}</h2>
            <ul className="hist-list">
              {group.items.map((item) => {
                const isOpen = chat.conversationId === item.id;
                return (
                  <li key={item.id} className={item.status === 'summarized' ? 'hist-item archived' : 'hist-item'}>
                    {confirming === item.id ? (
                      <div className="hist-confirm" role="alertdialog" aria-label={`${item.title} 삭제`}>
                        <span>
                          삭제 <strong>{item.title}</strong>?
                        </span>
                        <div className="hist-confirm-actions">
                          <button type="button" className="agent-btn danger small" onClick={() => removeConversation(item.id)} disabled={working === item.id}>
                            {working === item.id ? '삭제하는 중…' : '삭제'}
                          </button>
                          <button type="button" className="agent-btn ghost small" onClick={() => setConfirming(null)} disabled={working === item.id}>
                            취소
                          </button>
                        </div>
                      </div>
                    ) : (
                      <>
                        <button type="button" className="hist-open" onClick={() => openConversation(item)} disabled={chat.busy || Boolean(working)}>
                          <span className="hist-item-top">
                            <span className="hist-item-title">{item.title}</span>
                            <span className="hist-item-when">{working === item.id ? '여는 중…' : formatWhen(item.updatedAt)}</span>
                          </span>
                          {item.preview && <span className="hist-item-preview">{item.preview}</span>}
                          <span className="hist-item-tags">
                            {fresh.has(item.id) && <span className="hist-tag fresh">새 결과</span>}
                            {isOpen && <span className="hist-tag current">지금 열려 있음</span>}
                            {item.status === 'summarized' && <span className="hist-tag">요약만</span>}
                            {item.hasPending && <span className="hist-tag waiting">확인을 기다리는 중</span>}
                          </span>
                        </button>
                        <button
                          type="button"
                          className="hist-delete"
                          aria-label={`${item.title} 삭제`}
                          title="삭제"
                          onClick={() => setConfirming(item.id)}
                          disabled={Boolean(working)}
                        >
                          ✕
                        </button>
                      </>
                    )}
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
      </div>

      {result.nextBefore && !loading && (
        <div className="hist-more">
          <button type="button" className="agent-btn ghost small" onClick={loadMore} disabled={loadingMore}>
            {loadingMore ? '불러오는 중…' : '이전 대화 더 보기'}
          </button>
        </div>
      )}
    </div>
  );
}
