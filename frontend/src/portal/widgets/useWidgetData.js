import { useCallback, useEffect, useState } from 'react';
import { api, getErrorMessage } from '../../lib/api';

// 위젯 본문 데이터 (/api/widgets/data/:type)
//   status: loading | ok | empty | not_configured | error
//   서버가 60초 캐시를 하므로 위젯이 여러 개 떠 있어도 외부 시스템을 반복해서 부르지 않는다.
//   reload() 는 캐시를 건너뛰고 다시 가져온다 (위젯에서 무언가를 실행한 직후).
export function useWidgetData(type, { enabled = true } = {}) {
  const [state, setState] = useState({ status: 'loading', data: null, error: '' });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!enabled) return undefined;
    let cancelled = false;
    api
      .get(`/widgets/data/${type}`, { params: attempt > 0 ? { fresh: 1 } : undefined })
      .then((res) => {
        if (cancelled) return;
        const data = res.data || {};
        setState({ status: data.status || 'ok', data, error: data.error || '' });
      })
      .catch((err) => {
        if (!cancelled) setState({ status: 'error', data: null, error: getErrorMessage(err, "이 위젯을 불러오지 못했어요.") });
      });
    return () => {
      cancelled = true;
    };
  }, [enabled, type, attempt]);

  const reload = useCallback(() => setAttempt((previous) => previous + 1), []);

  return { status: enabled ? state.status : 'idle', data: state.data, error: state.error, reload };
}
