# 인증 / SSO 구조

## 한눈에 보기

```
브라우저 ──(same origin, httpOnly 쿠키)──▶ /api/auth/*  ──▶ IdP (OIDC / SAML)
   │                                         │
   └ React (react-router)                    └ backend/auth/* (express-session)
```

- **토큰은 브라우저에 두지 않는다.** 백엔드가 IdP와 통신하고, 브라우저에는 `haegom.sid` httpOnly 세션 쿠키만 내려준다 (BFF 패턴).
- 개발 환경에서는 Vite가 `/api` 를 `localhost:3000` 으로 프록시해 프론트/백엔드를 같은 오리진으로 묶는다.
- 운영 환경에서는 리버스 프록시(HTTPS 종료) 뒤에 두고 `TRUST_PROXY=1` 을 설정하면 쿠키가 자동으로 `Secure` 가 된다.

## 2026-09 점검 이후 바뀐 것

- **SAML 어서션 서명은 끌 수 없다.** 서버가 항상 요구하고, 관리자 화면의 토글도 없앴다.
  이것을 끌 수 있으면 ACS(서명으로 검증되기 때문에 CSRF 예외다)에 임의의 `NameID` 와 groups 를 POST 해서
  관리자 세션을 만들 수 있었다. Response 봉투 서명은 여전히 선택이지만 **기본이 켜짐**이다 —
  봉투가 서명돼 있으면 캡처한 응답을 다시 보내는 공격이 서명에서 걸린다.
  (`validateInResponseTo` 는 "ifPresent" 로 둔다. 요청 ID 캐시가 프로세스 안에만 있어서 "always" 로 바꾸면
  다중 노드나 재시작 직후 정상 로그인이 깨진다. 캐시를 DB 로 옮기면 그때 바꾼다.)
- **계정이 사라지면 세션도 사라진다.** 예전에는 로컬 관리자를 삭제해도 그 사람의 세션이 최대 7일(설정 상한)까지
  `/api/admin/*` 에 그대로 들어갔다. 이제 요청마다 계정 존재 여부, `localLoginEnabled`,
  그리고 `sessionsValidFrom`(자격이 바뀐 시각)을 확인해서 그 전에 만든 세션을 끊는다.
  2단계 인증 초기화가 그 시각을 찍는다 — "누가 쓰고 있는지 모르겠다" 가 초기화하는 이유이므로 열린 세션도 같이 끊는 것이 맞다.
- SSO 사용자의 역할은 로그인 시점의 클레임으로 고정된다. IdP 에서 관리자 그룹에서 빼도 그 세션은 만료 전까지 살아 있다 — 아직 남은 문제.

## 지원 방식

| 방식 | 대상 | 비고 |
|---|---|---|
| OIDC (Authorization Code + PKCE) | Keycloak, Microsoft Entra ID, Okta, Google 등 | `openid-client` v6. 그룹이 ID 토큰에 없으면 UserInfo에서 보강 |
| SAML 2.0 (SP-initiated, HTTP-POST) | ADFS, Entra ID(SAML), 국내 SSO 솔루션 | `@node-saml/node-saml`. SP 메타데이터 자동 생성 |
| 로컬 관리자 (break-glass) | 설치 직후 / IdP 장애 시 | scrypt 해시, 5회 실패 시 15분 잠금 |

## 최초 설치 흐름

1. 백엔드 실행 → 콘솔에 **설정 코드** 출력 (`HAEGOM_SETUP_TOKEN` 으로 고정 가능)
2. 브라우저에서 `/setup` → 설정 코드 + 로컬 관리자 계정 생성
3. `/admin/auth` 에서 IdP 추가 → 화면에 표시되는 Redirect URI / ACS URL 을 IdP에 등록
4. **Test connection** 으로 확인 → 시크릿 창에서 SSO 로그인 테스트
5. 필요하면 로컬 관리자 로그인 비활성화 (활성 SSO가 하나도 없으면 서버가 거부)

## 역할(Role)

- 세션의 역할은 `admin` / `user` 두 가지 (해곰 계정의 주인 · 관리자 · 직원은 아래 "해곰 계정"). IdP의 그룹 클레임이 provider 설정의 **Admin groups** 중 하나와 일치하면 `admin`.
  역할과 별개로 세션에 `kind` (`employee` / `external`) 가 있다 — 아래 "외부 사용자". 외부면 관리자 그룹에 있어도 `user`.
- 해곰 계정은 주인 · 관리자가 `admin`, 직원이 `user`.
- 백엔드 보호: `requireAuth`, `requireRole("admin")` (`backend/auth/index.js`)
  - 관리자 전용으로 변경: `GET/POST /api/config`, `POST /api/mapping`, `POST /api/save-schedule`, `POST /api/sync-*`
  - 그대로 공개: `GET /api/mapping`, `POST /api/assist` (ServiceNow 쪽 호출이 끊기지 않도록 — 별도 서비스 토큰 방식으로 보호 필요)

## 해곰 계정 — 초대 · 역할 셋 (2026-12)

회사 계정(IdP)이 없는 사무실은 SSO 를 쓸 수 없다. 그래서 아이디 · 비밀번호로 들어오는 계정을 관리자뿐 아니라 직원까지 넓혔다.
저장 위치는 예전과 같은 auth 문서의 `localAdmins` 배열이다 (이름은 예전 것 — 지금은 직원도 여기 있다). 계정마다 `rank` 가 있다.

| 역할 (`rank`) | 설정 화면 | 사람 관리 |
|---|---|---|
| 주인 `owner` | 들어간다 | 누구든 (자기 자신 빼고) 역할을 바꾸고, 잠그고, 내보낸다. 관리자를 초대한다. 한 명뿐이다 |
| 관리자 `admin` | 들어간다 | 직원만 초대하고, 잠그고, 내보낸다. 주인과 다른 관리자는 건드리지 못한다 |
| 직원 `member` | 못 들어간다 | — |

- 세션의 `role` 은 예전처럼 `admin` / `user` 둘이다 (주인 · 관리자 → `admin`, 직원 → `user`). 코드의 `requireRole("admin")` 은 그대로 쓴다. 주인만 되는 일은 `requireOwner`.
- 역할이 없는 예전 계정: 처음 만든 계정이 주인, 나머지는 관리자가 된다 (`accounts.normalizeRanks`).
- 역할을 바꾸거나 잠그면 **다시 로그인하지 않아도** 다음 요청부터 반영된다 (`attachUser` 가 요청마다 계정을 다시 읽는다).
- SSO 로 들어온 관리자는 사람 관리에서 "관리자" 로 본다 (직원만 다룬다).

### 초대 링크

1. 쉬운 설정 › 직원 › 사람 초대하기 에 메일 주소를 넣으면 링크와 QR 이 **한 번** 나온다. 해곰에는 메일 서버가 없어서 링크는 사람이 직접 전한다 (메신저 · QR).
2. 받은 사람이 `/invite/<값>` 을 열어 이름과 비밀번호를 정하면 바로 들어온다. 로그인 아이디는 그 메일 주소다. 2단계 인증이 필수면 이어서 인증 앱을 등록한다.
3. 링크는 한 번만 쓸 수 있고 7일 뒤에 닫힌다. 서버에는 링크의 값이 없고 SHA-256 해시만 있다. 같은 사람을 다시 초대하면 예전 링크는 닫힌다.
4. 없는 링크 · 지난 링크 · 이미 쓴 링크는 구별하지 않고 같은 답(404)을 준다.

링크의 주소: 설정을 이 PC 에서(localhost) 보고 있으면 "사무실 다른 기기에서도 쓰기" 의 주소(`http://192.168.x.x:4747`)로 만든다. 그것이 꺼져 있으면 이 PC 에서만 열리는 링크라고 화면에서 알려 준다.

### 비밀번호

- 본인이 바꾸기: 내 계정(`/account`) — 지금 비밀번호가 필요하다. 다른 기기의 세션은 끊기고 지금 세션만 남는다.
- 잊었을 때: 관리자가 "비밀번호 다시 정하게 하기" 로 링크를 만든다 (24시간, 한 번). **관리자는 남의 비밀번호를 정하지도 보지도 못한다.** 새로 정하면 그 사람의 열린 세션이 모두 끊긴다.
- 주인이 비밀번호를 잊고 로그인도 안 되어 있으면 지금은 방법이 없다 — 남은 과제.

### 잠그기 · 내보내기

- 잠그기: 열려 있던 세션이 끊기고 로그인이 안 된다. 계정과 대화는 그대로 있다. 비밀번호가 틀린 사람에게는 잠겼다는 사실도 알려 주지 않는다.
- 내보내기(퇴사): 계정과 그 사람의 대화를 지운다. 되돌릴 수 없다. 다른 사람은 그 대화를 열어 볼 수 없으므로 남겨 둘 이유가 없다.

### 관리자가 볼 수 있는 것

`GET /api/admin/people` 이 주는 것은 이름 · 메일 · 역할 · 잠김 여부 · 2단계 인증을 켰는지뿐이다. 비밀번호 해시, 2단계 인증 비밀 값, 대화, 개인 정보는 나가지 않는다.

### API

| Method | Path | 설명 |
|---|---|---|
| GET | `/api/admin/people` | 사람 목록 + 아직 안 쓴 초대 |
| POST | `/api/admin/people/invites` | 초대 링크 만들기 (`{ email, displayName?, rank? }`) — 링크와 QR 은 이 응답에만 있다 |
| DELETE | `/api/admin/people/invites/:id` | 초대 지우기 |
| PUT | `/api/admin/people/:username` | 역할(`rank`, 주인만) · 잠금(`disabled`) · 이름 |
| POST | `/api/admin/people/:username/reset-link` | 비밀번호 다시 정하는 링크 |
| DELETE | `/api/admin/people/:username/mfa` | 2단계 인증 초기화 |
| DELETE | `/api/admin/people/:username` | 내보내기 |
| GET/POST | `/api/auth/invite/:token` | 링크를 연 사람: 정보 보기 / 이름 · 비밀번호 정하기 |
| POST | `/api/auth/password` | 본인 비밀번호 바꾸기 |

점검: `npm run people:check` (33건 — 역할 규칙, 초대, 링크 재사용 · 만료, 권한, 비밀번호, 2단계 인증, 잠금, 내보내기, 감사 기록).

파일: `backend/auth/accounts.js` (규칙), `peopleRoutes.js` (관리 API), `routes.js` (링크 · 비밀번호), 화면은 `frontend/src/admin/easy/PeopleCard.jsx` · `pages/InvitePage.jsx` · `portal/AccountPage.jsx`.

## 외부 사용자 (고객사 담당자) — 직원이 아닌 사람을 위한 하드 경계

고객사 담당자가 Haegom 에 들어와 자기 회사 프로젝트·요청·승인을 다루게 하려고 만들었다 (2026-09, `backend/auth/external.js`).
역할이 `admin` / `user` 뿐이고 나머지는 그룹으로 좁히는 구조에서, 고객을 "그룹 하나" 로 취급하면
언젠가 그룹 설정 실수로 내부 도구가 열린다. 그래서 **로그인 시점에 세션에 `kind` (`employee` | `external`) 를 박고**,
이것은 관리자가 그룹 설정으로 풀 수 없다.

외부(`external`)면:

- 관리자 그룹에 들어 있어도 역할은 항상 `user`. `requireRole("admin")` 이 한 번 더 막는다
- 도구는 `external: true` 로 표시한 액션만 (기본 제공 커넥터에는 아직 그런 액션이 없다 — 외부 사용자용 액션을 직접 만들 때 쓰는 경계다) — 목록에서도, 이름을 알고 직접 불러도 (`integrations/tools.js` 의 `allowedForKind`)
- flow · 위젯 · 공지 · 추천 앱 · 퀵 링크는 없다 ("비우면 전 직원" 이 외부 사람까지 뜻하지 않는다). 위젯 API 의 쓰기는 `requireInternal` 로 닫혀 있다
- 어시스턴트 시스템 지시가 바뀐다 — 고객 응대 모드, 다른 고객사·내부 인력·단가·내부 구조를 말하지 않는다, `open_system` 은 내부 모듈 목록을 주지 않는다
- 세션 수명은 **General › Session lifetime for external people** (기본 60분), MFA 는 **Two-step verification › External people** (기본 `required` — 직원 정책이 `off` 여도 외부 사람에게는 필수이고, 외부 사람이 올 수 있는 provider 에는 항상 IdP 에 MFA 를 요구한다)
- 감사 로그 `oidc.login.ok` / `saml.login.ok` 에 `kind` 와 판정 이유(`externalReasons`)가 남는다

### 누가 외부인가 — provider 마다 `external.mode`

| 모드 | 뜻 | 쓰는 경우 |
|---|---|---|
| `employees` (기본) | 이 IdP 로 들어오는 사람은 모두 직원 | 지금까지의 모든 설치 |
| `mixed` | 직원과 게스트가 같은 IdP 를 쓴다 — 아래 규칙으로 가른다 | **Entra ID B2B 게스트 초대** (우리 테넌트에 고객 담당자를 게스트로 초대) |
| `external` | 이 IdP 로 들어오는 사람은 모두 외부 | 고객사 IdP 를 따로 연동한 경우 (federation) |

`mixed` 의 규칙 — **하나라도 "외부" 라고 하면 외부다.** 실패는 덜 보이는 쪽으로:

| 규칙 | 설정 | 판정 |
|---|---|---|
| 직원 그룹 | `employeeGroups` | 여기에 **속하지 않으면** 외부. "게스트 그룹에 속하면 외부" 가 아니다 — 게스트를 그룹에 넣는 걸 깜빡하면 직원 취급이 되는 쪽이 아니라, 직원을 깜빡하면 외부 취급이 되는 쪽으로 틀려야 한다 |
| 게스트 클레임 | `guestClaim` + `guestValues` | 값이 목록에 있으면 외부. Entra ID: 앱 등록 › Token configuration 에서 ID 토큰에 선택 클레임 **`acct`** 를 추가 (`1` = 게스트), 또는 `idp` |
| 직원 이메일 도메인 | `employeeDomains` | 이메일 도메인이 목록에 없으면(이메일이 없어도) 외부 |

규칙이 하나도 없는 `mixed` 는 저장을 거부한다 (전원이 직원이 되는 것을 "mixed" 라고 부르게 두지 않는다).
OIDC 에서 게스트 클레임이 ID 토큰에 없으면 UserInfo 에서 보강을 시도한다 (Entra 의 UserInfo 는 `acct` 를 주지 않으므로 ID 토큰에 넣는 쪽이 맞다).

### Entra ID 게스트 방식으로 고객사 담당자를 들이는 순서

1. Entra ID 에서 고객 담당자를 **게스트로 초대** (자기 회사 계정으로 로그인하되 우리 테넌트에 게스트로 등록된다 — Teams 외부 사용자와 같은 방식)
2. 앱 등록 › Token configuration 에 선택 클레임 `acct` 추가. 직원 전체가 드는 그룹을 하나 만들고 그룹 클레임에 포함
3. Haegom › Authentication › provider › **External people** 을 `mixed` 로, Employee groups 에 그 그룹, Guest claim 에 `acct`
4. 외부 사용자에게 열 액션에 `external: true` 를 달고, 그 연결의 "사용 가능 그룹" 을 걸어 두었다면 게스트가 그 안에 들게 한다 (비우면 전원)
5. 시크릿 창에서 게스트로 로그인 — 사용자 메뉴에 `· Customer` 가 보이고 홈에 위젯이 없으면 맞다. 감사 로그의 `externalReasons` 로 어느 규칙이 걸렸는지 확인

점검: `npm run external:check` (판정 규칙, 역할 고정, MFA 필수, 도구 경계(목록·실행), 포털 제외).

## 2단계 인증 (MFA)

로그인 경로가 둘이라 **정책도 둘로 나눠서** 켜고 끈다 (관리자 > Authentication > Two-step verification).
로컬 계정은 Haegom 이 직접 확인하고, SSO 는 IdP 가 한 일을 Haegom 이 검증한다.

| | 로컬 관리자 로그인 | SSO 로그인 |
|---|---|---|
| 방식 | 인증 앱(TOTP) + 복구 코드 10개 | IdP 의 MFA (Haegom 은 요구하고 검증만) |
| 모드 | `off` / `optional`(본인 선택) / `required` | `off` / `request`(요구만) / `required`(검증) |
| 적용 범위 | 로컬 계정은 모두 admin | 전체 / **admin 역할만** 선택 |
| 저장 | 시크릿은 DB 에 필드 암호화, 복구 코드는 SHA-256 해시 | 저장하지 않음 |

### 로컬 관리자 (TOTP)

- **등록은 본인이 한다.** `required` 인데 아직 등록하지 않았다면 비밀번호 확인 직후 QR 화면으로 넘어간다.
  관리자는 남의 시크릿을 볼 수 없고 **초기화(reset)** 만 할 수 있다 (인증 앱 분실 시).
- 로그인 2단계: 비밀번호가 맞으면 세션에 `mfaPending` 만 올라가고 `user` 는 올라가지 않는다 →
  **코드 확인 전에는 어떤 API 도 열리지 않는다** (`/api/auth/me` 조차 401). 5분 안에 끝내지 않으면 만료(410).
- 코드 재사용 차단: 성공한 타임스텝을 `lastUsedStep` 에 기록하고 **그보다 이전 코드는 모두 거부** (RFC 6238 §5.2).
  시계 오차는 앞뒤 30초(±1칸)까지 인정.
- 실패는 기존 로그인 잠금(계정+IP 5회 / IP 30회, 15분)에 함께 계산된다.
- 복구 코드: `XXXX-XXXX-XXXX-XXXX` 10개, **한 번만 화면에 보여주고** 해시만 저장. 하나 쓰면 소진.
  남은 개수가 2개 이하이면 관리자 화면에서 재발급을 권한다.
- 끄기: `optional` 일 때만, 본인이 **비밀번호 + 현재 코드**를 넣어야 끌 수 있다.
  `required` 로 바꾸면 끌 수 없고, 정책을 꺼도 **이미 등록한 사람은 계속 코드를 요구받는다**.

### SSO (IdP 에 요구하고 검증)

Haegom 은 IdP 를 대신해 MFA 를 하지 않는다. 대신 **요청에 요구를 싣고, 응답에서 실제로 했는지 확인**한다.

| 프로토콜 | 요구 | 검증 |
|---|---|---|
| OIDC | 인가 요청에 `acr_values` (기본 `mfa`) | ID 토큰의 `acr` / `amr`. **UserInfo 로 보강된 값은 인정하지 않는다** |
| SAML | AuthnRequest 의 `RequestedAuthnContext` (기본 `…ac:classes:MultiFactorAuthentication`, Comparison=exact) | Assertion 의 `AuthnContextClassRef` |

- 인정하는 값은 provider 별로 바꿀 수 있다 (Authentication > 해당 IdP > Two-step verification).
  - 비워 두면 흔한 값들(`mfa`, `otp`, `hwk`, `sc`, `http://schemas.microsoft.com/claims/multipleauthn`, `urn:okta:loa:2fa:any` …)과
    이름에 multi-factor/MFA 가 들어간 값을 인정한다.
  - **직접 적으면 적은 값만** 인정한다 (이름만 보고 넘겨짚지 않는다).
- IdP 별 실제 설정 예: Keycloak 은 realm 의 ACR-to-LoA 매핑, Okta 는 `urn:okta:loa:2fa:any`,
  Entra ID 는 조건부 액세스 정책 + `amr`=`mfa`, ADFS 는 `http://schemas.microsoft.com/claims/multipleauthn`.
- `required` 인데 증거가 없으면 로그인을 막고 `/login?error=mfa_required` 로 보낸다 (감사 로그 `auth.oidc.mfa.denied` / `auth.saml.mfa.denied`).
- provider 마다 `inherit`(기본) / `off` / `request` / `required` 로 덮어쓸 수 있다.

> **잠금 주의.** SSO 를 `required` 로 바꾸기 전에 반드시 시크릿 창에서 시험해 보고,
> 로컬 관리자 로그인을 break-glass 로 켜 둔다. IdP 가 인증 강도를 알려주지 않으면 아무도 못 들어온다.

### 점검

```bash
cd backend
npm run mfa:check   # TOTP(RFC 6238 벡터) · QR(규격 표 + 독립 디코더) · 정책 판정 · 로그인 흐름 전체
```

DB 없이 메모리 스텁으로 실제 라우터를 올려서 로그인 → 등록 → 코드 확인 → 복구 코드 → 해제까지 확인한다.

## API

| Method | Path | 설명 |
|---|---|---|
| GET | `/api/auth/providers` | 로그인 화면용: 활성 IdP 목록, 초기 설정 필요 여부 |
| GET | `/api/auth/me` | 현재 사용자 (401 = 미로그인) |
| POST | `/api/auth/setup` | 최초 로컬 관리자 생성 |
| POST | `/api/auth/local/login` | 로컬 관리자 로그인 (2단계가 필요하면 `{ mfaRequired, step }`) |
| POST | `/api/auth/local/mfa/verify` | 2단계: 인증 앱 코드 또는 복구 코드 |
| GET/POST | `/api/auth/local/mfa/enroll` | 2단계: 최초 등록(QR 발급 / 코드 확인) |
| POST | `/api/auth/local/mfa/cancel` | 2단계 중단 |
| GET | `/api/auth/mfa/status` | 본인 2단계 인증 상태 |
| POST | `/api/auth/mfa/enroll/start\|confirm` | 본인이 켜기 |
| POST | `/api/auth/mfa/recovery-codes` | 복구 코드 재발급 (현재 코드 필요) |
| POST | `/api/auth/mfa/disable` | 본인이 끄기 (비밀번호 + 코드, `required` 면 거부) |
| GET | `/api/auth/sso/:id/login?returnTo=` | IdP로 리다이렉트 |
| GET | `/api/auth/oidc/:id/callback` | OIDC 콜백 |
| POST | `/api/auth/saml/:id/acs` | SAML ACS |
| GET | `/api/auth/saml/:id/metadata` | SP 메타데이터 XML |
| POST | `/api/auth/logout` | 세션 종료 (OIDC면 IdP 로그아웃 URL 반환) |
| GET/PUT | `/api/admin/auth/settings` | 공개 URL, 세션 수명(직원 / 외부 따로), 로컬 로그인 허용 |
| POST/PUT/DELETE | `/api/admin/auth/providers[/:id]` | IdP 관리 (시크릿은 응답에서 제외) |
| POST | `/api/admin/auth/providers/test` | 저장 전 연결 테스트 |
| PUT | `/api/admin/auth/mfa` | 2단계 인증 정책 (로컬 / SSO 따로) |
| POST/PUT/DELETE | `/api/admin/auth/local-admins[/:username]` | 로컬 관리자 관리 |
| DELETE | `/api/admin/auth/local-admins/:username/mfa` | 남의 2단계 인증 초기화 (시크릿은 볼 수 없음) |

## 로컬 관리자 계정의 이메일

연동 시스템(ServiceNow 등)은 **로그인한 사람의 이메일로 그 사람의 레코드를 찾는다** (`sys_user.email` 등).
SSO 로그인은 IdP 의 `email` 클레임을 쓰지만, 로컬 관리자 계정에는 이메일이 없으므로 따로 넣을 수 있게 했다.

- 관리자 > Authentication (SSO) > Local administrators > **Add email / Change email**
  (`PUT /api/admin/auth/local-admins/:username` — `{ email }`, 소문자로 정규화, 형식 검증)
- 최초 설치 화면에서도 선택 입력으로 받는다
- 아이디 자체가 이메일 모양(`someone@company.com`)이면 그것을 이메일로 쓴다
- 이메일을 바꾸면 **다시 로그인하지 않아도** 다음 요청부터 반영된다 (세션의 로컬 계정 정보는 매 요청 설정에서 갱신)
- 이메일이 없으면 "내 티켓" 같은 도구는 어디서 넣는지 알려주는 메시지와 함께 실패한다

## 파일

- PostgreSQL `app_documents` · `auth` — IdP 설정·로컬 관리자 해시 (예전 `backend/auth.json` 은 첫 실행 때 가져옴, `docs/database.md`)
- PostgreSQL `user_sessions` — 로그인 세션 (재시작해도 유지, 여러 서버 공유)
- `backend/nodemon.json` — `data/` 등이 바뀌어도 개발 서버가 재시작되지 않도록 제외
- `backend/data/session.secret` — 세션 서명 키 (또는 `SESSION_SECRET` 환경변수)
- `backend/auth/mfa.js` — MFA 정책과 IdP 응답 판정 · `totp.js` — TOTP/복구 코드 · `qr.js` — QR(SVG) 생성 (외부 라이브러리 없음)
- `backend/auth/mfaSelftest.js` · `mfaFlowTest.js` — `npm run mfa:check`

## 환경변수

| 이름 | 기본값 | 설명 |
|---|---|---|
| `PUBLIC_BASE_URL` | `http://localhost:5173` | auth.json이 없을 때의 초기 공개 URL |
| `SESSION_SECRET` | 파일 자동 생성 | 다중 인스턴스면 반드시 동일 값 지정 |
| `TRUST_PROXY` | – | 리버스 프록시 뒤라면 `1` |
| `HAEGOM_SETUP_TOKEN` | 랜덤 | 설치 자동화 시 설정 코드 고정 |
| `HAEGOM_AUTH_FILE` | `backend/auth.json` | 첫 실행 때 가져올 예전 설정 파일 경로 |
| `DATABASE_URL` | – | PostgreSQL 접속 정보 (`docs/database.md`) |

## 남은 과제

- ~~세션 스토어 교체~~ → PostgreSQL 세션 저장소로 완료
- ~~로컬 관리자 2단계 인증~~ → TOTP + 복구 코드, SSO 는 IdP MFA 요구·검증으로 완료
- WebAuthn(보안키·패스키) 추가 — 피싱 저항이 필요한 고객사용
- `/api/assist` 를 ServiceNow용 서비스 토큰 + 포털용 세션으로 분리
- SAML Single Logout, SP 요청 서명/암호화 인증서
- 감사 로그를 콘솔 → DB 로 (관리자 화면에서 조회)
- SCIM / LDAP 동기화 (퇴사자 즉시 차단이 필요한 고객사용)
- 주인이 비밀번호를 잊었을 때 되찾는 방법 (이 PC 의 실행기에서 다시 정하기)
- 초대 링크를 연결해 둔 메일(Gmail 등)로 바로 보내기 — 사람마다 메일 연결이 생긴 뒤
- 주인 넘기기 (다른 사람을 주인으로)
- 사무실 밖 접속을 열 때 2단계 인증을 자동으로 필수로
