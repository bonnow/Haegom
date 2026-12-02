# 사용자 권한 (per-user authorization)

## 원칙

> **각 시스템의 권한은 그 시스템이 판단한다. Haegom 은 판단하지 않고 전달한다.**

같은 사람이 Teams 관리자이면서 ServiceNow 에서는 일반 사용자일 수 있다.
Haegom 에서 보이는 것은 **그 사람이 그 시스템에 직접 로그인했을 때 보이는 것과 같아야 한다** — 더도 덜도 아니게.

이 원칙에서 따라 나오는 것:

- Haegom 의 그룹 필터는 **보조 수단**이다. 원본 시스템의 ACL 을 대신하지 못한다.
- "통합 계정으로 읽고 앱이 걸러 준다" 는 구조는 앱 코드가 유일한 방어선이 된다 — 채택하지 않는다.
- 우리 DB 로 복사해 둔 데이터도 예외가 아니다. 복사하는 순간 원본 ACL 이 떨어져 나가므로, 보여주기 전에 다시 확인한다.

## 왜 바꾸는가 (2026-09 이전 구조)

연동마다 관리자가 넣은 **통합 계정 하나**로 접속하고(ServiceNow Basic, M365 `client_credentials`),
거기에 앱이 사용자 이름으로 필터를 걸어 내려줬다.

| 걸리던 것 | 걸리지 않던 것 |
|---|---|
| 연동 단위 공개 대상 (`allowedGroups`, IdP 그룹) | **원본 시스템의 ACL** — 통합 계정이 읽을 수 있는 범위가 천장 |
| 레코드 단위 필터 (`caller_id=me`, `approver=me` …) | **지식문서 user criteria** — 잠가 둔 KB 도 Haegom 으로는 보였다 |
| 과거 해결 내용의 그룹 게이트 (`resolutionGroups`) | 필드 수준 ACL, 도메인 분리(domain separation) |

즉 `restrictToRequester` 를 끄면 한 줄 검색으로 회사 전체 티켓이 보이는 구조였다.

## 인증 모드 — 연동별로 고른다

고객사마다 IdP 도 대상 시스템 버전도 다르다. 하나로는 안 되므로 **연동 설정에 인증 모드**를 둔다.

| 모드 | 어떻게 | 사용자 클릭 | 쓸 수 있는 조건 |
|---|---|---|---|
| `obo` — IdP 토큰 교환 | 로그인 때 받은 refresh token 으로 대상 시스템용 토큰을 교환 (RFC 8693 / OAuth OBO) | 없음 | IdP 와 대상 시스템이 같은 OIDC 신뢰 관계. SAML 고객사는 불가 |
| `user_oauth` — 사용자별 연결 | "내 계정 연결" 을 한 번 누르면 refresh token 을 암호화 보관 | 최초 1회 | OAuth2 를 하는 대상이면 어디든. 범용 대비책 |
| `impersonate` — 인스턴스 측 대행 | 통합 계정이 helper(Scripted REST)를 통해 사용자를 impersonate 해서 조회 | 없음 | ServiceNow 전용. `impersonator` 롤이 필요 — 강력하므로 감사 필수 |
| `service` — 통합 계정 | 지금까지의 방식 | 없음 | **원본 ACL 이 적용되지 않는다.** 공개 정보만 다루는 연동에만 |

어느 모드든 도구 실행 결과는 같은 모양이고, 차이는 **누구의 신원으로 불렀는가** 뿐이다.
그 신원은 활동 기록(`tool_activity`)과 감사 로그에 남는다.

## 자격이 없을 때

사용자가 아직 연결하지 않았거나 토큰이 만료됐을 때 무엇을 할지는 **연동별로 관리자가 고른다**.

| 설정 | 동작 |
|---|---|
| `hide` (기본) | 그 사용자의 도구 목록에서 빠지고, 위젯은 "계정을 연결하세요" 를 보여준다. 통합 계정 데이터는 **절대** 나가지 않는다 |
| `service` | 통합 계정으로 읽는다. 사내 공지용 Confluence 처럼 **모두가 볼 수 있는 것만** 다루는 연동에서만 쓴다 |

`service` 로 바꾸는 것은 감사 로그에 남고, 관리자 화면에서 그 뜻을 분명히 적는다 —
"이 연동은 원본 권한을 확인하지 않습니다".

## 복사해 둔 데이터 (골든 데이터 / 벡터 색인)

과거 해결 사례는 우리 DB(`vector_items`)에 복사돼 있다. 복사본에는 ACL 이 없다.

**의미 검색은 후보를 찾는 데만 쓰고, 보여주기 전에 원본으로 권한을 다시 확인한다.**

```
질문 → 벡터 검색 → 후보 티켓 번호 N개
     → 사용자 신원으로 원본 조회 (읽히는 것만 남는다)
     → 남은 것만 답변에 사용
```

느리지만 원본이 항상 정답이고, 원본에서 권한이 바뀌면 다음 질문부터 바로 반영된다.
(색인 시점에 ACL 스냅샷을 저장하는 방식은 원본 변경이 다음 동기화까지 어긋나므로 쓰지 않는다.)

## 켜지 않으면 켜진 것이 아니다

`authMode` 의 기본값은 `service`(통합 계정)다. 연결을 만들었다고 사용자 권한으로 읽지 않는다.
**Integrations › 해당 연결 › Whose permissions** 에서 골라야 하고, ServiceNow 는 인스턴스 쪽 준비도 필요하다
(`/query` 리소스 + `impersonator` 롤 — `servicenow/README.md`).

지금 무엇으로 읽고 있는지 확인하는 곳:

| 어디서 | 무엇이 보이나 |
|---|---|
| Integrations › 연결 › **Whose permissions** | 지금 고른 모드. `service` 면 "원본 시스템의 권한을 확인하지 않습니다" 경고가 뜬다 |
| **Test connection** | 대행 모드면 **실제로 그 경로로 한 번 읽어 본다** — ping 만 보고 "설치됨" 이라 하지 않는다 |
| Integrations › **Activity** 의 `identity` | 실제 호출이 `service` 였는지 `impersonate` 였는지 — 이것이 최종 증거다 |

### helper 가 반쪽일 때

모드를 바꿔도 인스턴스 쪽 준비가 안 되어 있으면 읽히지 않는다. 그때 "요청에 오류가 있었다" 로 끝내면
관리자는 영영 원인을 못 찾는다. 그래서 helper 응답을 상태별로 번역한다.

| 응답 | 무슨 뜻 | 문구에 담는 것 |
|---|---|---|
| 404 / 405 / **400 + "does not represent any resource"** | `/query` 리소스가 없다 (모드만 바꾸고 스크립트를 안 깔았다). ServiceNow 는 없는 리소스에 **400** 을 준다 — 상태 코드만 보면 놓친다 | 어디에 무엇을 추가해야 하는지 + **"레코드가 없다고 말하지 마라"** |
| 401 / 403 | 통합 계정이 `impersonator` 롤이 없거나 리소스의 Required roles 가 안 맞는다 | 롤 문제라는 것 |
| `user_not_found` | 그 이메일의 ServiceNow 사용자가 없다 | 누구로 읽으려 했는지 |
| ping 이 `can_query_as_user` 를 안 준다 | helper 가 `/query` 이전 버전(v1.0.0)이다 | `ping.resource.js` 도 갈아끼우라고 |

**대행 모드는 전부 아니면 전무다.** `/query` 가 없는데 모드만 켜면 큐·상세·그룹 조회가 **모두** 실패한다.
급하면 *Integration account* 로 되돌려 두고 나중에 켜는 편이 낫다.

마지막 한 줄이 중요하다 — 모델은 "읽지 못했다" 를 **"없어졌나 보다"** 로 바꿔 말하는 버릇이 있어서,
오류 문구에서 그것을 직접 막는다.

### 대행 모드에서는 우리 필터를 덧대지 않는다

`restrictToRequester`("본인 티켓만") 는 통합 계정으로 읽던 시절의 장치다.
사용자 권한으로 읽는 연결에서는 무엇을 볼 수 있는지 **ServiceNow 가 이미 판단**했으므로,
그 위에 우리 조건을 한 겹 더 얹으면 그 사람이 ServiceNow 에 직접 로그인했을 때보다 **덜** 보인다 —
원칙("보이는 것이 같아야 한다")을 우리 쪽에서 깨는 것이다.
그래서 `identity.kind === "impersonate"` 이면 `ownerCondition` 은 빈 조건을 돌려준다.

## 외부 사용자 — 필터가 아니라 따로 표시한 액션

회사 밖 사람이 Haegom 에 들어오면(`docs/auth-sso.md` › 외부 사용자) 위의 신원 규칙 위에 한 층이 더 있다.

- **내부 액션에 "외부면 조건 추가" 를 심지 않는다.** 조건을 액션마다 심으면 같은 실수가 여러 곳에서 되풀이될 수 있다.
  대신 외부 사람에게 열 액션을 따로 만들어 `external: true` 로 표시하고, 외부 세션에는 그 액션만 열린다. 검토할 표면이 작아진다.
- **통합 계정으로 읽는 한 대상 시스템의 권한은 외부 사람을 막아 주지 않는다.** 외부용 액션은 모든 조회에 그 사람의 소속 조건을 직접 붙여야 하고, 점검이 그것을 봐야 한다.
- 등록되지 않은 사람은 아무것도 못 본다 (fail closed). 남의 것을 물으면 "우리 것이 아니다" 로 답한다 (존재 여부는 말하지 않는다).
- 기본 제공 커넥터에는 아직 외부용 액션이 없다.

## 누구에게 물어보면 되나 (답변 라우팅)

> ⚠️ 이것은 권한 통제가 **아니다**. 무엇을 볼 수 있는지는 위의 신원 규칙이 정한다.
> 여기는 "볼 수 있더라도 그렇게 답하는 게 맞나" 를 정하는 층이다.

"인프라팀이 누구예요?" 에 사람 명단을 뱉는 것은 대개 도움이 안 된다.
IT 담당자에게는 맞는 답이지만, 일반 사용자에게는 **요청을 대신 올려 주는 것**이 맞다.

| 묻는 사람 | 답 |
|---|---|
| IT 담당자 | 팀의 공용 주소·매니저를 먼저, 필요한 만큼 구성원까지 |
| 그 밖의 모두 | **티켓을 먼저 권한다.** 팀 공용 주소는 대안으로 주고, 원하면 메일 초안까지. 개인 이름·이메일은 주지 않는다 |
| 판단 불가 (기준 시스템 없음·조회 실패·이메일 없음) | 일반 사용자로 본다 — 모르면 덜 알려주는 쪽 |

- 도구는 `who_to_contact`. 결과의 `note` 가 모델에게 어떻게 답할지 지시한다.
- **이름만 주지 않는다.** 담당자에게는 이메일·직함까지 한 번에 준다 (`sys_user_grmember` 에서 참조 필드를
  따라가 한 번에 읽는다). 이름만 읽어 주면 "그래서 이메일은?" 을 또 묻게 되고, 그 두 번째 질문이
  모델이 미끄러지는 지점이었다.
- **카드도 같은 판단을 거친다.** 담당자에게는 사람 카드(이름·직함·이메일), 그 밖에는 팀 창구 카드 한 장뿐이다.
  카드는 화면으로 나가는 또 하나의 길이라, 답변 글에서 막아도 카드로 새면 소용없다 — 점검이 그것을 본다.
- 명단을 직접 묻는 `group_members` 로 우회해도 **같은 판단을 거친다** — 일반 사용자에게는 연락 경로만 돌려준다.
- 어시스턴트 시스템 지시에도 같은 규칙이 한 줄 들어간다.

### 기준 시스템은 고를 수 있다

"이 사람이 IT 담당자인가" 와 "이 팀은 어떻게 연락하나" 는 고객사마다 사실을 가진 시스템이 다르다.
지금은 ServiceNow(`sys_user_has_role` · `sys_user_grmember` · `sys_user_group`)뿐이지만,
IAM 솔루션이 들어오면 그쪽이 더 정확하다. 그래서 커넥터가 `directory` 능력(`person` / `team`)만 선언하면
관리자 화면(**Integrations › Directory**)에서 기준으로 고를 수 있다. 둘을 따로 고를 수 있다.

담당자로 볼 역할·팀도 같은 화면에서 정한다 (기본: `itil`, `admin`, `sn_incident_write`, `sn_request_write`).
판단 결과는 5분 캐시하고, 연결 설정이 바뀌면 비운다.

점검: `npm run directory:check` (backend)

## 저장

- PostgreSQL `user_integration_tokens` — 사용자별 위임 토큰
  `user_id` 는 키 해시, 토큰은 컬럼 암호화 (`security/catalog.js`)
- 토큰은 브라우저에 내려가지 않는다 (인증과 같은 BFF 원칙)
- 사용자가 연결을 끊거나 퇴사하면 행을 지운다

## 단계

1. ~~**기반**~~ → 완료. 연동별 인증 모드, 신원 해석기(`integrations/identity.js`),
   도구 목록에서 제외 + 위젯의 "계정을 연결하세요", 활동 기록의 `identity` 컬럼
2. ~~**ServiceNow impersonate**~~ → 완료. helper `/query` 리소스, `GlideImpersonate` + `GlideRecordSecure`.
   클릭 없이 ACL·지식문서 user criteria·필드 수준 ACL 이 적용된다
3. **사용자별 OAuth 연결** — 범용 대비책. ServiceNow / Jira / Confluence / M365.
   `user_integration_tokens` 테이블과 "내 계정 연결" 화면이 여기서 생긴다
4. **IdP 토큰 교환(OBO)** — 로그인 때 refresh token 보관(`offline_access`) + provider 별 교환 설정
5. **골든 데이터 재확인** — 벡터 후보를 원본으로 다시 거른다.
   그때까지는 `resolutionGroups` 그룹 게이트가 유일한 방어선이다
6. 남는 것 — ServiceNow 도메인 분리 확인, 토큰 만료 시 재연결 안내, Jira/Confluence/M365 의 위임 읽기

## 지금 상태 (2026-09)

| 연동 | 사용자 권한으로 읽기 |
|---|---|
| ServiceNow | **가능** — helper 설치 + `impersonator` 롤 + 연결을 "On behalf of the person" 으로 |
| Jira · Confluence · Microsoft 365 · Slack · Teams · REST | 아직 통합 계정만 (3·4단계) |

관리자 화면은 통합 계정 모드일 때 **"이 연결은 원본 시스템의 권한을 확인하지 않습니다"** 를 경고로 띄운다.

점검: `npm run identity:check` (backend)

## 파일

- `docs/permissions.md` — 이 문서
- `backend/integrations/identity.js` — 연동별 인증 모드 → 이번 호출에 쓸 신원
- `backend/directory/` — 사람·팀의 기준 시스템, 담당자 판단 (`directoryCheck.js`)
- `backend/integrations/connectors/servicenowDirectory.js` — ServiceNow 디렉터리 제공자
- `frontend/src/admin/pages/DirectoryPage.jsx` — Integrations › Directory
- `servicenow/query.resource.js` — impersonate 조회 helper (`servicenow/README.md`)
