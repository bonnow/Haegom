import { useEffect, useRef, useState } from 'react';
import { useAuth } from '../../auth/useAuth';

// 위젯이 열 수 있는 링크: http(s) 만 허용
function toSafeUrl(value) {
  try {
    const url = new URL(String(value), window.location.origin);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : null;
  } catch {
    return null;
  }
}

// ==========================================
// 커스텀(업로드) 위젯 렌더링
// - sandbox iframe (allow-same-origin 없음) → 포털 쿠키/DOM/API 접근 불가
// - 포털 ↔ 위젯은 postMessage 로만 통신 (window.Haegom SDK 는 서버가 주입)
//   위젯 → 포털: ready, openUrl, startChat
//   포털 → 위젯: context, resize
// ==========================================
export default function CustomWidgetFrame({ definition, src, onStartChat }) {
  const { user } = useAuth();
  const iframeRef = useRef(null);
  const wrapperRef = useRef(null);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    const iframe = iframeRef.current;
    const wrapper = wrapperRef.current;
    if (!iframe || !wrapper) return undefined;

    function post(type, payload) {
      if (iframe.contentWindow) {
        // sandbox 문서는 오리진이 'null' 이라 대상 오리진을 지정할 수 없음 → 민감 정보는 보내지 않는다
        iframe.contentWindow.postMessage({ source: 'haegom-portal', type, payload }, '*');
      }
    }

    function currentSize() {
      const rect = wrapper.getBoundingClientRect();
      return { width: Math.round(rect.width), height: Math.round(rect.height) };
    }

    function handleMessage(event) {
      if (event.source !== iframe.contentWindow) return;
      const data = event.data;
      if (!data || data.source !== 'haegom-widget' || typeof data.type !== 'string') return;
      const payload = data.payload && typeof data.payload === 'object' ? data.payload : {};

      if (data.type === 'ready') {
        post('context', {
          user: {
            displayName: user ? user.displayName : '',
            firstName: user ? (user.displayName || '').split(/\s+/)[0] : '',
            email: user ? user.email : '',
          },
          widget: { type: definition.type, title: definition.title, version: definition.version || null },
          size: currentSize(),
          locale: navigator.language,
          theme: 'light',
        });
      } else if (data.type === 'openUrl') {
        const url = toSafeUrl(payload.url);
        if (url) window.open(url, '_blank', 'noopener,noreferrer');
      } else if (data.type === 'startChat' && onStartChat) {
        const text = String(payload.text || '').trim().slice(0, 500);
        if (text) onStartChat(text);
      }
    }

    window.addEventListener('message', handleMessage);
    const observer = new ResizeObserver(() => post('resize', currentSize()));
    observer.observe(wrapper);
    return () => {
      window.removeEventListener('message', handleMessage);
      observer.disconnect();
    };
  }, [user, definition.type, definition.title, definition.version, onStartChat]);

  return (
    <div ref={wrapperRef} className={loaded ? 'wg-custom-frame loaded' : 'wg-custom-frame'}>
      <iframe
        ref={iframeRef}
        src={src}
        title={definition.title}
        sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox"
        referrerPolicy="no-referrer"
        loading="lazy"
        onLoad={() => setLoaded(true)}
      />
    </div>
  );
}
