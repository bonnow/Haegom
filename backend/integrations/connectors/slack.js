// ==========================================
// Slack 커넥터 — Web API, 봇 토큰 (xoxb-)
// 필요한 봇 스코프: chat:write, users:read, users:read.email, channels:read, im:write
// 도구: 사람 찾기, 채널 목록, 채널에 메시지, DM 보내기
// ==========================================
const { ConnectorError, callJson, trimBase, clip } = require("../http");
const { limitArg } = require("./common");

async function slack(ctx, method, { query, body } = {}) {
  const { data } = await callJson(`${trimBase(ctx.config.apiBaseUrl || "https://slack.com/api")}/${method}`, {
    method: body ? "POST" : "GET",
    query,
    body,
    headers: { Authorization: `Bearer ${ctx.secrets.botToken}`, ...(body ? { "Content-Type": "application/json; charset=utf-8" } : {}) },
    timeoutMs: ctx.timeoutMs,
    label: ctx.integration.name || "Slack",
    action: method,
  });
  // Slack 은 오류도 HTTP 200 + ok:false
  if (!data || data.ok !== true) {
    const code = (data && data.error) || "unknown_error";
    const hints = {
      invalid_auth: " — check the bot token",
      not_authed: " — check the bot token",
      missing_scope: ` — add the ${(data && data.needed) || "required"} scope to the Slack app`,
      channel_not_found: " — check the channel name, and invite the Haegom app to private channels",
      not_in_channel: " — invite the Haegom app to the channel first (/invite @app)",
      users_not_found: " — no Slack user has that email",
      ratelimited: " — rate limit reached, try again shortly",
    };
    throw new ConnectorError(`Slack ${method} 실패: ${code}${hints[code] || ""}`, { status: code === "ratelimited" ? 429 : 400, detail: code });
  }
  return data;
}

function withAttribution(ctx, text) {
  if (ctx.config.attribution === false) return text;
  return `${text}\n_— sent by Haegom for ${ctx.user.displayName}_`;
}

async function findUser(ctx, args) {
  const data = await slack(ctx, "users.lookupByEmail", { query: { email: String(args.email || "").trim() } });
  const u = data.user || {};
  const p = u.profile || {};
  return {
    id: u.id,
    name: p.real_name || u.real_name || u.name,
    displayName: p.display_name,
    title: p.title,
    status: [p.status_emoji, p.status_text].filter(Boolean).join(" ") || undefined,
    timeZone: u.tz_label,
  };
}

async function listChannels(ctx, args) {
  const needle = String(args.query || "").toLowerCase().replace(/^#/, "");
  const limit = limitArg(args.limit, 20, 50);
  const found = [];
  let cursor = "";
  for (let page = 0; page < 5 && found.length < limit; page++) {
    const data = await slack(ctx, "conversations.list", {
      query: { types: "public_channel", exclude_archived: true, limit: 200, cursor },
    });
    for (const c of data.channels || []) {
      if (!needle || c.name.includes(needle) || ((c.purpose && c.purpose.value) || "").toLowerCase().includes(needle)) {
        found.push({ id: c.id, name: `#${c.name}`, members: c.num_members, purpose: clip((c.purpose && c.purpose.value) || "", 150) });
      }
    }
    cursor = data.response_metadata && data.response_metadata.next_cursor;
    if (!cursor) break;
  }
  return { channels: found.slice(0, limit) };
}

async function postMessage(ctx, args) {
  const channel = String(args.channel || "").trim().replace(/^#/, "");
  if (!channel) throw new ConnectorError("채널 이름이나 ID 를 알려 주세요.");
  const data = await slack(ctx, "chat.postMessage", { body: { channel, text: withAttribution(ctx, clip(args.text, 3500)), unfurl_links: false } });
  return { sent: true, channel: args.channel, ts: data.ts };
}

async function sendDm(ctx, args) {
  const user = await slack(ctx, "users.lookupByEmail", { query: { email: String(args.email || "").trim() } });
  const opened = await slack(ctx, "conversations.open", { body: { users: user.user.id } });
  const data = await slack(ctx, "chat.postMessage", { body: { channel: opened.channel.id, text: withAttribution(ctx, clip(args.text, 3500)) } });
  return { sent: true, to: user.user.real_name || args.email, ts: data.ts };
}

async function test(ctx) {
  const started = Date.now();
  const data = await slack(ctx, "auth.test");
  return { summary: `${data.team} 에 ${data.user} (으)로 연결됨`, latencyMs: Date.now() - started };
}

module.exports = {
  type: "slack",
  label: "Slack",
  category: "메신저",
  icon: "💬",
  description: "사람을 찾고, 채널에 글을 올리고, 개인 메시지를 보내요.",
  docsHint: "Create a Slack app with bot scopes chat:write, users:read, users:read.email, channels:read and im:write, install it, then paste the Bot User OAuth Token.",
  fields: [
    { key: "botToken", label: "봇 토큰", type: "secret", required: true, placeholder: "xoxb-…", pattern: "^xox[bp]-", patternHint: "Slack bot tokens start with xoxb-" },
    { key: "attribution", label: "메시지에 “<이름> 님 대신 해곰이 보냄” 붙이기", type: "boolean", default: true },
    { key: "apiBaseUrl", label: "API 기본 주소", type: "url", default: "https://slack.com/api", advanced: true, help: "프록시나 Slack GovSlack 일 때만 바꾸세요." },
  ],
  test,
  actions: [
    {
      name: "find_user",
      label: "사람 찾기",
      risk: "read",
      description: "이메일로 Slack 사용자를 찾는다: 이름, 직함, 상태, 시간대.",
      parameters: { type: "object", properties: { email: { type: "string", description: "회사 이메일" } }, required: ["email"] },
      run: findUser,
    },
    {
      name: "list_channels",
      label: "채널 찾기",
      risk: "read",
      description: "이름이나 목적으로 공개 Slack 채널을 찾는다.",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string", description: "채널 이름이나 목적의 일부" },
          limit: { type: "integer", description: "최대 채널 수 (기본 20)" },
        },
      },
      run: listChannels,
    },
    {
      name: "post_message",
      label: "채널에 글 올리기",
      risk: "write",
      description: "Slack 채널에 메시지를 올린다.",
      parameters: {
        type: "object",
        properties: {
          channel: { type: "string", description: "#it-help 같은 채널 이름 또는 채널 ID" },
          text: { type: "string", description: "메시지 내용 (Slack mrkdwn)" },
        },
        required: ["channel", "text"],
      },
      summarize: (args) => `Post to ${String(args.channel || "").startsWith("#") ? args.channel : `#${args.channel}`}`,
      run: postMessage,
    },
    {
      name: "send_dm",
      label: "개인 메시지 보내기",
      risk: "write",
      description: "이메일로 찾은 동료에게 Slack 개인 메시지를 보낸다.",
      parameters: {
        type: "object",
        properties: {
          email: { type: "string", description: "받는 사람의 회사 이메일" },
          text: { type: "string", description: "메시지 내용" },
        },
        required: ["email", "text"],
      },
      summarize: (args) => `Send a Slack message to ${args.email}`,
      run: sendDm,
    },
  ],
};
