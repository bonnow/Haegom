// ==========================================
// 메일 (범용) — IMAP 으로 찾고 읽고, SMTP 로 보낸다
//   네이버 · 다음 · 카카오 · Gmail(앱 비밀번호) · 네이버웍스 · 회사 메일처럼 "Google 로 로그인" 이 안 되는 곳을 한 가지 방식으로 덮는다.
//   연결은 내 계정 화면에서 본인이 한다 (easy/mail.js): 서비스를 고르고 메일 주소와 비밀번호를 넣으면 서버 주소는 여기 표에서 채운다.
//   한 사람의 편지함이다 — 본인만 쓰고, 관리자도 고치거나 시험해 볼 수 없다 (personal).
//   일정은 여기 없다: IMAP/SMTP 는 메일만 다루는 약속이다.
// ==========================================
const { ConnectorError, clip } = require("../http");
const { limitArg } = require("./common");
const outbound = require("../../security/outbound");

const EMAIL_RE = /^[^\s@<>,;"]+@[^\s@<>,;"]+\.[^\s@<>,;"]+$/;
const HOST_RE = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;
const IMAP_PORTS = [993];
const SMTP_PORTS = [465, 587];
const TIMEOUT_MS = 20 * 1000;
// 한 번에 훑어보는 최근 메일 수 — 찾기는 서버 검색과 "최근 것 훑기" 를 같이 쓴다 (한글 검색이 약한 서버가 있다)
const SCAN_RECENT = 200;

/**
 * 고를 수 있는 서비스. 주소는 각 서비스의 도움말에서 확인한 것만 넣는다 (확인 못 한 곳은 "직접 입력").
 *   steps — 연결 전에 그 서비스에서 해 둘 일. passwordLabel — 무엇을 넣어야 하는지 (평소 비밀번호가 아닌 곳이 많다).
 */
const PROVIDERS = [
  {
    id: "naver",
    name: "네이버 메일",
    domains: ["naver.com"],
    imap: { host: "imap.naver.com", port: 993 },
    // 네이버 안내: SMTP 는 587 (TLS)
    smtp: { host: "smtp.naver.com", port: 587 },
    // 네이버 캘린더 — 같은 애플리케이션 비밀번호로 열린다. 아이디는 메일 주소의 앞부분
    caldav: { url: "https://caldav.calendar.naver.com", user: "id" },
    // 네이버는 바깥 프로그램에 평소 비밀번호를 받지 않는다 — 2단계 인증을 켜고 애플리케이션 비밀번호를 만들어야 한다 (2026-12 네이버 메일 설정 화면)
    passwordLabel: "애플리케이션 비밀번호 (평소 네이버 비밀번호가 아니에요)",
    steps: [
      "네이버 메일 › 환경설정 › POP3/IMAP 설정 › IMAP/SMTP 설정에서 “사용함” 을 고르고 저장해요.",
      "네이버 내정보 › 보안설정에서 2단계 인증을 켜요.",
      "같은 화면의 2단계 인증 관리 › 애플리케이션 비밀번호에서 새 비밀번호를 만들어, 그 비밀번호를 아래에 넣어요.",
    ],
  },
  {
    id: "gmail",
    name: "Gmail (앱 비밀번호)",
    domains: ["gmail.com", "googlemail.com"],
    imap: { host: "imap.gmail.com", port: 993 },
    smtp: { host: "smtp.gmail.com", port: 465 },
    passwordLabel: "앱 비밀번호 16자리 (평소 Google 비밀번호가 아니에요)",
    steps: ["Google 계정 › 보안에서 2단계 인증을 켜요.", "myaccount.google.com/apppasswords 에서 앱 비밀번호를 만들어 16자리를 그대로 넣어요."],
  },
  {
    id: "daum",
    name: "다음 메일",
    domains: ["daum.net", "hanmail.net"],
    imap: { host: "imap.daum.net", port: 993 },
    smtp: { host: "smtp.daum.net", port: 465 },
    passwordLabel: "다음(카카오) 비밀번호 (2단계 인증을 쓰면 앱 비밀번호)",
    steps: ["다음 메일 › 환경설정 › IMAP/POP3 에서 IMAP 을 “사용” 으로 바꿔요.", "카카오계정 2단계 인증을 쓰고 있으면 카카오계정 › 보안에서 앱 비밀번호를 만들어 넣어요."],
  },
  {
    id: "kakao",
    name: "카카오 메일",
    domains: ["kakao.com"],
    imap: { host: "imap.kakao.com", port: 993 },
    smtp: { host: "smtp.kakao.com", port: 465 },
    passwordLabel: "카카오계정 비밀번호 (2단계 인증을 쓰면 앱 비밀번호)",
    steps: ["카카오메일 › 환경설정 › IMAP/POP3 에서 IMAP 을 “사용” 으로 바꿔요.", "카카오계정 2단계 인증을 쓰고 있으면 카카오계정 › 보안에서 앱 비밀번호를 만들어 넣어요."],
  },
  {
    id: "naverworks",
    name: "네이버웍스",
    domains: [],
    imap: { host: "imap.worksmobile.com", port: 993 },
    smtp: { host: "smtp.worksmobile.com", port: 465 },
    passwordLabel: "외부 앱 비밀번호 (평소 비밀번호가 아니에요)",
    steps: ["네이버웍스 메일 › 환경설정 › 보안 › 외부 앱 비밀번호에서 비밀번호를 만들어요.", "POP3/IMAP 메뉴가 안 보이면 회사 관리자가 꺼 둔 거예요 (Standard 플랜부터 돼요)."],
  },
  {
    id: "custom",
    name: "다른 메일 (직접 입력)",
    domains: [],
    imap: null,
    smtp: null,
    passwordLabel: "메일 비밀번호",
    steps: ["메일 서비스의 도움말에서 “IMAP 서버 주소” 와 “SMTP 서버 주소” 를 찾아 넣어요. 보안 연결(SSL)을 쓰는 곳만 돼요."],
  },
];

function providerOf(id) {
  return PROVIDERS.find((p) => p.id === id) || null;
}

// 메일 주소만 보고 서비스를 짐작한다 (naver.com → 네이버). 모르면 null
function guessProvider(email) {
  const domain = String(email || "").split("@")[1];
  if (!domain) return null;
  return PROVIDERS.find((p) => p.domains.includes(domain.toLowerCase())) || null;
}

// 이 연결로 일정도 볼 수 있나 — 받는 서버 주소로 서비스를 알아본다 (관리자 화면에서 손으로 만든 연결도 되게)
function calendarOf(config) {
  const c = config || {};
  if (c.caldavUrl) return { url: c.caldavUrl, user: c.loginName || c.email };
  const provider = PROVIDERS.find((p) => p.caldav && p.imap && p.imap.host === c.imapHost);
  if (!provider || !c.email) return null;
  return { url: provider.caldav.url, user: c.loginName || (provider.caldav.user === "id" ? String(c.email).split("@")[0] : c.email) };
}

// 시험에서만: 이 PC 의 가짜 서버에 암호화 없이 붙는다. 실제 연결에는 절대 쓰지 않는다
const plainTest = () => process.env.HAEGOM_MAIL_ALLOW_PLAIN === "1";
const isLoopback = (host) => host === "127.0.0.1" || host === "localhost";

/**
 * 서버 주소를 정한다. 서비스를 골랐으면 표의 값, "직접 입력" 이면 넣은 값을 검사해서.
 * @returns {{ imapHost, imapPort, smtpHost, smtpPort }}
 */
function resolveServers(input) {
  const provider = providerOf(input.provider);
  if (!provider) throw new ConnectorError("메일 서비스를 골라 주세요.", { status: 400 });
  if (provider.imap) return { imapHost: provider.imap.host, imapPort: provider.imap.port, smtpHost: provider.smtp.host, smtpPort: provider.smtp.port };
  const host = (value, label) => {
    const v = String(value || "").trim().toLowerCase();
    if (plainTest() && isLoopback(v)) return v;
    if (!HOST_RE.test(v)) throw new ConnectorError(`${label} 주소가 올바르지 않아요. 예: imap.example.com`, { status: 400 });
    return v;
  };
  const port = (value, allowed, label) => {
    const n = Number(value);
    if (plainTest() && Number.isInteger(n) && n > 1023) return n;
    if (!allowed.includes(n)) throw new ConnectorError(`${label} 포트는 ${allowed.join(" 또는 ")} 만 돼요 (보안 연결).`, { status: 400 });
    return n;
  };
  return {
    imapHost: host(input.imapHost, "받는 메일 서버(IMAP)"),
    imapPort: port(input.imapPort || 993, IMAP_PORTS, "IMAP"),
    smtpHost: host(input.smtpHost, "보내는 메일 서버(SMTP)"),
    smtpPort: port(input.smtpPort || 465, SMTP_PORTS, "SMTP"),
  };
}

// 나가는 주소 정책 (security/outbound.js) 을 메일 서버에도 똑같이 적용한다 — 사내망 주소나 막아 둔 곳으로 못 나가게
async function guard(host, port, label) {
  if (plainTest() && isLoopback(host)) return;
  await outbound.check(`https://${host}:${port}`, { label, publicOnly: true });
}

function friendly(err, what) {
  const text = String((err && (err.responseText || err.response || err.message)) || "");
  if (err instanceof ConnectorError || (err && err.name === "OutboundBlockedError")) return err;
  if (err && (err.authenticationFailed || /AUTHENTICATIONFAILED|Invalid credentials|authentication failed|535|Username and Password not accepted|LOGIN failed/i.test(text))) {
    return new ConnectorError("메일 주소나 비밀번호가 맞지 않아요. 앱 비밀번호를 써야 하는 서비스인지, IMAP 사용을 켰는지 확인해 주세요.", { status: 401 });
  }
  if (/ENOTFOUND|EAI_AGAIN/.test(text) || (err && /ENOTFOUND|EAI_AGAIN/.test(err.code || ""))) return new ConnectorError(`${what} 서버를 찾지 못했어요. 주소를 확인해 주세요.`, { status: 502 });
  if (/ETIMEDOUT|timeout|ECONNREFUSED|ECONNRESET/i.test(text) || (err && /ETIMEDOUT|ECONNREFUSED|ECONNRESET/.test(err.code || ""))) return new ConnectorError(`${what} 서버에 연결하지 못했어요. 잠시 뒤에 다시 해 보세요.`, { status: 502 });
  return new ConnectorError(`${what} 서버에서 문제가 생겼어요: ${clip(text, 160)}`, { status: 502 });
}

function account(ctx) {
  const c = ctx.config || {};
  const pass = ctx.secrets && ctx.secrets.password;
  if (!c.email || !c.imapHost || !c.smtpHost || !pass) throw new ConnectorError("메일 연결 정보가 모자라요. 내 계정에서 다시 연결해 주세요.", { status: 401 });
  return { email: c.email, user: c.loginName || c.email, pass, imapHost: c.imapHost, imapPort: Number(c.imapPort) || 993, smtpHost: c.smtpHost, smtpPort: Number(c.smtpPort) || 465 };
}

async function withClient(ctx, fn) {
  const { ImapFlow } = require("imapflow");
  const a = account(ctx);
  await guard(a.imapHost, a.imapPort, "메일 서버");
  const plain = plainTest() && isLoopback(a.imapHost);
  const client = new ImapFlow({
    host: a.imapHost,
    port: a.imapPort,
    secure: !plain,
    auth: { user: a.user, pass: a.pass },
    logger: false,
    socketTimeout: TIMEOUT_MS,
    greetingTimeout: TIMEOUT_MS,
    connectionTimeout: TIMEOUT_MS,
    ...(plain ? { tls: { rejectUnauthorized: false }, disableAutoEnable: true } : {}),
  });
  // 연결이 끊기면 imapflow 가 'error' 를 던진다 — 듣는 곳이 없으면 프로세스가 죽는다
  client.on("error", () => {});
  try {
    await client.connect();
    return await fn(client);
  } catch (err) {
    throw friendly(err, "메일");
  } finally {
    await client.logout().catch(() => {});
  }
}

const withInbox = (ctx, fn) =>
  withClient(ctx, async (client) => {
    const lock = await client.getMailboxLock("INBOX");
    try {
      return await fn(client);
    } finally {
      lock.release();
    }
  });

const addressText = (list) => (list || []).map((a) => (a.name ? `${a.name} <${a.address}>` : a.address)).filter(Boolean).join(", ");

function summaryOf(msg) {
  const env = msg.envelope || {};
  const flags = msg.flags instanceof Set ? msg.flags : new Set(msg.flags || []);
  return {
    id: String(msg.uid),
    from: addressText(env.from),
    to: addressText(env.to),
    subject: env.subject || "(제목 없음)",
    date: env.date ? new Date(env.date).toISOString() : "",
    unread: !flags.has("\\Seen"),
  };
}

// 받은편지함에서 찾는다. 서버에는 날짜 · 안 읽음만 묻고 (어느 서버나 되는 것), 낱말은 여기서 제목 · 보낸 사람 · 받는 사람에 대어 본다.
// 본문까지 찾아 달라는 말(query)은 서버 검색도 같이 시도해서 합친다 — 한글 본문 검색은 서버에 따라 안 될 수 있다.
async function searchMail(ctx, args) {
  const limit = limitArg(args.limit, 10, 20);
  const days = limitArg(args.days, 30, 365);
  const words = String(args.query || "").toLowerCase().split(/\s+/).map((w) => w.trim()).filter(Boolean).slice(0, 6);
  const from = String(args.from || "").toLowerCase().trim();
  const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
  return withInbox(ctx, async (client) => {
    const base = { since, ...(args.unread === true ? { seen: false } : {}) };
    let uids = (await client.search(base, { uid: true })) || [];
    uids = uids.slice(-SCAN_RECENT);
    const hits = new Map();
    if (uids.length) {
      for await (const msg of client.fetch(uids, { uid: true, envelope: true, flags: true }, { uid: true })) {
        const s = summaryOf(msg);
        const hay = `${s.subject} ${s.from} ${s.to}`.toLowerCase();
        if (from && !s.from.toLowerCase().includes(from)) continue;
        if (words.length && !words.every((w) => hay.includes(w))) continue;
        hits.set(s.id, s);
      }
    }
    // 제목 · 주소에서 못 찾았으면 본문까지 서버에 물어본다
    if (words.length && hits.size < limit) {
      try {
        const byBody = ((await client.search({ ...base, body: words.join(" ") }, { uid: true })) || []).slice(-limit);
        const fresh = byBody.filter((uid) => !hits.has(String(uid)));
        if (fresh.length) {
          for await (const msg of client.fetch(fresh, { uid: true, envelope: true, flags: true }, { uid: true })) {
            const s = summaryOf(msg);
            if (from && !s.from.toLowerCase().includes(from)) continue;
            hits.set(s.id, s);
          }
        }
      } catch {
        // 본문 검색을 못 하는 서버 — 제목 · 주소에서 찾은 것만 돌려준다
      }
    }
    const messages = [...hits.values()].sort((a, b) => Number(b.id) - Number(a.id)).slice(0, limit);
    return { count: messages.length, searchedDays: days, messages };
  });
}

async function readMail(ctx, args) {
  const id = String(args.id || "").trim();
  if (!/^\d{1,12}$/.test(id)) throw new ConnectorError("메일 ID 가 올바르지 않아요. 먼저 메일을 찾아 주세요.");
  const { simpleParser } = require("mailparser");
  return withInbox(ctx, async (client) => {
    const msg = await client.fetchOne(id, { uid: true, envelope: true, flags: true, source: { maxLength: 2 * 1024 * 1024 } }, { uid: true });
    if (!msg) throw new ConnectorError("그 메일을 찾지 못했어요. 지워졌거나 다른 편지함으로 옮겨졌을 수 있어요.", { status: 404 });
    const parsed = await simpleParser(msg.source, { skipImageLinks: true, skipTextToHtml: true });
    const attachments = (parsed.attachments || []).slice(0, 10).map((a) => a.filename || "(이름 없는 첨부)");
    return { ...summaryOf(msg), body: clip(String(parsed.text || "").trim(), 6000), ...(attachments.length ? { attachments } : {}) };
  });
}

// ------------------------------------------
// 훑어보기 (챙김 장부 — agent/ledger.js) — 받은편지함과 보낸편지함의 최근 메일을 한 번에 읽는다.
//   답하는 AI 에게 주는 도구가 아니다 (internal). 코드가 정해진 때에 부르고, 읽은 것은 규칙으로만 본다 (agent/ledgerRules.js).
// ------------------------------------------
const SENT_NAMES = /^(sent|sent items|sent messages|sent mail|보낸\s?메일함|보낸\s?편지함|보낸\s?메일)$/i;
const ROBOT_SENDER = /^(no-?reply|noreply|do-?not-?reply|donotreply|mailer-daemon|postmaster|notifications?|newsletter|news|bounces?|alert|alerts)([+._-]|$)/i;

/** 사람이 쓴 메일이 아닌가 (단체 메일 · 자동 알림) — 머리글과 보낸 주소로 본다 */
function looksBulk(headerOf, fromAddress) {
  if (headerOf("list-unsubscribe") || headerOf("list-id")) return true;
  if (/^(bulk|list|junk)$/i.test(headerOf("precedence").trim())) return true;
  const auto = headerOf("auto-submitted").trim().toLowerCase();
  if (auto && auto !== "no") return true;
  return ROBOT_SENDER.test(String(fromAddress || "").split("@")[0]);
}

function countAttachments(node) {
  if (!node) return 0;
  const own = String(node.disposition || "").toLowerCase() === "attachment" ? 1 : 0;
  return own + (node.childNodes || []).reduce((n, child) => n + countAttachments(child), 0);
}

const idList = (value) => (Array.isArray(value) ? value : String(value || "").split(/\s+/)).map((v) => String(v).trim()).filter(Boolean).slice(0, 30);

async function scanShape(msg) {
  const { simpleParser } = require("mailparser");
  const env = msg.envelope || {};
  let parsed = {};
  try {
    parsed = await simpleParser(msg.source, { skipImageLinks: true, skipTextToHtml: true });
  } catch {
    // 잘린 메일은 머리글만으로 본다
  }
  const headerOf = (name) => {
    const v = parsed.headers && parsed.headers.get(name);
    return typeof v === "string" ? v : v && typeof v === "object" ? JSON.stringify(v) : "";
  };
  const addrs = (list) => (list || []).map((a) => String(a.address || "").toLowerCase()).filter(Boolean);
  const from = (env.from && env.from[0]) || {};
  const fromAddress = String(from.address || "").toLowerCase();
  const text = String(parsed.text || "").trim() || (parsed.html ? require("../http").htmlToText(String(parsed.html), 4000) : "");
  return {
    id: String(msg.uid),
    messageId: String(parsed.messageId || env.messageId || ""),
    inReplyTo: String(parsed.inReplyTo || env.inReplyTo || ""),
    references: idList(parsed.references),
    from: { name: String(from.name || ""), address: fromAddress },
    to: addrs(env.to),
    cc: addrs(env.cc),
    toNames: (env.to || []).map((a) => String(a.name || a.address || "")),
    subject: env.subject || "(제목 없음)",
    date: env.date ? new Date(env.date).toISOString() : "",
    bulk: looksBulk(headerOf, fromAddress),
    attachments: Math.max(countAttachments(msg.bodyStructure), (parsed.attachments || []).length),
    text: clip(text, 3000),
  };
}

async function scanBox(client, path, since, limit) {
  const lock = await client.getMailboxLock(path);
  try {
    const uids = ((await client.search({ since }, { uid: true })) || []).slice(-limit);
    const raw = [];
    if (uids.length) {
      for await (const msg of client.fetch(uids, { uid: true, envelope: true, bodyStructure: true, source: { maxLength: 96 * 1024 } }, { uid: true })) raw.push(msg);
    }
    const out = [];
    for (const msg of raw) out.push(await scanShape(msg));
    return out;
  } finally {
    lock.release();
  }
}

async function scanMail(ctx, args) {
  const days = limitArg(args.days, 14, 45);
  const limit = limitArg(args.limit, 60, 120);
  const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
  return withClient(ctx, async (client) => {
    const inbox = await scanBox(client, "INBOX", since, limit);
    let sentPath = null;
    try {
      const boxes = await client.list();
      const hit = boxes.find((b) => b.specialUse === "\\Sent") || boxes.find((b) => SENT_NAMES.test(String(b.name || "")));
      sentPath = hit ? hit.path : null;
    } catch {
      sentPath = null;
    }
    // 보낸편지함을 못 찾으면 sent 는 null — 부르는 쪽은 "답장했는지 알 수 없다" 로 본다 (없는 것과 다르다)
    const sent = sentPath ? await scanBox(client, sentPath, since, limit) : null;
    return { address: account(ctx).email.toLowerCase(), searchedDays: days, inbox, sent };
  });
}

function addressList(value, label) {
  const items = (Array.isArray(value) ? value : String(value || "").split(/[,;\s]+/)).map((v) => String(v).trim()).filter(Boolean);
  if (!items.length) throw new ConnectorError(`${label} 주소를 알려 주세요.`);
  if (items.length > 20) throw new ConnectorError(`${label}은 한 번에 20명까지예요.`);
  for (const a of items) if (!EMAIL_RE.test(a)) throw new ConnectorError(`'${clip(a, 60)}' 은(는) 메일 주소가 아니에요.`);
  return items;
}

function transportOf(ctx) {
  const nodemailer = require("nodemailer");
  const a = account(ctx);
  const plain = plainTest() && isLoopback(a.smtpHost);
  return {
    a,
    transport: nodemailer.createTransport({
      host: a.smtpHost,
      port: a.smtpPort,
      // 465 는 처음부터 암호화, 587 은 STARTTLS — 어느 쪽이든 암호화 없이는 보내지 않는다
      secure: !plain && a.smtpPort === 465,
      requireTLS: !plain && a.smtpPort !== 465,
      ...(plain ? { ignoreTLS: true } : {}),
      auth: { user: a.user, pass: a.pass },
      connectionTimeout: TIMEOUT_MS,
      greetingTimeout: TIMEOUT_MS,
      socketTimeout: TIMEOUT_MS,
      disableFileAccess: true,
      disableUrlAccess: true,
    }),
  };
}

async function sendMail(ctx, args) {
  const to = addressList(args.to, "받는 사람");
  const cc = args.cc ? addressList(args.cc, "참조") : [];
  const subject = String(args.subject || "").replace(/[\r\n]+/g, " ").trim().slice(0, 300);
  const text = String(args.body || "");
  if (!subject) throw new ConnectorError("제목을 알려 주세요.");
  if (!text.trim()) throw new ConnectorError("보낼 내용을 알려 주세요.");
  if (text.length > 20000) throw new ConnectorError("내용이 너무 길어요. (2만 자까지)");
  const { a, transport } = transportOf(ctx);
  await guard(a.smtpHost, a.smtpPort, "메일 서버");
  try {
    const info = await transport.sendMail({ from: a.email, to, ...(cc.length ? { cc } : {}), subject, text });
    return { sent: true, id: info.messageId || "", to, subject };
  } catch (err) {
    throw friendly(err, "보내는 메일");
  } finally {
    transport.close();
  }
}

async function listEvents(ctx, args) {
  const cal = calendarOf(ctx.config);
  const pass = ctx.secrets && ctx.secrets.password;
  if (!cal || !pass) throw new ConnectorError("이 메일 연결로는 일정을 볼 수 없어요.", { status: 400 });
  const days = limitArg(args.days, 1, 31);
  const start = args.from && !Number.isNaN(Date.parse(args.from)) ? new Date(args.from) : new Date();
  // 기본은 "오늘 0시" — 한국 시간 기준
  if (!args.from) start.setTime(Date.parse(`${new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Seoul" }).format(start)}T00:00:00+09:00`));
  const end = new Date(start.getTime() + days * 24 * 60 * 60 * 1000);
  const out = await require("./caldav").listEvents({ ...cal, pass }, { from: start, to: end, limit: limitArg(args.limit, 20, 50) });
  return { from: start.toISOString(), to: end.toISOString(), events: out.events };
}

// 연결 확인 — 받는 쪽에 로그인해 보고, 보내는 쪽도 로그인만 해 본다 (메일을 보내지는 않는다)
async function test(ctx) {
  const started = Date.now();
  await withInbox(ctx, async (client) => client.mailbox && client.mailbox.exists);
  const { a, transport } = transportOf(ctx);
  await guard(a.smtpHost, a.smtpPort, "메일 서버");
  try {
    await transport.verify();
  } catch (err) {
    throw friendly(err, "보내는 메일");
  } finally {
    transport.close();
  }
  return { summary: `${a.email} 로 연결됨`, latencyMs: Date.now() - started };
}

module.exports = {
  type: "mail",
  name: "메일",
  category: "메일 · 일정",
  icon: "✉️",
  description: "네이버 · 다음 · 회사 메일처럼 IMAP/SMTP 로 쓰는 메일. 내 계정에서 본인이 연결해요.",
  docsHint: "내 계정 › 내 메일 · 일정에서 메일 서비스를 고르고 주소와 비밀번호를 넣으면 연결돼요.",
  leavesOffice: true,
  personal: true,
  ownerOf: (integration) => (integration.config && integration.config.ownerUsername) || null,
  allowedFor(integration, action, user) {
    const owner = integration.config && integration.config.ownerUsername;
    if (!(owner && user && user.username === owner)) return false;
    // 일정 보기는 일정을 여는 서비스에 연결했을 때만 내놓는다
    if (action && action.name === "list_events") return Boolean(calendarOf(integration.config));
    return true;
  },
  fields: [
    { key: "email", label: "메일 주소", type: "text", required: true },
    { key: "ownerUsername", label: "이 메일함의 주인 (해곰 사용자)", type: "text", required: true, advanced: true, help: "이 사람만 이 연결을 쓸 수 있어요." },
    { key: "provider", label: "메일 서비스", type: "text", advanced: true },
    { key: "loginName", label: "로그인 이름 (메일 주소와 다를 때만)", type: "text", advanced: true },
    { key: "imapHost", label: "받는 메일 서버 (IMAP)", type: "text", required: true, advanced: true },
    { key: "imapPort", label: "IMAP 포트", type: "text", advanced: true },
    { key: "smtpHost", label: "보내는 메일 서버 (SMTP)", type: "text", required: true, advanced: true },
    { key: "smtpPort", label: "SMTP 포트", type: "text", advanced: true },
    { key: "password", label: "비밀번호", type: "secret", required: true, advanced: true, help: "내 계정에서 연결할 때 정해져요. 비워 두면 지금 것을 그대로 써요." },
  ],
  test,
  actions: [
    {
      name: "search_mail",
      label: "메일 찾기",
      risk: "read",
      description:
        "본인의 받은편지함에서 메일을 찾는다. query 에는 찾을 낱말만 넣는다 (제목 · 보낸 사람 · 본문에서 찾는다 — 'from:' 같은 문법은 쓰지 않는다). 보낸 사람으로 좁히려면 from, 안 읽은 것만은 unread, 기간은 days. 보낸 사람, 제목, 날짜를 돌려준다. 본문은 read_mail 로 읽는다.",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string", description: "찾을 낱말 (예: '견적서'). 비우면 최근 메일" },
          from: { type: "string", description: "보낸 사람의 이름이나 주소 일부 (선택)" },
          unread: { type: "boolean", description: "안 읽은 메일만 (선택)" },
          days: { type: "integer", description: "최근 며칠 안에서 찾을지 (기본 30, 최대 365)" },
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
      description: "본인의 메일 주소로 메일을 보낸다. 항상 먼저 본인에게 확인을 받는다.",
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
      description: "본인의 캘린더 일정을 보여 준다. 기본은 오늘 (한국 시간).",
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
  PROVIDERS,
  calendarOf,
  _internals: { resolveServers, guessProvider, providerOf, friendly, EMAIL_RE, looksBulk },
};
