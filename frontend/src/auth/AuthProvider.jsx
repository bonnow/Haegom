import { useCallback, useEffect, useMemo, useState } from 'react';
import { AuthContext } from './authContext';
import { api, UNAUTHORIZED_EVENT } from '../lib/api';

export function AuthProvider({ children }) {
  const [state, setState] = useState({ status: 'loading', user: null });

  // 앱 시작 시 서버 세션 확인
  useEffect(() => {
    let cancelled = false;
    api
      .get('/auth/me')
      .then((res) => {
        if (!cancelled) setState({ status: 'authenticated', user: res.data.user });
      })
      .catch(() => {
        if (!cancelled) setState({ status: 'anonymous', user: null });
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // 다른 API 호출에서 401이 나면 세션 만료로 간주
  useEffect(() => {
    function handleUnauthorized() {
      setState({ status: 'anonymous', user: null });
    }
    window.addEventListener(UNAUTHORIZED_EVENT, handleUnauthorized);
    return () => window.removeEventListener(UNAUTHORIZED_EVENT, handleUnauthorized);
  }, []);

  const setUser = useCallback((user) => {
    setState(user ? { status: 'authenticated', user } : { status: 'anonymous', user: null });
  }, []);

  const logout = useCallback(async () => {
    let redirectTo = '/login';
    try {
      const res = await api.post('/auth/logout');
      redirectTo = res.data.redirectTo || '/login';
    } catch {
      // 세션이 이미 없어도 로그인 화면으로 이동
    }
    setState({ status: 'anonymous', user: null });
    // OIDC IdP 로그아웃(end_session) URL일 수 있으므로 전체 페이지 이동
    window.location.assign(redirectTo);
  }, []);

  const value = useMemo(
    () => ({ status: state.status, user: state.user, setUser, logout }),
    [state, setUser, logout]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}
