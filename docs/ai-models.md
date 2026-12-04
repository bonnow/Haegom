# AI 모델 관리 (사내 Ollama + 외부 LLM API)

관리자 > **AI Models** 에서 모델 연결(connection)과 모델을 등록하고, 용도별로 어떤 모델을 쓸지 정한다.
앱 코드는 모델 이름을 직접 쓰지 않고 **용도(purpose)** 로만 호출한다.

## 개념

| 이름 | 설명 |
|---|---|
| 연결 (connection) | 모델이 돌아가는 곳. 사내 Ollama 서버 또는 외부 API. 기본으로 `Built-in Ollama` (`http://127.0.0.1:11434`) |
| 모델 (model) | 연결에 있는 모델 중 Haegom 이 쓰도록 등록한 것. 용도(답변/임베딩), 토큰 단가, 옵션 |
| 용도 (route) | `chat` = 어시스턴트 답변(/api/assist), `embedding` = 벡터 검색·Data Sync. 기본 모델 + 예비(fallback) 모델 |

## 해곰이 AI 를 고른다 (2026-12)

사용자는 "기본 AI" 를 고르지 않는다. 가진 AI 를 연결만 하고, 해곰이 질문마다 정한다 (`backend/llm/router.js`).
레지스트리의 `routing.mode` 가 `"auto"` (기본) 일 때 이렇게 동작하고, 세부 설정 › AI 모델 › "답변을 누가 할지" 에서 `"fixed"` 로 바꾸면 예전처럼 `routes.chat` 의 기본 · 예비 모델만 쓴다.

질문마다 (`router.plan`):
1. **질문을 가린다** — 규칙으로 (작은 AI 에게 묻지 않는다: 틀려도 티가 안 나서). 긴 질문, 쓰기 · 분석 · 정리 같은 일, 여러 가지를 한꺼번에, 긴 대화가 단계를 올린다. 간단 / 보통 / 복잡 / 아주 복잡.
2. **이 PC 의 AI 가 그 정도를 할 수 있는가** — 재 둔 표(`LOCAL_ABILITY`)로. `gpt-oss:20b` 는 보통까지, `gemma4:12b` 는 간단한 것만 (느리다), 3B 급과 새 설치의 `llama3.1` 은 다른 AI 가 없을 때만. 이 PC 의 모델이 여럿이면 가장 잘하는 것 하나만 쓴다.
3. **순서를 정한다** — 할 수 있으면 이 PC 먼저, 아니면 바깥 AI 먼저 (이 PC 는 인터넷이 끊겼을 때를 위해 맨 뒤). 바깥 AI 끼리는 간단한 일엔 싼 급(haiku · mini · flash), 복잡한 일엔 좋은 급(sonnet · opus · pro). 기밀이면(`localOnly`) 이 PC 만 — 기밀을 알아보는 장치는 아직 없다.
4. **안 되면 다음 AI 로** — 연결 실패 · 모델 없음 · 5xx 에 더해 해곰이 고른 순서에서는 키 문제(401 · 403)와 한도(429)도 넘긴다. 빈 답은 `agent/runner.js` 의 사다리 마지막 단계가 다음 AI 로 넘긴다.
4-1. **인터넷이 필요한 질문** (날씨 · 뉴스 · 환율 · 주가 · "찾아봐" 같은 말 — `needsFreshInfo`. "오늘 내 일정" 처럼 회사 도구의 일은 아니다): 바깥 AI 가 있으면 그쪽을 먼저 쓴다 (작은 AI 는 검색을 부르지 않고 외운 것으로 답하는 일이 잦다 — 실제로 퍼스 12월 날씨를 "겨울이 끝나가요" 로 답했다). 그래도 찾아보지 않고 답하면 한 번 다시 시키고, 또 안 부르면 해곰이 질문 그대로 검색을 건다 (확인 카드는 평소대로). 인터넷 검색이 연결되어 있지 않으면 외운 것으로 답하지 말고 "검색이 켜져 있지 않아 지금 정보를 볼 수 없다" 고 말하게 한다.
5. **누가 답했는지** — 답 밑에 "이 PC 의 AI 가 답했어요" / "Claude 가 답했어요 · 회사 밖 AI" 를 작게 보여 주고, 넘어간 경우 그렇게 적는다 (`answeredBy`, 대화 기록에도 남는다).

### 작업 반장 — 이 PC 의 AI 는 답하지 않고 순서를 짠다 (2026-12-04)

이 PC 의 AI 와 바깥 AI 가 둘 다 있는 설치에서는, 위 1~3 의 "간단한가 복잡한가" 대신 **작업 반장**이 먼저 순서를 짠다 (`backend/llm/planner.js`).
"어려운가" 가 아니라 **"필요한 것이 어디에 있는가"** 로 나눈다 — 정해진 메뉴에서 고르는 일이라 작은 AI 도 잘한다.

| 필요한 것 | 메뉴 | 누가 |
|---|---|---|
| 회사 안 정보 | `mail_search` · `send_mail` · `calendar_list` · `files_search` · `message_send` · `work_system` (연결된 것만 메뉴에 나온다) | 연결한 업무 도구 |
| 바깥 최신 정보 | `web_search` | 인터넷 검색 |
| 생각 · 글쓰기 · 계산 | `think` | 바깥 AI |
| 인사 | `answer` | 이 PC |

- **누가 반장을 하나** — 재 본 모델만 (`PLANNERS`). `npm run bench:plan` (질문 30개, 함정 포함) 결과: `gemma4:12b` 30/30 · 보통 7초 (생각 단계를 끄고 — 켜면 80초), `gpt-oss:20b` 17/30 (첫 단계만 하고 멈춰서 못 맡긴다). 반장 모델이 이 PC 의 대화 모델로 등록되어 있어야 한다.
- **반장 자리는 갈아 끼울 수 있다** — 레지스트리의 `routing.planner`: `"auto"` (기본 — 재 본 표에서 맡겨도 되는 이 PC 의 모델 중 점수가 가장 높은 것) · `"off"` · 대화 모델 id (직접 앉힌다. 표에 없는 모델도, 바깥 AI 도 된다 — 바깥 AI 는 질문이 그쪽으로 나가고 요금이 든다). 세부 설정 › AI 모델 › "답변을 누가 할지" 카드에서 고르고, 모델마다 재 본 점수를 보여 준다. `PUT /api/admin/llm/routing { planner }`. 새 모델이 나오면 재고(`bench:plan`) `PLANNERS` 표에 한 줄 넣으면 끝이다 — 다른 코드는 모델 이름을 모른다.
- **재 본 표** (2026-12-04, M3 Pro 18GB, 생각 단계 끔): `gemma4:12b` 30/30 · 7.1초 ✓ / `gemma4:e4b` 23/30 · 1.1초 / `gemma4:e2b` 19/30 · 0.6초 / `llama3.2:3b` 18/30 (3분씩 멈춤) / `gpt-oss:20b` 17/30 / `phi4-mini` 16/30 (회사 일을 인터넷 검색으로 내보냄). 작은 모델은 한 곳에서 가져오는 질문은 맞히지만 여러 단계 일은 첫 단계만 한다.
- **PC 사양에 맞는 반장** (`adviseFor`, 쉬운 설정의 사양 판단과 같이 쓴다): 가속이 되는 PC(애플 칩 · 그래픽카드) → 권한다 / 그래픽카드 없는 16GB → 둘 수 있지만 10~20초 걸릴 수 있다고 말한다 (재 보지 못한 추정) / 그보다 작은 PC → 두지 않는다 (연결한 AI 가 순서도 직접 정한다 — 답의 질은 같다). 설정 › AI 의 "연결된 AI" 에 "일 나누기 (작업 반장)" 줄로 보여 준다.
- **묻는 방법** — 생각 단계를 끄고(`think: false`), 답 모양을 JSON 스키마로 정해서(`format`), 앞선 대화 두 마디와 함께. 인사 · 고맙다는 말은 규칙으로 걸러 반장을 부르지 않는다 (`quick`).
- **규칙으로 한 번 더 본다** (`tidy`) — 다른 일에 붙은 `answer` 는 빼고, 지금 바깥 세상의 일을 검색 없이 답하려 하면 검색을 넣는다. 못 믿을 답(형식이 틀림, 빈 순서, 20초 넘김)은 버리고 예전 규칙으로 간다 — 반장 때문에 답이 안 나오는 일은 없다.
- **순서가 하는 일** (`agent/runner.js` 의 `planRoute`)
  1. 누구에게 맡길지: `think` · `web_search` 가 있거나 세 단계 이상이면 바깥 AI 먼저 (`plan_outside`), 인사나 회사 도구 하나 보고 전하는 일은 이 PC 먼저 (`plan_local`).
  2. 맡은 AI 의 시스템 지시에 순서를 붙인다 ("Follow this plan in order: 1. Use search_mail / read_mail — … 2. …"). 순서에 없는 보내기 · 올리기는 하지 말라고도 적는다.
  3. 순서에 든 도구는 "질문에 맞는 도구만 보여 주기" 에서 빠지지 않는다.
- **이 PC 의 답도 반장 모델이 한다** — 모델 두 개를 번갈아 올리면 그때마다 수십 초가 든다. 이때 생각 단계는 끈다.
- 끄기: 환경 변수 `HAEGOM_PLANNER=off`, 또는 세부 설정에서 "직접 정하기". 바깥 AI 가 없는 설치는 고를 것이 없어서 쓰지 않는다.
- 점검: `npm run planner:check` (25건 — 자리 갈아 끼우기, 사양별 추천, 메뉴, 반장 고르기, 답 읽기 · 다듬기, 순서 → 맡길 AI, 맡은 AI 에게 줄 말).

아직 없는 것 (반장): 순서를 해곰이 직접 한 단계씩 실행하기 (지금은 맡은 AI 가 순서를 보고 도구를 부른다 — 그래서 회사 자료가 필요한 일에서는 가져온 내용이 그 AI 에게 그대로 간다), 바깥 AI 에 넘길 때 필요한 것만 가려서 보내기, 계산 도구, 일정 넣기 · 파일 찾기 도구, 순서 짜는 동안 "메일을 찾고 있어요" 같은 진행 표시, 반장이 없는 PC 에서 순서 짜기를 바깥 AI 에게 맡기기, 실제 질문으로 시험 문제 늘리기.

쉬운 설정에서 바깥 AI 를 연결하면 그 회사의 싼 급과 좋은 급 모델을 둘 다 등록한다 ("빠르게 / 똑똑하게" 는 묻지 않는다).
점검: `npm run router:check` (19건 — 가리기, 순서, 실패하면 넘기기).

아직 없는 것: 한도와 비용을 보고 고르기 (회사 월 예산 · 사람별 한도), 사람마다 자기 구독(ChatGPT 로그인)을 먼저 쓰기, 기밀 알아보기, 이 PC 의 AI 가 몇 초 안에 답을 시작하지 못하면 넘기기, 표를 넓히는 측정 (50문제, 윈도우 노트북).

## 지원 제공자

| 제공자 | type | 주소 | 인증 | 모델 목록 | 용도 |
|---|---|---|---|---|---|
| Ollama | `ollama` | `http://host:11434` | 선택 (Bearer, 프록시용) | ✓ + 내려받기 | 답변·임베딩 |
| OpenAI 호환 API | `openai` | `https://api.openai.com/v1`, vLLM `http://gpu01:8000/v1`, LM Studio, LiteLLM, Together, Groq … | 선택 (Bearer) | ✓ `/models` | 답변·임베딩 |
| Anthropic Claude | `anthropic` | `https://api.anthropic.com` | 필수 (`x-api-key`) | ✓ `/v1/models` | 답변만 (임베딩 API 없음) |
| Google Gemini | `gemini` | `https://generativelanguage.googleapis.com` | 필수 (`x-goog-api-key`) | ✓ `/v1beta/models` | 답변·임베딩 |
| Azure OpenAI | `azure-openai` | `https://<리소스>.openai.azure.com` | 필수 (`api-key`) | ✗ 배포 이름 직접 입력 | 답변·임베딩 |

- Azure: **모델 = 배포 이름**. API 버전은 날짜 버전(기본 `2024-10-21`, `/openai/deployments/<배포>/…?api-version=`) 또는 `v1` (`/openai/v1/…`). 배포 URL 전체를 붙여 넣어도 엔드포인트만 사용
- OpenAI 호환: 모델마다 받는 파라미터가 달라서 400 오류 내용을 보고 자동 조정 후 재시도 (`max_tokens` → `max_completion_tokens`, 지원 안 되는 `temperature`·`response_format` 제거)
- Anthropic: JSON 응답은 system 지시로 요청하고 코드펜스(```json) 를 벗겨서 반환. `max_tokens` 필수라 요청값 → 모델 설정 → 4096 순
- Gemini: 사고(thinking) 토큰은 출력 토큰으로 집계(과금 기준과 동일). 사고 파트는 답변에서 제외

## 외부 전송 표시

- 연결마다 `external` (프롬프트가 회사 밖으로 나가는지). Anthropic·Gemini·Azure 는 항상 외부, Ollama·OpenAI 호환은 관리자가 선택
  - 값이 없으면 주소로 추정: localhost, 사설 IP(10/172.16/192.168/100.64), 점 없는 호스트, `.local/.internal/.corp/.lan` → 사내
- 화면: 연결 편집 시 경고 문구, 연결 목록·모델 표에 **External** 배지, 용도 선택에서 외부 모델을 고르면 경고

## 비용 추정

- 모델마다 **100만 토큰당 단가(USD)** — 입력/출력. 비워 두면 비용 계산 안 함 (사내 모델)
- 요청이 성공할 때 `입력 토큰 × 입력 단가 + 출력 토큰 × 출력 단가` 를 **그 시점 단가로 계산해 누적** → 단가를 바꿔도 과거 비용은 그대로
- Usage 탭: 예상 비용 KPI, 일별 표·차트 툴팁, 모델별 비용. 단가 없는 외부 모델은 경고
- 제한: Gemini 임베딩은 토큰 수를 돌려주지 않아 비용 0 으로 집계. Anthropic 캐시 토큰은 입력 단가로 합산(실제 청구보다 약간 높을 수 있음). 실제 금액은 제공자 청구서 기준

## 동작

- `/api/assist` 의 답변 생성 → `chat` 기본 모델. **연결 실패·5xx·429(한도)·모델 없음(404)** 이면 예비 모델로 한 번 재시도 — 제공자가 달라도 됨 (예: Claude → 사내 Ollama)
- 임베딩(`getEmbedding`, Data Sync, `syncGoldenData.js`) → `embedding` 기본 모델
- **임베딩 모델을 바꾸면 기존 벡터와 차원/공간이 달라지므로 Data Sync 를 다시 실행**해야 한다 (화면에 안내)
- 요청마다 모델·용도별로 요청 수, 오류, 입력/출력 토큰, 예상 비용, 응답 시간을 집계 → **Usage** 탭 (7/30/90일)

## 최초 실행 시 자동 이전

DB 에 모델 설정(`llm.registry` 문서)이 없으면 `config.json` 의 설정을 옮긴다. (예전 `data/llm/registry.json` 이 있으면 그것을 먼저 가져온다 — `docs/database.md`)

- `llmProvider: "ollama"` (또는 설정 없음) → `Built-in Ollama` + `llmModel`(기본 llama3.1)을 답변·임베딩 기본 모델로 등록
- `llmProvider` 가 OpenAI 등 → `OpenAI` 연결(`customEndpoint` 에서 `/chat/completions` 를 뗀 주소, 없으면 `https://api.openai.com/v1`, `apiKey` 는 암호화) + `llmModel` 을 답변용으로, 임베딩은 예전처럼 내장 Ollama `llama3.1`
- 이미 설정이 있으면 아무것도 하지 않음. 예전 `config.json` 의 OpenAI 호출 코드는 제거됨

## 시크릿 암호화

- API 키는 **AES-256-GCM 으로 암호화 저장** (`enc:v1:`), 조회 API 에는 `hasApiKey` 만 내려감
- `backend/lib/secrets.js` — 마스터 키는 `HAEGOM_MASTER_KEY`(base64 32바이트) 환경변수 또는 `backend/data/master.key` (자동 생성, 권한 600)
- **master.key 를 잃어버리면 저장된 키를 복호화할 수 없다** → 백업 대상. git 에서는 제외
- 주소에 `?key=` 같은 쿼리나 `user:pass@` 는 저장 거부 (키는 키 칸에). 오류 메시지에는 쿼리 문자열을 남기지 않음

## 네트워크

- 외부 API 를 쓰려면 Haegom 서버에서 해당 도메인으로 HTTPS 가 나가야 한다 (방화벽/프록시 허용)
  - `api.openai.com`, `api.anthropic.com`, `generativelanguage.googleapis.com`, `<리소스>.openai.azure.com`
- 사내 프록시를 거쳐야 하면 Node 실행 시 프록시 설정 필요 (Node 버전에 따라 `NODE_USE_ENV_PROXY=1` + `HTTPS_PROXY` 지원 여부 확인), 또는 LiteLLM 같은 사내 게이트웨이를 OpenAI 호환 연결로 등록

## API (admin)

| Method | Path | 설명 |
|---|---|---|
| GET | `/api/admin/llm` | 제공자 메타데이터·연결·모델·용도 설정 |
| POST | `/api/admin/llm/connections/test` | 저장 전 연결 테스트 (`summary`, `latencyMs`, `modelCount`, `external`) |
| POST / PUT / DELETE | `/api/admin/llm/connections[/:id]` | 연결 관리 (모델이 남아 있으면 삭제 불가) |
| GET | `/api/admin/llm/connections/:id/status` | 상태 + 모델 목록(지원 시) + 메모리 모델(Ollama) |
| GET | `/api/admin/llm/connections/:id/capabilities?model=` | 모델 용도 자동 감지 |
| POST | `/api/admin/llm/connections/:id/pull` | 모델 내려받기 (Ollama 만) → 작업 |
| GET | `/api/admin/llm/jobs/:id` | 내려받기 진행률 |
| POST / PUT / DELETE | `/api/admin/llm/models[/:id]` | 모델 관리 (용도에 지정된 모델은 삭제 불가) |
| POST | `/api/admin/llm/models/:id/test` | Try it (사용량에 `test` 로 기록, 예상 비용 포함) |
| PUT | `/api/admin/llm/routes` | 용도별 기본/예비 모델 |
| GET | `/api/admin/llm/usage?days=7\|30\|90` | 사용량·예상 비용 |

모델 저장 예:

```json
{
  "connectionId": "claude",
  "model": "claude-sonnet-4-5",
  "displayName": "Claude Sonnet 4.5",
  "capabilities": ["chat"],
  "options": { "temperature": 0.2, "maxOutputTokens": 2000 },
  "pricing": { "inputPerMillion": 3, "outputPerMillion": 15 }
}
```

## 코드에서 쓰기

```js
const llm = require("./llm/index.js");       // 서버 코드 (express 앱)
const llm = require("./llm/gateway.js");     // 단독 스크립트 (express 불필요)

const { text, usage, modelId, fallbackUsed } = await llm.generate({
  purpose: "chat", system, prompt, format: "json", options: { temperature: 0.1, maxTokens: 1000 },
});
// usage = { promptTokens, completionTokens, costUsd }
const vector = await llm.embedText("VPN password reset");

// 여러 턴 대화 + 도구 호출 (에이전트, docs/integrations.md)
const { text, toolCalls } = await llm.chat({
  purpose: "chat",
  messages: [{ role: "system", content: "…" }, { role: "user", content: "내 티켓 보여줘" }],
  tools: [{ name: "servicenow__my_tickets", description: "…", parameters: { type: "object", properties: {} } }],
});
// toolCalls = [{ id, name, arguments }] → 실행 후 { role: "assistant", toolCalls }, { role: "tool", toolCallId, name, content } 를 붙여 다시 호출
```

## 새 제공자 추가

`backend/llm/providers/<이름>.js` 에 아래를 내보내고 `providers/index.js` 의 `PROVIDERS` 에 추가.

- 메타데이터: `type, label, description, defaultBaseUrl, baseUrlHelp, apiKey('required'|'optional'), apiKeyHelp, external('always'|'choose'), defaultExternal, modelLabel, capabilities, features{listModels,pull,running,localOptions}`
- 함수: `ping(conn) → {summary, version, latencyMs, models?}`, `listModels`, `listRunning`, `detectCapabilities(conn, name)`, `generate(conn, model, {prompt, system, format, options}) → {text, usage}`, `chat(conn, model, {messages, tools, options}) → {text, toolCalls, usage, providerData?}`, `embed(conn, model, {input}) → {embeddings, usage}`, `pull`
- HTTP 는 `providers/http.js` 의 `request`/`readJson` 사용 (시간 제한, 오류 메시지 통일, 5xx·429 재시도 표시)

## 파일

- `backend/llm/registry.js` — 연결·모델·용도 저장 및 검증(제공자별), 단가, 외부 여부, config.json 이전
- `backend/llm/gateway.js` — 용도 → 모델 해석, 예비 모델 재시도, 사용량·비용 기록
- `backend/llm/providers/` — `http.js`(공통), `ollama.js`, `openai.js`, `azure-openai.js`, `anthropic.js`, `gemini.js`
- `backend/llm/usage.js` — 일별 집계를 몇 초씩 모아 PostgreSQL `llm_usage_daily` 에 저장 (보관 기간은 Data & Storage, 기본 400일)
- 저장: PostgreSQL `app_documents` · `llm.registry`, 암호화 키는 `backend/data/master.key` (DB 에 들어가지 않으니 따로 백업)

## 다음 단계

- 사용자/부서별 사용량, 월 예산·한도(초과 시 사내 모델로 전환)
- 스트리밍 답변 (포털 채팅 체감 속도 개선)
- 외부 전송 전 개인정보 마스킹(PII redaction) 옵션
- AWS Bedrock / Google Vertex AI (서비스 계정 인증) 어댑터
