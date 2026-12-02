# 위젯 그리드 / 레이아웃

## 동작

- **12열 그리드**, 1행 = 60px, 간격 16px. 위젯 위치·크기는 칸 단위 `{ i, type, x, y, w, h }`.
- **자유 리사이즈**: 편집 모드에서 카드를 끌면 이동, 오른쪽 아래 모서리를 끌면 크기 조절.
  위젯 타입마다 `minSize` / `maxSize` 제한 (`backend/widgets/catalog.js`).
- 겹치면 아래로 밀어내고, 빈 공간은 위로 당긴다 (vertical compaction).
- **키보드**: 위젯에 포커스 후 방향키 = 이동, Shift+방향키 = 크기, Delete = 제거.
- 화면(그리드 영역)이 720px보다 좁으면 한 줄로 쌓아서 보여주고 편집은 막는다.

## 기본 레이아웃과 사용자 레이아웃

| 상황 | 사용자에게 보이는 것 |
|---|---|
| 한 번도 편집 안 함 | 관리자 기본 레이아웃 (관리자가 바꾸면 즉시 반영) |
| 편집 후 저장 | 내 레이아웃 + 관리자가 **고정(locked)** 한 위젯 |
| Reset 후 저장 | 내 레이아웃 삭제 → 다시 기본 레이아웃을 따라감 |

- 고정 위젯은 사용자가 **제거할 수 없고**, 이동/크기 조절은 가능.
- 관리자가 새로 고정한 위젯이 사용자 레이아웃에 없으면 맨 아래에 자동 추가.
  같은 타입을 사용자가 이미 배치해 두었다면 그 자리를 고정 위젯으로 인정 (중복 없음).
- `locked` 는 사용자 레이아웃에 저장하지 않고, 조회할 때 관리자 설정으로 계산.

## API

| Method | Path | 권한 | 설명 |
|---|---|---|---|
| GET | `/api/widgets` | 로그인 | `{ cols, catalog, layout, defaultLayout, customized }` |
| GET | `/api/widgets/data/:type` | 로그인 | 위젯 본문 데이터 (`?fresh=1` 이면 캐시 무시) |
| PUT | `/api/widgets/quick-links` | 로그인 | `{ own, hidden }` 내 퀵 링크 저장 |
| DELETE | `/api/widgets/quick-links` | 로그인 | 내 퀵 링크 삭제 → 관리자 링크만 |
| POST | `/api/widgets/actions/:type/:action` | 로그인 | 위젯 버튼으로 시작하는 쓰기 (허용 목록만) |
| PUT | `/api/widgets/layout` | 로그인 | `{ layout }` 저장 (서버에서 검증·정규화) |
| DELETE | `/api/widgets/layout` | 로그인 | 내 레이아웃 삭제 → 기본값 |
| GET | `/api/admin/widgets/default` | admin | 기본 레이아웃 + 버전/수정자 |
| PUT | `/api/admin/widgets/default` | admin | `{ layout }` (항목별 `locked` 지정 가능) |
| GET | `/api/admin/widgets/content` | admin | 공지 · 추천 앱 · 퀵 링크 |
| PUT | `/api/admin/widgets/content/:section` | admin | `{ items }` 섹션 통째로 저장 |

서버 검증: 알 수 없는 타입·중복 id·잘못된 숫자 → 400, 최대 40개, 크기는 min/max로 보정, 겹침은 자동 해소.


## 위젯 본문 (실제 데이터)

위젯은 껍데기가 아니라 각자 `/api/widgets/data/<type>` 에서 자기 데이터를 가져온다.
데이터가 어디서 오는지는 두 갈래다.

| 위젯 | 데이터 |
|---|---|
| Company updates | 관리자가 등록한 공지 |
| Featured apps | 관리자가 등록한 앱 |
| Quick links | 관리자가 등록한 링크 + 사용자가 담은 링크 |
| Requests | ServiceNow `my_tickets` · `my_approvals`, Jira `my_issues` |
| Inbox summary | ServiceNow 승인·배정된 일·내 티켓 + Microsoft 365 오늘 일정 |
| My latest ticket | ServiceNow `my_tickets` → `get_ticket`, 나를 기다리는 승인 |
| Popular content | ServiceNow `popular_knowledge` |
| Knowledge authors | ServiceNow `knowledge_authors` |
| Calendar | Microsoft 365 `my_events` (없으면 달력만) |
| Quick request | ServiceNow `create_incident` (쓰기) |

- **권한은 한 곳에서만 판단한다.** 위젯은 `integrations/tools.buildToolset(user)` 가 준 도구만 쓴다 —
  관리자가 끄지 않았고, 사용자가 공개 대상 그룹에 드는 연동만 들어 있다. 실행도 `tools.execute` 를 거치므로
  활동 기록(Integrations › Activity)에 `source: widget` 으로 남는다.
- **연결이 없는 것은 오류가 아니다.** 제공자는 `status` 로 답한다 — `ok` / `empty` / `not_configured` / `error`.
  위젯은 상태마다 다른 문구를 보여주고, 사용자는 빈 카드 대신 무엇이 없는지 읽게 된다.
- 사용자·위젯별로 **60초 캐시**. 위젯이 여러 개 떠 있어도 외부 시스템을 반복해서 부르지 않는다.
- **쓰기는 허용 목록만** (`data.js` 의 `WRITE_ACTIONS`): 빠른 요청(인시던트 생성), 승인/반려.
  버튼을 누른 것이 곧 확인이라 `confirmed: true` 로 기록된다.
- 관리자 기본 레이아웃 편집 화면은 배치만 보면 되므로 데이터를 부르지 않는다 (`<WidgetContent preview />`).

점검: `npm run widgets:check` (backend) — 링크 정규화, 공개 대상, 연결 없음 처리, 허용 목록.

## 퀵 링크 — 관리자 링크 + 내 링크

위젯 레이아웃과 같은 규칙을 그대로 쓴다.

| 상황 | 사용자에게 보이는 것 |
|---|---|
| 한 번도 편집 안 함 | 관리자 링크 (관리자가 추가하면 즉시 반영) |
| 편집 후 저장 | 관리자 링크(숨긴 것 제외) + 내 링크 |
| Reset 후 저장 | 내 설정 삭제 → 다시 관리자 링크만 |

- 관리자가 **고정(🔒)** 한 링크는 숨길 수 없다. 나머지 관리자 링크는 숨겼다가 되돌릴 수 있다.
- 숨김 목록은 저장할 때 "지금 나에게 보이는, 고정되지 않은 관리자 링크" 로 걸러진다 —
  관리자가 링크를 지우거나 고정하면 사용자 쪽 숨김도 자연스럽게 사라진다.
- 내 링크는 1인당 최대 20개, URL 은 관리자 링크와 같은 규칙으로 걸러진다.
- 추가·삭제·숨김은 모두 **위젯 안에서** 한다 (Edit links → ＋ Add).
- 저장 위치는 PostgreSQL `user_quick_links`. `user_id` 는 키 해시, `links` 는 컬럼 암호화 대상
  (`security/catalog.js` 의 `user_quick_links.links`, class `content`).

## 관리자가 채우는 콘텐츠

`/admin/widgets/content` 의 **Portal content** 탭에서 공지 · 추천 앱 · 퀵 링크를 편집한다.
항목마다 공개 대상(IdP 그룹)을 줄 수 있고, 비우면 전 직원에게 보인다.
링크는 저장할 때 `http(s)` 와 같은 오리진의 경로만 남기고 나머지(`javascript:`, `data:`, `//호스트`)는 버린다.
저장 위치는 PostgreSQL `app_documents` · `widgets.portal-content`.

## 파일

- `backend/widgets/catalog.js` — 기본 제공 위젯 + 게시된 커스텀 위젯(사용자별 공개 대상 필터), 설치 직후 기본 레이아웃
- `backend/widgets/layout.js` — 서버 검증/정규화 (프론트 엔진과 같은 규칙)
- `backend/widgets/store.js` — PostgreSQL `app_documents` · `widgets.default-layout`, `user_widget_layouts` (예전 JSON 은 첫 실행 때 가져옴)
- `frontend/src/portal/widgets/gridLayout.js` — 레이아웃 엔진 (순수 함수)
- `frontend/src/portal/widgets/WidgetGrid.jsx` — 드래그/리사이즈/키보드 그리드 컴포넌트 (외부 라이브러리 없음)
- `backend/widgets/data.js` — 위젯 본문 데이터 제공자 + 쓰기 허용 목록 (`npm run widgets:check`)
- `backend/widgets/portalContent.js` — 관리자가 채우는 공지·앱·링크 (정규화·공개 대상)
- `backend/widgets/quickLinks.js` — 사용자별 퀵 링크 (관리자 링크 병합·숨김)
- `frontend/src/portal/widgets/useWidgetData.js` + `builtin/` — 위젯별 본문 컴포넌트
- `frontend/src/admin/pages/PortalContentPage.jsx` — 관리자 Portal content 탭
- `frontend/src/admin/pages/WidgetDefaultsPage.jsx` — 관리자 기본 레이아웃 편집

## 다음 단계

- ~~커스텀 HTML 위젯 업로드~~ → 완료, `docs/custom-widgets.md` 참고
- 위젯 크기별 콘텐츠(작을 때 요약, 클 때 상세)
- 공지 예약 게시·만료일
- Confluence/SharePoint 를 Popular content 의 두 번째 출처로
- ~~사용자 레이아웃 저장소를 DB 로~~ → 완료 (`docs/database.md`)
