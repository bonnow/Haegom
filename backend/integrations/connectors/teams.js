// ==========================================
// Microsoft Teams 커넥터 — 채널 웹후크 (Teams Workflows "웹후크 요청을 받으면 채널에 게시")
// 연결 하나 = 채널 하나. 여러 채널이면 연결을 여러 개 추가한다
// 사람 찾기·메일·일정은 Microsoft 365 커넥터(Graph) 사용
// ==========================================
const { ConnectorError, callJson, clip } = require("../http");

function card(ctx, title, text) {
  const body = [];
  if (title) body.push({ type: "TextBlock", text: clip(title, 200), weight: "Bolder", size: "Medium", wrap: true });
  body.push({ type: "TextBlock", text: clip(text, 4000), wrap: true });
  if (ctx.config.attribution !== false) {
    body.push({ type: "TextBlock", text: `${ctx.user.displayName} 님 대신 해곰이 보냄`, isSubtle: true, size: "Small", wrap: true });
  }
  return {
    type: "message",
    attachments: [
      {
        contentType: "application/vnd.microsoft.card.adaptive",
        contentUrl: null,
        content: { $schema: "http://adaptivecards.io/schemas/adaptive-card.json", type: "AdaptiveCard", version: "1.4", body },
      },
    ],
  };
}

async function postMessage(ctx, args) {
  if (!String(args.text || "").trim()) throw new ConnectorError("메시지 내용이 비어 있어요.");
  await callJson(ctx.secrets.webhookUrl, {
    method: "POST",
    body: card(ctx, args.title, args.text),
    timeoutMs: ctx.timeoutMs,
    label: ctx.integration.name || "Teams",
    action: "post",
    okStatuses: [200, 202],
  });
  return { sent: true, channel: ctx.config.channelName };
}

async function test(ctx) {
  let host = "";
  try {
    const url = new URL(ctx.secrets.webhookUrl);
    if (url.protocol !== "https:") throw new Error("not https");
    host = url.hostname;
  } catch {
    throw new ConnectorError("웹훅 주소는 올바른 https:// 주소여야 해요.");
  }
  return { summary: `${host} 의 웹훅을 저장했어요. 시험할 때는 아무것도 올리지 않아요. 메시지를 보내려면 도구의 시험을 쓰세요.`, latencyMs: 0 };
}

module.exports = {
  type: "teams",
  label: "Microsoft Teams",
  category: "메신저",
  icon: "👥",
  description: "Teams 채널에 메시지와 공지를 올려요.",
  docsHint:
    "In the Teams channel: ⋯ → Workflows → “Post to a channel when a webhook request is received”, then copy the URL. Add one connection per channel.",
  fields: [
    { key: "channelName", label: "채널 이름", type: "text", required: true, placeholder: "IT 공지", help: "해곰이 메시지가 어디로 가는지 알 수 있게 보여 줘요." },
    { key: "webhookUrl", label: "웹훅 주소", type: "secret", required: true, placeholder: "https://…logic.azure.com/…", pattern: "^https://", patternHint: "The webhook URL must start with https://" },
    { key: "attribution", label: "메시지에 “<이름> 님 대신 해곰이 보냄” 붙이기", type: "boolean", default: true },
  ],
  test,
  actions: [
    {
      name: "post_message",
      label: "채널에 글 올리기",
      risk: "write",
      description: (integration) => `Post a message to the "${integration.config.channelName}" Microsoft Teams channel.`,
      catalogDescription: "Post a message to the Microsoft Teams channel this connection points at.",
      parameters: {
        type: "object",
        properties: {
          title: { type: "string", description: "굵은 제목 (선택)" },
          text: { type: "string", description: "메시지 내용" },
        },
        required: ["text"],
      },
      summarize: (args, integration) => `Post to Teams channel “${integration.config.channelName}”`,
      run: postMessage,
    },
  ],
};
