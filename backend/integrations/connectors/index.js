// 커넥터 목록 — 새 솔루션은 같은 모양(fields, test, actions)의 파일을 추가하고 여기에 등록
const servicenow = require("./servicenow");
const jira = require("./jira");
const confluence = require("./confluence");
const slack = require("./slack");
const teams = require("./teams");
const m365 = require("./m365");
const google = require("./google");
const mail = require("./mail");
const rest = require("./rest");
const websearch = require("./websearch");

// 화면에 보이는 순서
const CONNECTORS = [servicenow, jira, confluence, m365, google, mail, slack, teams, rest, websearch];

// 모든 연결 공통: 사내 CA 로 발급된 인증서를 쓰는 서버 / 상호 TLS(클라이언트 인증서)를 요구하는 서버
const TLS_FIELDS = [
  {
    key: "tlsCaPem",
    label: "신뢰할 CA 인증서 (PEM)",
    type: "textarea",
    required: false,
    maxLength: 32000,
    pem: true,
    help: "서버 인증서가 사내 CA 에서 발급된 경우에만 필요해요. BEGIN/END 줄을 포함해 CA 인증서를 붙여 넣으세요.",
  },
  {
    key: "tlsClientCertPem",
    label: "상호 TLS 용 클라이언트 인증서 (PEM)",
    type: "textarea",
    required: false,
    maxLength: 32000,
    pem: true,
    help: "서버가 클라이언트 인증서를 요구할 때만 넣으세요. 개인 키는 아래에 넣어요.",
  },
  { key: "tlsClientKeyPem", label: "클라이언트 개인 키 (PEM)", type: "secret", required: false, pem: true, help: "클라이언트 인증서의 개인 키." },
];
for (const connector of CONNECTORS) {
  if (!connector.fields.some((f) => f.key === "tlsCaPem")) connector.fields.push(...TLS_FIELDS.map((f) => ({ ...f })));
}
const BY_TYPE = Object.fromEntries(CONNECTORS.map((c) => [c.type, c]));

function getConnector(type) {
  const connector = BY_TYPE[type];
  if (!connector) {
    const err = new Error(`지원하지 않는 연결 종류 '${type}'`);
    err.status = 400;
    throw err;
  }
  return connector;
}

function hasConnector(type) {
  return Boolean(BY_TYPE[type]);
}

// 연결마다 사용할 수 있는 동작 (REST 는 관리자가 정의)
function actionsOf(integration) {
  const connector = getConnector(integration.type);
  return connector.actionsFor ? connector.actionsFor(integration) : connector.actions;
}

function describe(action, integration) {
  return typeof action.description === "function" ? action.description(integration) : action.description;
}

function publicAction(action, integration) {
  return {
    name: action.name,
    label: action.label,
    risk: action.risk,
    description: describe(action, integration),
    parameters: action.parameters,
    custom: Boolean(action.custom),
    group: action.group || undefined,
  };
}

// 관리자 화면용 메타데이터 (함수 제외)
function listConnectors() {
  return CONNECTORS.map((c) => ({
    type: c.type,
    label: c.label,
    category: c.category,
    icon: c.icon,
    description: c.description,
    docsHint: c.docsHint || "",
    customActions: Boolean(c.customActions),
    // 이 연결을 쓰면 데이터가 회사 밖으로 나가는가 — 화면에서 경고를 띄우는 근거 (docs/integrations.md)
    leavesNetwork: Boolean(c.publicOnly || c.leavesOffice),
    // 주소·토큰을 넣는 대신 로그인 버튼으로 연결하는 커넥터 (쉬운 설정이 버튼을 보여 준다)
    oauthSignIn: Boolean(c.oauth),
    fields: c.fields.map(({ key, label, type, required, placeholder, help, options, showIf, default: def, advanced, pattern, patternHint }) => ({
      key,
      label,
      type,
      required: Boolean(required),
      placeholder: placeholder || "",
      help: help || "",
      options,
      showIf,
      default: def,
      advanced: Boolean(advanced),
      pattern,
      patternHint,
    })),
    // 모듈 그룹 (ServiceNow: ITSM · 지식 · 자산 · 변경) — 없으면 한 덩어리
    groups: c.groups || [],
    actions: c.actions.map((a) => ({
      name: a.name,
      label: a.label,
      risk: a.risk,
      group: a.group || undefined,
      // 연결마다 문구가 달라지는 action(예: Teams 채널 이름)은 연결 없이도 보여 줄 문장을 따로 둔다
      description: typeof a.description === "function" ? a.catalogDescription || "" : a.description,
    })),
  }));
}

module.exports = { getConnector, hasConnector, listConnectors, actionsOf, describe, publicAction };
