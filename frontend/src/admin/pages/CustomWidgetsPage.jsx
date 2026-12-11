import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, getErrorMessage } from '../../lib/api';
import WidgetsTabs from '../components/WidgetsTabs';
import { downloadStarterTemplate } from '../components/customWidgetTemplate';
import { statusBadge } from '../components/customWidgetStatus';

// ==========================================
// 관리자 > Widgets > Custom widgets (목록)
// ==========================================
export default function CustomWidgetsPage() {
  const [widgets, setWidgets] = useState(null);
  const [loadError, setLoadError] = useState('');

  useEffect(() => {
    let cancelled = false;
    api
      .get('/admin/widgets/custom')
      .then((res) => {
        if (!cancelled) setWidgets(res.data.widgets);
      })
      .catch((err) => {
        if (!cancelled) setLoadError(getErrorMessage(err, '직접 만든 위젯을 불러오지 못했어요.'));
      });
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <div className="adm-page wide">
      <header className="adm-page-header">
        <h2 className="adm-page-title">직접 만든 위젯</h2>
        <p className="adm-page-desc">
          위젯을 HTML 파일 하나로 만들어 여기에 올리세요. 게시한 위젯은 모두의(또는 고른 그룹의) 위젯 고르기 화면에 나타나고, 격리된 공간에서 실행돼요.
        </p>
      </header>

      <WidgetsTabs />

      {loadError && <div className="adm-alert error">{loadError}</div>}

      <div className="adm-card">
        <div className="adm-card-header">
          <div>
            <h3 className="adm-card-title">직접 만든 위젯</h3>
            <p className="adm-card-desc">새 버전은 언제든 올릴 수 있어요. 게시하기 전까지 사람들은 지금 쓰는 버전을 계속 봐요.</p>
          </div>
          <div className="adm-footer-right">
            <button type="button" className="adm-btn secondary" onClick={downloadStarterTemplate}>
              예시 파일 받기
            </button>
            <Link to="/admin/widgets/custom/new" className="adm-btn primary adm-link-btn">
              새 위젯
            </Link>
          </div>
        </div>

        {!widgets && !loadError && <p className="adm-help">불러오는 중…</p>}

        {widgets && widgets.length === 0 && (
          <div className="adm-empty">
            <strong>아직 직접 만든 위젯이 없어요</strong>
            <span>
              예시 파일로 시작해 보세요. 로그인한 사람에게 인사하고, 링크를 열고, 해곰에게 질문을 넘기는 방법이 들어 있어요.
            </span>
          </div>
        )}

        {widgets && widgets.length > 0 && (
          <ul className="adm-list">
            {widgets.map((widget) => {
              const badge = statusBadge(widget);
              return (
                <li key={widget.type} className="adm-list-row">
                  <span className="adm-widget-icon" aria-hidden="true">
                    {widget.icon}
                  </span>
                  <div className="adm-list-main">
                    <strong>{widget.title}</strong>
                    <span>
                      {widget.visibility.mode === 'all' ? '모두' : `그룹: ${widget.visibility.groups.join(', ')}`} ·{' '}
                      버전 {widget.versions.length}개 · 수정한 날{' '}
                      {new Date(widget.updatedAt).toLocaleDateString('ko-KR')}
                    </span>
                  </div>
                  <span className={badge.className}>{badge.label}</span>
                  <Link to={`/admin/widgets/custom/${widget.type}`} className="adm-btn secondary small adm-link-btn">
                    관리
                  </Link>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      <div className="adm-card">
        <h3 className="adm-card-title">직접 만든 위젯이 동작하는 방식</h3>
        <ul className="adm-bullets">
          <li>
            모든 것을 HTML 파일 하나에 넣으세요 — 파일 안에 <code>&lt;style&gt;</code> 그리고 <code>&lt;script&gt;</code>. 이미지는 HTTPS 주소나 data URI 로 넣을 수 있어요. 최대 512 KB.
          </li>
          <li>
            위젯은 쿠키를 읽거나, 해곰 API 를 부르거나, 다른 사이트를 가져올 수 없어요. 대신 기본으로 들어 있는 <code>Haegom</code> 객체를 쓰세요: <code>Haegom.on('context', fn)</code> 사용자 이름과 위젯 크기,{' '}
            <code>Haegom.openUrl(url)</code> 링크 열기, <code>Haegom.startChat(text)</code> 질문 시작하기.
          </li>
          <li>게시한 뒤에는 기본 배치에 넣거나 사람들이 직접 고르게 하세요.</li>
        </ul>
      </div>
    </div>
  );
}
