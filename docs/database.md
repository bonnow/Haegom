# 데이터베이스 (PostgreSQL) · 대화 기록 · 보관 정책

설정, 대화 기록, 사용량 통계, 로그인 세션을 모두 **PostgreSQL** 에 저장한다.
JSON 파일 저장은 없어졌고, 예전 파일은 첫 실행 때 한 번 가져온다.

- 여러 대의 서버를 띄워도 같은 DB 를 보면 설정·세션·대화가 공유된다
- 데이터가 끝없이 늘지 않도록 **보관 정책 + 1시간마다 정리 작업**이 돈다 (관리자 > Data & Storage)

## 설치

### 1) PostgreSQL 준비

PostgreSQL **14 이상**이 필요하다. **pgvector 확장**은 선택이지만 권장한다.

- 개발용 (Docker):

  ```bash
  cd backend
  docker compose -f docker-compose.db.yml up -d
  # pgvector/pgvector:pg17, DB/사용자 haegom, 비밀번호 haegom-dev, 포트 5432
  ```

- 운영: 회사 표준 PostgreSQL 에 DB 와 사용자를 만든다.

  ```sql
  CREATE USER haegom WITH PASSWORD '...';
  CREATE DATABASE haegom OWNER haegom;
  -- pgvector 를 쓸 경우 (확장 설치 권한이 있는 계정으로)
  \c haegom
  CREATE EXTENSION IF NOT EXISTS vector;
  ```

앱 계정에 테이블 생성 권한이 있으면, 테이블은 서버가 시작할 때 자동으로 만든다.

### 2) 접속 정보

`backend/.env.example` 을 `backend/.env` 로 복사하고 값을 채운다. `.env` 는 git 에서 제외된다.

```bash
DATABASE_URL=postgresql://haegom:비밀번호@db-host:5432/haegom
# DATABASE_SSL=require
# DATABASE_POOL_MAX=10
```

`DATABASE_URL` 이 없으면 표준 `PGHOST`/`PGUSER`/`PGPASSWORD`/`PGDATABASE`(기본 `haegom`) 를 쓴다.

### 3) 패키지 설치 후 실행

```bash
cd backend
npm install      # pg 드라이버가 새로 추가됨
npm start
```

DB 에 연결하지 못하면 3초 간격으로 10번 다시 시도한다. 그래도 안 되면 원인 힌트를 출력하고 종료한다.
원인 힌트의 예: DB 없음, 비밀번호 틀림, 서버 꺼짐.

## 첫 실행 — 예전 JSON 데이터 가져오기

DB 에 가져온 기록이 없으면 아래 파일을 찾아 **한 번만** 옮긴다.
결과는 관리자 > Data & Storage 의 "Moved from the previous version" 에 표시된다.

| 예전 파일 | DB |
|---|---|
| `auth.json` | `app_documents` · `auth` |
| `data/llm/registry.json` | `app_documents` · `llm.registry` |
| `data/integrations/integrations.json` | `app_documents` · `integrations` |
| `data/widgets/default-layout.json` | `app_documents` · `widgets.default-layout` |
| `data/widgets/custom/registry.json`, `custom/<type>/v<N>.html` | `app_documents` · `widgets.custom`, `custom_widget_files` |
| `data/widgets/user-layouts.json` | `user_widget_layouts` |
| `mapping.json`, `schedule.json` | `app_documents` · `servicenow.mapping`, `servicenow.schedule` |
| `data/llm/usage.json` | `llm_usage_daily` |
| `data/integrations/activity.json` | `tool_activity` |

- 원래 파일은 **지우지 않는다**. 더 이상 읽지 않으니 확인 후 백업하고 정리하면 된다.
- 여러 서버가 동시에 시작해도 한 곳에서만 실행된다 (advisory lock).

## 꼭 챙길 것

- **`backend/data/master.key`**: API 키·비밀번호 암호화 키이며 DB 에 들어가지 않는다.
  - DB 만 백업하고 이 파일을 잃으면 저장된 시크릿을 복호화할 수 없다. **DB 백업과 함께 따로 보관**한다.
  - 또는 `HAEGOM_MASTER_KEY` 환경변수로 지정한다.
- **서버를 여러 대로 운영할 때**: 모든 서버에 같은 `SESSION_SECRET`, 같은 `HAEGOM_MASTER_KEY`, 같은 `DATABASE_URL` 을 쓴다.
- **DB 백업**: `pg_dump` 등 회사 표준 방식을 따른다. 대화 원문이 들어 있으므로 백업본 접근 권한을 제한한다.

## 대화 기록 (Chat history)

- 포털 대화는 메시지마다 DB 에 저장된다. 서버를 재시작해도 이어서 할 수 있고, "실행 전 확인" 대기 상태도 유지된다.
- 포털 **Chat history** (`/history`) 에서 할 수 있는 일:
  - 내 대화를 날짜별로 보기
  - 검색 (제목·메시지·요약)
  - 열어서 이어서 대화하기
  - 한 개 또는 전체 삭제
- 한 대화에 동시에 두 요청이 들어오면 두 번째는 409 를 받는다.
  - 대화 행의 `busy_until` 로 잠그며, 180초가 지나면 자동으로 풀린다.
  - 여러 서버에서도 동작한다.
- 모델에는 최근 40개 메시지만 보낸다. 한 대화는 최대 1,000개 메시지까지 저장한다.
- 관리자 테스트 대화(Integrations › Assistant)는 `source = 'playground'` 로 따로 저장되고, 짧게 보관한다.

## 보관 정책 · 정리 작업

관리자 > **Data & Storage** (`/admin/data`) 에서 설정한다.

| 항목 | 기본값 | 동작 |
|---|---|---|
| Keep full conversations | 90일 | 마지막 메시지 후 이 기간이 지나면 모델로 **요약 + 임베딩**을 남기고 원문 메시지를 삭제 |
| Keep summaries | 365일 | 마지막 메시지 후 이 기간이 지나면 요약도 삭제 (원문 기간보다 짧게 설정 불가) |
| Conversations per person | 300개 | 넘으면 오래된 대화부터 삭제 |
| Admin test conversations | 7일 | 관리자 테스트 대화 삭제 |
| Tool activity | 90일 | 도구 실행 기록 삭제 |
| Model usage statistics | 400일 | 일별 사용량 행 삭제 |
| Storage warning | 20 GB | DB 크기가 넘으면 화면 경고 + 서버 로그 |

정리 작업의 동작 방식:

- **실행 주기**: 서버 시작 2분 후, 이후 1시간마다 실행한다. 여러 서버 중 한 곳에서만 돈다 (advisory lock).
- **요약 처리량**: 한 번에 최대 50개, 4분까지만 요약하고 나머지는 다음 회차로 넘긴다.
- **모델 장애 시**:
  - 답변 모델이 꺼져 있으면 요약을 미루고 다음에 다시 시도한다 (원문 유지).
  - 기한을 3일 넘겨도 계속 실패하면, 첫 질문과 마지막 답변을 모은 **간단 요약**으로 대신한다. 저장 공간이 계속 늘지 않게 하기 위해서다.
- **사용 중인 대화**: 지금 답변 중인 대화(잠금 중)는 건드리지 않는다.
- **그 밖의 정리**: 만료된 로그인 세션을 지우고, 첫 메시지가 저장되지 않은 빈 대화도 하루 뒤 지운다.
- **수동 실행**: 화면의 **Run cleanup now** 로 즉시 실행할 수 있다. 결과는 "Cleanup" 카드에 남는다.
- **요약된 대화**: 포털에서 열면 요약만 보이며, 이어서 대화할 수는 없다 (새 대화 시작 안내).
- **pgvector**: 설치돼 있으면 요약 임베딩을 `conversations.summary_embedding` 에 저장한다 (나중에 "예전에 얘기했던 것" 검색용).
  없으면 텍스트 요약만 저장한다.

PostgreSQL 은 지운 행의 공간을 재사용하므로 DB 파일 크기가 바로 줄지는 않는다.
autovacuum 이 켜져 있는지 확인하고, 크게 줄여야 할 때만 DBA 와 `VACUUM FULL` 을 검토한다.

## 테이블

| 테이블 | 내용 |
|---|---|
| `schema_migrations` | 적용된 스키마 버전 |
| `app_meta` | 가져오기 결과, 마지막 정리 결과 |
| `app_documents` | JSON 설정 문서 (`key`, `value jsonb`, `version`, `updated_by`) — 인증·모델·연동·위젯·매핑·일정·골든 데이터 채점 기준(`servicenow.golden.score`)과 마지막 동기화 결과(`servicenow.golden.lastRun`)·보관 정책 |
| `user_sessions` | 로그인 세션 (express-session) |
| `user_widget_layouts` | 사용자별 위젯 배치 |
| `user_quick_links` | 사용자가 담은 퀵 링크 + 숨긴 관리자 링크 (`links` 는 암호화 대상) |
| `tool_activity.identity` | 이 호출을 누구의 권한으로 했는지 (`service` / `impersonate` / `denied`) |
| `custom_widget_files` | 커스텀 위젯 HTML 버전 |
| `llm_usage_daily` | 일·모델·용도별 요청/토큰/비용 집계 |
| `tool_activity` | 도구 실행 기록 (인자는 앞 300자, 결과 본문은 저장하지 않음) |
| `conversations` | 대화 (제목, 상태 `active`/`summarized`, 확인 대기, 잠금, 요약, 임베딩) |
| `conversation_messages` | 메시지 (user / assistant / tool, 도구 호출, 화면 표시용 단계) |

설정 문서의 저장과 동기화:

- 서버 메모리에 캐시하고, 저장할 때는 행을 잠근 뒤(`SELECT … FOR UPDATE`) `version` 을 올린다.
- 다른 서버에는 `LISTEN/NOTIFY` (`haegom_documents` 채널) 로 알려 캐시를 갱신한다.
- 여러 관리자가 동시에 저장해도 서로 덮어쓰지 않는다.

사용량과 실행 기록의 저장:

- 요청마다 쓰지 않고 몇 초씩 모아서 쓴다.
- 서버를 정상 종료(SIGTERM/SIGINT)하면 남은 기록을 저장하고 닫는다.

## API

| 메서드 | 경로 | 권한 | 설명 |
|---|---|---|---|
| GET | `/api/agent/conversations?q=&before=` | 로그인 | 내 대화 목록 (30개씩, `nextBefore` 로 다음 페이지) + 보관 기간 |
| GET | `/api/agent/conversations/:id` | 로그인 | 대화 내용 (요약된 대화는 `summary` 만) |
| DELETE | `/api/agent/conversations/:id` | 로그인 | 대화 삭제 |
| DELETE | `/api/agent/conversations` | 로그인 | 내 대화 전체 삭제 |
| GET | `/api/admin/data` | admin | DB 상태, 저장 공간, 보관 정책(기본값·허용 범위), 마지막 정리 결과, 가져오기 결과 |
| PUT | `/api/admin/data/retention` | admin | 보관 정책 저장 (범위 밖이면 400) |
| POST | `/api/admin/data/retention/run` | admin | 지금 정리 (다른 서버에서 실행 중이면 409) |

## 파일

- `backend/db/`
  - `index.js` (연결·재시도·트랜잭션·advisory lock·LISTEN)
  - `migrations.js`, `documents.js` (설정 문서), `sessionStore.js`, `legacyImport.js`
  - `retention.js` (보관 정책·정리 작업·저장 공간), `admin.js` (관리자 API)
- `backend/agent/conversations.js` (대화 저장·잠금·목록·검색), `backend/agent/summarize.js` (요약·임베딩)
- `backend/.env.example`, `backend/docker-compose.db.yml`
- `frontend/src/portal/HistoryPage.jsx`, `frontend/src/admin/pages/DataStoragePage.jsx`

## 다음 단계

- 사용자 프로필 · 업무 스냅샷 동기화 (연동 시스템에서 내 티켓·일정 등을 주기적으로 모아 개인화)
- "Haegom 이 기억하는 것" 화면 (사용자가 보고 지울 수 있는 메모리)
- 요약 임베딩으로 예전 대화 검색 · 답변에 활용

---

## 보안 관련 테이블 (003_security, 004_audit_purge_function)

자세한 설계는 [security.md](./security.md).

| 테이블 | 내용 |
|---|---|
| `crypto_keys` | 데이터 키(data/index/integrity/session) — KEK 로 감싼 상태로만 저장 |
| `app_documents.mac` | 보안 설정 문서(auth, integrations, llm.registry, security.*) 무결성 MAC |
| `security_audit_log` | 해시 체인 감사 로그 (수정·삭제 금지 트리거, 보관 기간 지난 행만 `haegom_purge_audit()`) |
| `api_tokens` | 서비스 토큰 (토큰 HMAC + MAC) |
| `auth_login_failures` | 로그인 실패 횟수 (서버 간 공유, 키는 HMAC) |
| `vector_items` | 티켓 어시스턴트 벡터 (이전: 서버 로컬 LanceDB) — 이중화 시 DB 복제로 동기화 |

개인정보·본문 컬럼(대화 메시지, 세션, 사용자 이름 등)은 앱에서 AES-256-GCM 으로 암호화해 저장한다 (`enc:v2:…`). 소유자 `user_id` 컬럼은 HMAC(`u1.…`).
