// ==========================================
// 연동 관리 API: /api/admin/integrations/*  (admin)
//   연결(ServiceNow·Jira·Confluence·Microsoft 365·Slack·Teams·REST) 등록/테스트,
//   도구 켜기/실행 전 확인, 어시스턴트 설정·테스트(플레이그라운드), 실행 기록
// ==========================================
const express = require("express");
const { requireRole } = require("../auth/index.js");
const store = require("./store");
const activity = require("./activity");
const toolsLib = require("./tools");
const skillTools = require("../skills/tools");
const { getConnector, listConnectors, actionsOf, publicAction } = require("./connectors");
const gateway = require("../llm/gateway");
const runner = require("../agent/runner");
const conversations = require("../agent/conversations");
const { openOrCreate } = require("../agent/index");
const outboundContext = require("../security/outboundContext");
const identity = require("./identity");
const directory = require("../directory");
const { externalAccess } = require("./externalAccess");

// 관리자 변경 사항 → 보안 감사 로그 (해시 체인, 암호화) + stdout 한 줄
function audit(req, event, detail) {
  require("../security/audit").record({ event, req, detail: detail || {} }).catch(() => {});
}

function publicIntegration(integration, statsById = {}) {
  let actions = [];
  try {
    actions = actionsOf(integration).map((a) => publicAction(a, integration));
  } catch {
    actions = [];
  }
  let groups = [];
  try {
    // 모듈 그룹 (ServiceNow: ITSM · 지식 · 자산 · 변경) — 켜진 모듈만
    const on = new Set(actions.map((a) => a.group).filter(Boolean));
    groups = (getConnector(integration.type).groups || []).filter((g) => on.has(g.id));
  } catch {
    groups = [];
  }
  return {
    ...store.toPublic(integration),
    actions,
    groups,
    // 누구의 권한으로 읽는지 (docs/permissions.md) — 화면에서 경고를 띄울 수 있게 함께 내려준다
    identity: identity.describe(integration),
    // 회사 밖으로 나가는 연결이면 지금 어떤 보호가 걸려 있는지
    externalAccess: externalAccess(integration),
    stats: statsById[integration.id] || { calls: 0, errors: 0, lastAt: null },
  };
}

async function runTest(integration) {
  const connector = getConnector(integration.type);
  const runtime = store.toRuntime(integration);
  const ctx = { integration: runtime, config: runtime.config, secrets: runtime.secrets, user: null, timeoutMs: 15000 };
  const started = Date.now();
  const outcome = await outboundContext.run({ tls: runtime.tls }, () => connector.test(ctx));
  return { summary: outcome.summary, latencyMs: outcome.latencyMs || Date.now() - started };
}

// 모델 오류(401 등)가 포털 세션 만료로 오해되지 않도록 502 로 감싼다
function agentFailure(res, err) {
  if (err instanceof runner.AgentError || err instanceof conversations.ConversationError) return res.status(err.status).json({ error: err.message });
  console.warn("[Haegom][agent] 실패:", err.message);
  return res.status(502).json({ error: err.message || "The assistant couldn't answer." });
}

function createAdminRouter() {
  const router = express.Router();

  router.get("/", async (req, res) => {
    const stats = await activity.stats();
    res.json({
      connectors: listConnectors(),
      integrations: store.listIntegrations().map((i) => publicIntegration(i, stats)),
      agent: store.getAgentSettings(),
      chatModels: gateway.describeRoute("chat"),
    });
  });

  // ---------- 어시스턴트 설정 / 플레이그라운드 ----------
  router.get("/agent", async (req, res) => {
    const toolset = toolsLib.buildToolset(req.user);
    const saved = store.listIntegrations();
    const restrictedIds = new Set(saved.filter((i) => (i.allowedGroups || []).length > 0).map((i) => i.id));
    const all = toolsLib.buildToolset({ groups: [] }, { integrations: saved.map((i) => ({ ...i, allowedGroups: [] })) });
    const settings = store.getAgentSettings();
    // "왜 어시스턴트가 아무 것도 안 부르지?" 를 화면에서 바로 알 수 있게
    const diagnosis = {
      assistantEnabled: settings.enabled !== false,
      connections: saved.length,
      enabledConnections: saved.filter((i) => i.enabled).length,
      actionsOffered: all.tools.length,
      actionsForYou: toolset.tools.length,
      flowsOffered: skillTools.buildSkillToolset(req.user).tools.length,
      toolMode: "both", // 고르는 것을 없앴다 — 언제나 둘 다 (agent/runner.js buildToolset)
      toolCalling: await gateway.toolCallSupport("chat"),
    };
    res.json({
      settings,
      diagnosis,
      chatModels: gateway.describeRoute("chat"),
      tools: all.tools.map((t) => {
        const entry = all.byName[t.name];
        return {
          name: t.name,
          integration: entry.integration.name,
          integrationId: entry.integration.id,
          integrationType: entry.integration.type,
          label: entry.action.label,
          risk: entry.action.risk,
          confirm: entry.state.confirm,
          restricted: restrictedIds.has(entry.integration.id),
          availableToYou: Boolean(toolset.byName[t.name]),
        };
      }),
    });
  });

  router.put("/agent", async (req, res) => {
    const settings = await store.updateAgentSettings(req.body);
    audit(req, "agent.settings.updated", { enabled: settings.enabled, maxSteps: settings.maxSteps });
    res.json(settings);
  });

  router.post("/agent/playground", async (req, res) => {
    const message = String((req.body && req.body.message) || "").trim().slice(0, 8000);
    if (!message) return res.status(400).json({ error: "Type a message" });
    try {
      const { conversation } = await openOrCreate(req.body.conversationId, req.user, "playground");
      res.json(await runner.sendMessage({ conversation, text: message, user: req.user, source: "playground", trace: true, hint: String((req.body && req.body.hint) || "") }));
    } catch (err) {
      agentFailure(res, err);
    }
  });

  router.post("/agent/playground/confirm", async (req, res) => {
    try {
      const conversation = await conversations.open(req.body && req.body.conversationId, req.user, "playground");
      if (!conversation) return res.status(409).json({ error: "This conversation no longer exists. Start a new one." });
      res.json(
        await runner.resolvePending({
          conversation,
          pendingId: req.body.pendingId,
          approve: req.body.approve === true,
          values: req.body.values && typeof req.body.values === "object" && !Array.isArray(req.body.values) ? req.body.values : undefined,
          user: req.user,
          source: "playground",
          trace: true,
        })
      );
    } catch (err) {
      agentFailure(res, err);
    }
  });

  router.delete("/agent/playground/:id", async (req, res) => {
    await conversations.remove(req.params.id, req.user, "playground");
    res.json({ success: true });
  });

  // ---------- 실행 기록 ----------
  router.get("/activity", async (req, res) => {
    const limit = Math.min(Math.max(Number(req.query.limit) || 200, 1), 1000);
    res.json({
      entries: await activity.recent({
        limit,
        integrationId: req.query.integrationId ? String(req.query.integrationId) : undefined,
        outcome: ["error", "write"].includes(req.query.outcome) ? req.query.outcome : undefined,
      }),
    });
  });

  // ---------- 연결 ----------
  router.post("/test", async (req, res) => {
    const body = req.body || {};
    const existing = body.id ? store.listIntegrations().find((i) => i.id === body.id) : undefined;
    const draft = { ...store.normalizeIntegration(body, existing), id: existing ? existing.id : "test" };
    try {
      res.json({ ok: true, ...(await runTest(draft)) });
    } catch (err) {
      res.status(502).json({ ok: false, error: err.message });
    }
  });

  router.post("/", async (req, res) => {
    const integration = await store.createIntegration(req.body);
    audit(req, "integration.created", { id: integration.id, type: integration.type });
    res.status(201).json(publicIntegration(integration));
  });

  // ---------- 디렉터리 (사람·팀의 기준 시스템) ----------
  router.get("/directory", (req, res) => {
    res.json(directory.describe());
  });

  router.put("/directory", async (req, res) => {
    const saved = await directory.save(req.body || {}, req.user.displayName || req.user.username);
    audit(req, "directory.updated", { personSource: saved.personSource, teamSource: saved.teamSource });
    res.json(directory.describe());
  });

  router.get("/:id", async (req, res) => {
    const integration = store.getIntegration(req.params.id);
    res.json(publicIntegration(integration, await activity.stats()));
  });

  // 한 사람의 연결 (Gmail 처럼 personal 인 것) 은 본인 것만 고치고 시험한다.
  // 관리자가 남의 편지함 주인을 자기로 바꾸거나 "직접 실행" 으로 읽는 길을 막는다. 끄기 · 지우기는 관리자도 된다.
  function ownerOnly(req, res) {
    const integration = store.getIntegration(req.params.id);
    let connector = null;
    try {
      connector = getConnector(integration.type);
    } catch {
      return true;
    }
    if (!connector.personal) return true;
    if (connector.ownerOf(integration) === req.user.username) return true;
    res.status(403).json({ error: "이 연결은 연결한 본인만 고칠 수 있어요. 관리자는 끄거나 지울 수만 있어요." });
    return false;
  }

  router.put("/:id", async (req, res) => {
    if (!ownerOnly(req, res)) return;
    // 본인이어도 주인은 못 바꾼다 — 남에게 넘기는 길이 된다
    const before = store.getIntegration(req.params.id);
    const conn = getConnector(before.type);
    if (conn.personal && req.body && req.body.config && req.body.config.ownerUsername && req.body.config.ownerUsername !== conn.ownerOf(before)) {
      return res.status(400).json({ error: "연결의 주인은 바꿀 수 없어요. 그 사람이 직접 다시 연결해야 해요." });
    }
    const integration = await store.updateIntegration(req.params.id, req.body);
    audit(req, "integration.updated", { id: integration.id });
    res.json(publicIntegration(integration, await activity.stats()));
  });

  router.delete("/:id", async (req, res) => {
    await store.deleteIntegration(req.params.id);
    audit(req, "integration.deleted", { id: req.params.id });
    res.json({ success: true });
  });

  router.post("/:id/test", async (req, res) => {
    if (!ownerOnly(req, res)) return;
    const integration = store.getIntegration(req.params.id);
    try {
      res.json({ ok: true, ...(await runTest(integration)) });
    } catch (err) {
      res.json({ ok: false, error: err.message });
    }
  });

  router.put("/:id/enabled", async (req, res) => {
    const integration = await store.setEnabled(req.params.id, req.body && req.body.enabled);
    audit(req, "integration.enabled", { id: integration.id, enabled: integration.enabled });
    res.json(publicIntegration(integration, await activity.stats()));
  });

  router.put("/:id/primary", async (req, res) => {
    const integration = await store.setPrimary(req.params.id);
    audit(req, "integration.primary", { id: integration.id });
    res.json({ success: true });
  });

  router.put("/:id/tools", async (req, res) => {
    if (!ownerOnly(req, res)) return;
    const integration = await store.updateTools(req.params.id, req.body);
    audit(req, "integration.tools.updated", { id: integration.id });
    res.json(publicIntegration(integration, await activity.stats()));
  });

  // 관리자가 도구 하나를 직접 실행해 보기 (본인 계정 기준, 실행 기록에 'try' 로 남음)
  router.post("/:id/tools/:action/try", async (req, res) => {
    if (!ownerOnly(req, res)) return;
    const integration = store.getIntegration(req.params.id);
    const action = actionsOf(integration).find((a) => a.name === req.params.action);
    if (!action) return res.status(404).json({ error: "Action not found" });
    const checked = toolsLib.validateArgs(action.parameters, (req.body && req.body.arguments) || {});
    if (checked.errors) return res.status(400).json({ error: checked.errors.join("; ") });
    const entry = { name: toolsLib.toolName(integration, action), integration, connector: getConnector(integration.type), action, state: {} };
    const outcome = await toolsLib.execute(entry, checked.value, { user: req.user, source: "try", confirmed: true });
    audit(req, "integration.tool.tried", { id: integration.id, action: action.name, ok: outcome.ok });
    res.json(outcome);
  });

  return router;
}

function setupIntegrations(app) {
  app.use("/api/admin/integrations", requireRole("admin"), createAdminRouter());
}

// DB 준비 후 호출: config.json 의 ServiceNow 연결 이전, 실행 기록 저장 시작
async function startIntegrations() {
  try {
    await store.migrateFromLegacyConfig();
  } catch (err) {
    console.error("[Haegom][integrations] 기존 설정 이전 실패:", err.message);
  }
  activity.start();
}

module.exports = { setupIntegrations, startIntegrations, getServiceNowCredentials: store.getServiceNowCredentials };
