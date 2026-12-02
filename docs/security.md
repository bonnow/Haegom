# 보안 아키텍처 (Security)

Haegom 은 사내 시스템(ServiceNow, Jira, M365 …)의 인증정보와 임직원 대화를 다룬다.
그래서 **"DB·서버 한 곳이 뚫려도 곧바로 데이터가 새어 나가는 통로가 되지 않는 것"** 을 목표로 설계했다.

| 요구사항 | 구현 요약 | 코드 |
|---|---|---|
| 1. 하드코딩된 비밀번호 제거 → DB | API 키·연동 비밀번호·SSO client secret·**세션 서명 키**까지 DB 에 암호화 저장. DB 비밀번호는 파일(`DATABASE_PASSWORD_FILE`)로, KEK 만 DB 밖 | `security/keyring.js`, `lib/secrets.js`, `auth/session.js` |
| 2. 이중화 + 동기화 | 앱 서버 active-active (상태 없음), PostgreSQL primary/standby 스트리밍 복제 + 앱의 자동 페일오버, 로컬 LanceDB → PostgreSQL | `db/index.js`, `db/documents.js`, `db/vectors.js` |
| 3. DB 암호화 + 관리자 컬럼 선택 | AES-256-GCM 필드 암호화. PII·자격증명은 강제, 본문·운영 기록은 **관리자 > Security > Encryption** 에서 선택. 백그라운드로 기존 행 전환 | `security/catalog.js`, `security/fieldCrypto.js`, `security/maintenance.js` |
| 4. 구간 암호화 (TLS) | 브라우저↔Web, Web↔DB, Web↔LLM/연동 모두 TLS 1.2+ (기본 최소 1.2, 1.3 선택), 인증서 검증 강제, mTLS 지원, http:// 차단 정책 | `security/tls.js`, `security/outbound.js`, `db/index.js` |
| 5. 인프라가 뚫려도 버티는 자체 방어막 | 키 계층(DB 만으로 복호화 불가), 설정 위·변조 탐지(MAC), 해시 체인 감사 로그, 서비스 토큰, 나가는 연결 제한, 최소 권한 DB 계정, 시작 점검 | `security/*` |

---

## 2026-09 점검 이후 바뀐 것

- **서명(MAC) 의 부분 경계를 고정했다.** 예전 방식은 부분 사이 구분자가 0바이트라
  `hmac(k,"ab","c")` 와 `hmac(k,"a","bc")` 가 같은 값이었다 — DB 에 쓸 수 있는 공격자가
  감사 행의 actor / ip / detail 경계를 옮겨도 검증을 통과했다. 이제 각 부분의 길이를 먼저 넣는다.
  **기존 서명은 그대로 검증된다**: 서명에 이미 `m1:` 버전 표시가 있어서 새로 만드는 것만 `m2:` 로 올렸다.
  재봉인이나 마이그레이션이 필요 없다.
- **감사 로그 체인에 머리 고정점이 생겼다.** 행마다 앞 행의 MAC 을 물고 있지만, **끝에서부터** 지우면
  남은 연결은 여전히 맞아떨어진다. 그래서 마지막 행의 id·MAC 을 `app_meta` 의 `security.audit.anchor` 에 적고
  그 값 자체를 MAC 으로 봉인한다. 보관 기간 정리는 오래된 행만 지우므로 머리를 건드리지 않아 앵커도 그대로 맞는다.
  (앞 블록 삭제는 아직 못 잡는다 — 행마다 id 를 MAC 에 넣어야 하는데 id 는 INSERT 가 정한다.)
  `npm run security:check` 가 잘림을 별도로 보고하고, 앵커가 아직 없으면 그렇다고 알려 준다.
- **점검: `npm run crypto:check` (8건)** — DB 없이 돈다. 경계를 옮긴 위조가 막히는지, 예전 `m1:` 서명이
  계속 검증되는지 확인한다.
- **나가는 연결**: `outbound.check` 가 확인을 마친 IP 를 함께 돌려주고, 도달 확인(`system/probe.js`)은 그 IP 로 직접 붙는다.
  이름을 두 번 조회하는 사이에 답이 바뀌는 공격(DNS rebinding)이 통하지 않는다.
  **`fetch` 를 쓰는 커넥터·모델 호출은 아직 이름으로 붙는다** — 거기에 IP 를 고정하려면 요청마다
  undici dispatcher 를 만들어야 해서 연결 재사용이 깨진다. 남은 작업이다.
- **`/API/...` 대소문자** — Express 라우팅은 대소문자를 가리지 않는데 CSRF·헤더 가드는 가렸다. 이제 같게 본다.

## 1. 전체 구성

```mermaid
flowchart LR
  subgraph Client["임직원 PC / 브라우저"]
    B[Haegom 포털·관리자 화면]
  end
  subgraph SN["ServiceNow 인스턴스"]
    SNF[폼 AI 버튼 / MID Server]
  end

  subgraph DMZ["프록시 계층 (이중화: 2대 + VIP)"]
    LB1[nginx / HAProxy #1]
    LB2[nginx / HAProxy #2]
  end

  subgraph APP["앱 계층 (active-active, 상태 없음)"]
    A1["Haegom app1<br/>KEK(메모리)"]
    A2["Haegom app2<br/>KEK(메모리)"]
  end

  subgraph DATA["데이터 계층"]
    P[(PostgreSQL primary)]
    S[(PostgreSQL standby)]
  end

  subgraph KMS["키 보관 (DB 와 분리)"]
    K[HSM / Vault / KEK 파일 600]
  end

  subgraph AI["모델 · 연동 시스템"]
    O[사내 LLM 서버 Ollama]
    X[외부 LLM API]
    I[ServiceNow · Jira · M365 …]
  end

  B -- "HTTPS TLS1.2/1.3 · HSTS · CSP" --> LB1 & LB2
  SNF -- "HTTPS + 서비스 토큰" --> LB1 & LB2
  LB1 & LB2 -- "TLS + 클라이언트 인증서(mTLS)" --> A1 & A2
  A1 & A2 -- "TLS verify-full + 클라이언트 인증서<br/>필드 암호화된 값만 전송" --> P
  P -- "스트리밍 복제 (TLS, 동기/비동기)" --> S
  K -. "시작 시 1회 로드" .-> A1 & A2
  A1 & A2 -- "HTTPS (사내 CA / mTLS)<br/>허용 목록 · 메타데이터 주소 차단" --> O & X & I
```

**핵심 원칙**

- 앱 서버는 **상태가 없다**. 세션·설정·키(감싼 상태)·대화·벡터가 모두 PostgreSQL 에 있어 어느 서버가 요청을 받아도 같다.
- 복호화에 필요한 **KEK 는 DB 에 절대 들어가지 않는다**. DB(백업·복제본 포함)만 탈취해서는 아무것도 풀 수 없다.
- 모든 구간은 TLS 이고, **인증서 검증을 끄는 설정은 운영 모드에서 시작 자체가 거부**된다.

---

## 2. 비밀값 관리 — 하드코딩 제거 (요구사항 1)

### 2.1 점검 결과와 조치

| 발견된 것 | 위험 | 조치 |
|---|---|---|
| `server.js` 의 `cors({ origin: "*" })` + 인증 없는 `POST /api/assist`, `GET /api/mapping` | 누구나 사용자 이름만으로 ServiceNow 티켓 이력·자산 정보를 조회 (데이터 유출 통로) | 관리자 세션 또는 **서비스 토큰(scope, 허용 IP, 만료)** 필수. CORS 는 허용 목록 기반 |
| `docker-compose.db.yml` 의 `POSTGRES_PASSWORD: haegom-dev` | 코드에 비밀번호 | `POSTGRES_PASSWORD_FILE` + Docker secret, 포트는 127.0.0.1 에만 |
| `.env` 의 `SESSION_SECRET`, `HAEGOM_MASTER_KEY`, `DATABASE_URL`(비밀번호 포함) | 평문 환경 파일 | 세션 키 → DB(암호화)로 자동 이전, DB 비밀번호 → `DATABASE_PASSWORD_FILE`, 마스터 키 → KEK 로 전환(`HAEGOM_KEK_FILE`/`HAEGOM_KEK_COMMAND`) |
| `backend/.env.bak`, `backend/data/master copy.txt` | 비밀값 사본이 git 제외 목록에 없음 | `.gitignore` 보강(`*.bak`, `*copy*.txt`, `*.key`, `backend/data/`), 시작 점검에서 경고 |
| OIDC `clientSecret` 이 설정 문서(JSONB)에 평문 | DB 조회만으로 IdP 클라이언트 탈취 | 암호화 저장 (`auth/store.js`) |
| 로그인 세션(`user_sessions.sess`)에 이메일·그룹·id_token 평문 | PII 노출, **세션 행 조작으로 관리자 권한 획득 가능** | 암호화 + 세션 ID 에 바인딩(AAD) |
| 로컬 관리자 이메일 평문 | PII | 암호화 |
| `/api/assist` 오류 시 axios 오류 객체 전체를 로그 출력 | 로그에 Basic 인증정보 노출 | 메시지만 출력, 공통 HTTP 도우미 사용 |
| ServiceNow encoded query 에 요청값을 그대로 결합 (`caller_name`, `record_sys_id`) | 쿼리 조작(`^OR…`)으로 다른 데이터 조회 | `^`·줄바꿈 제거, sys_id·테이블 이름 형식 검증 |

### 2.2 무엇이 어디에 있나

| 비밀값 | 위치 | 보호 |
|---|---|---|
| KEK (Key Encryption Key) | **DB 밖** — HSM/Vault(`HAEGOM_KEK_COMMAND`), 권한 600 파일(`HAEGOM_KEK_FILE`), systemd credential(TPM) | 앱 프로세스 메모리에만 |
| 데이터 키(data/index/integrity/session) | DB `crypto_keys` | KEK 로 AES-256-GCM wrap |
| LLM API 키, 연동 비밀번호·토큰, OIDC client secret, TLS 클라이언트 개인키 | DB 설정 문서 | data 키로 암호화 (`enc:v2`) |
| 로그인 쿠키 서명 키 | DB `crypto_keys(session)` | 이전 `SESSION_SECRET`/`data/session.secret` 은 첫 시작 시 자동 이전 |
| 로컬 관리자 비밀번호 | DB | scrypt 해시 (N=32768) |
| DB 접속 비밀번호 | `DATABASE_PASSWORD_FILE` (또는 클라이언트 인증서) | 파일 권한 600 — DB 에 넣을 수 없는 유일한 부트스트랩 값 |

> **왜 KEK 는 DB 에 넣지 않나?** DB 안의 암호문을 푸는 열쇠를 같은 DB 에 두면 DB 덤프 하나로 전부 풀린다.
> "비밀번호를 DB 로" 라는 요구는 **KEK 한 개만 DB 밖에 두고 나머지 모두를 DB 에 암호화**하는 envelope encryption 으로 구현했다.

### 2.3 키 계층 (Envelope encryption)

```mermaid
flowchart TB
  KEK["KEK — DB 밖<br/>HSM · Vault · 파일(600)"]
  subgraph DB["PostgreSQL crypto_keys (감싼 상태로만 저장)"]
    D["data.N<br/>컬럼·시크릿 암호화<br/>(교체 가능)"]
    IX["index.1<br/>사용자 ID · 토큰 HMAC<br/>(KEK 교체로 보호)"]
    IN["integrity.N<br/>설정 MAC · 감사 로그 체인"]
    SE["session.N<br/>쿠키 서명 (이전 키 7일 인정)"]
  end
  KEK -- "AES-256-GCM wrap" --> D & IX & IN & SE
  D --> V1["enc:v2:data.N:컬럼:iv:tag:암호문"]
  IN --> M1["m1:integrity.N:HMAC"]
```

- 암호문 형식: `enc:v2:<keyId>:<context>:<iv>:<tag>:<ciphertext>` — AAD 에 keyId·컬럼 이름(+행 ID)이 들어가 **다른 컬럼/행으로 옮겨 붙이면 복호화 실패**.
- 키 교체: 관리자 > Security > Overview > Rotate. data 키 교체 시 기존 행은 백그라운드에서 새 키로 재암호화.
- KEK 교체: `node security/cli.js rotate-kek <새 KEK 파일>` → 데이터 키만 다시 감싸므로 데이터 재암호화 불필요.
- 여러 서버: **모든 앱 서버가 같은 KEK** 를 사용. 서로 다르면 시작 시 `KEK does not match` 로 거부.

---

## 3. 이중화와 동기화 (요구사항 2)

### 3.1 계층별 이중화

| 계층 | 방식 | 동기화 |
|---|---|---|
| 프록시 (nginx/HAProxy) | 2대 + keepalived VIP | 설정 파일 배포 (상태 없음) |
| 앱 서버 | active-active N대 | **상태를 DB 에 둠** — 세션, 설정 문서, 키, 대화, 로그인 실패 횟수, 벡터 |
| PostgreSQL | primary + standby (스트리밍 복제), Patroni 또는 수동 promote | WAL 스트리밍. `synchronous_standby_names` 로 동기 복제(RPO 0) 선택 |
| KEK | HSM 클러스터 / Vault HA / 모든 앱 서버에 같은 파일 | 운영 절차로 배포 (DB 복제와 분리) |
| 사내 LLM | 모델 서버 2대 이상 등록 + 용도별 예비(fallback) 모델 | 없음 (상태 없음) |

### 3.2 앱 서버 간 동기화

```mermaid
sequenceDiagram
  participant Admin as 관리자 (app1 에 접속)
  participant A1 as app1
  participant DB as PostgreSQL primary
  participant A2 as app2
  Admin->>A1: SSO 설정 저장
  A1->>DB: BEGIN · SELECT … FOR UPDATE (행 잠금)
  A1->>DB: UPDATE app_documents (value, version+1, MAC)
  A1->>DB: pg_notify('haegom_documents', 'auth') · COMMIT
  DB-->>A2: NOTIFY auth
  A2->>DB: SELECT value, mac → MAC 검증 → 캐시 교체
  Note over A2,DB: 30초마다 version + 내용 해시 비교<br/>(페일오버 중 놓친 알림 보정)
```

| 공유 상태 | 저장 위치 | 여러 서버 일관성 |
|---|---|---|
| 설정 문서 (SSO, 모델, 연동, 보안 정책) | `app_documents` | 행 잠금 쓰기 + LISTEN/NOTIFY + 30초 재동기화 |
| 로그인 세션 | `user_sessions` (암호화) | 모든 서버가 같은 session 키 (DB) |
| 데이터 키 | `crypto_keys` | 교체 시 NOTIFY `haegom_keys` + 60초 재로드 |
| 대화 동시 처리 | `conversations.busy_until` | 행 단위 잠금 |
| 정리·동기화·암호화 전환 작업 | — | `pg_try_advisory_lock` 으로 한 서버만 실행 |
| 로그인 실패 횟수 | `auth_login_failures` | DB 공유 (서버 수만큼 시도가 늘지 않음) |
| 티켓 어시스턴트 벡터 | `vector_items` (이전: 서버 로컬 LanceDB 파일) | DB 복제에 포함 |
| 감사 로그 체인 | `security_audit_log` | `pg_advisory_xact_lock` 으로 순서 보장 |

### 3.3 DB 페일오버

```mermaid
sequenceDiagram
  participant App as Haegom app
  participant P as db1 (primary)
  participant S as db2 (standby)
  App->>P: 쿼리
  P--xApp: 연결 끊김 / 57P01 / read-only
  App->>App: scheduleFailover (한 번만)
  App->>P: pg_is_in_recovery()?  (응답 없음)
  App->>S: pg_is_in_recovery() = false ?
  Note over S: Patroni 또는 운영자가 promote
  S-->>App: false (쓰기 가능)
  App->>App: 풀 교체 · LISTEN 재연결 · 키/설정 다시 읽기
  App->>S: 이후 모든 쿼리
```

- 설정: `DATABASE_HOSTS=db1:5432,db2:5432`. 10초마다 현재 서버가 primary 인지 확인해 **수동 전환(switchover)도 감지**.
- VIP/HAProxy 방식(`deploy/haproxy/haproxy.cfg`)과 함께 쓰거나 대신 쓸 수 있다.
- `/readyz` 는 primary 연결·키 준비 여부로 200/503 → 로드밸런서가 준비 안 된 앱 서버를 뺀다. `/healthz` 는 프로세스 생존.
- 확인: 로컬에서 primary 중지 → standby promote → 앱이 약 10초 안에 전환, 이후 읽기·쓰기 정상 (검증함).
- 복제 방식 선택: **동기 복제**는 커밋 손실 0(RPO 0) 대신 standby 장애 시 쓰기가 멈출 수 있어 `ANY 1 (db2, db3)` 처럼 standby 2대 이상을 권장. **비동기**는 성능이 좋지만 장애 순간의 마지막 커밋 일부를 잃을 수 있다.
- 백업: pgBackRest/Barman 으로 WAL 아카이브 + 암호화(`repo1-cipher-type=aes-256-cbc`). 필드 암호화 덕분에 백업이 새도 PII·시크릿은 암호문이다.

---

## 4. DB 암호화 (요구사항 3)

### 4.1 3단 구성

1. **디스크 암호화** (인프라): LUKS / BitLocker / 스토리지 암호화 — 디스크 분실 대비.
2. **전송 암호화**: 5장.
3. **애플리케이션 필드 암호화** (이번 구현): DB 에 들어가기 전에 앱이 암호화 → DBA·DB 계정 탈취·백업·복제본 모두 암호문만 봄.

### 4.2 컬럼 분류와 관리자 선택

관리자 > **Security > Encryption** 화면에서 컬럼별로 보고 선택한다.

| 분류 | 기본 | 변경 | 대상 |
|---|---|---|---|
| Credentials | 암호화 | **불가** | API 키, 연동 비밀번호, OIDC secret, TLS 개인키 (설정 문서 내부), 관리자 비밀번호(scrypt 해시) |
| Personal information | 암호화 | **불가** | 로그인 세션, 사용자 이름·표시 이름, 관리자 이메일, 감사 로그 행위자·IP, 토큰 발급자. **소유자 ID(`user_id`)는 HMAC blind index** |
| Credentials (MFA) | 암호화 | **불가** | 로컬 관리자 TOTP 시크릿 (`auth.localadmins.mfa`). 복구 코드는 80비트 난수의 SHA-256 해시만 저장 |
| Content | 암호화 | 선택 | 대화 제목·메시지·요약, 도구 호출 인자, 확인 대기 값, Skill 입력·상태, 티켓 어시스턴트 지식 |
| Operational | 평문 | 선택 | 메시지 단계 정보, 도구 오류 메시지, Skill 단계 로그·오류 |

- 선택을 바꾸면 정책(`security.encryption`, MAC 보호)이 저장되고 **백그라운드 작업이 기존 행을 암호화/복호화**한다 (500행 단위, "읽은 값과 같을 때만 갱신" 으로 동시 쓰기 보호). 진행률은 화면의 막대로 보인다.
- 끄는 방향은 확인창과 경고, 감사 로그 기록.
- 새 컬럼을 추가할 때는 `security/catalog.js` 에 등록하고 읽기/쓰기에 `fieldCrypto.seal/open` 을 거친다.

### 4.3 암호화된 데이터에서 검색

- 소유자 조회: `user_id = HMAC(index 키, 사용자 ID)` → 인덱스 그대로 사용.
- 대화 기록 검색: 제목·요약·메시지가 암호문이라 DB `ILIKE` 대신 **서버에서 복호화 후 비교** (보관 정책상 1인당 최대 300개, 최근 1,000개까지 탐색).
- 벡터(임베딩)는 검색을 위해 평문 숫자로 저장된다 — 원문 복원은 어렵지만 완전한 비식별은 아니므로 DB 접근 통제로 보완.

---

## 5. 구간 암호화 — TLS (요구사항 4)

```mermaid
flowchart LR
  B[브라우저] -- "① TLS 1.2/1.3<br/>HSTS · Secure 쿠키 · CSP" --> P[프록시]
  P -- "② TLS + mTLS<br/>(TLS_CLIENT_CA_FILE)" --> A[Haegom]
  A -- "③ TLS verify-full<br/>+ 클라이언트 인증서" --> D[(PostgreSQL)]
  A -- "④ HTTPS, 사내 CA · mTLS<br/>http:// 차단" --> L[LLM · 연동 시스템]
```

| 구간 | 설정 | 강제 방식 |
|---|---|---|
| ① 브라우저 ↔ 프록시/앱 | `deploy/nginx/haegom.conf` (TLS1.2/1.3, ECDHE+AEAD, HSTS, CSP) 또는 앱 직접 `TLS_CERT_FILE`/`TLS_KEY_FILE` | 운영 모드에서 TLS 도 프록시도 없으면 시작 거부 |
| ② 프록시 ↔ 앱 | `TLS_CLIENT_CA_FILE` → 프록시 인증서가 있어야 접속 | TLS 없이 뜨면 기본 `127.0.0.1` 에만 바인딩 |
| ③ 앱 ↔ DB | `DATABASE_SSLMODE=verify-full`, `DATABASE_SSL_CA_FILE`, `DATABASE_SSL_CERT_FILE/KEY_FILE`; DB 는 `ssl_min_protocol_version=TLSv1.2`, `pg_hba` `hostssl … clientcert=verify-full` | 운영 기본 verify-full, `require`(검증 없음)·`REJECT_UNAUTHORIZED=false` 는 치명 항목 |
| ④ 앱 ↔ LLM/연동 | 연결마다 "Trusted CA / Client certificate / Client key" 입력 (AI Models, Integrations 화면). 전역 `HAEGOM_EXTRA_CA_FILE` | **Security > Network > Require HTTPS** (기본 켜짐). 저장 시·호출 시 모두 검사. 예외는 같은 서버의 Ollama(127.0.0.1) 등 명시한 호스트만. 리다이렉트 추종 금지 |

- 프로세스 전체 최소 버전 `TLS_MIN_VERSION`(기본 TLSv1.2, `TLSv1.3` 가능)과 강한 암호군을 시작 시 적용.
- 검증: 로컬에서 사내 CA + mTLS 모델 서버 → CA 없으면 거부, 클라이언트 인증서 없으면 거부, 둘 다 있으면 TLS 1.3 연결 / TLS 1.1 서버 거부 / PostgreSQL verify-full + 클라이언트 인증서 TLS 1.3 연결 / 앱 HTTPS 에 TLS 1.1 클라이언트 거부.
- **Ollama 는 TLS 를 직접 지원하지 않는다** → 같은 서버에만 두거나(127.0.0.1 예외) 앞에 nginx TLS 를 둔다.

### 5.1 "프론트엔드를 조작하는 도구"에 대한 대응

브라우저 확장·조작된 클라이언트·중간자 프록시가 화면 요청을 바꾸거나 세션을 악용해 데이터를 빼는 공격에 대해:

| 위협 | 대응 |
|---|---|
| 네트워크 도청·중간자 | TLS 1.2+ 와 인증서 검증, HSTS |
| 다른 사이트/확장 스크립트가 로그인 세션으로 요청 (CSRF) | 쿠키 `HttpOnly`·`SameSite=Lax`·`Secure` + 상태 변경 요청에 `X-Haegom-CSRF` 헤더와 같은 오리진(Origin) 검사 |
| 외부 스크립트 주입(XSS)·CDN 오염 | CSP `script-src 'self'`, API 응답 `default-src 'none'`, 커스텀 위젯은 opaque origin sandbox + `connect-src 'none'` |
| 클라이언트가 보낸 값 조작 (예: 우선순위, 다른 사람 티켓) | 모든 권한 판단은 서버에서: 역할·그룹·소유자(HMAC) 확인, 도구 인자 서버 검증, 변경 동작은 사용자 확인 카드 |
| 토큰 탈취 | 브라우저에는 토큰이 없다 (BFF). 서비스 토큰은 서버 간 전용·IP 제한·만료·해시 저장 |
| 무차별 대입 | IP·계정 잠금(DB 공유), 로그인·API 요청 수 제한. 2단계 인증 코드 실패도 같은 잠금에 합산 |
| 비밀번호만 탈취 (피싱·재사용) | 2단계 인증 — 로컬은 TOTP(쓴 코드·이전 코드 재사용 거부), SSO 는 IdP 의 MFA 수행 여부를 `acr`/`amr`/`AuthnContextClassRef` 로 검증 |

---

## 6. 인프라가 뚫렸을 때의 자체 방어막 (요구사항 5)

"공격자가 어디까지 가졌을 때 무엇을 얻는가" 로 설계했다.

| 공격자가 얻은 것 | 얻을 수 있는 것 | 막는 장치 |
|---|---|---|
| DB 덤프 / 백업 / standby 복제본 | 암호문, 키는 감싼 상태 | KEK 가 DB 밖 → **복호화 불가** |
| DB 쓰기 권한 (SQL 인젝션, DBA 계정 탈취) | 설정을 바꿔 IdP 교체·관리자 그룹 추가·연동 URL 변조 시도 | 보안 설정 **MAC 검증 실패 → 해당 설정 사용 중단(fail closed)** + 감사 로그 + 관리자 화면 경보. 세션 행 복사/위조 → AAD 바인딩으로 거부. 서비스 토큰 범위·만료 조작 → MAC 불일치로 거부. 감사 로그 수정 → 트리거로 금지, 우회 삭제 시 체인 끊김 표시 |
| 앱 계정의 DB 권한 | DML | `haegom_app` 은 DDL·TRUNCATE·트리거 해제·감사 로그 삭제 불가 (`deploy/postgres/*.sql`) |
| 사내망 접근 (앱 서버 외) | API 호출 시도 | 인증 없는 데이터 API 없음, 서비스 토큰은 IP 제한, 앱 서버는 프록시 mTLS 만 수락 |
| 앱 서버 셸 | 메모리의 KEK, 모든 데이터 | 피해 범위 축소: systemd 샌드박스(`deploy/systemd/haegom.service`), KEK 는 HSM/TPM credential, **나가는 연결 허용 목록**(Security > Network)으로 임의 외부 전송 차단, 메타데이터 주소 상시 차단, stdout 감사 로그를 SIEM 으로 반출 |
| 관리자 계정 | 설정 변경 | 모든 변경이 해시 체인 감사 로그에 남음, SSO 로 로그인하게 하고 로컬 관리자는 break-glass 전용, 2단계 인증을 admin 역할에만 필수로 걸 수 있음 |
| 관리자 비밀번호 | 로그인 | 2단계 인증이 `required` 면 비밀번호만으로는 세션이 열리지 않는다 (코드 확인 전에는 `/api/auth/me` 도 401). 다른 관리자도 남의 TOTP 시크릿을 볼 수 없고 초기화만 가능 |

### 6.1 무결성 잠금이 걸렸을 때 (운영 절차)

1. 관리자 > Security 에 "Locked because they were changed outside Haegom" 경보, 로그에 `security.integrity.violation`.
2. 서버에서 `node security/cli.js verify` → 변조된 문서의 현재 값(시크릿 가림), 토큰, 감사 로그 체인 확인.
3. 정당한 변경이면 `node security/cli.js reseal <key>`, 아니면 DB 에서 되돌린 뒤 reseal. 작업은 감사 로그에 남는다.

### 6.2 시작 점검 (Preflight)

`NODE_ENV=production` 에서 **치명 항목이 있으면 서버가 시작하지 않는다**. 결과는 Security > Overview 에도 표시.

치명: 자동 생성 KEK·KEK 파일 권한, 비암호화 원격 DB, DB 인증서 미검증, 앱 TLS/프록시 없음, 인증서 검증 끄는 환경변수, config.json 평문 비밀번호, 무결성 잠금
경고: 이전 master.key 를 KEK 로 사용, 환경변수 KEK, URL 안의 DB 비밀번호, 남아 있는 `.env.bak`·`session.secret`·`auth.json`, `.env` 권한

---

## 7. 관리자 화면 (Admin › Security)

| 탭 | 내용 |
|---|---|
| Overview | 시작 점검 결과, 구간별 TLS 상태(버전·암호군·검증 모드), 무결성·감사 체인, DB 이중화(primary·페일오버 횟수), 키 버전과 교체 |
| Encryption | 컬럼별 암호화 여부·방식·기존 행 진행률, 필수 항목 잠금, 저장/즉시 적용 |
| Network | HTTPS 강제와 예외 호스트, 연결별 TLS 현황, 나가는 연결 허용 목록, CORS 허용 오리진 |
| Service tokens | 발급(범위·허용 네트워크·만료, 한 번만 표시), 마지막 사용, 폐기 |
| Audit log | 보안 이벤트, 행별 서명 검증, 체인 끊김 표시 |

AI Models 의 연결 편집에는 "TLS certificates (internal CA, mutual TLS)" 가, Integrations 의 모든 연결에는 CA·클라이언트 인증서·개인키 필드가 추가됐다.

---

## 8. 이전 버전에서 올리기

기존 설치는 **그대로 시작하면 자동 전환**된다 (검증함):

1. 마이그레이션 `003_security`, `004_audit_purge_function` 적용.
2. `HAEGOM_MASTER_KEY`(또는 `data/master.key`)를 KEK 로 사용해 데이터 키 생성, 기존 `enc:v1` 시크릿 읽기 가능.
3. `SESSION_SECRET` / `data/session.secret` → session 키로 이전 (로그인 유지).
4. 보안 설정 문서에 MAC 봉인.
5. 1분 후 백그라운드 작업: v1 시크릿 → v2, 평문 PII·본문 암호화, 소유자 ID → HMAC.
6. ServiceNow 쪽 호출은 **서비스 토큰을 발급해 `Authorization: Bearer` 로 보내도록 변경** 필요 (인증 없는 호출은 이제 401).
7. 티켓 어시스턴트 벡터는 DB 로 옮겨졌으므로 Integrations > ServiceNow > Data Sync 를 한 번 다시 실행.

운영 전환 체크리스트:

- [ ] `node security/cli.js generate-kek /etc/haegom/secrets/kek.key` 대신, 기존 값 유지 시 `HAEGOM_MASTER_KEY` 값을 파일로 옮겨 `HAEGOM_KEK_FILE` 지정 (값이 같으면 KEK ID 동일) → `.env` 에서 `HAEGOM_MASTER_KEY`, `SESSION_SECRET` 삭제
- [ ] `backend/.env.bak`, `backend/data/master copy.txt`, `backend/data/session.secret`, `backend/auth.json` 백업 후 삭제
- [ ] DB 비밀번호를 `DATABASE_PASSWORD_FILE` 로, 가능하면 클라이언트 인증서
- [ ] PostgreSQL TLS(`deploy/postgres/postgresql.conf.sample`, `pg_hba.conf.sample`), `DATABASE_SSLMODE=verify-full`
- [ ] 최소 권한 계정 `deploy/postgres/roles.sql` → 첫 시작 후 `harden-after-migration.sql`
- [ ] nginx TLS + 앱 mTLS, `TRUST_PROXY=1`, `NODE_ENV=production`
- [ ] standby 구성 + `DATABASE_HOSTS` 또는 HAProxy/Patroni, 앱 서버 2대 이상
- [ ] Security > Network: HTTPS 강제 유지, 허용 목록 모드 전환, ServiceNow 서비스 토큰 발급(IP 제한)
- [ ] stdout `[Haegom][audit]` 줄을 SIEM 으로 수집

---

## 9. 알려진 한계와 다음 단계

| 항목 | 현재 | 권장 |
|---|---|---|
| 로컬 관리자 2단계 인증 | **TOTP + 복구 코드** (관리자 > Authentication > Two-step verification), SSO 는 IdP MFA 요구·검증 | WebAuthn(보안키·패스키) 추가, 운영에서는 로컬 로그인 끄고 SSO 만 |
| 설정 문서 롤백 공격 | 이전에 정상 봉인된 값 전체(값+MAC)로 되돌리는 것은 탐지 못함 | 문서 버전 high-water mark 를 KEK 로 서명해 외부(SIEM)에 기록 |
| Skills 정의·커스텀 위젯 HTML | MAC 보호 대상 아님 (연동 문서는 보호되므로 새 유출 경로 추가는 막힘) | 필요 시 `PROTECTED_KEYS` / 행 MAC 확장 |
| 앱 서버 메모리 | KEK·평문이 메모리에 존재 | HSM 에서 unwrap 연산을 수행하는 방식(PKCS#11)으로 확장 가능 |
| 요청 수 제한 | 서버별 메모리 | 프록시(nginx `limit_req`)에서 전체 제한 병행 |
| 임베딩 | 평문 벡터 | DB 접근 통제·디스크 암호화로 보완 |
| LLM 프롬프트 인젝션 | 변경 동작은 사용자 확인, 도구 권한은 관리자 설정 | 도구 결과 필터링·출력 DLP 추가 |

---

## 10. 적용 검증

### 10.1 자동 점검 (읽기 전용)

```bash
cd backend
npm run mfa:check                                        # 2단계 인증 (TOTP 규격 벡터 · QR · 정책 · 로그인 흐름)
npm run security:check                                   # DB 점검 (backend/.env 사용)
npm run security:check -- --url http://localhost:3000    # + 실행 중인 서버 HTTP 점검
npm run security:check -- --url https://haegom.corp.local # 운영 주소: TLS 버전·HSTS·TLS1.1 거부까지
```

데이터·설정을 바꾸지 않고 ✅/⚠️/❌ 로 알려준다. ❌ 가 있으면 종료 코드 1 (배포 후 점검·CI 에 사용).

| 영역 | 확인 내용 |
|---|---|
| 키 | 마이그레이션 003/004, KEK 가 DB 키와 일치, 데이터 키 4종 활성 |
| 비밀값 | 설정 문서에 평문 API 키·비밀번호·SSO secret·관리자 이메일이 없는지, enc:v1 잔존, 복호화 왕복 |
| 위·변조 | 보안 설정 MAC, 서비스 토큰 MAC, 감사 로그 체인, 감사 로그 UPDATE 거부 |
| 컬럼 암호화 | 모든 대상 컬럼이 정책(필수/켬/끔)대로 암호화됐는지 + 한 행씩 실제 복호화 |
| DB | 연결 TLS 버전·검증 모드, 비밀번호 출처, standby 복제 연결, 페일오버 대상, 벡터 이전 |
| 서버 | /readyz, 인증 없는 /api/assist·/api/mapping·관리자 API 401, 가짜 토큰 401, CORS 거부, CSRF 거부, 보안 헤더, (https) HSTS·TLS 협상·TLS 1.0/1.1 거부 |

### 10.2 직접 해 보는 공격 시나리오 (개발 DB 에서만)

| 시나리오 | 방법 | 기대 결과 |
|---|---|---|
| DB 덤프로 데이터 보기 | `select content from conversation_messages limit 3` | `enc:v2:…` 만 보임 |
| SSO 설정 몰래 변경 | `update app_documents set value = jsonb_set(value,'{sessionTtlMinutes}','9999') where key='auth'` | 30초 안에 로그인 API 503 "Security lock", Security › Overview 경보 → `node security/cli.js verify` 로 확인, 값 되돌리고 `reseal auth` |
| 세션 행 바꿔치기 | 다른 사람 세션의 `sess` 를 내 세션 행에 복사 | 내 세션이 로그아웃 상태 |
| 토큰 권한 조작 | `update api_tokens set allowed_cidrs='{}'` | 해당 토큰 401 "modified outside Haegom" |
| 감사 로그 삭제 | `delete from security_audit_log where id=…` | 트리거가 거부. 트리거를 끄고 지우면 Audit log 에 "Broken" |
| http 모델 서버 등록 | AI Models 에서 `http://10.x.x.x:11434` 저장 | "plain http://" 오류 (Security › Network 예외 추가 전까지) |
| 메타데이터 주소 | 모델 URL `https://169.254.169.254` 연결 테스트 | 차단 메시지 |
| 다른 KEK 로 시작 | `HAEGOM_KEK=$(openssl rand -base64 32) npm start` | "KEK does not match" 로 시작 거부 |
| 운영 모드 | TLS 없이 `NODE_ENV=production npm start` | "Security preflight failed … web.tls" 로 시작 거부 |
| DB TLS | `DATABASE_SSLMODE=verify-full` 에서 CA 파일 없이 시작 | 인증서 오류로 연결 거부 |
| 페일오버 | primary 중지 → standby promote | 약 10초 후 앱 로그 "primary 전환", 화면 정상 |

### 10.3 화면에서 확인

- Security › Overview: 시작 점검 항목, 구간별 TLS(버전·검증 모드), Tamper detection "Intact", DB primary
- Security › Encryption: 각 컬럼 막대가 초록(전부 암호화)인지
- Portal › Chat history: 검색·대화 열기가 그대로 되는지 (암호화 후에도 기능 유지)
