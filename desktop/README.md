# 해곰 설치본 (윈도우 · 맥)

PC 한 대에 "설치 파일 하나"로 깔리는 해곰이다. 사용자는 Node.js 도, PostgreSQL 도, Docker 도 따로 깔지 않는다.

큰 회사 설치(자기 PostgreSQL · 이중화 · TLS)는 여기가 아니라 `deploy/` 와 `docs/operations.md` 를 본다.
**두 경우 모두 DB 는 같은 PostgreSQL 이다** — 작은 사무실에서 쓰던 데이터를 백업해 큰 서버에 그대로 복원할 수 있다.

## 들어 있는 것

| 폴더 | 내용 |
|---|---|
| `runtime/` | Node.js 실행 파일 |
| `backend/` | 앱 서버 (운영용 패키지만) |
| `web/` | 빌드된 화면 — 앱 서버가 직접 내보낸다 |
| `desktop/` | 런처 + PostgreSQL 17 (`embedded-postgres` 패키지가 OS 별 실행 파일을 가져온다) |
| `ollama/` | AI 엔진 (빌드할 때 `--ollama` 로 넣었을 때) |

데이터는 프로그램과 따로 둔다 — 다시 설치하거나 업데이트해도 남는다.

| OS | 데이터 폴더 |
|---|---|
| 윈도우 | `%LOCALAPPDATA%\Haegom` |
| 맥 | `~/Library/Application Support/Haegom` |

그 안: `db/` (PostgreSQL), `secrets/` (DB 비밀번호 · 암호화 키 — **이 폴더를 잃으면 저장된 키·비밀번호를 풀 수 없다**), `logs/`, `config.json` (포트), `models/` (받은 AI 모델).

## 런처가 하는 일 (`desktop/launcher.js`)

1. 처음이면 DB 비밀번호와 암호화 키를 만든다.
2. PostgreSQL 을 켠다. 이 PC 안(127.0.0.1)에서만 접속되고, 메모리를 작게 쓴다. 처음이면 DB 를 만든다.
3. AI 엔진(Ollama)을 켠다 (`engine.js`). 이미 켜져 있으면 그대로 쓴다. 설치본에 든 것 → 전에 받아 둔 것(`<데이터 폴더>/engine`) → 이 PC 에 깔린 것 순서로 찾는다.
   없으면 여기서는 받지 않는다. 화면에서 "네, 받을게요" 를 누르면 앱 서버가 `engine.request` 파일로 부탁하고, 런처가 받아서 풀고 켠다. 진행 상황은 `engine.json` 에 적는다.
   켜 둔 엔진이 죽으면 다시 켠다 (5번까지). 윈도우용 묶음은 약 1.7GB, 맥용은 약 190MB 다. 사내 미러를 쓰려면 `HAEGOM_OLLAMA_URL`.
4. 앱 서버를 켠다. 죽으면 다시 켠다 (5번까지).
5. 브라우저를 연다. 계정이 없으면 설정 코드를 주소에 실어 보내서 **코드를 묻지 않고** "처음 시작하기" 로 간다.

- 포트: 화면 `4747`, DB `54747`. 남이 쓰고 있으면 옆 번호로 옮기고 `config.json` 에 적어 둔다.
- 앱 창: 해곰은 브라우저가 아니라 자기 창에 열린다 (`build/mac/App.swift` 는 WKWebView, `build/windows/App.cs` 는 WebView2). 이 앱이 런처를 `--app` 으로 켜고 주소를 받는다.
  WebView2 가 없는 윈도우에서는 브라우저로 연다. 켜지 못하면 창에 까닭과 "다시 실행" 이 나온다.
- 끄기: 창 위쪽의 **해곰 종료** 단추 (한 번 묻고 끈다). 창을 닫는 것은 끄는 것이 아니다 — 해곰은 계속 켜져 있다. 맥은 메뉴 막대와 Dock, 윈도우는 트레이의 아이콘에 **열기 · 브라우저로 열기 · 종료** 가 있다.
- 바깥 링크는 브라우저로 연다. Google 은 앱 안의 창에서 로그인하는 것을 막아서 그 화면만 브라우저로 열고, 끝나면 `haegom://` 주소로 앱에 돌아온다 (`backend/auth/appReturn.js`).
- 맥에서는 설치 디스크(.dmg)에서 바로 켜지 않는다 — 디스크를 꺼내면 돌던 해곰이 망가진다.
- 종료: 앱 서버 → DB 순서로 다 끄고 아이콘도 사라진다. 아이콘 없이 끄려면 `launcher.js --stop` (윈도우 시작 메뉴 "해곰 끄기", 맥 "해곰 끄기.command").
- 그래픽카드: `nvidia-smi` 가 있으면 메모리를 읽어 사양 판정에 넘긴다.

## 저장소에서 바로 켜 보기 (설치 파일 없이)

```
cd frontend && npm ci && npm run build
cd ../desktop && npm ci && npm start
```

Docker 없이 켜진다. 개발용 DB 와는 다른, 새 데이터 폴더를 쓴다 (다른 곳에 두려면 `HAEGOM_HOME=/어딘가`).

## 설치 파일 만들기

각 OS 의 실행 파일은 그 OS 에서만 모을 수 있다 — 윈도우용은 윈도우에서, 맥용은 맥에서 빌드한다.

Node.js 는 [nodejs.org](https://nodejs.org) 에서 받은 것으로 빌드한다. Homebrew 의 Node 는 한 파일만 옮기면 돌지 않아서 `assemble.js` 가 멈춘다.

버전은 `backend/version.json` 한 곳에서 정한다 (설정 › 이 PC › 버전 · 업데이트 가 읽는 그 숫자).

```
node desktop/build/assemble.js --ollama <ollama 폴더>      # → desktop/out/Haegom
desktop\build\windows\build.ps1                             # 윈도우 → desktop/out/Haegom-Setup-0.9.0.exe
desktop/build/mac/build.sh                                  # 맥     → desktop/out/Haegom-0.9.0-arm64.dmg
cd desktop && npm run dist:mac                              # 맥에서 위 둘을 한 번에 (AI 엔진은 넣지 않는다)
```

**릴리스 내기** — 태그를 올리면 `.github/workflows/installers.yml` 이 윈도우 · 맥 설치 파일을 만들고, 그 태그의 릴리스를 초안으로 만들어 붙여 둔다:

```
# 1) backend/version.json 의 숫자를 올리고 커밋한다
git tag v0.9.0 && git push origin main v0.9.0
# 2) GitHub → Releases 의 초안에 바뀐 것을 짧은 한국어 목록으로 적고 게시한다
```

게시하면 깔려 있는 해곰들이 새 버전을 알아챈다 (알려 주기만 한다 — `backend/system/updates.js`).
"Google 로 로그인" 을 설치본에 넣으려면 저장소 Secrets 에 `GOOGLE_OAUTH_CLIENT_ID` · `GOOGLE_OAUTH_CLIENT_SECRET` 을 넣는다 (내 PC 에서 만들 때는 `backend/oauth.local.json`).

## 점검한 것과 못 한 것 (2026-11-30)

리눅스에서 실제로 돌려 확인했다:

- 런처: 처음 켜기(DB 만들기) → 앱 서버 → 계정 만들기 → "처음 시작하기" 끝까지 → 끄기 → 다시 켜기(계정·데이터 유지) → `--stop`
- `assemble.js` 로 모은 폴더에서 그대로 켜지는 것 (`.env` · `config.json` · `data/` 없이)
- 끈 뒤 남는 프로세스가 없는 것

**아직 한 번도 돌려 보지 못했다:**

- 윈도우 설치 파일 (`haegom.iss`, `*.vbs`) — 윈도우에서 빌드·설치해 봐야 한다
- 맥 설치 파일 (`build.sh`) — 맥에서 빌드해 봐야 한다
- GitHub Actions 워크플로 — Ollama 릴리스 파일 이름이 맞는지 포함
- 진짜 Ollama 를 받아서 켜는 것 (가짜 엔진 묶음으로 받기 → 풀기 → 켜기 → 모델 받기 → 죽였을 때 다시 켜기 → 껐다 켰을 때 자동으로 켜기까지는 리눅스에서 확인했다)
- 받은 파일의 체크섬 확인 — 지금은 GitHub 의 HTTPS 만 믿는다

## 내놓기 전에 해야 할 일

1. **코드 서명.** 서명이 없으면 윈도우는 "Windows 의 PC 보호" 경고를, 맥은 "확인되지 않은 개발자" 로 열기를 막는다.
   윈도우는 코드 서명 인증서, 맥은 Apple Developer ID + 공증(notarization)이 필요하다. 둘 다 유료다.
2. **윈도우에서 사람이 써 보기.** 앱 창은 `windows-app` 워크플로가 가짜 런처로 켜고 · 돌아오고 · 끄는 것까지 본다. 새 설치 파일로 진짜 윈도우 PC 에 깔아 보는 것과 Google 로그인은 아직이다.
3. **PC 를 끌 때.** 윈도우가 종료하면서 런처를 강제로 끄면 DB 가 정리 없이 꺼진다. PostgreSQL 이 다음에 켤 때 스스로 복구하지만, 윈도우 서비스로 등록해 차례로 끄는 편이 낫다.
4. **벡터 검색(pgvector).** 같이 설치되는 PostgreSQL 에는 pgvector 가 없다. 해곰은 없어도 돌지만(서버에서 계산), 데이터가 많아지면 느려진다.
5. **업데이트.** 새 설치 파일을 덮어 까는 것까지만 된다. 자동 업데이트와 PostgreSQL 큰 버전 올리기는 없다.
6. **용량.** 지금 약 450MB (Ollama 제외). 그중 240MB 가 `@lancedb` 다 — 아직 쓰는지 확인하고 빼면 절반이 된다.
7. **`embedded-postgres` 패키지.** 버전 이름에 beta 가 붙어 있다 (PostgreSQL 자체는 정식 17.12). 버전을 고정해 두었다.
8. **백업.** 데이터 폴더를 통째로 복사하는 것 말고는 아직 없다.
