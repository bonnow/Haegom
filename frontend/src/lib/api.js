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

export function getErrorMessage(error, fallback) {
  if (error && error.response && error.response.data && error.response.data.error) {
    return error.response.data.error;
  }
  return fallback;
}
