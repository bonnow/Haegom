import axios from 'axios';

// 모든 API는 같은 오리진의 /api 로 호출 (개발: Vite 프록시 → :3000, 운영: 리버스 프록시)
// 세션은 httpOnly 쿠키로 유지되므로 토큰을 JS에서 다루지 않는다.
export const api = axios.create({
  baseURL: '/api',
  withCredentials: true,
  // 서버의 CSRF 방어: 쿠키 세션으로 상태를 바꾸는 요청은 이 헤더가 있어야 한다.
  // 다른 사이트의 스크립트는 CORS 때문에 이 헤더를 붙여 보낼 수 없다.
  headers: { 'X-Haegom-CSRF': '1' },
});

export const UNAUTHORIZED_EVENT = 'haegom:unauthorized';

api.interceptors.response.use(
  (response) => response,
  (error) => {
    const status = error.response ? error.response.status : 0;
    const url = (error.config && error.config.url) || '';
    // 세션 만료 시 전역으로 알려 로그인 화면으로 보냄 (/auth/* 자체 호출은 제외)
    if (status === 401 && !url.startsWith('/auth/')) {
      window.dispatchEvent(new Event(UNAUTHORIZED_EVENT));
    }
    return Promise.reject(error);
  }
);

/**
 * 쓰는 대로 받는 요청 (text/event-stream) — 대화창이 쓴다 (backend/agent/index.js 의 openStream).
 *   서버가 조각을 보낼 때마다 onEvent(조각) 을 부르고, 마지막 결과({ data })를 돌려준다 — api.post 와 같은 모양이다.
 *   오류는 api.post 와 같은 모양(error.response.status / data.error)으로 던진다.
 *   서버가 예전 방식(JSON)으로 답해도 그대로 받는다.
 */
export async function postStream(path, body, onEvent) {
  const fail = (status, data) => {
    if (status === 401 && !path.startsWith('/auth/')) window.dispatchEvent(new Event(UNAUTHORIZED_EVENT));
    const error = new Error((data && data.error) || `request failed (${status})`);
    error.response = { status, data: data || {} };
    return error;
  };
  const res = await fetch(`/api${path}`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json', 'X-Haegom-CSRF': '1', Accept: 'text/event-stream' },
    body: JSON.stringify(body),
  });
  const type = res.headers.get('content-type') || '';
  if (!res.ok || !type.includes('text/event-stream') || !res.body) {
    let data = null;
    try {
      data = await res.json();
    } catch {
      data = null;
    }
    if (!res.ok) throw fail(res.status, data);
    return { data: data || {} };
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let done = null;
  const take = (chunk) => {
    const data = chunk
      .split(/\r?\n/)
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).trimStart())
      .join('\n');
    if (!data) return;
    let event;
    try {
      event = JSON.parse(data);
    } catch {
      return;
    }
    if (event.type === 'done') done = event.result || {};
    else if (event.type === 'error') throw fail(event.status || 502, { error: event.error });
    else if (onEvent) onEvent(event);
  };
  for (;;) {
    const { value, done: ended } = await reader.read();
    buffer += decoder.decode(value || new Uint8Array(), { stream: !ended });
    let match;
    while ((match = buffer.match(/\r?\n\r?\n/))) {
      take(buffer.slice(0, match.index));
      buffer = buffer.slice(match.index + match[0].length);
    }
    if (ended) break;
  }
  if (buffer.trim()) take(buffer);
  // 끝까지 못 받았다 (연결이 끊겼다) — 답은 서버에 남아 있을 수 있다
  if (!done) throw fail(0, { error: '답을 받는 중에 연결이 끊겼어요. 대화 기록에서 다시 열어 보세요.' });
  return { data: done };
}

export function getErrorMessage(error, fallback) {
  if (error && error.response && error.response.data && error.response.data.error) {
    return error.response.data.error;
  }
  return fallback;
}
