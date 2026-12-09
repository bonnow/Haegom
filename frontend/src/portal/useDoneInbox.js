import { useCallback, useEffect, useState } from 'react';
import { api } from '../lib/api';

// ==========================================
// 해곰이 해 둔 일 — 맡겨 둔 일(반복 · 예약)을 해곰이 혼자 끝낸 것 중 아직 안 본 것
//   홈 화면의 목록, 지난 대화의 "새 결과" 표시, 메뉴의 숫자가 같이 쓴다 (backend/agent/routines.js 의 inbox)
//   1분마다, 그리고 창으로 돌아올 때 다시 본다. 실패해도 조용히 넘어간다 — 알림 때문에 화면이 깨지면 안 된다
// ==========================================
const EMPTY = { items: [], count: 0 };

export function useDoneInbox(enabled) {
  const [inbox, setInbox] = useState(EMPTY);

  const refresh = useCallback(() => {
    if (!enabled) return Promise.resolve();
    return api
      .get('/agent/routines/inbox')
      .then((res) => setInbox({ items: res.data.items || [], count: res.data.count || 0 }))
      .catch(() => {});
  }, [enabled]);

  useEffect(() => {
    if (!enabled) return undefined;
    refresh();
    const timer = setInterval(refresh, 60 * 1000);
    const onFocus = () => refresh();
    window.addEventListener('focus', onFocus);
    return () => {
      clearInterval(timer);
      window.removeEventListener('focus', onFocus);
    };
  }, [enabled, refresh]);

  // what: { ids } | { conversationId } | { all: true }
  const markSeen = useCallback((what) => {
    return api
      .post('/agent/routines/inbox/seen', what)
      .then((res) => setInbox({ items: res.data.items || [], count: res.data.count || 0 }))
      .catch(() => {});
  }, []);

  return { ...inbox, refresh, markSeen };
}
