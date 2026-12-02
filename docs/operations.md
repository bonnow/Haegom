# 운영 (System 화면 · 감독자 · 껐다 켜기)

납품한 뒤 고객사에서 가장 먼저 묻는 것은 "이거 어떻게 껐다 켜요?" 다.

## 운영에서 실제로 도는 것

개발할 때는 터미널을 넷 쓰지만, **frontend 는 운영에서 프로세스가 아니다.**
`npm run dev` 는 Vite 개발 서버고, 납품되는 것은 `npm run build` 가 만든 정적 파일 한 뭉치다.
그리고 그 파일은 앱 서버가 직접 내보낸다 — 한 대짜리 설치에 웹서버를 따로 둘 이유가 없다.

| | 개발 | 운영 (한 대) | 운영 (이중화·TLS 분리) |
|---|---|---|---|
| PostgreSQL | 프로세스 | 프로세스 | 프로세스 |
| 모델 서버 (Ollama 등) | 프로세스 | 프로세스 | 프로세스 |
| 앱 서버 | 프로세스 | 프로세스 (화면까지 내보냄) | 프로세스 × N |
| 화면 | Vite 개발 서버 | — (앱 서버가 내보냄) | nginx |
| nginx | — | — | 프로세스 |
| 감독자 | — | 프로세스 | 프로세스 |

화면과 API 가 같은 프로세스에 묶이면 "페이지는 뜨는데 API 만 죽었다" 같은 애매한 상태가 사라진다.
살아 있으면 둘 다 살아 있고, 죽으면 둘 다 죽는다.

- `HAEGOM_WEB_ROOT` — 빌드 결과가 다른 곳에 있으면 지정 (기본 `frontend/dist`)
- 빌드가 없으면 빈 화면이나 404 대신 **무엇을 해야 하는지 적힌 안내 화면**이 뜬다
- `/assets/…` 는 해시가 붙어 있으므로 영구 캐시, `index.html` 은 매번 확인
- 화면(HTML)에는 nginx 와 같은 콘텐츠 정책을 건다. SSO 가 화면에서 IdP 로 직접 POST 해야 하면 `HAEGOM_CSP_FORM_ACTION` 으로 넓힌다
- nginx 를 앞에 두면 nginx 가 정적 파일을 먼저 내보내므로 이 기능은 그냥 쓰이지 않는다 — 설정을 바꿀 필요 없다

## 껐다 켜는 세 층

답은 세 층으로 나뉘어 있다 — 대부분의 경우 터미널까지 갈 일이 없다.

| 층 | 무엇을 | 권한 | 어디서 |
|---|---|---|---|
| 1. 프로세스 안 | 설정 다시 읽기, 예약 작업 다시 걸기, 도구 색인 다시 만들기, 키 다시 읽기 | 없음 | 관리자 > System > Maintenance |
| 2. 앱 서버 자신 | Haegom 앱 서버 재시작 | 없음 (재시작 정책 필요) | 같은 화면 |
| 3. 다른 서비스 | PostgreSQL · 모델 서버 · 프록시 시작·중지·재시작 | 감독자 데몬 | 같은 화면 |

"꺼졌다 켜지면 되는" 문제의 대부분은 1층에서 끝난다. 3층은 진짜로 다른 프로세스가 죽었을 때만 필요하다.

## 관리자 > System (`/admin/system`)

15초마다 스스로 확인하고, 구성요소마다 한 줄로 상태를 보여 준다.

- **Haegom itself** — 앱 서버, PostgreSQL, 벡터 검색, 암호화 키, 디스크
- **AI models** — 모델 연결마다 도달 여부 · 어떤 용도로 쓰이는지
- **Connected systems** — 연동마다 도달 여부 (꺼 둔 연결은 그렇다고 표시)
- **Scheduled work** — 예약된 flow 와 언제 도는지
- **Services on this server** — 감독자가 관리하는 프로세스 (감독자가 있을 때만)

도달 확인은 **TCP 연결만 열어 본다** — 인증은 하지 않는다. "켜져 있나" 를 빠르게 보는 것이 목적이고,
진짜 점검은 AI Models · Integrations 화면의 Test 버튼이 이미 한다. 확인 대상 주소는 관리자가 저장한
연결 설정에서만 오고, 나가기 전에 Security > Network 의 정책을 거친다.

버튼이 없는 자리는 비워 두지 않는다. 할 수 없으면 **왜 할 수 없는지**를 그 자리에 적는다.

## 감독자 (haegom-supervisor)

앱 서버는 일부러 권한이 거의 없다 (`deploy/systemd/haegom.service` 의 샌드박스 옵션).
서버가 뚫려도 PostgreSQL 을 멈추거나 임의의 명령을 실행하지 못해야 하기 때문이다.
그래서 **다른 프로세스를 껐다 켜는 일만 하는 작은 데몬**을 따로 둔다.

```
관리자 브라우저 → 앱 서버(권한 없음) → 유닉스 소켓 → haegom-supervisor → systemctl / docker
                                              ↑ 설정 파일에 적힌 목록 안에서만
```

- 외부 의존성 없음 (Node 표준 모듈만), 네트워크 포트를 열지 않는다 (유닉스 소켓 하나)
- **쉘을 거치지 않는다** (`execFile`) — 유닛 이름으로 명령을 끼워 넣을 수 없다
- 설정에 적지 않은 서비스, 설정에서 허용하지 않은 동작은 거절한다 (`allow` 목록)
- **토큰은 필수다** (16자 이상). 없으면 데몬이 아예 뜨지 않는다 — 예전에는 토큰이 없으면 검사를 건너뛰어서,
  빠뜨린 설치가 조용히 무방비였다. 비교는 해시한 뒤 상수 시간으로 한다 (길이도 흘리지 않는다)
- 소켓은 `haegom` 그룹만 0660
- 모든 요청을 journald 에 남긴다. 앱 서버 쪽에도 감사 로그(`system.unit`, `system.action`)가 남는다

### systemd 설치

```bash
install -D -m 755 deploy/supervisor/haegom-supervisor.js /opt/haegom/supervisor/haegom-supervisor.js
install -D -m 600 deploy/supervisor/supervisor.systemd.json.sample /etc/haegom/supervisor.json
$EDITOR /etc/haegom/supervisor.json          # 유닛 이름을 환경에 맞게

openssl rand -hex 32 > /etc/haegom/supervisor.token
chgrp haegom /etc/haegom/supervisor.token && chmod 640 /etc/haegom/supervisor.token

install -D -m 644 deploy/supervisor/haegom-supervisor.service /etc/systemd/system/haegom-supervisor.service
systemctl daemon-reload && systemctl enable --now haegom-supervisor
```

`/etc/haegom/haegom.env` 에 한 줄 추가:

```
HAEGOM_SUPERVISOR_TOKEN_FILE=/etc/haegom/supervisor.token
```

### Docker Compose 설치

`deploy/supervisor/supervisor.docker.json.sample` 을 쓴다 (`mode: "docker"`, 컨테이너 이름은 `docker ps` 로 확인).
감독자는 호스트에서 돌리고 `/run/haegom` 을 앱 컨테이너에 마운트하는 것이 가장 단순하다 —
도커 소켓을 앱 컨테이너 안에 넣는 것은 사실상 호스트 root 를 주는 것과 같으므로 하지 않는다.

### 구조(rescue) 콘솔 — 앱 서버까지 죽었을 때

관리자 > System 화면은 앱 서버가 살아 있어야 보인다. 그런데 정작 껐다 켜고 싶은 순간은
그 앱 서버가 죽어 있을 때다. 그래서 감독자가 **HTML 한 장을 직접 내보낸다** —
빌드도, 프레임워크도, DB 도 타지 않는다. 감독자만 살아 있으면 뜬다.

설정에 `console` 을 넣으면 켜진다 (샘플에 이미 들어 있다):

```json
"console": { "bind": "127.0.0.1", "port": 3999 }
```

- 기본은 **이 기계 안에서만** 듣는다. `bind` 를 루프백 밖으로 바꾸면 `"allowRemote": true` 를 함께 적지 않는 한
  데몬이 뜨기를 거부한다 — 이 화면에는 TLS 가 없어서 토큰이 평문으로 망을 지나가기 때문이다
  (정말 열 때는 쿠키에 `Secure` 가 붙는다). 밖에서 보려면 SSH 터널:
  `ssh -L 3999:127.0.0.1:3999 haegom.corp.local` → 브라우저에서 `http://127.0.0.1:3999`
- 감독자 토큰을 한 번 넣으면 **이 부팅 동안만 유효한 세션 쿠키**를 준다 (토큰 자체는 브라우저에 두지 않는다)
- 상태를 바꾸는 요청에는 같은 출처에서만 붙일 수 있는 헤더를 요구한다 (CSRF)
- 토큰을 틀리면 IP 별로 5분 막는다 (SSH 터널로 오면 모두 127.0.0.1 이라 사실상 전역이다 — 알려진 한계)
- 로그인 세션은 12시간 뒤 만료된다
- **허용 목록은 여기서도 그대로다** — 설정에 없는 서비스, 허용하지 않은 동작은 콘솔에서도 거절한다
- `console` 을 빼면 꺼진다. 그러면 감독자는 유닉스 소켓 하나만 연다

주소는 필요해지기 전에 알아 두는 편이 낫다 — 관리자 > System 화면 위쪽에 적어 둔다.

### 감독자 없이 쓰기

감독자를 설치하지 않아도 System 화면은 그대로 뜬다. 1층 동작과 상태 표시는 모두 동작하고,
다른 서비스의 Start / Stop / Restart 버튼만 없다. 화면이 그 사실과 설치 방법을 안내한다.

## 앱 서버 재시작 버튼

앱 서버는 자기 자신을 되살릴 수 없다 — 종료하면 systemd 나 docker 의 재시작 정책이 다시 띄운다.
그래서 그 정책이 확인될 때만 버튼이 열린다.

| 상황 | 버튼 |
|---|---|
| systemd 가 띄움 (`INVOCATION_ID`) | 열림 |
| 컨테이너 안 (`/.dockerenv`) | 열림 |
| `npm run dev` 등 손으로 띄움 | 잠김 — 이유를 화면에 적음 |
| 다른 관리자(pm2 등)가 띄움 | `HAEGOM_SELF_RESTART=1` 로 열 수 있음 |

## 사내 도메인 붙이기 (localhost → haegom.corp.example.com)

개발 중에는 `http://localhost:5173` 하나로 다 되지만, 사내에 올릴 때는 브라우저가 오는 주소가 바뀐다.
그 주소는 화면 주소일 뿐 아니라 **SSO 콜백 주소**이고 **같은 오리진 검사의 기준**이기도 하다.
그래서 리버스 프록시만 바꾸고 앱 쪽 공개 주소를 그대로 두면, 증상이 "로그인이 자꾸 풀린다" 로만 보인다.
순서대로 한다.

1. **DNS** — `haegom.corp.example.com` 을 앱 서버(또는 그 앞의 프록시)로 향하게 한다. 사내 전용이면 내부 존에만 넣는다.
2. **인증서 + 리버스 프록시** — 사내 CA 로 받은 인증서를 nginx/HAProxy 에 넣고 TLS 1.2+ 로 종료한다.
   프록시 → 앱 서버는 `127.0.0.1` 로 붙인다 (앱은 기본으로 루프백만 듣는다. `BIND_HOST` 를 바꾸지 않는다).
   프록시가 `X-Forwarded-Proto` / `X-Forwarded-For` 를 붙이게 한다.
3. **`TRUST_PROXY=1`** — 앱 서버가 "내 앞에 TLS 가 있다" 고 알게 된다. 이게 없으면 세션 쿠키에 `Secure` 가 붙지 않는다.
   프록시를 두지 않고 앱이 직접 TLS 를 하면 대신 `TLS_CERT_FILE` / `TLS_KEY_FILE` 을 준다.
   앱 서버까지 mTLS 로 잠그려면 `TLS_CLIENT_CA_FILE` 도 (자세히는 `docs/security.md`).
4. **관리자 › Authentication › Public URL** — `https://haegom.corp.example.com` 으로 바꾸고 저장한다.
   다른 주소에서 보고 있으면 화면이 "지금 보고 있는 주소를 쓰기" 를 먼저 제안한다.
   환경 변수 `PUBLIC_BASE_URL` 은 설정이 아직 비어 있을 때의 초기값일 뿐이다 — 한 번 저장한 뒤에는 DB 의 값이 이긴다.
5. **IdP 에 콜백 주소 다시 등록** — 저장하면 같은 화면의 공급자 목록이 새 주소를 보여 준다.
   OIDC 는 `https://…/api/auth/oidc/<id>/callback`, SAML 은 ACS `https://…/api/auth/saml/<id>/acs` 와
   메타데이터 `https://…/api/auth/saml/<id>/metadata`. IdP 쪽에 등록된 옛 주소를 지우기 전에 새 주소를 먼저 넣는다.
6. **다른 오리진에서 부르는 곳이 있으면** — 사내 포털 iframe 등. `docs/security.md` 의 CORS 허용 목록에 추가한다.
   기본은 공개 주소 하나만 허용(같은 오리진)이고, 그걸로 충분한 편이 좋다.
7. **확인** — 관리자 › System 에서 `preflight.run` 을 누른다. 아래 항목이 남아 있으면 아직 안 맞은 것이다.

| 점검 항목 | 뜻 |
|---|---|
| `web.public_url.loopback` | 외부에서 닿는 배치인데 공개 주소가 아직 localhost (운영 모드에서는 시작을 막는다) |
| `web.public_url.http` | 사내 도메인을 `http://` 로 두었다 — `Secure` 쿠키가 안 붙고 IdP 가 콜백을 거절한다 |
| `web.public_url.proxy` | 공개 주소는 https 인데 앱이 TLS 뒤인 줄 모른다 → `TRUST_PROXY=1` |
| `web.public_url.invalid` | 주소 형식이 아니다 (스킴 없이 호스트만 넣은 경우가 대부분) |
| `web.public_url.provider.<id>` | 그 공급자가 사람을 되돌려 보낼 주소 — IdP 에 등록된 값과 맞는지 눈으로 본다 |

도메인이 또 바뀌면(스테이징 → 운영, 사명 변경) 4·5번만 다시 하면 된다.
`preflight` 는 껐다 켜지 않아도 System 화면에서 다시 돌릴 수 있다.

점검: `cd backend && npm run preflight:check` — 공개 주소 항목만 따로 확인한다 (16건)

## 환경 변수

| 변수 | 기본값 | 뜻 |
|---|---|---|
| `HAEGOM_SUPERVISOR_SOCKET` | `/run/haegom/supervisor.sock` | 감독자 소켓 |
| `HAEGOM_SUPERVISOR_TOKEN_FILE` | — | 감독자 토큰 파일 (권장) |
| `HAEGOM_SUPERVISOR_TOKEN` | — | 토큰을 직접 (테스트용) |
| `HAEGOM_SELF_RESTART` | 자동 감지 | `1` 이면 재시작 버튼 열기, `0` 이면 잠그기 |
| `HAEGOM_NODE_NAME` | 호스트 이름 | 여러 대로 운영할 때 화면에 보일 이름 |
| `HAEGOM_WEB_ROOT` | `frontend/dist` | 빌드된 화면이 있는 폴더 |
| `HAEGOM_CSP_FORM_ACTION` | `'self'` | 화면이 폼을 보낼 수 있는 곳 (SSO 가 필요로 할 때만) |
| `PUBLIC_BASE_URL` | `http://localhost:5173` | 설정이 아직 비어 있을 때의 초기 공개 주소 (이후에는 관리자 화면의 값이 이긴다) |
| `TRUST_PROXY` | — | 리버스 프록시가 TLS 를 종료하면 `1` |
| `BIND_HOST` | `127.0.0.1` | 앱 서버가 듣는 주소. 프록시를 쓰면 바꾸지 않는다 |
| `TLS_CERT_FILE` · `TLS_KEY_FILE` | — | 앱 서버가 직접 TLS 를 할 때 |

## API

모두 admin 전용. 실행은 감사 로그에 남는다.

| 메서드 | 경로 | 하는 일 |
|---|---|---|
| GET | `/api/admin/system` | 구성요소 상태 + 가능한 동작 목록 |
| POST | `/api/admin/system/actions/:id` | 1·2층 동작 (`settings.reload`, `scheduler.refresh`, `tools.reindex`, `keys.reload`, `preflight.run`, `app.restart`) |
| POST | `/api/admin/system/units/:unit/:op` | 3층 (`start` · `stop` · `restart`) |

로드밸런서용 `/healthz`(살아 있음) · `/readyz`(DB primary·키 준비됨) 는 이전과 같다 — 인증 없이 열려 있다.

## 파일

- `backend/system/` — `index.js`(관리자 API), `health.js`(상태 수집), `actions.js`(동작 3등급), `supervisor.js`(감독자 클라이언트), `staticSite.js`(화면 서빙), `probe.js`(TCP 도달 확인), `systemCheck.js`(점검)
- `deploy/supervisor/` — `haegom-supervisor.js`(데몬), `haegom-supervisor.service`, `supervisor.*.json.sample`
- `frontend/src/admin/pages/SystemPage.jsx`, `frontend/src/styles/system.css`
- 점검: `cd backend && npm run system:check` — 임시 소켓과 포트에 진짜 감독자를 띄워 허용 목록·토큰·CSRF·거절,
  화면 서빙, 구조 콘솔을 확인한다. 잘못된 설정(토큰 없음·망에 열기·옵션처럼 생긴 유닛 이름)을 거부하는지도 본다 (26건)

## 다음 단계

- Docker Compose 번들 (`docker-compose.yml` 한 개로 db · ollama · app · supervisor)
- systemd 번들 (`haegom.target` 으로 묶고 설치 스크립트 하나)
- `haegomctl` — 감독자 소켓을 쓰는 한 줄짜리 CLI (SSH 로 들어가는 쪽이 편한 담당자용)
- 최초 실행 설정 마법사 (관리자 계정 · DB · 모델 선택)
- 여러 대로 운영할 때 System 화면에서 노드별 상태 보기 (지금은 요청을 받은 서버 하나만 보여 준다)
