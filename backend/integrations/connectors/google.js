// ==========================================
// Google 커넥터 — Gmail · Google 캘린더 (개인 계정과 Google Workspace 모두)
//   연결은 주소·토큰을 손으로 넣지 않는다: 쉬운 설정의 "Google 로 로그인" 버튼(easy/google.js)이
//   동의 화면을 거쳐 refresh token 을 받아 여기에 저장한다.
//
//   누구의 메일인가: 이 연결은 로그인한 한 사람의 편지함이다. 서비스 계정이 아니므로
//   연결한 본인에게만 도구를 보여 준다 (allowedFor) — 다른 직원이 사장님 메일을 읽게 되면 안 된다.
//
//   OAuth 앱(클라이언트 ID·시크릿)은 환경 변수로 받는다: GOOGLE_OAUTH_CLIENT_ID / GOOGLE_OAUTH_CLIENT_SECRET
// ==========================================
const { ConnectorError, callJson, clip, htmlToText } = require("../http");
const { createCache, limitArg } = require("./common");

const TOKEN_URL = process.env.GOOGLE_TOKEN_URL || "https://oauth2.googleapis.com/token";
const API_BASE = (process.env.GOOGLE_API_BASE || "https://www.googleapis.com").replace(/\/+$/, "");
const GMAIL_BASE = (process.env.GOOGLE_GMAIL_BASE || "https://gmail.googleapis.com").replace(/\/+$/, "");
const SCOPES = ["openid", "email", "https://www.googleapis.com/auth/gmail.readonly", "https://www.googleapis.com/auth/gmail.send", "https://www.googleapis.com/auth/calendar.readonly"];
const EMAIL_RE = /^[^\s@<>,;"]+@[^\s@<>,;"]+\.[^\s@<>,;"]+$/;

// Google 에 등록한 해곰 앱의 정보. 환경 변수가 먼저이고, 없으면 backend/oauth.local.json 을 읽는다:
//   { "google": { "clientId": "…apps.googleusercontent.com", "clientSecret": "…" } }
// 이 파일은 저장소에 올리지 않는다 (.gitignore). 설치 파일을 만들 때 있으면 같이 들어간다 —
// 설치본은 터미널 없이 켜지므로 환경 변수를 줄 길이 없다.
let fileClient; // undefined: 아직 안 읽음 · null: 없음
function oauthClient() {
  const id = process.env.GOOGLE_OAUTH_CLIENT_ID || "";
  const secret = process.env.GOOGLE_OAUTH_CLIENT_SECRET || "";
  if (id && secret) return { id, secret };
  if (fileClient === undefined) {
    fileClient = null;
    try {
      const g = (JSON.parse(require("fs").readFileSync(require("path").join(__dirname, "..", "..", "oauth.local.json"), "utf8")) || {}).google || {};
      if (g.clientId && g.clientSecret) fileClient = { id: String(g.clientId).trim(), secret: String(g.clientSecret).trim() };
    } catch {
      /* 파일이 없거나 읽을 수 없다 — Google 연결 단추가 보이지 않을 뿐이다 */
    }
  }
  return fileClient;
}

// access token 은 1시간짜리 — 연결별로 잠깐 기억해 두고 만료 전에 새로 받는다
const tokenCache = createCache(50 * 60 * 1000, 200);

async function accessToken(ctx) {
  const key = `${ctx.integration.id || "draft"}:${String(ctx.secrets.refreshToken || "").slice(-12)}`;
  const hit = tokenCache.get(key);
  if (hit) return hit;
  const client = oauthClient();
  if (!client) throw new ConnectorError("Google 연결이 아직 준비되지 않았어요. (서버에 Google OAuth 앱 정보가 없어요)", { status: 503 });
  if (!ctx.secrets.refreshToken) throw new ConnectorError("Google 에 다시 로그인해 주세요. 설정 > 업무 도구에서 다시 연결할 수 있어요.", { status: 401 });
  let data;
  try {
    ({ data } = await callJson(TOKEN_URL, {
      method: "POST",
      form: { client_id: client.id, client_secret: client.secret, refresh_token: ctx.secrets.refreshToken, grant_type: "refresh_token" },
      timeoutMs: ctx.timeoutMs,
      label: "Google",
      action: "sign-in",
    }));
  } catch (err) {
    // invalid_grant: 사용자가 Google 계정에서 접근 권한을 끊었거나 토큰이 만료됨
    if (/invalid_grant/.test(err.message || "")) throw new ConnectorError("Google 연결이 끊어졌어요. 설정 > 업무 도구에서 다시 연결해 주세요.", { status: 401 });
    throw err;
  }
  if (!data || !data.access_token) throw new ConnectorError("Google 에서 로그인 정보를 받지 못했어요.");
  tokenCache.set(key, data.access_token);
  return data.access_token;
}

async function google(ctx, url, { method = "GET", query, body, action = "request" } = {}) {
  const token = await accessToken(ctx);
  const { data } = await callJson(url, { method, query, body, headers: { Authorization: `Bearer ${token}` }, timeoutMs: ctx.timeoutMs, label: "Google", action });
  return data || {};
}

// ---------- Gmail ----------
function header(message, name) {
  const headers = (message.payload && message.payload.headers) || [];
  const hit = headers.find((h) => String(h.name).toLowerCase() === name);
  return hit ? String(hit.value) : "";
}

function decodeBody(data) {
  return data ? Buffer.from(String(data), "base64url").toString("utf8") : "";
}

// 본문: text/plain 을 먼저, 없으면 text/html 을 글자로 바꿔서
function bodyText(payload) {
  const found = { plain: "", html: "" };
  (function walk(part) {
    if (!part) return;
    const data = part.body && part.body.data;
    if (part.mimeType === "text/plain" && data && !found.plain) found.plain = decodeBody(data);
    else if (part.mimeType === "text/html" && data && !found.html) found.html = decodeBody(data);
    for (const child of part.parts || []) walk(child);
  })(payload);
  return found.plain || (found.html ? htmlToText(found.html, 8000) : "");
}

function summary(message) {
  return {
    id: message.id,
    from: header(message, "from"),
    to: header(message, "to") || undefined,
    subject: header(message, "subject") || "(제목 없음)",
    date: header(message, "date"),
    snippet: clip(message.snippet || "", 200),
    unread: (message.labelIds || []).includes("UNREAD"),
  };
}

async function searchMail(ctx, args) {
  const limit = limitArg(args.limit, 10, 20);
  // unread · days · from 은 Gmail 검색 문법으로 바꿔 붙인다
  const extra = [];
  if (args.unread === true) extra.push("is:unread");
  if (Number(args.days) > 0) extra.push(`newer_than:${Math.min(365, Math.floor(Number(args.days)))}d`);
  if (args.from) extra.push(`from:${String(args.from).replace(/[\s"()]/g, "").slice(0, 80)}`);
  const q = clip([args.query || "", ...extra].join(" ").trim(), 300);
  const list = await google(ctx, `${GMAIL_BASE}/gmail/v1/users/me/messages`, { query: { q, maxResults: limit }, action: "mail search" });
  const ids = (list.messages || []).map((m) => m.id).slice(0, limit);
  const messages = await Promise.all(
    ids.map((id) => google(ctx, `${GMAIL_BASE}/gmail/v1/users/me/messages/${encodeURIComponent(id)}`, { query: { format: "metadata", metadataHeaders: ["From", "To", "Subject", "Date"] }, action: "mail read" }))
  );
  return { count: messages.length, messages: messages.map(summary) };
}

async function readMail(ctx, args) {
  const id = String(args.id || "").trim();
  if (!/^[A-Za-z0-9_-]{6,64}$/.test(id)) throw new ConnectorError("메일 ID 가 올바르지 않아요. 먼저 메일을 찾아 주세요.");
  const message = await google(ctx, `${GMAIL_BASE}/gmail/v1/users/me/messages/${id}`, { query: { format: "full" }, action: "mail read" });
  return { ...summary(message), body: clip(bodyText(message.payload), 6000) };
}

// ------------------------------------------
// 훑어보기 (챙김 장부 — agent/ledger.js) — 받은편지함과 보낸편지함의 최근 메일을 한 번에 읽는다. 답하는 AI 에게 주는 도구가 아니다 (internal).
//   모양은 범용 메일(connectors/mail.js 의 scanMail)과 같다.
// ------------------------------------------
const ROBOT_SENDER = /^(no-?reply|noreply|do-?not-?reply|donotreply|mailer-daemon|postmaster|notifications?|newsletter|news|bounces?|alert|alerts)([+._-]|$)/i;
const BULK_LABELS = ["CATEGORY_PROMOTIONS", "CATEGORY_SOCIAL", "CATEGORY_FORUMS", "SPAM"];

function parseAddresses(value) {
  return String(value || "")
    .split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/)
    .map((part) => {
      const m = part.match(/^\s*"?([^"<]*)"?\s*<([^>]+)>\s*$/);
      const address = (m ? m[2] : part).trim().toLowerCase();
      return EMAIL_RE.test(address) ? { name: m ? m[1].trim() : "", address } : null;
    })
    .filter(Boolean);
}

function countFiles(part) {
  if (!part) return 0;
  return (part.filename ? 1 : 0) + (part.parts || []).reduce((n, child) => n + countFiles(child), 0);
}

function scanShape(message) {
  const from = parseAddresses(header(message, "from"))[0] || { name: "", address: "" };
  const to = parseAddresses(header(message, "to"));
  const labels = message.labelIds || [];
  const auto = header(message, "auto-submitted").trim().toLowerCase();
  const bulk =
    Boolean(header(message, "list-unsubscribe") || header(message, "list-id")) ||
    /^(bulk|list|junk)$/i.test(header(message, "precedence").trim()) ||
    Boolean(auto && auto !== "no") ||
    labels.some((l) => BULK_LABELS.includes(l)) ||
    ROBOT_SENDER.test(from.address.split("@")[0]);
  const date = Number(message.internalDate) ? new Date(Number(message.internalDate)).toISOString() : "";
  return {
    id: message.id,
    messageId: header(message, "message-id"),
    inReplyTo: header(message, "in-reply-to"),
    references: header(message, "references").split(/\s+/).filter(Boolean).slice(0, 30),
    from,
    to: to.map((a) => a.address),
    cc: parseAddresses(header(message, "cc")).map((a) => a.address),
    toNames: to.map((a) => a.name || a.address),
    subject: header(message, "subject") || "(제목 없음)",
    date,
    bulk,
    attachments: countFiles(message.payload),
    text: clip(bodyText(message.payload).trim(), 3000),
  };
}

async function scanBox(ctx, q, limit) {
  const list = await google(ctx, `${GMAIL_BASE}/gmail/v1/users/me/messages`, { query: { q, maxResults: limit }, action: "mail scan" });
  const ids = (list.messages || []).map((m) => m.id).slice(0, limit);
  const out = [];
  // 한꺼번에 많이 부르면 Google 이 막는다 — 여덟 통씩
  for (let i = 0; i < ids.length; i += 8) {
    const batch = await Promise.all(ids.slice(i, i + 8).map((id) => google(ctx, `${GMAIL_BASE}/gmail/v1/users/me/messages/${encodeURIComponent(id)}`, { query: { format: "full" }, action: "mail scan" })));
    out.push(...batch.map(scanShape));
  }
  return out;
}

async function scanMail(ctx, args) {
  const days = limitArg(args.days, 14, 45);
  const limit = limitArg(args.limit, 60, 120);
  const inbox = await scanBox(ctx, `in:inbox newer_than:${days}d`, limit);
  const sent = await scanBox(ctx, `in:sent newer_than:${days}d`, limit);
  return { address: String((ctx.config && ctx.config.email) || "").toLowerCase(), searchedDays: days, inbox, sent };
}

function addressList(value, label) {
  const items = (Array.isArray(value) ? value : String(value || "").split(/[,;\s]+/)).map((v) => String(v).trim()).filter(Boolean);
  if (!items.length) throw new ConnectorError(`${label} 주소를 알려 주세요.`);
  if (items.length > 20) throw new ConnectorError(`${label}은 한 번에 20명까지예요.`);
  for (const a of items) if (!EMAIL_RE.test(a)) throw new ConnectorError(`'${clip(a, 60)}' 은(는) 메일 주소가 아니에요.`);
  return items;
}

// RFC 5322 메시지 만들기. 헤더에 줄바꿈이 끼어들면 다른 헤더(Bcc 등)를 몰래 넣을 수 있으므로
// 주소는 형식 검사로, 제목은 base64 로 감싸서 막는다
function buildRawMessage({ from, to, cc, subject, text }) {
  const subjectLine = `=?UTF-8?B?${Buffer.from(String(subject || "").replace(/[\r\n]+/g, " ").slice(0, 300), "utf8").toString("base64")}?=`;
  const lines = [`From: ${from}`, `To: ${to.join(", ")}`];
  if (cc && cc.length) lines.push(`Cc: ${cc.join(", ")}`);
  lines.push(`Subject: ${subjectLine}`, "MIME-Version: 1.0", "Content-Type: text/plain; charset=UTF-8", "Content-Transfer-Encoding: base64", "");
  lines.push(Buffer.from(String(text || ""), "utf8").toString("base64").replace(/(.{76})/g, "$1\r\n"));
  return Buffer.from(lines.join("\r\n"), "utf8").toString("base64url");
}

async function sendMail(ctx, args) {
  const to = addressList(args.to, "받는 사람");
  const cc = args.cc ? addressList(args.cc, "참조") : [];
  const subject = String(args.subject || "").trim();
  const text = String(args.body || "");
  if (!subject) throw new ConnectorError("제목을 알려 주세요.");
  if (!text.trim()) throw new ConnectorError("보낼 내용을 알려 주세요.");
  if (text.length > 20000) throw new ConnectorError("내용이 너무 길어요. (2만 자까지)");
  const from = ctx.config.email;
  if (!EMAIL_RE.test(String(from || ""))) throw new ConnectorError("이 연결의 메일 주소를 알 수 없어요. 다시 연결해 주세요.");
  const sent = await google(ctx, `${GMAIL_BASE}/gmail/v1/users/me/messages/send`, { method: "POST", body: { raw: buildRawMessage({ from, to, cc, subject, text }) }, action: "mail send" });
  return { sent: true, id: sent.id, to, subject };
}

// ---------- 캘린더 ----------
async function listEvents(ctx, args) {
  const days = limitArg(args.days, 1, 31);
  const start = args.from && !Number.isNaN(Date.parse(args.from)) ? new Date(args.from) : new Date();
  if (!args.from) start.setHours(0, 0, 0, 0);
  const end = new Date(start.getTime() + days * 24 * 60 * 60 * 1000);
  const data = await google(ctx, `${API_BASE}/calendar/v3/calendars/primary/events`, {
    query: { timeMin: start.toISOString(), timeMax: end.toISOString(), singleEvents: true, orderBy: "startTime", maxResults: limitArg(args.limit, 20, 50) },
    action: "calendar",
  });
  return {
    from: start.toISOString(),
    to: end.toISOString(),
    events: (data.items || []).map((e) => ({
      title: e.summary || "(제목 없음)",
      start: (e.start && (e.start.dateTime || e.start.date)) || "",
      end: (e.end && (e.end.dateTime || e.end.date)) || "",
      allDay: Boolean(e.start && e.start.date),
      location: e.location || undefined,
      attendees: (e.attendees || []).slice(0, 10).map((a) => a.displayName || a.email),
    })),
  };
}

async function test(ctx) {
  const started = Date.now();
  const profile = await google(ctx, `${GMAIL_BASE}/gmail/v1/users/me/profile`, { action: "profile" });
  return { summary: `${profile.emailAddress} 계정으로 연결됨`, latencyMs: Date.now() - started };
}

module.exports = {
  type: "google",
  label: "Google (Gmail · 캘린더)",
  category: "메일 · 일정",
  icon: "✉️",
  description: "내 Gmail 과 Google 캘린더. Google 로 로그인하면 연결돼요.",
  docsHint: "쉬운 설정 > 업무 도구의 “Google 로 로그인” 으로 연결하세요. 주소나 토큰을 손으로 넣을 필요가 없어요.",
  // 데이터가 Google 서버에 있고, 요청이 사무실 밖으로 나간다
  leavesOffice: true,
  oauth: { scopes: SCOPES, tokenUrl: TOKEN_URL, client: oauthClient },
  // 한 사람의 것이다 — 관리자도 남의 연결을 고치거나 시험해 볼 수 없다 (integrations/index.js 의 ownerOnly)
  personal: true,
  ownerOf: (integration) => (integration.config && integration.config.ownerUsername) || null,
  // 연결한 본인만 쓴다 — 한 사람의 편지함이다
  allowedFor(integration, _action, user) {
    const owner = integration.config && integration.config.ownerUsername;
    return Boolean(owner && user && user.username === owner);
  },
  fields: [
    { key: "email", label: "Google 계정", type: "text", required: true, help: "Google 로 로그인하면 정해져요." },
    { key: "ownerUsername", label: "이 메일함의 주인 (해곰 사용자)", type: "text", required: true, advanced: true, help: "이 사람만 이 연결을 쓸 수 있어요." },
    { key: "refreshToken", label: "로그인 토큰", type: "secret", required: true, advanced: true, help: "“Google 로 로그인” 할 때 정해져요. 비워 두면 지금 것을 그대로 써요." },
  ],
  test,
  actions: [
    {
      name: "search_mail",
      label: "메일 찾기",
      risk: "read",
      description: "본인의 Gmail 을 검색한다. query 에 Gmail 검색 문법을 쓴다 (from:, to:, subject:, is:unread, newer_than:7d, has:attachment). 보낸 사람, 제목, 날짜, 미리 보기를 돌려준다.",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string", description: "Gmail search query, e.g. 'is:unread newer_than:3d' or 'from:kim 견적서'" },
          // 메일 주소로 연결한 메일(connectors/mail.js)과 같은 말 — 일반 업무 flow 가 어느 연결이든 같은 말로 부른다
          from: { type: "string", description: "보낸 사람의 이름이나 주소 일부 (선택)" },
          unread: { type: "boolean", description: "안 읽은 메일만 (선택)" },
          days: { type: "integer", description: "최근 며칠 안에서 찾을지 (선택)" },
          limit: { type: "integer", description: "최대 메일 수 (기본 10, 최대 20)" },
        },
      },
      run: searchMail,
    },
    {
      name: "read_mail",
      label: "메일 읽기",
      risk: "read",
      description: "메일 하나를 id 로 전체 읽는다 (id 는 search_mail 결과).",
      parameters: { type: "object", properties: { id: { type: "string", description: "search_mail 에서 받은 메일 id" } }, required: ["id"] },
      run: readMail,
    },
    {
      name: "send_mail",
      label: "메일 보내기",
      risk: "write",
      description: "본인의 Gmail 주소로 메일을 보낸다. 항상 먼저 본인에게 확인을 받는다.",
      parameters: {
        type: "object",
        properties: {
          to: { type: "string", description: "받는 사람 이메일 주소 (여러 명은 쉼표로 구분)" },
          cc: { type: "string", description: "참조 주소 (쉼표로 구분, 선택)" },
          subject: { type: "string", description: "제목" },
          body: { type: "string", description: "본문 (일반 글)" },
        },
        required: ["to", "subject", "body"],
      },
      run: sendMail,
    },
    {
      name: "scan_mail",
      label: "메일 훑어보기 (챙김 장부)",
      risk: "read",
      // 답하는 AI 에게는 주지 않는다 — 해곰이 챙김 장부를 채울 때만 코드가 부른다 (agent/ledger.js)
      internal: true,
      description: "받은편지함과 보낸편지함의 최근 메일을 한 번에 읽는다. 챙김 장부가 답장 빠뜨린 메일 · 지키지 않은 약속 · 만기를 찾을 때 쓴다.",
      parameters: { type: "object", properties: { days: { type: "integer", description: "최근 며칠 (기본 14, 최대 45)" }, limit: { type: "integer", description: "편지함마다 최대 메일 수 (기본 60, 최대 120)" } } },
      run: scanMail,
    },
    {
      name: "list_events",
      label: "일정 보기",
      risk: "read",
      description: "본인의 기본 Google 캘린더 일정을 보여 준다. 기본은 오늘.",
      parameters: {
        type: "object",
        properties: {
          from: { type: "string", description: "시작 일시 (ISO 8601). 기본: 오늘 0시" },
          days: { type: "integer", description: "며칠 치를 볼지 (기본 1, 최대 31)" },
          limit: { type: "integer", description: "최대 일정 수 (기본 20)" },
        },
      },
      run: listEvents,
    },
  ],
  _internals: { buildRawMessage, bodyText, addressList, tokenCache },
};
