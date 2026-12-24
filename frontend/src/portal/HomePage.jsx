import { useEffect, useRef } from 'react';
import { useVoice } from '../chat/useVoice';
import { yesNo } from '../chat/voiceText';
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
// 어느 회사에서나 통하는 것만 (특정 업무 시스템이 있어야 하는 말은 넣지 않는다)
import MorningCard from './MorningCard';
import LedgerCard from './LedgerCard';
const STARTERS = ['오늘 일정 알려줘', '안 읽은 메일 정리해줘', '이번 주 할 일 정리해줘'];

// 답을 기다리는 동안의 한 줄 — 지금 무엇을 하는지 (backend/lib/progress.js 의 stage)
function stageLine(live) {
  if (!live) return '처리하고 있어요…';
  if (live.kind === 'plan') return '어떻게 할지 정하고 있어요…';
  if (live.kind === 'search') return live.label ? `인터넷에서 “${live.label}” 찾고 있어요…` : '인터넷에서 찾고 있어요…';
  if (live.kind === 'tool') return live.label ? `${live.label}…` : '필요한 것을 가져오고 있어요…';
  if (live.kind === 'write') return '답을 쓰고 있어요…';
  return '생각하고 있어요…';
}

// 이 답 바로 앞의 질문 — 별로예요를 누르고 "개선용으로 보내기" 를 골랐을 때 같이 보낸다
function questionBefore(messages, index) {
  for (let i = index - 1; i >= 0; i--) if (messages[i].role === 'user') return messages[i].content || '';
  return '';
}

export default function HomePage() {
  const { user } = useAuth();
  const { widgets, chat, query, setQuery, startChat, inbox } = useOutletContext();
  const endRef = useRef(null);
  const inputRef = useRef(null);

  const hasMessages = chat.messages.length > 0;
  const lastMessage = chat.messages[chat.messages.length - 1];
  // "다음 한 걸음" 제안은 가장 마지막 답변에만 (예전 답변의 칩이 계속 쌓이지 않게)
  const lastBotId = lastMessage && lastMessage.role === 'bot' ? lastMessage.id : null;

  useEffect(() => {
    if (endRef.current && typeof endRef.current.scrollIntoView === 'function') {
      endRef.current.scrollIntoView({ behavior: 'smooth', block: 'end' });
    }
    // 쓰는 대로 보여 줄 때도 따라 내려간다 (글자마다가 아니라 80자쯤마다)
  }, [chat.messages.length, chat.busy, lastMessage, chat.live && chat.live.text ? Math.floor(chat.live.text.length / 80) : 0]);

  // 음성 — 말로 시키고 소리로 듣기 (chat/useVoice.js)
  const spokeLast = useRef(false); // 방금 것을 말로 물었나 → 그 답은 소리로도 읽는다
  const awaiting = useRef(null); // 말로 "네 / 아니요" 를 기다리는 확인 카드의 메시지
  const spokenKey = useRef('');
  const voice = useVoice({
    onInterim: (text) => setQuery(text),
    onCommand: (text) => {
      setQuery('');
      const waiting = awaiting.current;
      awaiting.current = null;
      spokeLast.current = true;
      const answer = waiting ? yesNo(text) : null;
      if (answer) chat.confirm(waiting.id, answer === 'yes');
      else chat.send(text); // 네 · 아니요가 아니면 새로 시킨 말이다 (기다리던 확인은 취소된다)
    },
  });

  // 말로 물은 것의 답이 오면 소리로 읽는다. 확인이 필요하면 무엇을 할지 읽어 주고 "네 / 아니요" 를 듣는다
  const lastKey = lastMessage ? `${lastMessage.id}:${lastMessage.pending ? lastMessage.pending.id : 'done'}:${lastMessage.deciding || ''}` : '';
  useEffect(() => {
    if (chat.busy || !lastMessage || lastMessage.role === 'user' || !spokeLast.current || spokenKey.current === lastKey) return;
    spokenKey.current = lastKey;
    spokeLast.current = false;
    if (lastMessage.pending) {
      const what = lastMessage.pending.summary || lastMessage.pending.label || '이 일';
      voice.speak(`${what}. 이대로 할까요? 네, 또는 아니요 라고 말해 주세요.`, () => {
        awaiting.current = lastMessage;
        voice.listenOnce();
      });
    } else if (lastMessage.content) {
      voice.speak(lastMessage.content);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lastKey, chat.busy]);

  // 멈춰서 돌아온 질문은 입력 칸에 다시 넣어 준다 (고쳐서 다시 보낼 수 있게)
  const returnedN = chat.returned ? chat.returned.n : 0;
  useEffect(() => {
    if (!returnedN) return;
    setQuery(chat.returned.text);
    if (inputRef.current) inputRef.current.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [returnedN]);

  // 글의 양에 맞춰 입력 칸 높이를 맞춘다 (최대 높이는 CSS 가 정하고, 넘으면 칸 안에서 스크롤)
  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight}px`;
  }, [query]);

  function handleKeyDown(event) {
    // 한글을 조합하는 중의 Enter 는 글자를 확정하는 것이다 — 보내지 않는다
    if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing || event.keyCode === 229) return;
    event.preventDefault();
    if (!query.trim() || chat.busy) return;
    typed();
    chat.send(query);
    setQuery('');
  }

  // 글로 보내면 읽던 소리를 멈추고, 그 답은 읽지 않는다
  function typed() {
    spokeLast.current = false;
    awaiting.current = null;
    voice.hush();
  }

  function handleSubmit(event) {
    event.preventDefault();
    if (!query.trim() || chat.busy) return;
    typed();
    chat.send(query);
    setQuery('');
  }

  const voiceLine = voice.problem
    ? voice.problem
    : voice.speaking
      ? '말하는 중이에요'
      : voice.mode === 'command'
        ? '듣고 있어요… 말씀하세요'
        : voice.mode === 'wake'
          ? `“${voice.settings.name}아” 하고 불러 보세요`
          : '';

  const canBeTemporary = user.kind !== 'external' && typeof chat.setTemporary === 'function';
  const temporary = Boolean(chat.temporary);

  return (
    <div className={temporary ? 'haegom-chat-container temporary' : 'haegom-chat-container'}>
      {/* 임시 대화 — 빈 화면에서는 켜고 끄는 단추, 대화 중에는 표시만 */}
      {canBeTemporary && !chat.archived && (!hasMessages || temporary) && (
        <div className="temp-chat-bar">
          {hasMessages ? (
            <span className="temp-chat-pill">
              <Icon name="ghost" size={16} /> 임시 대화 · 남지 않아요
            </span>
          ) : (
            <button
              type="button"
              className={temporary ? 'temp-chat-toggle on' : 'temp-chat-toggle'}
              onClick={() => chat.setTemporary(!temporary)}
              aria-pressed={temporary}
              title={temporary ? '임시 대화 끄기' : '임시 대화 — 지난 대화에 남지 않고 기억하지도 않아요'}
            >
              <Icon name="ghost" size={18} /> 임시 대화
            </button>
          )}
        </div>
      )}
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

        {!hasMessages && !chat.archived && temporary && (
          <div className="home-widget-area">
            <div className="portal-home-search-section temp-chat-hero">
              <span className="temp-chat-hero-icon"><Icon name="ghost" size={40} /></span>
              <h1 className="portal-home-welcome">임시 대화예요</h1>
              <p className="portal-home-sub">지난 대화에 남지 않고, 해곰이 기억해 두지도 않아요.</p>
              <p className="portal-home-hint">
                새 대화를 시작하거나 화면을 닫으면 사라져요. 회사 밖 AI 가 답할 때는 내용이 그 AI 로 전달되는 것은 같아요.
              </p>
            </div>
          </div>
        )}

        {!hasMessages && !chat.archived && !temporary && (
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
            {user.kind !== 'external' && (
              <MorningCard
                onSend={(text) => {
                  typed();
                  chat.send(text);
                }}
                onFill={(text) => {
                  setQuery(text);
                  if (inputRef.current) inputRef.current.focus();
                }}
              />
            )}
            {user.kind !== 'external' && (
              <LedgerCard
                onSend={(text) => {
                  typed();
                  chat.send(text);
                }}
                onFill={(text) => {
                  setQuery(text);
                  if (inputRef.current) inputRef.current.focus();
                }}
              />
            )}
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
            {chat.messages.map((msg, index) => {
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
                      question={questionBefore(chat.messages, index)}
                    />
                  </div>
                </div>
              );
            })}
            {/* 쓰는 대로 보여 준다 — 다 오면 위의 답으로 바뀐다 */}
            {chat.busy && chat.live && chat.live.text && (
              <div className="minimal-msg-row bot">
                <div className="minimal-bubble bot">
                  <Markdown text={chat.live.text} className="agent-reply" />
                </div>
              </div>
            )}
            {chat.busy && !(chat.live && chat.live.text) && (
              <div className="minimal-msg-row bot">
                <div className="minimal-loading-state" role="status">
                  <span className="loading-dot" aria-hidden="true" /> {stageLine(chat.live)}
                </div>
              </div>
            )}
            <div ref={endRef} />
          </div>
        )}
      </div>

      <div className="minimal-input-area">
        {/* "새 대화" 단추는 옆 메뉴로 옮겼다 (2026-12-09) */}
        {voiceLine && (
          <p className={`voice-line${voice.problem ? ' problem' : ''}`} role="status" aria-live="polite">
            <span className={`voice-dot${voice.mode === 'command' ? ' live' : ''}`} aria-hidden="true" />
            {voiceLine}
            {voice.speaking && (
              <button type="button" onClick={voice.hush}>
                그만 읽기
              </button>
            )}
          </p>
        )}
        <form className="minimal-search-bar" onSubmit={handleSubmit}>
          {/* 여러 줄을 쓸 수 있다: Enter 는 보내기, Shift+Enter 는 줄바꿈. 글이 늘면 칸이 따라 커진다 */}
          <textarea
            rows={1}
            className="minimal-input"
            aria-label="해곰에게 할 말"
            placeholder={lastMessage && lastMessage.pending ? '다른 말을 해도 돼요…' : temporary ? '남지 않는 대화예요 — 해곰에게 말해 보세요' : '해곰에게 말해 보세요'}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={handleKeyDown}
            disabled={chat.busy}
            ref={inputRef}
          />
          {voice.supported && !chat.busy && (
            <button type="button" className={`minimal-mic-btn${voice.mode === 'command' ? ' on' : ''}`} onClick={voice.toggle} aria-pressed={voice.mode === 'command'} aria-label={voice.mode === 'command' ? '듣기 그만' : '말로 하기'} title="말로 하기">
              <Icon name="mic" size={20} />
            </button>
          )}
          {chat.canStop ? (
            <button type="button" className="minimal-send-btn minimal-stop-btn" onClick={chat.stop} disabled={chat.stopping} aria-label="멈추기" title="멈추기">
              <span className="minimal-stop-square" aria-hidden="true" />
            </button>
          ) : (
            <button type="submit" className="minimal-send-btn" disabled={chat.busy || !query.trim()} aria-label="보내기">
              <Icon name="send" size={20} />
            </button>
          )}
        </form>
        <div className="minimal-input-foot">
          <div className="minimal-disclaimer">AI 가 만든 답이에요. 중요한 내용은 한 번 더 확인해 주세요.</div>
          {/* 두뇌 고르기: 기본은 "알아서" (작업 반장 → 이 PC → 바깥 AI). 바깥 AI 를 고르면 이 PC 를 건너뛰고 바로 그 AI 에게 묻는다 */}
          {chat.brains && chat.brains.length > 0 && (
            <select className="minimal-brain-pick" aria-label="이번 질문에 쓸 두뇌" value={chat.brain || ''} onChange={(e) => chat.setBrain(e.target.value)} disabled={chat.busy}>
              <option value="">알아서 (해곰이 골라요)</option>
              {chat.brains.some((b) => b.where === 'local') && (
                <optgroup label="이 PC">
                  {chat.brains.filter((b) => b.where === 'local').map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name}
                    </option>
                  ))}
                </optgroup>
              )}
              {chat.brains.some((b) => b.where === 'external') && (
                <optgroup label="바깥 AI — 내용을 회사 밖으로 보내요">
                  {chat.brains.filter((b) => b.where === 'external').map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name}
                    </option>
                  ))}
                </optgroup>
              )}
            </select>
          )}
        </div>
      </div>
    </div>
  );
}
