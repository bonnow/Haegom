# 커스텀(업로드) 위젯

관리자가 **HTML 파일 하나**를 올리고, 이름·아이콘·크기 제한·공개 대상은 관리자 화면 폼에서 입력한다.

## 흐름

1. `/admin/widgets/custom` → **New widget** → 정보 입력 + HTML 파일 선택 → 초안(Draft) 생성 (v1)
2. 편집 화면 오른쪽 **Preview** 에서 최소/기본/최대 크기로 확인
3. 버전 표에서 **Publish** → 사용자 위젯 선택 패널에 표시 (공개 대상에 한해)
4. 수정할 때는 새 파일을 **Upload as new version** → 미리보기 → Publish.
   이전 버전을 다시 Publish 하면 롤백 (버전은 최근 10개 보관, 게시 중인 버전은 항상 유지)
5. **Unpublish**: 삭제하지 않고 모든 곳에서 숨김 (이미 배치한 사용자 레이아웃에서도 숨겨짐)
6. 게시 후 `Default layout` 탭에서 기본 레이아웃에 넣거나 고정(🔒)할 수 있음

공개 대상은 "Everyone" 또는 IdP 그룹 목록(대소문자 무시). 대상이 아닌 사용자에게는 카탈로그·레이아웃·프레임 URL 모두 404.

## 보안 모델

위젯 HTML은 포털과 같은 서버에서 내려주지만 **항상 격리된 문서**로 실행된다.

| 장치 | 효과 |
|---|---|
| 응답 헤더 `Content-Security-Policy: sandbox allow-scripts …` | 문서 오리진이 `null` — URL을 직접 열어도 포털 쿠키/localStorage 접근 불가 |
| iframe `sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox"` (allow-same-origin 없음) | 부모(포털) DOM 접근 불가 |
| `connect-src 'none'` | fetch / XHR / WebSocket 차단 → 데이터 유출·Haegom API 호출 불가 |
| `form-action 'none'`, `base-uri 'none'`, `frame-ancestors 'self'` | 폼 전송 차단, 포털 밖 임베드 차단 |
| 포털 측 postMessage 처리 | `event.source` 가 해당 iframe 인 메시지만, 허용된 타입만 처리. 링크는 http(s)만 |

샌드박스 테스트(브라우저)에서 확인한 결과: `document.cookie`, `localStorage`, `parent.document` → SecurityError, `fetch`/`XHR` → 차단, `window.origin` → `null`.

허용되는 리소스: 인라인 `<script>`/`<style>`, 이미지·미디어는 `https:` 또는 `data:` URI, 폰트는 `data:`. 외부 스크립트/CSS 파일은 불가 (한 파일에 인라인).

## 위젯 SDK (`window.Haegom`)

포털이 문서 맨 앞에 자동으로 주입한다. 별도 로드 불필요.

```js
Haegom.on('context', (ctx) => {
  // ctx.user: { displayName, firstName, email }
  // ctx.widget: { type, title, version }
  // ctx.size: { width, height }  (px)
  // ctx.locale, ctx.theme
});
Haegom.on('resize', (size) => { /* 사용자가 위젯 크기를 바꿀 때 */ });
Haegom.getContext();                 // 마지막으로 받은 context
Haegom.openUrl('https://…');        // 새 탭으로 링크 열기 (http/https 만)
Haegom.startChat('질문 내용');        // 홈 입력창에 질문을 채워줌 (전송은 사용자가)
```

관리자 화면의 **Download template** 이 위 API를 모두 쓰는 예제 파일을 내려준다.

## API (admin)

| Method | Path | 설명 |
|---|---|---|
| GET | `/api/admin/widgets/custom` | 목록 |
| POST | `/api/admin/widgets/custom` | 생성 (JSON 메타데이터) → `custom_<이름>` 타입 발급 |
| GET / PUT / DELETE | `/api/admin/widgets/custom/:type` | 조회 / 메타데이터 수정 / 삭제 |
| POST | `/api/admin/widgets/custom/:type/versions` | 본문 `text/html` 원문, 헤더 `X-Filename` → 새 버전 (최대 512 KB) |
| POST | `/api/admin/widgets/custom/:type/publish` | `{ version }` 게시 |
| POST | `/api/admin/widgets/custom/:type/unpublish` | 게시 중단 |
| GET | `/api/widgets/custom/:type/frame` | (로그인) 게시 버전 HTML — 공개 대상만 |
| GET | `/api/widgets/custom/:type/frame?preview=1&version=N` | (admin) 미리보기 |

## 저장 위치

- PostgreSQL `app_documents` · `widgets.custom` — 메타데이터·버전·게시 상태
- PostgreSQL `custom_widget_files` — 업로드 원본 HTML (버전별)
- 예전 `backend/data/widgets/custom/` 파일은 첫 실행 때 가져온다 (`docs/database.md`)

## 남은 과제

- 위젯이 사내 시스템 데이터를 써야 할 때: 백엔드 커넥터를 통한 **허용 목록 기반 데이터 API**를 SDK에 추가 (`Haegom.request('servicenow.myTickets')` 같은 형태, 관리자가 위젯별 권한 부여)
- 업로드 HTML 정적 검사(외부 리소스 URL 목록 표시 등)
- 게시 승인 워크플로(작성자/승인자 분리)가 필요한 고객사 대응
