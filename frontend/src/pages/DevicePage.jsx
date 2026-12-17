// ==========================================
// 기기 등록 링크 (/device/<값>) — 이 링크를 연 기기를 그 사람의 기기로 등록한다 (backend/auth/devices.js)
//   사무실 밖에서는 등록한 기기만 들어올 수 있다. 링크만으로 들어오지는 못한다 — 등록한 뒤 비밀번호로 로그인한다.
// ==========================================
import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api, getErrorMessage } from '../lib/api';
import { FullPageLoader } from '../auth/RequireAuth';
import { Brand } from '../brand/Brand';

export default function DevicePage() {
  const { token } = useParams();
  const [info, setInfo] = useState(null);
  const [gone, setGone] = useState('');
  const [done, setDone] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let cancelled = false;
    api
      .get(`/auth/device/${encodeURIComponent(token)}`)
      .then((res) => !cancelled && setInfo(res.data))
      .catch((err) => !cancelled && setGone(getErrorMessage(err, '이 링크를 열지 못했어요. 잠시 뒤 다시 해 보세요.')));
    return () => {
      cancelled = true;
    };
  }, [token]);

  async function register() {
    setBusy(true);
    setError('');
    try {
      const res = await api.post(`/auth/device/${encodeURIComponent(token)}`);
      setDone(res.data);
    } catch (err) {
      if (err.response && err.response.status === 404) setGone(getErrorMessage(err, '이 링크는 쓸 수 없어요.'));
      else setError(getErrorMessage(err, '등록하지 못했어요. 다시 시도해 주세요.'));
    }
    setBusy(false);
  }

  const shell = (children) => (
    <div className="auth-page">
      <div className="auth-brand">
        <Brand />
      </div>
      <div className="auth-card">{children}</div>
    </div>
  );

  if (gone) {
    return shell(
      <>
        <h1 className="auth-title">이 링크는 쓸 수 없어요</h1>
        <p className="auth-subtitle">{gone}</p>
        <Link to="/login" className="auth-primary-btn auth-link-btn">
          로그인 화면으로
        </Link>
      </>
    );
  }
  if (!info) return <FullPageLoader />;

  if (done) {
    return shell(
      <>
        <h1 className="auth-title">이 기기를 등록했어요</h1>
        <p className="auth-subtitle">
          이제 이 기기({done.label})에서는 사무실 밖에서도 비밀번호만 넣으면 들어올 수 있어요. 90일 동안 안 쓰면 등록이 풀려요.
        </p>
        <Link to="/login" className="auth-primary-btn auth-link-btn">
          로그인하기
        </Link>
      </>
    );
  }

  // 사무실 안 주소로 열었다 — 여기서 등록해도 밖에서는 알아보지 못한다
  if (!info.outside) {
    return shell(
      <>
        <h1 className="auth-title">밖 주소에서 열어 주세요</h1>
        <p className="auth-subtitle">기기 등록은 사무실 밖에서 쓰는 주소에서만 돼요. 아래 단추로 다시 열어 주세요.</p>
        {info.outsideUrl && (
          <a className="auth-primary-btn auth-link-btn" href={`${info.outsideUrl}/device/${encodeURIComponent(token)}`}>
            {info.outsideUrl.replace(/^https:\/\//, '')} 에서 열기
          </a>
        )}
      </>
    );
  }

  return shell(
    <>
      <h1 className="auth-title">이 기기를 등록할까요?</h1>
      <p className="auth-subtitle">
        {info.displayName} 님의 해곰에 이 기기({info.label})를 등록해요. 사무실 밖에서는 등록한 기기에서만 들어올 수 있어요.
      </p>
      <ul className="auth-notes">
        <li>앞으로 해곰을 쓸 기기에서 눌러 주세요. 남의 기기나 같이 쓰는 PC 에서는 누르지 마세요.</li>
        <li>등록한 뒤에도 비밀번호로 로그인해야 해요.</li>
      </ul>
      {error && (
        <div className="auth-alert error" role="alert">
          {error}
        </div>
      )}
      <button type="button" className="auth-primary-btn" onClick={register} disabled={busy}>
        {busy ? '등록하는 중…' : '이 기기 등록하기'}
      </button>
    </>
  );
}
