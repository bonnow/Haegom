# 해곰 (Haegom)

사무실 PC 한 대에 깔아서, 직원마다 자기 비서처럼 쓰는 AI 어시스턴트예요.
메일 · 일정 · 업무 도구에 연결해 두면, 말로 시킨 일을 대신 처리해요. 자료는 사무실 PC 에 머물러요.

> 아직 만드는 중이에요. 실제 사무실에서 쓰기 전 단계예요.

## 무엇을 하나요

- **대신 처리해요** — 메일 찾기 · 보내기, 일정 확인, 티켓 올리기 같은 일을 대화로 시켜요. 무언가를 바꾸는 일은 실행 전에 확인 카드를 보여 줘요.
- **AI 를 고를 수 있어요** — 이 PC 안에서 돌리거나(Ollama), 쓰고 있는 AI(OpenAI · Anthropic · Gemini 등)를 연결해요.
- **쉬운 설정과 세부 설정** — 처음에는 질문 몇 개로 끝나고, IT 담당자가 있으면 SSO · 암호화 · 접속 제한까지 세부 조정해요.
- **출처를 보여 줘요** — 인터넷에서 찾은 답에는 어디서 가져왔는지 번호와 함께 붙어요.
- **지어내지 않게 막아요** — 검색이 실패하면 못 찾았다고 말하고, 대화에 나온 적 없는 주소는 답에서 떼어 내요.

## 이 PC 에서 AI 를 돌리려면

한국어 사무실 문제 20개로 잰 결과예요 (`bench-results/`).

| 모델 | 통과 | 필요한 사양 |
|---|---|---|
| gpt-oss:20b | 20/20 | 애플 실리콘 맥 16GB 이상, 또는 VRAM 16GB 이상 그래픽카드 |
| gemma4:12b | 18/20 (느려요) | 메모리 15GB 이상 |

그보다 작은 PC 는 바깥 AI 를 연결해서 써요. 내 PC 에서 직접 재 보려면 `cd backend && npm run bench:models`.

## 켜 보기 (개발용)

Node.js 22 이상이 필요해요.

```bash
cd backend  && npm install
cd ../frontend && npm install && npm run build
cd ../desktop  && npm install && npm start
```

브라우저가 열리면 처음 설정을 따라가요. DB(PostgreSQL)와 AI 엔진은 실행기가 알아서 준비해요. 끄려면 `node launcher.js --stop`.

## 폴더

| 폴더 | 내용 |
|---|---|
| `backend/` | 서버 — 로그인, AI 연결, 업무 도구 연결, 어시스턴트, 암호화, 감사 기록 |
| `frontend/` | 화면 — 직원용 대화 화면, 쉬운 설정, 세부 설정 |
| `desktop/` | PC 한 대에서 한 번에 켜는 실행기와 설치 파일 빌드 |
| `deploy/` | 서버에 직접 올릴 때 쓰는 설정 (systemd · nginx) |
| `servicenow/` | ServiceNow 인스턴스에 넣는 도우미 API |
| `docs/` | 설계와 운영 문서 |

## 점검

```bash
cd backend
npm run reply:check   # 어시스턴트 답변 규칙
npm run easy:check    # 쉬운 설정
npm run web:check     # 인터넷 검색
```

`package.json` 의 `*:check` 가 전부 점검이에요. `security:check` 만 PostgreSQL 이 켜져 있어야 해요.

## 받기

설치 파일은 [해곰 홈페이지](https://guudgood.com/haegom/) 와 [릴리스](https://github.com/bonnow/Haegom/releases) 에 있어요.

## 코드 서명 정책 (Code signing policy)

윈도우 설치 파일의 서명은 SignPath Foundation 의 오픈소스 프로그램에 신청하는 중이에요. 승인되면: Free code signing provided by [SignPath.io](https://signpath.io), certificate by [SignPath Foundation](https://signpath.org).

- 서명하는 것, 만드는 과정, 역할: [docs/code-signing-policy.md](docs/code-signing-policy.md)
- 팀: [Bon (@bonnow)](https://github.com/bonnow) — Author · Reviewer · Approver
- 해곰이 밖으로 보내는 것: [개인정보 처리 안내 (Privacy policy)](docs/privacy.md)

## 보안 문제를 찾았다면

공개 이슈로 올리지 말고 저장소 관리자에게 따로 알려 주세요.

## 라이선스

[GNU AGPL v3](LICENSE) 예요. Copyright (C) 2026 guud (구드).

- 내려받아 쓰는 것, 회사 업무에 쓰는 것, 고쳐서 자기 사무실 안에서 쓰는 것은 자유예요.
- 고친 것을 남에게 나눠 주거나, 남이 네트워크로 접속해 쓰는 서비스로 운영하면 고친 소스도 같은 라이선스로 공개해야 해요.
- 보증은 없어요. 자세한 조건은 `LICENSE` 를 봐 주세요.
