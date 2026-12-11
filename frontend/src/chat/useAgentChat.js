import { useCallback, useRef, useState } from 'react';
import { api, getErrorMessage } from '../lib/api';

// ==========================================
// 어시스턴트 대화 상태 (포털 홈 채팅 / 관리자 플레이그라운드 공용)
//   basePath: '/agent/chat' 또는 '/admin/integrations/agent/playground'
//   서버 응답: { conversationId, status: 'done'|'confirm', reply, steps[], pending, debug? }
// "실행 전 확인"은 같은 답변 메시지 안에서 이어서 갱신한다
// 대화는 서버(PostgreSQL)에 저장되므로 open(id) 로 예전 대화를 불러와 이어서 할 수 있다 (포털)
// ==========================================
export function useAgentChat(basePath) {
  const [messages, setMessages] = useState([]);
  const [busy, setBusy] = useState(false);
  const [conversationId, setConversationId] = useState(null);
  const [archived, setArchived] = useState(null); // 요약만 남은 대화 { title, summary, updatedAt }
  const conversationRef = useRef(null);
  // 임시 대화 — 지난 대화에 남지 않고 기억하지도 않는다 (서버가 저장하지 않는다: backend/agent/conversations.js)
  const [temporary, setTemporaryState] = useState(false);
  const temporaryRef = useRef(false);
  const idRef = useRef(0);

  const nextId = () => {
    idRef.current += 1;
    return `local-${idRef.current}`;
  };

  const setConversation = (id) => {
    conversationRef.current = id;
    setConversationId(id);
  };

  // 임시 대화를 떠날 때 서버 메모리에서도 바로 지운다 (그냥 둬도 두 시간 뒤에는 사라진다)
  const dropTemporary = () => {
    const id = conversationRef.current;
    if (temporaryRef.current && id) api.delete(`/agent/conversations/${encodeURIComponent(id)}`).catch(() => {});
    temporaryRef.current = false;
    setTemporaryState(false);
  };

  // 빈 화면에서만 켜고 끈다 — 이미 시작한 대화를 임시로 바꾸거나 되돌릴 수는 없다
  const setTemporary = useCallback((on) => {
    if (conversationRef.current) return;
    temporaryRef.current = Boolean(on);
    setTemporaryState(Boolean(on));
  }, []);

  // hint: 후속 제안 칩이 알려 준 도구 이름. 서버가 이번 턴에 그 도구를 꼭 보여 주므로
  // 작은 모델이 "어느 시스템을 열어야 하나" 부터 다시 더듬지 않는다.
  // 멈추기 — 답을 기다리는 동안만. 멈춘 결과는 기다리던 응답으로 돌아온다 (status: 'stopped')
  const requestRef = useRef(null);
  const [stopping, setStopping] = useState(false);
  const [stoppable, setStoppable] = useState(false);
  const [returned, setReturned] = useState(null); // 멈춰서 되돌려 준 질문 { text, n } — 입력 칸에 다시 넣어 준다
  const stop = useCallback(async () => {
    if (!requestRef.current) return;
    setStopping(true);
    try {
      await api.post(`${basePath}/stop`, { requestId: requestRef.current });
    } catch {
      // 못 멈췄으면 답이 그대로 온다
    }
  }, [basePath]);

  const send = useCallback(
    async (text, hint) => {
      const message = String(text || '').trim();
      if (!message || busy) return;
      const requestId = `r${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`;
      requestRef.current = requestId;
      setStoppable(true);
      const userId = nextId();
      const botId = nextId();
      setArchived(null);
      setMessages((prev) => [
        // 확인을 기다리던 동작은 새 메시지를 보내면 서버에서 취소된다
        ...prev.map((m) => (m.pending ? { ...m, pending: null, pendingDismissed: true } : m)),
        { id: userId, role: 'user', content: message },
      ]);
      setBusy(true);
      try {
        const res = await api.post(basePath, { conversationId: conversationRef.current, message, requestId, ...(hint ? { hint } : {}), ...(temporaryRef.current ? { temporary: true } : {}) });
        if (res.data.status === 'stopped') {
          if (res.data.kept) {
            // 이미 한 일이 있어서 거기까지는 남았다
            setConversation(res.data.conversationId);
            setMessages((prev) => [...prev, { id: botId, role: 'bot', content: '여기서 멈췄어요.', stopped: true }]);
          } else {
            // 한 일이 없다 — 묻지 않은 것으로 하고, 고쳐서 다시 보낼 수 있게 질문을 입력 칸에 돌려준다
            setMessages((prev) => prev.filter((m) => m.id !== userId));
            setReturned({ text: message, n: Date.now() });
          }
        } else {
          setConversation(res.data.conversationId);
          setMessages((prev) => [...prev, { id: botId, role: 'bot', ...pick(res.data) }]);
        }
      } catch (err) {
        setMessages((prev) => [...prev, { id: botId, role: 'error', content: getErrorMessage(err, '지금은 해곰을 쓸 수 없어요. 잠시 뒤에 다시 해 보세요.') }]);
      }
      requestRef.current = null;
      setStoppable(false);
      setStopping(false);
      setBusy(false);
    },
    [basePath, busy]
  );

  const confirm = useCallback(
    async (messageId, approve, values) => {
      const target = messages.find((m) => m.id === messageId);
      if (!target || !target.pending || busy) return;
      setBusy(true);
      setMessages((prev) => prev.map((m) => (m.id === messageId ? { ...m, deciding: approve ? 'approve' : 'decline' } : m)));
      try {
        const res = await api.post(`${basePath}/confirm`, {
          conversationId: conversationRef.current,
          pendingId: target.pending.id,
          approve,
          ...(approve && values && Object.keys(values).length ? { values } : {}),
        });
        setMessages((prev) => prev.map((m) => (m.id === messageId ? { ...m, deciding: null, ...pick(res.data) } : m)));
      } catch (err) {
        if (err.response && err.response.status === 409 && /no longer exists/i.test(getErrorMessage(err, ''))) setConversation(null);
        setMessages((prev) => [
          ...prev.map((m) => (m.id === messageId ? { ...m, deciding: null, pending: null, pendingDismissed: true } : m)),
          { id: nextId(), role: 'error', content: getErrorMessage(err, '동작을 끝내지 못했어요.') },
        ]);
      }
      setBusy(false);
    },
    [basePath, busy, messages]
  );

  // 새 대화 시작 (지난 대화는 대화 기록에 남는다)
  const reset = useCallback(() => {
    dropTemporary();
    setConversation(null);
    setMessages([]);
    setArchived(null);
  }, []);

  // 관리자 테스트 대화는 기록이 필요 없으므로 지운다
  const discard = useCallback(() => {
    const id = conversationRef.current;
    setConversation(null);
    setMessages([]);
    setArchived(null);
    if (id) api.delete(`${basePath}/${id}`).catch(() => {});
  }, [basePath]);

  // 저장된 대화 불러오기 (포털 전용)
  const open = useCallback(async (id) => {
    const res = await api.get(`/agent/conversations/${encodeURIComponent(id)}`);
    dropTemporary();
    const data = res.data;
    if (data.status === 'summarized') {
      setConversation(null);
      setMessages([]);
      setArchived({ id: data.id, title: data.title, summary: data.summary, updatedAt: data.updatedAt });
      return data;
    }
    setArchived(null);
    setConversation(data.id);
    setMessages(
      data.messages.map((m) => ({
        id: m.id,
        role: m.role,
        content: m.content,
        steps: m.steps || [],
        cards: m.cards || [],
        sources: m.sources || null,
        answeredBy: m.answeredBy || null,
        process: m.process || null,
        remembered: m.remembered || null,
        pending: m.pending || null,
      }))
    );
    return data;
  }, []);

  return { messages, busy, stop, stopping, returned, canStop: busy && stoppable, conversationId, archived, temporary, setTemporary, send, confirm, reset, discard, open };
}

function pick(data) {
  return {
    status: data.status,
    content: data.reply || '',
    steps: data.steps || [],
    // 커넥터가 보여 주라고 선언한 레코드 카드와 "다음 한 걸음" 제안
    cards: data.cards || [],
    // 인터넷에서 찾아본 말과 가져온 곳
    sources: data.sources || null,
    // 누가 답했는지 (해곰이 고른 AI)
    answeredBy: data.answeredBy || null,
    process: data.process || null,
    remembered: data.remembered || null,
    // 비슷한 메일을 세 번째 보냈다 — "저장한 작업으로 만들어 둘까요?" (이번 답에만 붙는다)
    suggestAction: data.suggestAction || null,
    followUps: data.followUps || [],
    pending: data.pending || null,
    debug: data.debug || null,
  };
}
