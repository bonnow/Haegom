// Atlassian (Jira / Confluence) 공통: Cloud(이메일 + API 토큰) / Data Center(개인 액세스 토큰)
const { basicAuth } = require("../http");

const DEPLOYMENT_FIELD = {
  key: "deployment",
  label: "Deployment",
  type: "select",
  default: "cloud",
  options: [
    { value: "cloud", label: "Cloud (atlassian.net)" },
    { value: "datacenter", label: "Data Center / Server" },
  ],
};

function authFields(productLabel) {
  return [
    DEPLOYMENT_FIELD,
    {
      key: "email",
      label: "Account email",
      type: "text",
      required: true,
      placeholder: "haegom-bot@yourcompany.com",
      showIf: { deployment: ["cloud"] },
      help: `The Atlassian account the API token belongs to. ${productLabel} permissions of this account apply.`,
    },
    {
      key: "apiToken",
      label: "API token",
      type: "secret",
      required: true,
      showIf: { deployment: ["cloud"] },
      help: "id.atlassian.com → Security → Create and manage API tokens.",
    },
    {
      key: "personalAccessToken",
      label: "Personal access token",
      type: "secret",
      required: true,
      showIf: { deployment: ["datacenter"] },
      help: "Profile → Personal Access Tokens, created for a service account.",
    },
  ];
}

function authHeader(ctx) {
  if (ctx.config.deployment === "datacenter") return `Bearer ${ctx.secrets.personalAccessToken}`;
  return basicAuth(ctx.config.email, ctx.secrets.apiToken);
}

// Atlassian Document Format ↔ 텍스트
function adfToText(node, max = 3000) {
  if (!node) return "";
  if (typeof node === "string") return node.slice(0, max);
  const out = [];
  const walk = (n) => {
    if (!n) return;
    if (n.type === "text" && n.text) out.push(n.text);
    if (n.type === "hardBreak") out.push("\n");
    if (n.type === "mention" && n.attrs) out.push(n.attrs.text || "@user");
    if (Array.isArray(n.content)) n.content.forEach(walk);
    if (["paragraph", "heading", "listItem", "codeBlock", "blockquote"].includes(n.type)) out.push("\n");
  };
  walk(node);
  const text = out.join("").replace(/\n{3,}/g, "\n\n").trim();
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

function textToAdf(text) {
  const paragraphs = String(text || "")
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean);
  return {
    type: "doc",
    version: 1,
    content: (paragraphs.length ? paragraphs : [""]).map((p) => ({
      type: "paragraph",
      content: p
        ? p.split("\n").flatMap((line, i) => (i === 0 ? [{ type: "text", text: line }] : [{ type: "hardBreak" }, { type: "text", text: line }])).filter((n) => n.type !== "text" || n.text)
        : [],
    })),
  };
}

module.exports = { authFields, authHeader, adfToText, textToAdf, DEPLOYMENT_FIELD };
