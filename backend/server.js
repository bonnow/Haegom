// 환경 변수 → TLS 기본값(최소 TLS 1.2, 강한 암호군)을 다른 모듈보다 먼저 적용
require("dotenv").config();
const tlsConfig = require("./security/tls");
tlsConfig.applyGlobalDefaults();

const express = require("express");
const http = require("http");
const https = require("https");
const cron = require("node-cron");
const db = require("./db");
const documents = require("./db/documents");
const vectors = require("./db/vectors");
const { runLegacyImport } = require("./db/legacyImport");
const { setupDataAdmin, startRetention, stopRetention } = require("./db/admin");
const { setupAuth, startAuth, requireRole, authErrorHandler } = require("./auth/index.js");
const { setupWidgets } = require("./widgets/index.js");
const llm = require("./llm/index.js");
const usage = require("./llm/usage");
const activity = require("./integrations/activity");
const goldenScore = require("./integrations/goldenScore");
const { setupIntegrations, startIntegrations, getServiceNowCredentials } = require("./integrations/index.js");
const { callJson, basicAuth, trimBase } = require("./integrations/http");
const { setupSkills, startSkills, stopSkills } = require("./skills/index.js");
const { setupAgent } = require("./agent/index.js");
const security = require("./security");
const outboundContext = require("./security/outboundContext");
const apiTokens = require("./security/apiTokens");
const { corsFor, rateLimit } = require("./security/httpGuards");
const { setupSystem } = require("./system/index.js");
const { setupStaticSite } = require("./system/staticSite.js");
const { setupEasy } = require("./easy/index.js");
const lanAccess = require("./system/lanAccess");
const outsideAccess = require("./system/outsideAccess");

const app = express();
app.disable("x-powered-by");

// 🩺 로드밸런서 상태 확인 (/healthz, /readyz) — 세션·인증보다 먼저
security.setupHealth(app);

// 🛡️ 보안 헤더 · CSRF · 요청 수 제한 (예전의 CORS origin:"*" 는 제거 — 필요한 API 에만 허용 목록 기반 CORS)
security.setupHttp(app);
app.use(express.json({ limit: "1mb" }));

// 🔐 SSO / 세션 / 인증 API (/api/auth, /api/admin/auth)
setupAuth(app);
const adminOnly = requireRole("admin");

// 🧩 위젯 카탈로그 / 사용자별 레이아웃 (/api/widgets, /api/admin/widgets)
setupWidgets(app);

// 🤖 AI 모델 관리 (/api/admin/llm) — 최초 실행 시 config.json 의 Ollama 설정을 옮겨옴
llm.setupLlm(app);

// 🔌 솔루션 연동 (/api/admin/integrations) — 최초 실행 시 config.json 의 ServiceNow 연결을 옮겨옴
setupIntegrations(app);

// Skills (task-level flows the administrator builds)
setupSkills(app);

// 💬 포털 어시스턴트 (/api/agent) — 연동 도구를 쓰는 에이전트, 대화 기록
setupAgent(app);

// 🗄️ 데이터 · 저장 공간 · 보관 정책 (/api/admin/data)
setupDataAdmin(app);

// 🛡️ 보안 관리 (/api/admin/security) — 컬럼 암호화, 키, 서비스 토큰, 네트워크 정책, 감사 로그
security.setupAdmin(app);

// 🩺 운영 (/api/admin/system) — 구성요소 상태와 시작·중지·재시작 버튼
setupSystem(app);

// 🧭 쉬운 설정 (/api/admin/easy) — IT 담당자가 없는 사무실용: 사양을 보고 AI·연결을 알아서 정해 준다
setupEasy(app);

const MAPPING_DOC = "servicenow.mapping"; // 💡 필드 매핑 · 스케줄은 PostgreSQL(app_documents)에 저장
const SCHEDULE_DOC = "servicenow.schedule";
const VECTOR_TICKETS = "servicenow.tickets"; // 💡 벡터는 PostgreSQL(vector_items) — 이중화 시 DB 복제로 함께 동기화
const VECTOR_CHOICES = "servicenow.choices";

// ==========================================
// 1. 설정 및 매핑 관리 함수
// ==========================================
// 💡 ServiceNow 연결정보는 관리자 > Integrations 의 ServiceNow 연결(티켓 어시스턴트용)에서 가져온다
//    (비밀번호는 DB 에 암호화 저장, 코드·설정 파일에는 없음)
function getApplianceConfig() {
  const { snInstance, snUsername, snPassword, tls, name } = getServiceNowCredentials();
  return { snInstance, snUsername, snPassword, tls, name };
}

// ServiceNow encoded query 에 끼워 넣는 값: 연산자(^)·줄바꿈 제거, 길이 제한 (쿼리 조작 방지)
function snq(value, max = 200) {
  return String(value || "").replace(/[\^\r\n]/g, " ").trim().slice(0, max);
}
const SYS_ID_RE = /^[0-9a-f]{32}$/;
const TABLE_RE = /^[a-z][a-z0-9_]{0,79}$/;

// ServiceNow Table API 호출 — 공통 HTTP 도우미 사용: TLS 정책·접속 대상 정책·연결별 CA/mTLS·시간 제한 적용
function snGet(config, path, query, { timeoutMs = 15000 } = {}) {
  return outboundContext
    .run({ tls: config.tls }, () =>
      callJson(`${trimBase(config.snInstance)}${path}`, {
        headers: { Authorization: basicAuth(config.snUsername, config.snPassword) },
        query,
        timeoutMs,
        label: config.name || "ServiceNow",
      })
    )
    .then((r) => r.data);
}

function snPatch(config, path, body) {
  return outboundContext.run({ tls: config.tls }, () =>
    callJson(`${trimBase(config.snInstance)}${path}`, {
      method: "PATCH",
      headers: { Authorization: basicAuth(config.snUsername, config.snPassword) },
      body,
      timeoutMs: 15000,
      label: config.name || "ServiceNow",
    })
  );
}

function getTableMapping() {
  const DEFAULT_MAPPING = {
    incident: [
      { key: "category", label: "분류", type: "choice" },
      { key: "business_service", label: "비즈니스 서비스", type: "reference", target_table: "cmdb_ci_service" }
    ]
  };
  return documents.get(MAPPING_DOC, DEFAULT_MAPPING);
}

// 💡 스케줄 설정 읽기 함수
function getSchedules() {
    const DEFAULT_SCHEDULE = { goldenData: 'weekly', choiceFields: 'daily' };
    return { ...DEFAULT_SCHEDULE, ...documents.get(SCHEDULE_DOC, {}) };
}

// (예전 /api/config 는 제거 — LLM 은 AI Models, ServiceNow 연결은 Integrations 에서 관리)

// 💡 ServiceNow 폼(AI 버튼)이 부르는 API: 관리자 세션 또는 서비스 토큰(scope servicenow.assist)만 허용
//    예전에는 인증 없이 열려 있어, 누구나 사용자 이름만으로 티켓 이력·자산 정보를 조회할 수 있었다
const assistAuth = apiTokens.requireSessionOrToken("servicenow.assist");
const assistLimiter = rateLimit({ name: "assist", windowMs: 60 * 1000, max: 60, key: (req) => (req.serviceToken ? `t:${req.serviceToken.id}` : req.ip) });
app.options(["/api/assist", "/api/mapping"], corsFor());

app.get("/api/mapping", corsFor(), assistAuth, (req, res) => res.json(getTableMapping()));

app.post("/api/mapping", adminOnly, async (req, res) => {
  try {
    const body = req.body && typeof req.body === "object" && !Array.isArray(req.body) ? req.body : {};
    if (Object.keys(body).some((t) => !TABLE_RE.test(t))) return res.status(400).json({ error: "테이블 이름에는 영어 소문자, 숫자, _ 만 쓸 수 있어요" });
    await documents.set(MAPPING_DOC, body, { updatedBy: req.user.username });
    const activeTables = Object.keys(body).join(',');
    const config = getApplianceConfig();
    
    if (config.snInstance && config.snUsername && config.snPassword) {
      console.log(`\n[Haegom] 🔍 ServiceNow 프로퍼티 검색 중... (${config.snInstance})`);
      const propResponse = await snGet(config, "/api/now/table/sys_properties", { sysparm_query: "name=bonai.active_tables", sysparm_limit: 1 });

      if (propResponse.result && propResponse.result.length > 0) {
        const propSysId = propResponse.result[0].sys_id;
        if (!SYS_ID_RE.test(propSysId)) throw new Error("ServiceNow 에서 예상하지 못한 sys_id 가 왔어요");
        console.log(`[Haegom] ✅ 프로퍼티 발견! 업데이트 시도 (sys_id: ${propSysId})`);
        await snPatch(config, `/api/now/table/sys_properties/${propSysId}`, { value: activeTables });
        console.log(`[Haegom] 🎉 ServiceNow 버튼 활성화 테이블 동기화 완료: ${activeTables}\n`);
      } else {
        console.log(`[Haegom] ❌ 경고: ServiceNow에서 'bonai.active_tables' 프로퍼티를 찾지 못했습니다.\n`);
      }
    }
    res.json({ success: true });
  } catch (e) { 
    console.error("\n[Haegom] 🚨 매핑 저장 및 동기화 에러 발생!", e.message);
    res.status(500).json({ error: "필드 연결 정보를 저장하지 못했어요" }); 
  }
});

// 💡 스케줄 조회 API (관리자 > Integrations > ServiceNow > Data Sync)
app.get("/api/schedule", adminOnly, (req, res) => res.json(getSchedules()));

// 💡 [신규] 스케줄 저장 API (UI에서 호출)
app.post("/api/save-schedule", adminOnly, async (req, res) => {
    try {
        const body = req.body || {};
        const schedule = {
            goldenData: ["manual", "daily", "weekly"].includes(body.goldenData) ? body.goldenData : "weekly",
            choiceFields: ["manual", "hourly", "daily"].includes(body.choiceFields) ? body.choiceFields : "daily",
        };
        await documents.set(SCHEDULE_DOC, schedule, { updatedBy: req.user.username });
        setupCronJobs(); // 💡 스케줄 저장 시 크론탭 즉시 재설정!
        res.json({ success: true });
    } catch (e) { 
        res.status(500).json({ error: "일정을 저장하지 못했어요" }); 
    }
});


// ==========================================
// 2. 유틸리티 & AI 엔진 함수
// ==========================================
function extractFirstJsonObject(text) {
  const start = text.indexOf("{");
  if (start === -1) return null;
  let depth = 0, inString = false, escaped = false;
  for (let i = start; i < text.length; i++) {
    const char = text[i];
    if (escaped) { escaped = false; continue; }
    if (char === "\\") { escaped = true; continue; }
    if (char === '"') { inString = !inString; continue; }
    if (!inString) {
      if (char === "{") depth++;
      if (char === "}") {
        depth--;
        if (depth === 0) return text.substring(start, i + 1);
      }
    }
  }
  return null;
}

// 💡 임베딩: 관리자 > AI Models 에서 "Embeddings" 용도로 지정한 모델 사용 (modelName 인자는 호환용, 사용 안 함)
async function getEmbedding(text) {
  try {
    return await llm.embedText(text);
  } catch (error) {
    console.error("[haegom] Embedding failed:", error.message);
    return null;
  }
}

async function callHaegomModel(prompt) {
  // 💡 관리자 > AI Models 에서 "Assistant answers" 용도로 지정한 모델 (Ollama·OpenAI 호환·Claude·Gemini·Azure, 실패 시 예비 모델)
  const result = await llm.generate({
    purpose: "chat",
    system: "You are a professional ServiceNow ITIL expert.",
    prompt,
    format: "json",
    options: { temperature: 0.1, maxTokens: 1000 },
  });
  const rawText = result.text;
  const cleanJson = extractFirstJsonObject(rawText);
  if (!cleanJson) throw new Error("AI 의 답이 올바른 JSON 이 아니었어요");
  return JSON.parse(cleanJson);
}

// ==========================================
// 3. ServiceNow 데이터 연동 및 Sync 로직
// ==========================================
async function getChoiceData(tableName, element) {
  const config = getApplianceConfig();
  if (!TABLE_RE.test(tableName) || !TABLE_RE.test(element)) return [];
  try {
      const data = await snGet(config, "/api/now/table/sys_choice", { sysparm_query: `nameIN${tableName},task^element=${element}^inactive=false`, sysparm_fields: 'label,value' }, { timeoutMs: 5000 });
      return Array.from(new Map(data.result.map(item => [item.value, item])).values());
  } catch (error) { return []; }
}

async function searchReferenceData(referenceTable, queryStr) {
  if (!queryStr || !TABLE_RE.test(referenceTable)) return [];
  const config = getApplianceConfig();
  try {
      const data = await snGet(config, `/api/now/table/${referenceTable}`, { sysparm_query: queryStr, sysparm_fields: 'sys_id,name', sysparm_limit: 5 }, { timeoutMs: 5000 });
      return data.result;
  } catch (error) { return []; }
}

// 💡 [추출됨] Choice / Reference 필드 동기화 로직
async function syncChoicesToVectorDB() {
  const config = getApplianceConfig();
  const mappings = getTableMapping();

  console.log("⚡ [Sync] 필드(Choice) 동기화 시작...");
  const dataToInsert = [];

  for (const [snTable, fields] of Object.entries(mappings)) {
      if (!TABLE_RE.test(snTable)) continue;
      for (const field of fields) {
          if (field.type === 'choice' && TABLE_RE.test(field.key)) {
              try {
                  const data = await snGet(config, "/api/now/table/sys_choice", { sysparm_query: `nameIN${snTable},task^element=${field.key}^inactive=false`, sysparm_fields: 'label,value' });
                  const uniqueChoices = Array.from(new Map(data.result.map(item => [item.value, item])).values());
                  for (const choice of uniqueChoices) {
                      const embedding = await getEmbedding(choice.label);
                      if (embedding) {
                          dataToInsert.push({
                              vector: embedding, text: choice.label,
                              metadata: { type: 'choice', table: snTable, element: field.key, actual_value: choice.value, display_value: choice.label }
                          });
                      }
                  }
              } catch (err) { console.error(`[Sync] Skip Choice ${field.key}:`, err.message); }
          }
      }
  }

  if (dataToInsert.length > 0) {
      await vectors.replaceCollection(VECTOR_CHOICES, dataToInsert);
      console.log(`⚡ [Sync] 필드 동기화 완료! (${dataToInsert.length}개 항목 저장됨)`);
  }
  return dataToInsert.length;
}

// 💡 [추출됨] Golden Data (우수 티켓) 동기화 로직
// ------------------------------------------
// 골든 데이터 — "예전에 이건 어떻게 풀었나" 의 재료
//
//   품질을 정하는 건 모델이 아니라 이 데이터다. close_notes 가 "완료" 한 단어면
//   아무리 좋은 모델을 써도 "비슷한 티켓이 있었고 해결됐습니다" 같은 답밖에 안 나온다.
//   그래서 모으기 전에 한 건씩 0~100 점을 매기고, 관리자가 정한 기준점 이상만 담는다.
//   기준·가중치·기준점은 integrations/goldenScore.js 에 정의되어 있고
//   관리자 화면(Integrations › ServiceNow › Score board)에서 고친다.
// ------------------------------------------
const GOLDEN_PAGE = 200; // ServiceNow 에서 한 번에 가져오는 건수
const GOLDEN_PREVIEW_MAX = 300; // 미리보기는 최근 것만 — 화면에서 기준점을 움직여 보는 용도

// 점수 기준은 DB 에 저장된다. 저장된 게 없으면 goldenScore 의 기본 기준.
function getGoldenScoring() {
  return goldenScore.normalize(documents.get(goldenScore.DOC_KEY, {}));
}

function getGoldenLastRun() {
  const run = documents.get(goldenScore.RUN_KEY, null);
  return run && typeof run === "object" ? run : null;
}

// 해결 내용이 실제로 적힌 것만, 최근 해결된 순서로
const GOLDEN_QUERY = "stateIN6,7^close_notesISNOTEMPTY^ORDERBYDESCsys_updated_on";
const GOLDEN_FIELDS = "sys_id,number,short_description,description,close_notes,category,subcategory,sys_updated_on,closed_at";

async function fetchGoldenIncidents(config, limit) {
  const incidents = [];
  for (let offset = 0; offset < limit; offset += GOLDEN_PAGE) {
    const page = await snGet(
      config,
      "/api/now/table/incident",
      {
        sysparm_query: GOLDEN_QUERY,
        sysparm_limit: Math.min(GOLDEN_PAGE, limit - offset),
        sysparm_offset: offset,
        sysparm_fields: GOLDEN_FIELDS,
      },
      { timeoutMs: 60000 }
    );
    const rows = (page && page.result) || [];
    incidents.push(...rows);
    if (rows.length < GOLDEN_PAGE) break;
  }
  return incidents;
}

function requireServiceNow() {
  const config = getApplianceConfig();
  if (!config.snInstance || !config.snUsername || !config.snPassword) throw new Error("아직 ServiceNow 연결이 없어요. 세부 설정 › 연결에서 추가해 주세요.");
  return config;
}

async function syncGoldenDataLogic({ updatedBy = "schedule" } = {}) {
  const config = requireServiceNow();
  const settings = getGoldenScoring();

  console.log(`🚀 [Sync] ${config.snInstance} 에서 골든 데이터 추출 시작 (최대 ${settings.limit}건, 기준점 ${settings.threshold}점)...`);
  const incidents = await fetchGoldenIncidents(config, settings.limit);

  // 점수를 먼저 매기고, 기준점을 넘긴 것만 임베딩한다 (버릴 것을 벡터로 만드느라 모델을 부르지 않게)
  const graded = goldenScore.grade(incidents, settings);
  const dataToInsert = [];
  let noEmbedding = 0;

  for (const entry of graded.scored) {
    if (!entry.kept) continue;
    const inc = entry.record;
    const rawText = `Number: ${inc.number}\nCategory: ${inc.category} / Subcategory: ${inc.subcategory}\nTitle: ${inc.short_description}\nDescription: ${inc.description}\nResolution: ${String(inc.close_notes || "").trim()}`;
    const vector = await getEmbedding(rawText);
    if (!vector) {
      noEmbedding += 1;
      entry.kept = false;
      entry.reason = "noEmbedding";
      continue;
    }
    dataToInsert.push({
      vector,
      text: rawText,
      metadata: { number: inc.number, table: "incident", sys_id: inc.sys_id, updatedAt: inc.sys_updated_on, score: entry.result.score },
    });
  }

  if (!dataToInsert.length && noEmbedding) {
    throw new Error("답하는 임베딩 모델이 없어요. AI 모델 › 임베딩에서 정한 뒤 다시 실행해 주세요.");
  }

  await vectors.replaceCollection(VECTOR_TICKETS, dataToInsert);

  const report = {
    ...graded.summary,
    kept: dataToInsert.length,
    dropped: { ...graded.summary.dropped, noEmbedding },
    samples: goldenScore.samples(graded.scored),
    at: new Date().toISOString(),
    by: updatedBy,
  };

  // 마지막 실행 결과를 남긴다 — 점수판 화면이 "지난번에 무엇이 왜 빠졌는지" 를 보여준다
  try {
    await documents.set(goldenScore.RUN_KEY, report, { updatedBy });
  } catch (e) {
    console.warn("[Sync] 실행 기록 저장 실패:", e.message);
  }

  const why = Object.entries(report.dropped).filter(([, n]) => n).map(([k, n]) => `${k} ${n}`).join(", ");
  console.log(`🎉 [Sync] 골든 데이터 ${report.kept}건 적재 (가져온 ${report.fetched}건 중)${why ? ` — 제외: ${why}` : ""}`);
  if (report.fetched && report.kept / report.fetched < 0.4) {
    console.warn(
      "⚠️  [Sync] 가져온 것의 절반 이상이 기준점을 넘지 못했습니다. close_notes 에 무엇을 적는지 확인하거나, " +
        "관리자 › Integrations › ServiceNow › Score board 에서 기준을 조정하세요."
    );
  }
  return report;
}


// ==========================================
// 4. API Endpoints (Sync)
// ==========================================

// 💡 [신규] UI에서 호출하는 Golden Data 수동 동기화 API
app.post("/api/sync-golden-data", adminOnly, async (req, res) => {
  try {
      const report = await syncGoldenDataLogic({ updatedBy: req.user.username });
      // 몇 건을 왜 버렸는지까지 돌려준다 — 화면에서 데이터 품질을 볼 수 있어야 한다
      res.json({ success: true, count: report.kept, report });
  } catch (error) {
      res.status(500).json({ error: error.message });
  }
});

// 💡 [신규] UI에서 호출하는 Fields 수동 동기화 API
app.post("/api/sync-fields-data", adminOnly, async (req, res) => {
  try {
      const count = await syncChoicesToVectorDB();
      res.json({ success: true, count: count });
  } catch (error) {
      res.status(500).json({ error: error.message });
  }
});


// ==========================================
// 점수판 (Score board) — 무엇을 보고 점수를 매기고, 몇 점부터 담는지
//   관리자가 기준을 눈으로 보고 고칠 수 있어야 데이터 품질이 관리된다.
// ==========================================

app.get("/api/golden-score", adminOnly, (req, res) => {
  res.json({ settings: getGoldenScoring(), definition: goldenScore.describe(), lastRun: getGoldenLastRun() });
});

app.post("/api/golden-score", adminOnly, async (req, res) => {
  try {
    const settings = goldenScore.normalize(req.body); // 범위 밖 값은 여기서 잘린다
    await documents.set(goldenScore.DOC_KEY, settings, { updatedBy: req.user.username });
    res.json({ success: true, settings });
  } catch (error) {
    res.status(500).json({ error: "채점 규칙을 저장하지 못했어요." });
  }
});

// 점수만 매겨 본다 — 저장도, 임베딩도, 벡터 교체도 하지 않는다.
// 기준점을 옮겼을 때 몇 건이 남는지 화면에서 바로 보라고 있는 것. ServiceNow 를 부르므로 횟수를 제한한다.
const goldenPreviewLimiter = rateLimit({ name: "golden-preview", windowMs: 60 * 1000, max: 10, key: (req) => (req.user ? req.user.username : req.ip) });

app.post("/api/golden-score/preview", adminOnly, goldenPreviewLimiter, async (req, res) => {
  try {
    const config = requireServiceNow();
    const body = req.body && typeof req.body === "object" ? req.body : {};
    const settings = goldenScore.normalize(body.settings || getGoldenScoring());
    const limit = Math.min(settings.limit, GOLDEN_PREVIEW_MAX);
    const incidents = await fetchGoldenIncidents(config, limit);
    const graded = goldenScore.grade(incidents, settings);
    res.json({
      ...graded.summary,
      samples: goldenScore.samples(graded.scored),
      limit,
      capped: settings.limit > GOLDEN_PREVIEW_MAX, // 미리보기는 최근 300건까지만 본다
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});


// ==========================================
// 5. RAG 분석 엔드포인트 (/api/assist)
// ==========================================
app.post("/api/assist", corsFor(), assistAuth, assistLimiter, async function (req, res) {
  const config = getApplianceConfig();
  const body = req.body || {};
  // 입력 검증: encoded query 에 들어가는 값은 연산자 제거, sys_id·테이블 이름은 형식 확인
  const message = String(body.message || "").slice(0, 8000);
  const caller_name = snq(body.caller_name, 120);
  const record_sys_id = SYS_ID_RE.test(String(body.record_sys_id || "")) ? String(body.record_sys_id) : "";
  const requestedTable = String(body.tableName || body.table || "");
  const table = TABLE_RE.test(requestedTable) ? requestedTable : "";

  if (!config.snInstance) return res.status(409).json({ error: "ServiceNow 연결이 없어요. 세부 설정 → 연결에서 추가해 주세요." });

  try {
    let contextText = "";
    let injectedContext = "\n[SERVICENOW DATA CONTEXT]\n";
    injectedContext += "You MUST ONLY use the values provided below for the respective fields.\n\n";

    let journalContext = "\n[TICKET ACTIVITY HISTORY]\n- No previous comments or work notes found.\n";
    if (record_sys_id) {
        try {
            const journalRes = await snGet(config, "/api/now/table/sys_journal_field", { sysparm_query: `element_id=${record_sys_id}^ORDERBYDESCsys_created_on`, sysparm_limit: 10, sysparm_fields: 'element,value,sys_created_by,sys_created_on' });
            if (journalRes.result && journalRes.result.length > 0) {
                journalContext = "\n[TICKET ACTIVITY HISTORY (Work notes & Comments)]\n";
                journalRes.result.forEach(j => {
                    const fieldType = j.element === 'work_notes' ? 'Work Note' : 'Comment';
                    journalContext += `[${j.sys_created_on}] ${j.sys_created_by} (${fieldType}): ${j.value}\n`;
                });
            }
        } catch (e) { }
    }

    let callerHistoryContext = `\n[USER'S PAST TICKET HISTORY]\n- No past tickets found for this user.\n`;
    let pastTicketInstruction = `The user has NO past ticket history. Do NOT invent or mention any past tickets.`;

    let assetInfoContext = `\n[USER'S REGISTERED ASSETS]\n- No registered assets found.\n`;
    let assetInstruction = `The user has NO registered assets. DO NOT invent or mention any specific asset models.`;

    if (caller_name) {
        try {
            const excludeQuery = record_sys_id ? `^sys_id!=${record_sys_id}` : "";
            const snResponse = await snGet(config, "/api/now/table/incident", { sysparm_query: `caller_id.nameLIKE${caller_name}${excludeQuery}^ORDERBYDESCsys_created_on`, sysparm_limit: 3, sysparm_fields: 'number,short_description,state,close_notes' });
            const pastTickets = snResponse.result;

            if (pastTickets && pastTickets.length > 0) {
                callerHistoryContext = `\n[USER'S PAST TICKET HISTORY]\n`;
                pastTickets.forEach(t => { callerHistoryContext += `- Ticket: ${t.number}, Status: ${t.state}, Issue: ${t.short_description}, Resolution: ${t.close_notes || "N/A"}\n`; });
                pastTicketInstruction = `Analyze the [USER'S PAST TICKET HISTORY]. If there are past similar issues, note it in "insights".`;
            }

            const snAssetRes = await snGet(config, "/api/now/table/alm_asset", { sysparm_query: `assigned_to.nameLIKE${caller_name}^install_status=1`, sysparm_fields: 'display_name,asset_tag,model_category,serial_number', sysparm_limit: 20 });
            const userAssets = snAssetRes.result;

            if (userAssets && userAssets.length > 0) {
                assetInfoContext = `\n[USER'S REGISTERED ASSETS]\n`;
                userAssets.forEach(a => { assetInfoContext += `- ${a.display_name} (Tag: ${a.asset_tag}, S/N: ${a.serial_number})\n`; });
                assetInstruction = `Analyze the [USER'S REGISTERED ASSETS]. Identify the specific device if related to the issue.`;
            }
        } catch (e) { }
    }

    const allMappings = getTableMapping();
    let currentTableConfig = allMappings[table] || allMappings["incident"];

    const rawWords = (message || "").split(/[^a-zA-Z0-9가-힣]+/).filter(w => w.length > 1); 
    const stopWords = ["to", "the", "a", "an", "is", "are", "of", "for", "with", "unable", "can", "how", "issue", "error", "not", "does", "please"];
    const sortedWords = rawWords.sort((a, b) => {
        const aStop = stopWords.includes(a.toLowerCase());
        const bStop = stopWords.includes(b.toLowerCase());
        if (aStop && !bStop) return 1; 
        if (!aStop && bStop) return -1; 
        return b.length - a.length; 
    });
    const topWords = sortedWords.slice(0, 4);
    const searchKeywordQuery = topWords.map(w => `nameLIKE${w}^ORshort_descriptionLIKE${w}`).join('^OR');

    let promptJsonFormat = `  "insights": { "type": "string", "actual_value": "Overall analysis for this ${table}" },\n  "suspected_cause": { "type": "string", "actual_value": "The root cause" }`;

    const queryVector = await getEmbedding(message);
    if (queryVector) {
        try {
          const results = await vectors.search(VECTOR_TICKETS, queryVector, 10);
          if (results.length) {
            contextText = "\n[HISTORICAL CONTEXT & SIMILAR CASES]\n";
            results.forEach(r => { contextText += `[${r.metadata.table || "incident"}] ${r.text}\n`; });
          }
        } catch (e) { console.warn("[haegom] similar case search failed:", e.message); }

        try {
          const choiceResults = await vectors.search(VECTOR_CHOICES, queryVector, 15);
          injectedContext += "\n[VECTOR MATCHED CHOICES (Highly Recommended)]\n";
          choiceResults.forEach(c => {
             const m = c.metadata;
             if (m.table === table) injectedContext += `- Field: ${m.element}, Recommended Label: ${c.text}, Value: ${m.actual_value}\n`;
          });
        } catch (e) { console.warn("[haegom] choice search failed:", e.message); }
    }

    if (currentTableConfig && currentTableConfig.length > 0) {
      for (const field of currentTableConfig) {
        const fieldName = field.name || field.key;
        const fieldType = field.type || "string";
        const targetTable = field.target_table || "";

        promptJsonFormat += `,\n  "${fieldName}": { "type": "${fieldType}", "display_value": "...", "actual_value": "..." }`;

        if (fieldType === 'reference' && targetTable) {
            const refs = await searchReferenceData(targetTable, searchKeywordQuery);
            injectedContext += `- Field [${fieldName}] is a REFERENCE to '${targetTable}'. Matching records: ${JSON.stringify(refs)}\n`;
        } else if (fieldType === 'choice') {
            const choices = await getChoiceData(table, fieldName);
            injectedContext += `- Field [${fieldName}] ALL Valid Options: ${JSON.stringify(choices)}\n`;
        }
      }
    }

    let tableSpecificInstructions = "";
    if (table === "change_request") {
        tableSpecificInstructions = `5. [CHANGE MANAGEMENT RULE] 
   - You MUST deeply analyze [HISTORICAL CONTEXT & SIMILAR CASES] to find past successful changes similar to this request.
   - Based on how past successful changes were executed, logically calculate and recommend 'risk', 'priority', and 'impact'.
   - In the 'insights' or 'implementation_plan' field, explicitly summarize HOW this change was safely implemented in the past and WHY this risk level was chosen.
   - If past similar changes had issues, highly increase the recommended risk and impact.`;
    } else {
        tableSpecificInstructions = `5. [CATEGORY RULE] Distinguish between Device-level and App-level issues:
   - If the issue is about logging into or unlocking a specific APPLICATION (e.g., Outlook PIN, SAP password, VPN) on a device, prioritize "Software" or "Access" categories.
   - However, if the issue is about unlocking the PHYSICAL DEVICE itself (e.g., Windows Hello, Laptop PIN, OS login), strongly prioritize "Hardware" or "Operating System" categories.
   - Do NOT blindly choose the category. Read the context.`;
    }

    const prompt = `You are a strict ServiceNow ITIL Expert and ServiceNow Master Architect. 
Current Table: ${table || "incident"}
${injectedContext}
${callerHistoryContext}
${assetInfoContext}
${journalContext}
[HISTORICAL CONTEXT]
${contextText}
[USER ISSUE]
User: ${caller_name || "Unknown"}
Issue: ${message}

[INSTRUCTIONS]
1. Return ONLY JSON. You MUST include ALL keys defined in the Return structure.
2. ${pastTicketInstruction}
3. ${assetInstruction}
4. For fields like 'close_notes', 'resolution_code', or any resolution-related fields, you MUST strictly base your answer on the [TICKET ACTIVITY HISTORY (Work notes & Comments)]. Summarize the actions taken and conversations between the user and IT.
${tableSpecificInstructions}
6. For CHOICE fields, select the MOST RELEVANT 'value' and 'label' from [VECTOR MATCHED CHOICES] or ALL Valid Options. Make your best professional guess. DO NOT invent new values.
7. For REFERENCE fields, ONLY use 'sys_id' as 'actual_value', and 'name' as 'display_value'. If no match, leave empty.
8. Do NOT invent data not in the context.

Return JSON in this structure:
{\n${promptJsonFormat}\n}`;

    const aiResponse = await callHaegomModel(prompt);
    res.json({ data: aiResponse, ui_schema: currentTableConfig });

  } catch (error) {
    // 오류 객체 전체를 찍지 않는다 (HTTP 클라이언트 오류에는 요청 헤더·인증정보가 들어 있을 수 있음)
    console.error("[haegom] Assist Error:", error && error.message);
    res.status(500).json({ error: "도우미가 실패했어요" });
  }
});


// ==========================================
// 6. ⏰ 다이내믹 스케줄러 (Dynamic Cron)
// ==========================================
let cronTasks = {}; // 실행 중인 크론탭을 담아두는 바구니

function setupCronJobs() {
    // 기존에 돌고 있던 스케줄러가 있다면 중지시킵니다.
    if (cronTasks.golden) cronTasks.golden.stop();
    if (cronTasks.fields) cronTasks.fields.stop();

    const sched = getSchedules(); 
    
    // 1. Golden Data 자동화 세팅
    if (sched.goldenData !== 'manual') {
        const expr = sched.goldenData === 'daily' ? '0 0 * * *' : '0 2 * * 0'; // 매일 자정 vs 매주 일요일 새벽 2시
        cronTasks.golden = cron.schedule(expr, () =>
            // 여러 서버로 운영해도 한 곳에서만 실행
            db.withAdvisoryLock(7310101, async () => {
                console.log("⏰ [Cron] 골든 데이터셋 자동 동기화 시작...");
                await syncGoldenDataLogic({ updatedBy: "schedule" });
            }, { wait: false }).catch((err) => console.error("⏰ [Cron] 골든 데이터 동기화 실패:", err.message))
        );
    }

    // 2. Choice Fields 자동화 세팅
    if (sched.choiceFields !== 'manual') {
        const expr = sched.choiceFields === 'hourly' ? '0 * * * *' : '0 0 * * *'; // 매시간 정각 vs 매일 자정
        cronTasks.fields = cron.schedule(expr, () =>
            db.withAdvisoryLock(7310102, async () => {
                console.log("⏰ [Cron] 필드(Choice) 데이터 자동 동기화 시작...");
                await syncChoicesToVectorDB();
            }, { wait: false }).catch((err) => console.error("⏰ [Cron] 필드 동기화 실패:", err.message))
        );
    }

    console.log(`[Haegom] ⏰ 스케줄러 세팅 완료 (Golden: ${sched.goldenData}, Fields: ${sched.choiceFields})`);
}

// 🖥️ 빌드된 화면 — 앱 서버가 직접 내보낸다 (한 대짜리 설치는 nginx 없이 동작)
//    모든 API 라우트 뒤, 오류 처리기 앞. nginx 를 앞에 두면 nginx 가 먼저 내보내므로 여기까지 오지 않는다
setupStaticSite(app);

app.use(authErrorHandler);

// ==========================================
// 7. 서버 구동: PostgreSQL 준비 → 이전 데이터 가져오기 → 각 모듈 시작 → 요청 받기
// ==========================================
let server = null;

async function start() {
  await db.init();
  // 키 계층(KEK→DEK) 준비 + 보안 설정 문서 무결성 봉인 — 설정을 읽기 전에
  await security.init();
  await runLegacyImport();
  await documents.load();
  await security.start(); // 시작 점검(preflight) · 암호화 정리 작업 예약
  startAuth();
  await llm.startLlm();
  await startIntegrations();
  await startSkills();
  setupCronJobs();
  startRetention();

  // HTTPS: TLS_CERT_FILE / TLS_KEY_FILE 이 있으면 앱 서버가 직접 TLS(1.2+) 종료, 없으면 리버스 프록시(nginx 등)에서 종료
  const tlsOptions = tlsConfig.serverOptions();
  const port = Number(process.env.PORT) || 3000;
  // TLS 없이 뜰 때는 기본적으로 이 서버 안(127.0.0.1)에서만 접속 가능 — 같은 서버의 리버스 프록시를 거치게
  const host = process.env.BIND_HOST || (tlsOptions ? "0.0.0.0" : "127.0.0.1");
  server = tlsOptions ? https.createServer(tlsOptions, app) : http.createServer(app);
  server.listen(port, host, () => {
    console.log("------------------------------------------");
    console.log(`🚀 Haegom Backend Ready on ${tlsOptions ? "https" : "http"}://${host}:${port}`);
    console.log("------------------------------------------");
    // 사무실 안 접속 — 주인이 켜 두었으면 이 PC 의 랜 주소에도 문을 연다 (설치 파일로 깐 해곰만)
    lanAccess.start(app, port).catch((err) => console.warn("[Haegom][lan] 사무실 안 접속을 켜지 못했어요:", err.message));
    // 이 PC 를 해곰 전용으로 쓰면 모델을 미리 메모리에 올려 둔다 (llm/localUse.js)
    require("./llm/localUse").start().catch(() => {});
    // 새 버전 알리기 — 하루에 한 번 GitHub 의 릴리스 목록을 본다 (끌 수 있다). 알려 주기만 하고 설치하지 않는다
    require("./system/updates").start();
    // 사무실 밖 접속 — 켜 두었으면 해곰 중계 서버로 연결을 건다 (설치 파일로 깐 해곰만)
    outsideAccess.start(app).catch((err) => console.warn("[Haegom][outside] 사무실 밖 접속을 켜지 못했어요:", err.message));
  });
  // 에이전트가 사내 모델로 도구를 여러 번 부르면 5분(Node 기본값)을 넘길 수 있다
  server.requestTimeout = 15 * 60 * 1000;
  server.headersTimeout = 60 * 1000;
}

// 종료 신호: 새 요청을 멈추고, 모아 둔 사용량·실행 기록을 저장한 뒤 DB 연결을 닫는다
let shuttingDown = false;
async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[Haegom] ${signal} — 종료 중...`);
  const force = setTimeout(() => process.exit(1), 10 * 1000);
  force.unref();
  try {
    stopRetention();
    stopSkills();
    security.stop();
    Object.values(cronTasks).forEach((task) => task && task.stop());
    await lanAccess.stop().catch(() => {});
    await outsideAccess.stop().catch(() => {});
    if (server) await new Promise((resolve) => server.close(resolve));
    await Promise.allSettled([usage.flush(), activity.flush()]);
    documents.stop();
    await db.close();
  } finally {
    process.exit(0);
  }
}
process.once("SIGINT", () => shutdown("SIGINT"));
process.once("SIGTERM", () => shutdown("SIGTERM"));

start().catch((err) => {
  console.error("------------------------------------------");
  console.error("🚨 [Haegom] 서버를 시작할 수 없습니다");
  console.error(`   ${err.message}`);
  console.error("------------------------------------------");
  process.exit(1);
});
