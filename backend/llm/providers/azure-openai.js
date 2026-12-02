// ==========================================
// Azure OpenAI 어댑터
// - 엔드포인트: https://<resource>.openai.azure.com (또는 *.cognitiveservices.azure.com)
// - 모델 = 배포 이름(deployment). 인증 헤더는 api-key
// - API 버전: 날짜 버전(예: 2024-10-21) → /openai/deployments/<배포>/...?api-version=
//            "v1"                       → /openai/v1/... (body.model 에 배포 이름)
// ==========================================
const { ProviderError, request, readJson, trimBase } = require("./http");
const openai = require("./openai");

const LABEL = "Azure OpenAI";
const DEFAULT_API_VERSION = "2024-10-21";
const { buildChatBody, parseChat, parseEmbeddings, postWithAdaptation, buildConversationBody, parseConversation } = openai.internals;

// 사용자가 배포 URL 전체를 붙여 넣어도 리소스 엔드포인트만 쓴다
function endpointOf(connection) {
  return trimBase(connection.baseUrl).replace(/\/openai(\/.*)?$/i, "");
}

function apiVersionOf(connection) {
  return connection.apiVersion || DEFAULT_API_VERSION;
}

function isV1(connection) {
  return apiVersionOf(connection) === "v1";
}

function call(connection, path, options = {}) {
  return request(endpointOf(connection) + path, {
    timeoutMs: connection.timeoutMs,
    ...options,
    headers: connection.apiKey ? { "api-key": connection.apiKey } : {},
    tls: connection.tls,
    label: connection.name || LABEL,
  });
}

function operationPath(connection, deployment, operation) {
  if (isV1(connection)) return `/openai/v1/${operation}`;
  const version = encodeURIComponent(apiVersionOf(connection));
  return `/openai/deployments/${encodeURIComponent(deployment)}/${operation}?api-version=${version}`;
}

// ---------- 상태 ----------
// 배포 목록은 관리(ARM) API 권한이 필요해서 데이터 API 로는 못 가져온다.
// 대신 모델 목록 호출로 엔드포인트·키가 맞는지만 확인한다.
async function ping(connection) {
  const started = Date.now();
  const label = connection.name || LABEL;
  const path = isV1(connection)
    ? "/openai/v1/models"
    : `/openai/models?api-version=${encodeURIComponent(apiVersionOf(connection))}`;
  const res = await call(connection, path, { timeoutMs: 10000 });

  if (res.status === 401 || res.status === 403) await readJson(res, "authentication", label);
  if (res.status === 404) {
    await res.text();
    return { summary: "주소에 연결됨", version: apiVersionOf(connection), latencyMs: Date.now() - started };
  }
  if (!res.ok) await readJson(res, "connection check", label);
  await res.text();
  return {
    summary: `API 버전 ${apiVersionOf(connection)}`,
    version: apiVersionOf(connection),
    latencyMs: Date.now() - started,
  };
}

async function listModels() {
  throw new ProviderError("Azure OpenAI 는 API 키로 배포 목록을 볼 수 없어요. 배포 이름을 직접 입력해 주세요", {
    status: 400,
  });
}

async function listRunning() {
  return [];
}

async function detectCapabilities(_connection, deployment) {
  return /embed/i.test(deployment) ? ["embedding"] : ["chat"];
}

// ---------- 추론 ----------
async function generate(connection, model, input) {
  const label = connection.name || LABEL;
  const body = buildChatBody(model.model, model, input);
  if (!isV1(connection)) delete body.model; // 배포 URL 에 이미 들어 있음
  const data = await postWithAdaptation(async (current) => {
    const res = await call(connection, operationPath(connection, model.model, "chat/completions"), {
      method: "POST",
      body: current,
    });
    return readJson(res, "chat completion", label);
  }, body);
  return parseChat(data);
}

async function chat(connection, model, input) {
  const label = connection.name || LABEL;
  const body = buildConversationBody(model.model, model, input);
  if (!isV1(connection)) delete body.model;
  const data = await postWithAdaptation(async (current) => {
    const res = await call(connection, operationPath(connection, model.model, "chat/completions"), {
      method: "POST",
      body: current,
    });
    return readJson(res, "chat completion", label);
  }, body);
  return parseConversation(data);
}

async function embed(connection, model, { input }) {
  const body = { input };
  if (isV1(connection)) body.model = model.model;
  const res = await call(connection, operationPath(connection, model.model, "embeddings"), { method: "POST", body });
  return parseEmbeddings(await readJson(res, "embeddings", connection.name || LABEL));
}

async function pull() {
  throw new ProviderError("모델 다운로드는 Ollama 에서만 돼요", { status: 400 });
}

module.exports = {
  type: "azure-openai",
  label: "Azure OpenAI",
  description: "Azure 구독에 배포한 OpenAI 모델.",
  defaultBaseUrl: "",
  baseUrlPlaceholder: "https://your-resource.openai.azure.com",
  baseUrlLabel: "Endpoint",
  baseUrlHelp: "Azure portal → your Azure OpenAI resource → Keys and Endpoint.",
  apiKey: "required",
  apiKeyHelp: "KEY 1 or KEY 2 from the same page.",
  apiVersion: { default: DEFAULT_API_VERSION, help: '2024-10-21 같은 날짜 버전, 또는 v1 API 는 "v1".' },
  external: "always",
  defaultExternal: true,
  modelLabel: "Deployment name",
  modelHelp: "The name you gave the deployment in Azure AI Foundry, not the model name.",
  capabilities: ["chat", "embedding"],
  features: { listModels: false, pull: false, running: false, localOptions: false },
  DEFAULT_API_VERSION,
  ping,
  listModels,
  listRunning,
  detectCapabilities,
  generate,
  chat,
  embed,
  pull,
};
