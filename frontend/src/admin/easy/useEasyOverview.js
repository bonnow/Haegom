import { useCallback, useEffect, useState } from 'react';
import { api, getErrorMessage } from '../../lib/api';

// 쉬운 설정 화면들이 같이 쓰는 한눈 요약 (/api/admin/easy)
export function useEasyOverview() {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');

  const load = useCallback(() => {
    return api
      .get('/admin/easy')
      .then((res) => {
        setData(res.data);
        setError('');
      })
      .catch((err) => setError(getErrorMessage(err, '설정을 불러오지 못했어요. 잠시 뒤 다시 열어 주세요.')));
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  return { data, error, reload: load };
}
