// 지원 제공자 목록 — 새 제공자는 같은 함수(ping, listModels, generate, embed …)를 가진 어댑터를 추가
const { ProviderError } = require("./http");
const ollama = require("./ollama");
const openai = require("./openai");
const azureOpenai = require("./azure-openai");
const anthropic = require("./anthropic");
const gemini = require("./gemini");

// 화면에 보이는 순서
const PROVIDERS = [ollama, openai, anthropic, gemini, azureOpenai];
const BY_TYPE = Object.fromEntries(PROVIDERS.map((p) => [p.type, p]));

function getProvider(type) {
  const provider = BY_TYPE[type];
  if (!provider) {
    const err = new Error(`지원하지 않는 모델 제공 업체 '${type}'`);
    err.status = 400;
    throw err;
  }
  return provider;
}

function hasProvider(type) {
  return Boolean(BY_TYPE[type]);
}

// 관리자 화면용 메타데이터 (함수 제외)
function listProviderTypes() {
  return PROVIDERS.map((p) => ({
    type: p.type,
    label: p.label,
    description: p.description,
    defaultBaseUrl: p.defaultBaseUrl || "",
    baseUrlLabel: p.baseUrlLabel || "Base URL",
    baseUrlPlaceholder: p.baseUrlPlaceholder || p.defaultBaseUrl || "",
    baseUrlHelp: p.baseUrlHelp || "",
    apiKey: p.apiKey,
    apiKeyHelp: p.apiKeyHelp || "",
    apiVersion: p.apiVersion || null,
    external: p.external,
    defaultExternal: p.defaultExternal,
    modelLabel: p.modelLabel || "Model",
    modelHelp: p.modelHelp || "",
    capabilities: p.capabilities,
    features: p.features,
  }));
}

module.exports = { getProvider, hasProvider, listProviderTypes, ProviderError };
