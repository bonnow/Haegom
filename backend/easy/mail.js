// ==========================================
// 내 메일 연결 (범용) — /api/account/mail/*   직원 누구나, 내 계정 화면에서
//   GET /       고를 수 있는 서비스와 지금 연결
//   POST /      서비스 · 메일 주소 · 비밀번호 → 실제로 로그인해 보고, 되면 내 연결을 만든다 (비밀번호는 암호화해서 저장)
//   DELETE /    내 연결을 끊는다 (저장한 비밀번호도 지운다)
//   서버 주소는 integrations/connectors/mail.js 의 표가 채운다. "직접 입력" 만 주소를 받는다.
// ==========================================
const express = require("express");
const audit = require("../security/audit");
const integrationStore = require("../integrations/store");
const outboundContext = require("../security/outboundContext");
const mail = require("../integrations/connectors/mail");
const mailSetup = require("./mailSetup");

const { resolveServers, guessProvider, providerOf, EMAIL_RE } = mail._internals;

function record(req, event, detail, outcome = "ok") {
  return audit.record({ event, req, outcome, detail: detail || {} }).catch(() => {});
}

function mine(user) {
  return integrationStore.listIntegrations().find((i) => i.type === "mail" && i.config && i.config.ownerUsername === user.username) || null;
}

// 비밀번호를 마구 넣어 보는 것을 막는다 — 사람당 10분에 8번
const attempts = new Map();
function tooMany(username) {
  const now = Date.now();
  const recent = (attempts.get(username) || []).filter((t) => now - t < 10 * 60 * 1000);
  recent.push(now);
  attempts.set(username, recent);
  return recent.length > 8;
}

function publicProviders() {
  return mail.PROVIDERS.map((p) => ({ id: p.id, name: p.name, passwordLabel: p.passwordLabel, steps: p.steps, needsServers: !p.imap, domains: p.domains, calendar: Boolean(p.caldav) }));
}

function status(user) {
  const existing = mine(user);
  return {
    // 회사가 정한 방식 — 화면이 이것을 보고 무엇을 보여 줄지 정한다
    setup: mailSetup.employeeView(),
    providers: publicProviders(),
    connected: existing
      ? { id: existing.id, email: existing.config.email, provider: (providerOf(existing.config.provider) || {}).name || "메일", enabled: existing.enabled !== false, calendar: Boolean(mail.calendarOf(existing.config)) }
      : null,
  };
}

function createRouter() {
  const router = express.Router();

  router.get("/", (req, res) => res.json(status(req.user)));

  router.post("/", async (req, res) => {
    const body = req.body || {};
    const email = String(body.email || "").trim();
    const password = typeof body.password === "string" ? body.password : "";
    if (!EMAIL_RE.test(email) || email.length > 200) return res.status(400).json({ error: "메일 주소를 확인해 주세요." });
    if (!password || password.length > 300) return res.status(400).json({ error: "비밀번호를 넣어 주세요." });
    if (tooMany(req.user.username)) return res.status(429).json({ error: "너무 여러 번 해 봤어요. 10분쯤 뒤에 다시 해 주세요." });
    // 회사가 정한 방식부터 본다: 회사 메일이면 서버는 회사가 정한 것만, 워크스페이스면 이 길은 닫혀 있다
    let rule;
    try {
      rule = mailSetup.mailRule(email);
    } catch (err) {
      return res.status(400).json({ error: err.message });
    }
    // 서비스를 안 골랐으면 주소로 짐작한다 (naver.com → 네이버)
    const provider = rule.forced ? providerOf(rule.provider) : providerOf(body.provider) || guessProvider(email);
    if (!provider) return res.status(400).json({ error: "메일 서비스를 골라 주세요." });

    let servers;
    try {
      servers = rule.forced ? rule.servers : resolveServers({ ...body, provider: provider.id });
    } catch (err) {
      return res.status(400).json({ error: err.message });
    }
    const loginName = String(body.loginName || "").trim().slice(0, 200);
    const config = { email, ownerUsername: req.user.username, provider: provider.id, ...(loginName ? { loginName } : {}), ...servers };
    // Google 앱 비밀번호는 "abcd efgh ijkl mnop" 처럼 띄어 보여 준다 — 그대로 붙여 넣어도 되게 빈칸을 뺀다
    const secret = provider.id === "gmail" ? password.replace(/\s+/g, "") : password;

    try {
      await outboundContext.run({}, () => mail.test({ config, secrets: { password: secret }, user: req.user }));
    } catch (err) {
      record(req, "account.mail.connect", { provider: provider.id, error: String(err.message || "").slice(0, 120) }, "error");
      const code = err.status && err.status >= 400 && err.status < 500 ? 400 : 502;
      return res.status(code).json({ error: err.message || "연결하지 못했어요.", steps: provider.steps });
    }

    try {
      const existing = mine(req.user);
      const input = { type: "mail", name: `메일 (${email})`, enabled: true, config, secrets: { password: secret } };
      const saved = existing ? await integrationStore.updateIntegration(existing.id, input) : await integrationStore.createIntegration({ ...input, id: `mail-${req.user.username}` });
      record(req, "account.mail.connect", { id: saved.id, provider: provider.id, email });
      res.json(status(req.user));
    } catch (err) {
      console.warn("[Haegom][account] 메일 연결을 저장하지 못했어요:", err.message);
      res.status(500).json({ error: "연결은 됐는데 저장하지 못했어요. 다시 해 주세요." });
    }
  });

  router.delete("/", async (req, res) => {
    const existing = mine(req.user);
    if (!existing) return res.json(status(req.user));
    try {
      await integrationStore.deleteIntegration(existing.id);
      record(req, "account.mail.disconnect", { id: existing.id });
      res.json(status(req.user));
    } catch {
      res.status(500).json({ error: "연결을 끊지 못했어요" });
    }
  });

  return router;
}

// 내보낼 때 — 그 사람의 메일 연결 (저장한 비밀번호) 을 지운다
async function removeOf(username) {
  for (const i of integrationStore.listIntegrations()) {
    if (i.type === "mail" && i.config && i.config.ownerUsername === username) await integrationStore.deleteIntegration(i.id);
  }
}

module.exports = { createRouter, removeOf, _internals: { attempts } };
