// ==========================================
// 회사의 메일 방식 — 세 갈래 중 하나를 관리자가 한 번 고른다 (2026-12-10)
//   A. workspace  회사가 Google Workspace · Microsoft 365 · 네이버웍스를 쓴다 → 직원은 "○○ 로 로그인" 버튼 하나
//   B. company    회사 메일은 있는데 그런 곳이 아니다 (자체 도메인 · 그룹웨어) → 관리자가 서버를 한 번 정하고, 직원은 비밀번호만
//   C. personal   회사 메일이 없다 (각자 네이버 · Gmail) → 직원이 서비스를 골라 각자 연결
//   고르기 전에는 C 처럼 움직인다 (예전 그대로).
//
//   여기는 "어떤 화면을 보여 주고 무엇을 받아 줄지" 만 정한다. 실제 연결은 사람마다 한다 (easy/google.js · easy/mail.js).
//   관리자가 직원의 메일 비밀번호를 넣거나 보는 길은 여전히 없다.
// ==========================================
const express = require("express");
const documents = require("../db/documents");
const audit = require("../security/audit");
const mail = require("../integrations/connectors/mail");
const google = require("../integrations/connectors/google");

const DOC_KEY = "easy.mailSetup";
const DOMAIN_RE = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;

// A 에서 고를 수 있는 곳. ready 가 아닌 곳은 화면에 "준비 중" 으로만 보인다 — 되는 척하지 않는다
const WORKSPACES = [
  { id: "google", name: "Google Workspace", note: "Gmail · Google 캘린더", built: true },
  { id: "microsoft", name: "Microsoft 365", note: "Outlook · Teams", built: false },
  { id: "naverworks", name: "네이버웍스", note: "메일 · 캘린더", built: false },
];

// B 에서 고를 수 있는 곳. 주소를 확인한 서비스만 — 나머지는 직접 입력
const COMPANY_SERVICES = [
  { id: "naverworks", name: "네이버웍스 (외부 앱 비밀번호)", servers: { imapHost: "imap.worksmobile.com", imapPort: 993, smtpHost: "smtp.worksmobile.com", smtpPort: 465 }, passwordLabel: "외부 앱 비밀번호", steps: ["네이버웍스 메일 › 환경설정 › 보안 › 외부 앱 비밀번호에서 비밀번호를 만들어요."] },
  { id: "custom", name: "다른 회사 메일 (서버 주소 직접 입력)", servers: null, passwordLabel: "회사 메일 비밀번호", steps: [] },
];

class SetupError extends Error {
  constructor(message) {
    super(message);
    this.status = 400;
  }
}

function domainOf(value, { required = false } = {}) {
  const v = String(value || "").trim().toLowerCase().replace(/^@/, "");
  if (!v) {
    if (required) throw new SetupError("회사 메일 주소의 뒷부분을 적어 주세요. 예: ourcompany.co.kr");
    return "";
  }
  if (!DOMAIN_RE.test(v)) throw new SetupError("회사 메일 주소의 뒷부분이 올바르지 않아요. 예: ourcompany.co.kr");
  return v;
}

function read() {
  const saved = documents.get(DOC_KEY, null);
  if (!saved || !["workspace", "company", "personal"].includes(saved.mode)) return { mode: null };
  return saved;
}

function clean(input) {
  const raw = input && typeof input === "object" ? input : {};
  if (raw.mode === "personal") return { mode: "personal" };
  if (raw.mode === "workspace") {
    const vendor = WORKSPACES.find((w) => w.id === (raw.workspace && raw.workspace.vendor));
    if (!vendor) throw new SetupError("어느 것을 쓰는지 골라 주세요.");
    if (!vendor.built) throw new SetupError(`${vendor.name} 는 아직 준비 중이에요. 지금은 “회사 메일” 이나 “각자 개인 메일” 로 연결할 수 있어요.`);
    return { mode: "workspace", workspace: { vendor: vendor.id, domain: domainOf(raw.workspace.domain) } };
  }
  if (raw.mode === "company") {
    const c = raw.company || {};
    const service = COMPANY_SERVICES.find((s) => s.id === c.service);
    if (!service) throw new SetupError("회사 메일 서비스를 골라 주세요.");
    // 직접 입력한 주소는 메일 커넥터의 검사를 그대로 탄다 (보안 연결 포트만, 이상한 주소 거절)
    const servers = service.servers || mail._internals.resolveServers({ provider: "custom", imapHost: c.imapHost, imapPort: c.imapPort, smtpHost: c.smtpHost, smtpPort: c.smtpPort });
    return { mode: "company", company: { service: service.id, domain: domainOf(c.domain, { required: true }), ...servers } };
  }
  throw new SetupError("메일을 어떻게 쓰는지 골라 주세요.");
}

// 관리자 화면에 주는 것
function adminView() {
  return {
    setup: read(),
    workspaces: WORKSPACES.map((w) => ({ id: w.id, name: w.name, note: w.note, built: w.built, ready: w.built && (w.id !== "google" || Boolean(google.oauth.client())) })),
    companyServices: COMPANY_SERVICES.map((s) => ({ id: s.id, name: s.name, needsServers: !s.servers })),
  };
}

// 직원 화면 (내 계정) 에 주는 것 — 서버 주소 같은 것은 필요 없다
function employeeView() {
  const s = read();
  if (s.mode === "workspace") {
    const vendor = WORKSPACES.find((w) => w.id === s.workspace.vendor);
    return { mode: "workspace", vendor: vendor.id, vendorName: vendor.name, domain: s.workspace.domain || "" };
  }
  if (s.mode === "company") {
    const service = COMPANY_SERVICES.find((x) => x.id === s.company.service) || COMPANY_SERVICES[1];
    return { mode: "company", domain: s.company.domain, passwordLabel: service.passwordLabel, steps: service.steps };
  }
  return { mode: "personal" };
}

const endsWithDomain = (email, domain) => !domain || String(email || "").toLowerCase().endsWith(`@${domain}`);

/** 범용 메일로 연결해도 되나, 된다면 어느 서버로 — easy/mail.js 가 부른다. 안 되면 SetupError */
function mailRule(email) {
  const s = read();
  if (s.mode === "workspace") {
    const vendor = WORKSPACES.find((w) => w.id === s.workspace.vendor);
    throw new SetupError(`우리 회사는 ${vendor.name} 로 연결해요. “${vendor.id === "google" ? "Google" : vendor.name} 로 로그인” 버튼을 눌러 주세요.`);
  }
  if (s.mode === "company") {
    if (!endsWithDomain(email, s.company.domain)) throw new SetupError(`회사 메일 주소(@${s.company.domain})로 연결해 주세요.`);
    const { imapHost, imapPort, smtpHost, smtpPort } = s.company;
    // 회사가 정한 서버만 쓴다 — 직원이 넣은 서버 주소는 무시한다
    return { forced: true, provider: s.company.service === "naverworks" ? "naverworks" : "custom", servers: { imapHost, imapPort, smtpHost, smtpPort } };
  }
  return { forced: false };
}

/** Google 로 연결해도 되나 — easy/google.js 가 부른다. 안 되는 이유(코드)를 돌려주거나 null */
function googleProblem(email) {
  const s = read();
  if (s.mode === "company") return "company_mail";
  if (s.mode === "workspace" && s.workspace.vendor !== "google") return "other_workspace";
  if (s.mode === "workspace" && !endsWithDomain(email, s.workspace.domain)) return "domain";
  return null;
}

function createRouter() {
  const router = express.Router();
  router.get("/", (req, res) => res.json(adminView()));
  router.put("/", async (req, res) => {
    try {
      const next = clean(req.body && req.body.setup);
      await documents.set(DOC_KEY, { ...next, updatedAt: new Date().toISOString() }, { updatedBy: req.user && req.user.username });
      audit.record({ event: "easy.mail.setup", req, outcome: "ok", detail: { mode: next.mode } }).catch(() => {});
      res.json(adminView());
    } catch (err) {
      res.status(err.status === 400 ? 400 : 500).json({ error: err.status === 400 || (err.status && err.status < 500) ? err.message : "저장하지 못했어요" });
    }
  });
  return router;
}

module.exports = { createRouter, read, clean, adminView, employeeView, mailRule, googleProblem, SetupError, DOC_KEY };
