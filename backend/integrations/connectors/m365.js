// ==========================================
// Microsoft 365 커넥터 — Microsoft Graph, 앱 전용(client credentials) 인증
// 필요한 애플리케이션 권한(관리자 동의): User.Read.All, Calendars.ReadWrite, Mail.Send
//   (선택) Organization.Read.All — 연결 테스트에서 테넌트 이름 표시
// 메일·일정은 "요청한 임직원 본인의 사서함" 으로 처리한다 (/users/{email}/…)
// Exchange 애플리케이션 액세스 정책으로 접근 가능한 사서함을 제한할 것을 권장
// ==========================================
const crypto = require("crypto");
const { ConnectorError, callJson, clip } = require("../http");
const { requireEmail, limitArg } = require("./common");

const DEFAULT_GRAPH = "https://graph.microsoft.com";
const tokens = new Map(); // integrationId|clientId|secretHash → { token, expires }

async function accessToken(ctx) {
  const hash = crypto.createHash("sha256").update(ctx.secrets.clientSecret || "").digest("hex").slice(0, 16);
  const key = `${ctx.integration.id}|${ctx.config.clientId}|${ctx.config.tenantId}|${hash}`;
  const cached = tokens.get(key);
  if (cached && cached.expires > Date.now() + 60 * 1000) return cached.token;

  const authority = ctx.config.authorityUrl || "https://login.microsoftonline.com";
  const { data } = await callJson(`${authority.replace(/\/+$/, "")}/${encodeURIComponent(ctx.config.tenantId)}/oauth2/v2.0/token`, {
    method: "POST",
    form: {
      grant_type: "client_credentials",
      client_id: ctx.config.clientId,
      client_secret: ctx.secrets.clientSecret,
      scope: `${String(ctx.config.graphUrl || DEFAULT_GRAPH).replace(/\/+$/, "")}/.default`,
    },
    timeoutMs: ctx.timeoutMs,
    label: "Microsoft Entra ID",
    action: "sign-in",
  });
  tokens.set(key, { token: data.access_token, expires: Date.now() + (Number(data.expires_in) || 3600) * 1000 });
  return data.access_token;
}

async function graph(ctx, path, { method = "GET", query, body, headers = {}, action, okStatuses } = {}) {
  const token = await accessToken(ctx);
  const graphBase = String(ctx.config.graphUrl || DEFAULT_GRAPH).replace(/\/+$/, "");
  const { data } = await callJson(`${graphBase}/v1.0${path}`, {
    method,
    query,
    body,
    headers: { Authorization: `Bearer ${token}`, ...headers },
    timeoutMs: ctx.timeoutMs,
    label: ctx.integration.name || "Microsoft 365",
    action: action || "request",
    okStatuses,
  });
  return data;
}

function timeZone(ctx) {
  return ctx.config.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
}

// "2026-09-12T14:00" 형식 (시간대는 연결 설정의 시간대)
function localDateTime(value, label) {
  const s = String(value || "").trim();
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/.test(s)) {
    throw new ConnectorError(`${label} 은(는) 2026-09-12T14:00 같은 형식이어야 해요 (현지 시각, 시간대 없이).`);
  }
  return s.length === 16 ? `${s}:00` : s;
}

function emails(list, label, max) {
  const values = (Array.isArray(list) ? list : String(list || "").split(/[,;\s]+/)).map((v) => String(v).trim()).filter(Boolean);
  const invalid = values.filter((v) => !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v));
  if (invalid.length) throw new ConnectorError(`${label}: ${invalid.join(", ")} ${invalid.length === 1 ? "is not an email address" : "are not email addresses"}.`);
  if (values.length > max) throw new ConnectorError(`${label}: 최대 ${max}명까지 돼요.`);
  return values;
}

// ---------- 도구 ----------
async function findPerson(ctx, args) {
  const text = String(args.query || "").replace(/["\\]/g, " ").trim();
  if (text.length < 2) throw new ConnectorError("이름이나 이메일을 두 글자 이상 알려 주세요.");
  const data = await graph(ctx, "/users", {
    query: {
      $search: `"displayName:${text}" OR "mail:${text}"`,
      $select: "displayName,mail,jobTitle,department,officeLocation,businessPhones,mobilePhone",
      $top: limitArg(args.limit, 5, 10),
    },
    headers: { ConsistencyLevel: "eventual" },
    action: "people search",
  });
  return {
    people: (data.value || []).map((u) => ({
      name: u.displayName,
      email: u.mail,
      title: u.jobTitle,
      department: u.department,
      office: u.officeLocation,
      phone: (u.businessPhones && u.businessPhones[0]) || u.mobilePhone || undefined,
    })),
  };
}

async function getAvailability(ctx, args) {
  const me = requireEmail(ctx.user);
  const people = emails(args.emails, "People", 20);
  if (!people.length) throw new ConnectorError("이메일 주소를 하나 이상 알려 주세요.");
  const tz = timeZone(ctx);
  const data = await graph(ctx, `/users/${encodeURIComponent(me)}/calendar/getSchedule`, {
    method: "POST",
    headers: { Prefer: `outlook.timezone="${tz}"` },
    body: {
      schedules: people,
      startTime: { dateTime: localDateTime(args.start, "Start"), timeZone: tz },
      endTime: { dateTime: localDateTime(args.end, "End"), timeZone: tz },
      availabilityViewInterval: 30,
    },
    action: "availability lookup",
  });
  return {
    timeZone: tz,
    schedules: (data.value || []).map((s) => ({
      email: s.scheduleId,
      error: s.error ? s.error.message : undefined,
      busy: (s.scheduleItems || [])
        .filter((i) => i.status !== "free")
        .map((i) => ({ status: i.status, start: i.start && i.start.dateTime, end: i.end && i.end.dateTime })),
    })),
  };
}

async function myEvents(ctx, args) {
  const me = requireEmail(ctx.user);
  const days = limitArg(args.days, 1, 14);
  const tz = timeZone(ctx);
  const start = new Date();
  const end = new Date(start.getTime() + days * 24 * 3600 * 1000);
  const data = await graph(ctx, `/users/${encodeURIComponent(me)}/calendarView`, {
    query: {
      startDateTime: start.toISOString(),
      endDateTime: end.toISOString(),
      $select: "subject,start,end,location,organizer,isOnlineMeeting,onlineMeeting,webLink",
      $orderby: "start/dateTime",
      $top: 30,
    },
    headers: { Prefer: `outlook.timezone="${tz}"` },
    action: "calendar lookup",
  });
  return {
    timeZone: tz,
    events: (data.value || []).map((e) => ({
      subject: e.subject,
      start: e.start && e.start.dateTime,
      end: e.end && e.end.dateTime,
      location: (e.location && e.location.displayName) || undefined,
      organizer: e.organizer && e.organizer.emailAddress && e.organizer.emailAddress.name,
      joinUrl: (e.onlineMeeting && e.onlineMeeting.joinUrl) || undefined,
      url: e.webLink,
    })),
  };
}

async function sendMail(ctx, args) {
  const me = requireEmail(ctx.user);
  const to = emails(args.to, "To", 20);
  const cc = emails(args.cc || [], "Cc", 20);
  if (!to.length) throw new ConnectorError("받는 사람을 한 명 이상 알려 주세요.");
  await graph(ctx, `/users/${encodeURIComponent(me)}/sendMail`, {
    method: "POST",
    body: {
      message: {
        subject: clip(args.subject, 250),
        body: { contentType: "Text", content: clip(args.body, 20000) },
        toRecipients: to.map((address) => ({ emailAddress: { address } })),
        ccRecipients: cc.map((address) => ({ emailAddress: { address } })),
      },
      saveToSentItems: true,
    },
    action: "send mail",
    okStatuses: [202],
  });
  return { sent: true, from: me, to, cc: cc.length ? cc : undefined };
}

async function createEvent(ctx, args) {
  const me = requireEmail(ctx.user);
  const attendees = emails(args.attendees || [], "Attendees", 50);
  const tz = timeZone(ctx);
  const body = {
    subject: clip(args.subject, 250),
    start: { dateTime: localDateTime(args.start, "Start"), timeZone: tz },
    end: { dateTime: localDateTime(args.end, "End"), timeZone: tz },
    attendees: attendees.map((address) => ({ emailAddress: { address }, type: "required" })),
  };
  if (args.body) body.body = { contentType: "Text", content: clip(args.body, 8000) };
  if (args.location) body.location = { displayName: clip(args.location, 200) };
  if (args.online !== false) {
    body.isOnlineMeeting = true;
    body.onlineMeetingProvider = "teamsForBusiness";
  }
  const data = await graph(ctx, `/users/${encodeURIComponent(me)}/events`, { method: "POST", body, action: "event creation", okStatuses: [201] });
  return {
    created: true,
    subject: data.subject,
    start: data.start && data.start.dateTime,
    end: data.end && data.end.dateTime,
    timeZone: tz,
    joinUrl: (data.onlineMeeting && data.onlineMeeting.joinUrl) || undefined,
    url: data.webLink,
  };
}

async function test(ctx) {
  const started = Date.now();
  tokens.clear();
  await accessToken(ctx);
  try {
    const data = await graph(ctx, "/organization", { query: { $select: "displayName" }, action: "tenant lookup" });
    const org = data.value && data.value[0] && data.value[0].displayName;
    return { summary: `${org || "your tenant"} 에 연결됨`, latencyMs: Date.now() - started };
  } catch (err) {
    if (err.status === 403) {
      return { summary: "로그인됨 (테넌트 이름을 보려면 Organization.Read.All 권한을 주세요)", latencyMs: Date.now() - started };
    }
    throw err;
  }
}

const DATETIME = (label) => ({ type: "string", description: `${label} (현지 시각, YYYY-MM-DDTHH:mm 형식)` });

module.exports = {
  type: "m365",
  label: "Microsoft 365",
  category: "메일 · 일정",
  icon: "🗓️",
  description: "Microsoft Graph 로 주소록, 일정, 회의, 메일을 써요.",
  docsHint:
    "Microsoft Entra ID 에 앱을 등록하고 애플리케이션 권한 User.Read.All, Calendars.ReadWrite, Mail.Send 를 주세요 (관리자 동의 필요). 메일함 접근은 Exchange 애플리케이션 액세스 정책으로 제한하세요.",
  fields: [
    { key: "tenantId", label: "디렉터리(테넌트) ID", type: "text", required: true, placeholder: "00000000-0000-0000-0000-000000000000" },
    { key: "clientId", label: "애플리케이션(클라이언트) ID", type: "text", required: true, placeholder: "00000000-0000-0000-0000-000000000000" },
    { key: "clientSecret", label: "클라이언트 비밀 값", type: "secret", required: true, help: "비밀의 “값” 이에요 (비밀 ID 가 아니에요)." },
    {
      key: "timeZone",
      label: "시간대",
      type: "text",
      placeholder: Intl.DateTimeFormat().resolvedOptions().timeZone || "Asia/Seoul",
      help: "회의 시간에 쓰는 IANA 또는 Windows 시간대. 기본은 서버의 시간대.",
    },
    { key: "authorityUrl", label: "로그인 주소", type: "url", default: "https://login.microsoftonline.com", advanced: true, help: "국가별 클라우드일 때만 바꾸세요. 예: https://login.microsoftonline.us." },
    { key: "graphUrl", label: "Microsoft Graph 주소", type: "url", default: DEFAULT_GRAPH, advanced: true, help: "국가별 클라우드일 때만 바꾸세요. 예: https://graph.microsoft.us." },
  ],
  test,
  actions: [
    {
      name: "find_person",
      label: "동료 찾기",
      risk: "read",
      description: "회사 주소록에서 이름이나 이메일로 찾는다: 직함, 부서, 사무실, 전화번호.",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string", description: "이름 또는 이메일" },
          limit: { type: "integer", description: "최대 인원 (기본 5)" },
        },
        required: ["query"],
      },
      run: findPerson,
    },
    {
      name: "get_availability",
      label: "일정 비는 시간 확인",
      risk: "read",
      description: "두 시각 사이에 동료가 바쁜지 비어 있는지 확인한다 (바쁨/한가함만, 회의 내용은 없음).",
      parameters: {
        type: "object",
        properties: {
          emails: { type: "array", items: { type: "string" }, description: "이메일 주소 (필요하면 현재 사용자 포함)" },
          start: DATETIME("Start"),
          end: DATETIME("End"),
        },
        required: ["emails", "start", "end"],
      },
      run: getAvailability,
    },
    {
      name: "my_events",
      label: "내 회의 보기",
      risk: "read",
      description: "현재 사용자의 다가오는 일정을 보여 준다.",
      parameters: { type: "object", properties: { days: { type: "integer", description: "며칠 앞까지 볼지 (1-14, 기본 1)" } } },
      run: myEvents,
    },
    {
      name: "send_mail",
      label: "메일 보내기",
      risk: "write",
      description: "현재 사용자의 메일함에서 메일을 보낸다. 먼저 사용자와 내용을 다듬는다.",
      parameters: {
        type: "object",
        properties: {
          to: { type: "array", items: { type: "string" }, description: "받는 사람 이메일 주소" },
          cc: { type: "array", items: { type: "string" }, description: "참조 주소 (선택)" },
          subject: { type: "string", description: "제목" },
          body: { type: "string", description: "본문 (일반 글)" },
        },
        required: ["to", "subject", "body"],
      },
      summarize: (args) => `Send “${clip(args.subject, 60)}” to ${[].concat(args.to || []).join(", ")}`,
      run: sendMail,
    },
    {
      name: "create_event",
      label: "회의 잡기",
      risk: "write",
      description: "현재 사용자의 캘린더에 회의를 만들고 참석자를 초대한다 (기본으로 Teams 링크 포함).",
      parameters: {
        type: "object",
        properties: {
          subject: { type: "string", description: "회의 제목" },
          start: DATETIME("Start"),
          end: DATETIME("End"),
          attendees: { type: "array", items: { type: "string" }, description: "참석자 이메일 주소" },
          body: { type: "string", description: "안건 (선택)" },
          location: { type: "string", description: "회의실이나 장소 (선택)" },
          online: { type: "boolean", description: "Teams 회의 링크 추가 (기본 true)" },
        },
        required: ["subject", "start", "end"],
      },
      summarize: (args) => `Schedule “${clip(args.subject, 60)}” at ${String(args.start || "").replace("T", " ")}`,
      run: createEvent,
    },
  ],
};
