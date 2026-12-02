// ==========================================
// 범용 REST API 커넥터 — 사내 시스템을 관리자가 정의한 "동작"으로 도구화
//   인증: 없음 / Bearer 토큰 / Basic / API 키 헤더 / OAuth 2.0 client credentials
//   동작: 메서드 + 경로(/users/{id}) + 매개변수(path·query·body) + 응답에서 꺼낼 경로
//   AI 는 매개변수 값만 정하고, 주소·메서드는 관리자가 정한 것만 호출할 수 있다
// ==========================================
const crypto = require("crypto");
const { ConnectorError, callJson, trimBase, basicAuth, clip } = require("../http");
const { requireEmail } = require("./common");

const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"];
const PARAM_TYPES = ["string", "integer", "number", "boolean"];
const PARAM_LOCATIONS = ["path", "query", "body"];
const NAME_RE = /^[a-z][a-z0-9_]{1,40}$/;
const PARAM_RE = /^[A-Za-z_][A-Za-z0-9_.-]{0,40}$/;
const USER_TEMPLATE_RE = /\{\{\s*user\.(email|username|displayName|id)\s*\}\}/g;

const tokens = new Map();

class ActionError extends Error {
  constructor(message) {
    super(message);
    this.status = 400;
  }
}

// ---------- 인증 ----------
async function authHeaders(ctx) {
  const c = ctx.config;
  const s = ctx.secrets;
  switch (c.authType) {
    case "bearer":
      return { Authorization: `Bearer ${s.token}` };
    case "basic":
      return { Authorization: basicAuth(c.username, s.password) };
    case "header":
      return { [c.headerName]: s.headerValue };
    case "oauth2": {
      const hash = crypto.createHash("sha256").update(`${c.tokenUrl}|${c.clientId}|${s.clientSecret}|${c.scope || ""}`).digest("hex");
      const cached = tokens.get(hash);
      if (cached && cached.expires > Date.now() + 30 * 1000) return { Authorization: `Bearer ${cached.token}` };
      const form = { grant_type: "client_credentials", client_id: c.clientId, client_secret: s.clientSecret };
      if (c.scope) form.scope = c.scope;
      const { data } = await callJson(c.tokenUrl, { method: "POST", form, timeoutMs: ctx.timeoutMs, label: "OAuth token endpoint", action: "token request" });
      if (!data || !data.access_token) throw new ConnectorError("The OAuth token endpoint didn't return an access_token.");
      tokens.set(hash, { token: data.access_token, expires: Date.now() + (Number(data.expires_in) || 3600) * 1000 });
      while (tokens.size > 100) tokens.delete(tokens.keys().next().value);
      return { Authorization: `Bearer ${data.access_token}` };
    }
    default:
      return {};
  }
}

function fillUserTemplate(value, user) {
  return String(value).replace(USER_TEMPLATE_RE, (_, field) => {
    if (field === "email") return requireEmail(user);
    return String((user && user[field]) || "");
  });
}

function pick(data, path) {
  if (!path) return data;
  return String(path)
    .split(".")
    .filter(Boolean)
    .reduce((current, key) => (current === undefined || current === null ? undefined : current[key]), data);
}

// ---------- 관리자 정의 동작 검증 ----------
function text(value, max, label, required) {
  const v = typeof value === "string" ? value.trim() : "";
  if (required && !v) throw new ActionError(`${label} is required`);
  if (v.length > max) throw new ActionError(`${label} must be ${max} characters or fewer`);
  return v;
}

function normalizeCustomActions(input) {
  const list = Array.isArray(input) ? input : [];
  if (list.length > 50) throw new ActionError("Up to 50 actions per REST integration");
  const seen = new Set();
  return list.map((raw, index) => {
    const a = raw || {};
    const where = `Action ${index + 1}`;
    const name = text(a.name, 41, `${where}: name`, true);
    if (!NAME_RE.test(name)) throw new ActionError(`${where}: name must be lowercase letters, digits and _ (e.g. get_leave_balance)`);
    if (seen.has(name)) throw new ActionError(`${where}: another action is already called ${name}`);
    seen.add(name);
    const method = String(a.method || "GET").toUpperCase();
    if (!METHODS.includes(method)) throw new ActionError(`${where}: method must be one of ${METHODS.join(", ")}`);
    const path = text(a.path, 500, `${where}: path`, true);
    if (!path.startsWith("/") || path.startsWith("//") || /\s/.test(path) || path.includes("..")) {
      throw new ActionError(`${where}: path must start with / and contain no spaces, e.g. /api/employees/{employeeId}/leave`);
    }

    const paramNames = new Set();
    const params = (Array.isArray(a.params) ? a.params : []).slice(0, 30).map((p, i) => {
      const pw = `${where}, parameter ${i + 1}`;
      const pname = text(p && p.name, 41, `${pw}: name`, true);
      if (!PARAM_RE.test(pname)) throw new ActionError(`${pw}: name can contain letters, digits, _ . -`);
      if (paramNames.has(pname)) throw new ActionError(`${pw}: duplicate name ${pname}`);
      paramNames.add(pname);
      const location = PARAM_LOCATIONS.includes(p.in) ? p.in : "query";
      if (location === "body" && (method === "GET" || method === "DELETE")) throw new ActionError(`${pw}: ${method} requests can't have body parameters`);
      const type = PARAM_TYPES.includes(p.type) ? p.type : "string";
      const enumValues = (Array.isArray(p.enum) ? p.enum : String(p.enum || "").split(","))
        .map((v) => String(v).trim())
        .filter(Boolean)
        .slice(0, 30);
      return {
        name: pname,
        in: location,
        type,
        description: text(p.description, 300, `${pw}: description`, false),
        required: location === "path" ? true : Boolean(p.required),
        enum: enumValues.length ? enumValues : undefined,
        value: text(p.value, 300, `${pw}: fixed value`, false) || undefined,
      };
    });

    const placeholders = [...path.matchAll(/\{([^}]+)\}/g)].map((m) => m[1]);
    for (const ph of placeholders) {
      if (!params.some((p) => p.name === ph && p.in === "path")) throw new ActionError(`${where}: add a path parameter named ${ph} for {${ph}}`);
    }
    for (const p of params.filter((x) => x.in === "path")) {
      if (!placeholders.includes(p.name)) throw new ActionError(`${where}: path parameter ${p.name} isn't used in the path — add {${p.name}}`);
    }

    const description = text(a.description, 600, `${where}: description for the assistant`, true);
    // 위험도는 메서드가 정한다. 관리자는 올릴 수만 있고(read → write) 내릴 수는 없다 —
    // DELETE 를 "read" 로 선언하면 확인 카드도, 활동 기록의 write 표시도, flow 안전망도 전부 비껴갔다.
    const fromMethod = method === "GET" || method === "HEAD" ? "read" : "write";
    if (a.risk === "read" && fromMethod === "write") {
      throw new ActionError(`${where}: a ${method} request changes data, so it can't be marked "read".`);
    }
    const risk = a.risk === "write" ? "write" : fromMethod;
    return {
      name,
      label: text(a.label, 80, `${where}: label`, false) || name.replace(/_/g, " "),
      description,
      method,
      path,
      risk,
      params,
      responsePath: text(a.responsePath, 200, `${where}: response path`, false) || undefined,
    };
  });
}

// 동작 정의 → 도구 JSON 스키마 (고정값 매개변수는 AI 에게 보이지 않음)
function schemaFor(action) {
  const properties = {};
  const required = [];
  for (const p of action.params) {
    if (p.value !== undefined) continue;
    properties[p.name] = { type: p.type, description: p.description || p.name };
    if (p.enum) properties[p.name].enum = p.type === "string" ? p.enum : undefined;
    if (p.required) required.push(p.name);
  }
  const schema = { type: "object", properties };
  if (required.length) schema.required = required;
  return schema;
}

function coerce(param, raw) {
  if (param.type === "integer" || param.type === "number") {
    const n = Number(raw);
    if (!Number.isFinite(n) || (param.type === "integer" && !Number.isInteger(n))) throw new ConnectorError(`${param.name} must be a ${param.type}`);
    return n;
  }
  if (param.type === "boolean") return raw === true || raw === "true";
  return String(raw);
}

async function runCustom(action, ctx, args) {
  let path = action.path;
  const query = {};
  const body = {};
  for (const p of action.params) {
    let value = p.value !== undefined ? fillUserTemplate(p.value, ctx.user) : args[p.name];
    if (value === undefined || value === null || value === "") {
      if (p.required) throw new ConnectorError(`${p.name} is required`);
      continue;
    }
    value = coerce(p, value);
    if (p.in === "path") path = path.replace(`{${p.name}}`, encodeURIComponent(String(value)));
    else if (p.in === "query") query[p.name] = value;
    else body[p.name] = value;
  }
  const hasBody = ["POST", "PUT", "PATCH"].includes(action.method);
  const { data } = await callJson(trimBase(ctx.config.baseUrl) + path, {
    method: action.method,
    query,
    body: hasBody ? body : undefined,
    headers: await authHeaders(ctx),
    timeoutMs: ctx.timeoutMs,
    label: ctx.integration.name || "REST API",
    action: action.label || action.name,
  });
  const picked = typeof data === "string" ? clip(data, 20000) : pick(data, action.responsePath);
  return picked === undefined ? { note: `Response has no ${action.responsePath}`, response: data } : picked;
}

function actionsFor(integration) {
  return (integration.customActions || []).map((action) => ({
    name: action.name,
    label: action.label,
    risk: action.risk,
    description: action.description,
    parameters: schemaFor(action),
    custom: true,
    run: (ctx, args) => runCustom(action, ctx, args),
  }));
}

async function test(ctx) {
  const started = Date.now();
  const path = ctx.config.testPath || "/";
  const url = trimBase(ctx.config.baseUrl) + (path.startsWith("/") ? path : `/${path}`);
  const { status } = await callJson(url, {
    headers: await authHeaders(ctx),
    timeoutMs: ctx.timeoutMs,
    label: ctx.integration.name || "REST API",
    action: "test request",
    okStatuses: [200, 201, 202, 204],
  });
  return { summary: `GET ${path} → ${status}`, latencyMs: Date.now() - started };
}

const AUTH_OPTIONS = [
  { value: "none", label: "No authentication" },
  { value: "bearer", label: "Bearer token" },
  { value: "basic", label: "Basic (user name + password)" },
  { value: "header", label: "API key header" },
  { value: "oauth2", label: "OAuth 2.0 client credentials" },
];

module.exports = {
  type: "rest",
  label: "REST API",
  category: "직접 연결",
  icon: "🔌",
  description: "HTTP API 가 있는 사내 시스템이면 무엇이든 — 인사, ERP, 시설, 직접 만든 도구.",
  docsHint: "After connecting, define actions the assistant may call. Use {{user.email}} as a fixed value to scope calls to the person asking.",
  customActions: true,
  fields: [
    { key: "baseUrl", label: "Base URL", type: "url", required: true, placeholder: "https://hr-api.corp.local/v1" },
    { key: "authType", label: "Authentication", type: "select", default: "bearer", options: AUTH_OPTIONS },
    { key: "token", label: "Token", type: "secret", required: true, showIf: { authType: ["bearer"] } },
    { key: "username", label: "User name", type: "text", required: true, showIf: { authType: ["basic"] } },
    { key: "password", label: "Password", type: "secret", required: true, showIf: { authType: ["basic"] } },
    { key: "headerName", label: "Header name", type: "text", required: true, placeholder: "X-API-Key", showIf: { authType: ["header"] }, pattern: "^[A-Za-z0-9-]{1,60}$", patternHint: "Header names can contain letters, digits and -" },
    { key: "headerValue", label: "Header value", type: "secret", required: true, showIf: { authType: ["header"] } },
    { key: "tokenUrl", label: "Token URL", type: "url", required: true, placeholder: "https://login.corp.local/oauth2/token", showIf: { authType: ["oauth2"] } },
    { key: "clientId", label: "Client ID", type: "text", required: true, showIf: { authType: ["oauth2"] } },
    { key: "clientSecret", label: "Client secret", type: "secret", required: true, showIf: { authType: ["oauth2"] } },
    { key: "scope", label: "Scope", type: "text", showIf: { authType: ["oauth2"] } },
    { key: "testPath", label: "Test path", type: "text", default: "/", placeholder: "/health", help: "Called with GET by Test connection. Must return 2xx." },
  ],
  test,
  actions: [],
  actionsFor,
  normalizeCustomActions,
  ActionError,
  internals: { fillUserTemplate, pick, schemaFor },
};
