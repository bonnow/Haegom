import { useCallback, useEffect, useMemo, useState } from 'react';
import { api, getErrorMessage } from '../../lib/api';
import { layoutsEqual } from './gridLayout';

// 로그인 사용자의 위젯 카탈로그 + 레이아웃을 서버와 동기화
export function useWidgetLayout() {
  const [state, setState] = useState({ status: 'loading', error: '', data: null });

  useEffect(() => {
    let cancelled = false;
    api
      .get('/widgets')
      .then((res) => {
        if (!cancelled) setState({ status: 'ready', error: '', data: res.data });
      })
      .catch((err) => {
        if (!cancelled) setState({ status: 'error', error: getErrorMessage(err, "위젯을 불러오지 못했어요."), data: null });
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const data = state.data;

  // 기본 레이아웃과 같으면 내 레이아웃을 지워서 이후 관리자 변경을 계속 따라가게 한다
  const save = useCallback(
    async (draft) => {
      const res = layoutsEqual(draft, data.defaultLayout)
        ? await api.delete('/widgets/layout')
        : await api.put('/widgets/layout', { layout: draft });
      setState({ status: 'ready', error: '', data: res.data });
    },
    [data]
  );

  const catalogByType = useMemo(
    () => (data ? Object.fromEntries(data.catalog.map((definition) => [definition.type, definition])) : {}),
    [data]
  );

  return {
    status: state.status,
    error: state.error,
    catalog: data ? data.catalog : [],
    catalogByType,
    layout: data ? data.layout : [],
    defaultLayout: data ? data.defaultLayout : [],
    customized: data ? data.customized : false,
    save,
  };
}
