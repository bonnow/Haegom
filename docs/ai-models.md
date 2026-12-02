# AI 모델 관리 (사내 Ollama + 외부 LLM API)

관리자 > **AI Models** 에서 모델 연결(connection)과 모델을 등록하고, 용도별로 어떤 모델을 쓸지 정한다.
앱 코드는 모델 이름을 직접 쓰지 않고 **용도(purpose)** 로만 호출한다.

## 개념

| 이름 | 설명 |
|---|---|
| 연결 (connection) | 모델이 돌아가는 곳. 사내 Ollama 서버 또는 외부 API. 기본으로 `Built-in Ollama` (`http://127.0.0.1:11434`) |
| 모델 (model) | 연결에 있는 모델 중 Haegom 이 쓰도록 등록한 것. 용도(답변/임베딩), 토큰 단가, 옵션 |
| 용도 (route) | `chat` = 어시스턴트 답변(/api/assist), `embedding` = 벡터 검색·Data Sync. 기본 모델 + 예비(fallback) 모델 |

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
