import { useEffect, useRef } from 'react';
import { useOutletContext } from 'react-router-dom';
import { useAuth } from '../auth/useAuth';
import AgentMessage from '../chat/AgentMessage';
import Markdown from '../lib/Markdown';
import WidgetContent from './widgets/WidgetContent';
import WidgetGrid from './widgets/WidgetGrid';
import DoneInbox from './DoneInbox';
import { BrandMark, Icon } from '../brand/Brand';

// ==========================================
// 포털 홈: 위젯 + 어시스턴트 채팅
// 어시스턴트는 관리자 > Integrations 에서 켠 도구(ServiceNow, Jira, Microsoft 365 …)를 써서 답하고,
// 무언가를 바꾸는 동작은 실행 전에 확인 카드를 보여준다
// ==========================================
// 처음 화면의 말 걸기 예시 — 누르면 입력창에 채워질 뿐, 바로 보내지는 않는다
const STARTERS = ['오늘 일정 알려줘', '안 읽은 메일 정리해줘', '내가 올린 요청 어디까지 됐어?'];

export default function HomePage() {
  const { user } = useAuth();
  const { widgets, chat, query, setQuery, startChat, inbox } = useOutletContext();
  const endRef = useRef(null);

  const hasMessages = chat.messages.length > 0;
  const lastMessage = chat.messages[chat.messages.length - 1];
  // "다음 한 걸음" 제안은 가장 마지막 답변에만 (예전 답변의 칩이 계속 쌓이지 않게)
  const lastBotId = lastMessage && lastMessage.role === 'bot' ? lastMessage.id : null;

  useEffect(() => {
    if (endRef.current && typeof endRef.current.scrollIntoView === 'function') {
      endRef.current.scrollIntoView({ behavior: 'smooth', block: 'end' });
    }
  }, [chat.messages.length, chat.busy, lastMessage]);

  function handleSubmit(event) {
    event.preventDefault();
    if (!query.trim() || chat.busy) return;
    chat.send(query);
    setQuery('');
  }

  return (
    <div className="haegom-chat-container">
      <div className="minimal-chat-scroll">
        {!hasMessages && chat.archived && (
          <div className="minimal-chat-content">
            <section className="agent-archived" aria-label="보관된 대화">
              <span className="agent-archived-kicker">보관된 대화 · 요약만</span>
              <h2 className="agent-archived-title">{chat.archived.title}</h2>
              <Markdown text={chat.archived.summary || '남은 요약이 없어요.'} />
              <p className="agent-note">보관 기간이 지나서 대화 전체는 지워졌어요. 새 대화를 시작해서 이어 가세요.</p>
            </section>
          </div>
        )}

        {!hasMessages && !chat.archived && (
          <div
            className="home-widget-area"
          >
            <div className="portal-home-search-section">
              <BrandMark size={44} />
              <h1 className="portal-home-welcome">주인님, 무엇을 도와드릴까요?</h1>
              <p className="portal-home-sub">말로 시키면 해곰이 준비하고, 확인받은 뒤 실행해요.</p>
              {user.kind === 'external' && (
                <p className="portal-home-hint">
                  프로젝트와 요청 현황을 묻거나, 새 요청을 올리거나, 기다리는 승인을 처리할 수 있어요.
                </p>
              )}
            </div>
            {user.kind !== 'external' && <DoneInbox inbox={inbox} chat={chat} />}
            {user.kind !== 'external' && (
              <div className="home-starters" aria-label="이렇게 말해 보세요">
                {STARTERS.map((text) => (
                  <button key={text} type="button" className="home-starter" onClick={() => setQuery(text)}>
                    {text}
                  </button>
                ))}
              </div>
            )}
            {user.kind !== 'external' && (
            <div className="home-widget-grid">
              {widgets.status === 'loading' && <div className="wg-loading" aria-label="위젯을 불러오는 중" />}
              {widgets.status === 'error' && <p className="wg-error">{widgets.error}</p>}
              {widgets.status === 'ready' && (
                <WidgetGrid
                  layout={widgets.layout}
                  catalogByType={widgets.catalogByType}
                  renderContent={(item, definition) => <WidgetContent widget={item} definition={definition} onStartChat={startChat} />}
                />
              )}
            </div>
            )}
          </div>
        )}

        {hasMessages && (
          <div className="minimal-chat-content">
            {chat.messages.map((msg) => {
              if (msg.role === 'user') {
                return (
                  <div key={msg.id} className="minimal-msg-row user">
                    <div className="minimal-bubble user">{msg.content}</div>
                  </div>
                );
              }
              if (msg.role === 'error') {
                return (
                  <div key={msg.id} className="minimal-msg-row bot">
                    <div className="agent-error" role="alert">
                      {msg.content}
                    </div>
                  </div>
                );
              }
              return (
                <div key={msg.id} className="minimal-msg-row bot">
                  <div className="minimal-bubble bot">
                    <AgentMessage
                      message={msg}
                      busy={chat.busy}
                      onConfirm={chat.confirm}
                      onAsk={chat.send}
                      isLast={msg.id === lastBotId}
                    />
                  </div>
                </div>
              );
            })}
            {chat.busy && (
              <div className="minimal-msg-row bot">
                <div className="minimal-loading-state" role="status">
                  <span className="loading-dot" aria-hidden="true" /> 처리하고 있어요…
                </div>
              </div>
            )}
            <div ref={endRef} />
          </div>
        )}
      </div>

      <div className="minimal-input-area">
        {/* 대화가 길어져도 손이 닿도록 입력창 바로 위에 둔다 (스크롤 영역 안이 아니라) */}
        {(hasMessages || chat.archived) && (
          <div className="minimal-chat-actions">
            <button type="button" className="minimal-new-chat" onClick={chat.reset} disabled={chat.busy}>
              <Icon name="plus" size={16} /> 새 대화
            </button>
          </div>
        )}
        <form className="minimal-search-bar" onSubmit={handleSubmit}>
          <input
            type="text"
            className="minimal-input"
            aria-label="해곰에게 할 말"
            placeholder={lastMessage && lastMessage.pending ? '다른 말을 해도 돼요…' : '해곰에게 말해 보세요'}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            disabled={chat.busy}
          />
          <button type="submit" className="minimal-send-btn" disabled={chat.busy || !query.trim()} aria-label="보내기">
            <Icon name="send" size={20} />
          </button>
        </form>
        <div className="minimal-disclaimer">AI 가 만든 답이에요. 중요한 내용은 한 번 더 확인해 주세요.</div>
      </div>
    </div>
  );
}
