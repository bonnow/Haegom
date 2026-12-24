// ==========================================
// Skill admin API: /api/admin/skills/*  (admin)
//   list, create, duplicate, edit, validate, publish, roll back, test run, run history
// ==========================================
const express = require("express");
const { requireRole } = require("../auth/index.js");
const store = require("./store");
const runs = require("./runs");
const executor = require("./executor");
const builtin = require("./builtin");
const scheduler = require("./scheduler");
const { SkillError } = require("./schema");
const schema = require("./schema");
const integrations = require("../integrations/store");
const { listConnectors } = require("../integrations/connectors");

const RUN_RETENTION_DAYS = 90;
const PURGE_INTERVAL_MS = 6 * 3600 * 1000;
let purgeTimer = null;

// 관리자 변경 사항 → 보안 감사 로그 (해시 체인, 암호화) + stdout 한 줄
function audit(req, event, detail) {
  require("../security/audit").record({ event, req, detail: detail || {} }).catch(() => {});
}

function failure(res, err) {
  if (err instanceof SkillError) {
    return res.status(err.status || 400).json({ error: err.message, ...(err.report ? { report: err.report } : {}) });
  }
  console.warn("[Haegom][skills] failed:", err.message);
  return res.status(500).json({ error: err.message || "That request could not be completed." });
}

/** The connector's own display label, for a reference that has no connection yet */
function connectorLabel(type) {
  const connector = listConnectors().find((c) => c.type === type);
  return (connector && (connector.label || connector.name)) || type;
}

/** For the list screen — connection references resolved to a real connection with its name and state */
function publicSkill(skill, { stats = {} } = {}) {
  const all = integrations.listIntegrations();
  const refs = store.usedIntegrations(skill).map((ref) => {
    const resolved = store.resolveRef(ref, all);
    const type = resolved ? resolved.type : /^(type|kind):/.test(String(ref)) ? String(ref).slice(5) : null;
    return {
      ref,
      id: resolved ? resolved.id : null,
      // 종류로 가리킨 것(kind:mail)은 어느 연결이 될지 사람마다 다르다 — 종류의 이름으로 보여 준다
      name: String(ref) === "kind:mail" ? "메일 · 일정" : resolved ? resolved.name : type ? connectorLabel(type) : ref,
      type,
      connected: Boolean(resolved && resolved.enabled),
    };
  });
  const stale = skill.source === "forked" && skill.forkedFrom ? store.builtinRevOf(skill.forkedFrom) : null;
  return {
    ...skill,
    stepCount: skill.definition && skill.definition.steps ? skill.definition.steps.length : 0,
    inputCount: skill.definition && skill.definition.inputs ? skill.definition.inputs.length : 0,
    integrationRefs: refs,
    trigger: (skill.definition && skill.definition.trigger) || { mode: "chat" },
    triggerLabel: scheduler.describe(skill.definition && skill.definition.trigger),
    ready: refs.length === 0 || (refs.every((r) => r.connected) && store.actionsAvailable(skill)),
    // 연결은 있는데 동작이 없다 = 그 동작의 모듈이 꺼져 있다
    moduleOff: refs.length > 0 && refs.every((r) => r.connected) && !store.actionsAvailable(skill),
    originUpdated: stale !== null,
    runStats: stats[skill.id] || { total: 0, errors: 0, declined: 0, lastAt: null },
  };
}

async function runStats() {
  const db = require("../db");
  try {
    const { rows } = await db.query(
      `SELECT skill_id,
              count(*)::int AS total,
              count(*) FILTER (WHERE status = 'error')::int AS errors,
              count(*) FILTER (WHERE status = 'declined')::int AS declined,
              max(started_at) AS last_at
       FROM skill_runs WHERE started_at >= now() - interval '7 days' GROUP BY skill_id`
    );
    const byId = {};
    for (const r of rows) {
      byId[r.skill_id] = { total: r.total, errors: r.errors, declined: r.declined, lastAt: r.last_at instanceof Date ? r.last_at.toISOString() : r.last_at };
    }
    return byId;
  } catch {
    return {};
  }
}

function createRouter() {
  const router = express.Router();

  // ---------- The list ----------
  router.get("/", async (req, res) => {
    try {
      const stats = await runStats();
      const counts = builtin.countsByType();
      const connectedTypes = new Set(integrations.listIntegrations().map((i) => i.type));
      res.json({
        skills: store.list().map((s) => publicSkill(s, { stats })),
        agent: { ...integrations.getAgentSettings(), toolMode: "both" },
        // 분류 칸에 "동작 N개" 를 적으려고 — 시스템 종류마다 동작 수
        actionCounts: store.publicCatalog().reduce((acc, i) => ((acc[i.type || i.id] = (acc[i.type || i.id] || 0) + i.actions.length), acc), {}),
        // systems that aren't connected yet, shown as "connect this and these skills appear"
        available: listConnectors()
          .filter((c) => counts[c.type] && !connectedTypes.has(c.type))
          .map((c) => ({ type: c.type, label: c.label, icon: c.icon, builtinSkills: counts[c.type] })),
      });
    } catch (err) {
      failure(res, err);
    }
  });

  // ---------- The action list for the editor (must come before /:id) ----------
  router.get("/actions", (req, res) => {
    try {
      res.json({ integrations: store.publicCatalog(), stepTypes: schema.STEP_TYPES, inputTypes: schema.INPUT_TYPES, fillBy: schema.FILL_BY, operators: schema.OPERATORS });
    } catch (err) {
      failure(res, err);
    }
  });

  router.post("/", async (req, res) => {
    try {
      const skill = await store.create(req.body, req.user.username);
      audit(req, "skill.created", { id: skill.id, from: (req.body && req.body.from) || null });
      res.status(201).json(publicSkill(skill));
    } catch (err) {
      failure(res, err);
    }
  });

  // ---------- One skill ----------
  router.get("/:id", async (req, res) => {
    try {
      const skill = store.get(req.params.id);
      res.json({ skill: publicSkill(skill, { stats: await runStats() }), report: store.validateSkill(skill) });
    } catch (err) {
      failure(res, err);
    }
  });

  router.put("/:id", async (req, res) => {
    try {
      const skill = await store.update(req.params.id, req.body, req.user.username);
      audit(req, "skill.updated", { id: skill.id });
      res.json({ skill: publicSkill(skill), report: store.validateSkill(skill) });
    } catch (err) {
      failure(res, err);
    }
  });

  router.delete("/:id", async (req, res) => {
    try {
      await store.remove(req.params.id);
      audit(req, "skill.deleted", { id: req.params.id });
      res.json({ success: true });
    } catch (err) {
      failure(res, err);
    }
  });

  router.post("/:id/validate", (req, res) => {
    try {
      res.json(store.validateSkill(store.get(req.params.id)));
    } catch (err) {
      failure(res, err);
    }
  });

  router.post("/:id/publish", async (req, res) => {
    try {
      const { skill, report } = await store.publish(req.params.id, req.user.username);
      audit(req, "skill.published", { id: skill.id, version: skill.version });
      res.json({ skill: publicSkill(skill), report });
    } catch (err) {
      failure(res, err);
    }
  });

  router.put("/:id/status", async (req, res) => {
    try {
      const skill = await store.setStatus(req.params.id, req.body && req.body.status, req.user.username);
      audit(req, "skill.status", { id: skill.id, status: skill.status });
      res.json({ skill: publicSkill(skill) });
    } catch (err) {
      failure(res, err);
    }
  });

  router.get("/:id/versions", async (req, res) => {
    try {
      res.json({ versions: await store.listVersions(req.params.id) });
    } catch (err) {
      failure(res, err);
    }
  });

  router.post("/:id/rollback", async (req, res) => {
    try {
      const skill = await store.rollback(req.params.id, req.body && req.body.version, req.user.username);
      audit(req, "skill.rollback", { id: skill.id, to: req.body && req.body.version });
      res.json({ skill: publicSkill(skill) });
    } catch (err) {
      failure(res, err);
    }
  });

  // ---------- Test run ----------
  router.post("/:id/run", async (req, res) => {
    try {
      const skill = store.get(req.params.id);
      const dryRun = (req.body && req.body.dryRun) !== false; // by default nothing is really changed
      const outcome = await executor.start(skill.id, (req.body && req.body.inputs) || {}, {
        user: req.user,
        source: "try",
        conversationId: null,
        skill,
        dryRun,
      });
      audit(req, "skill.tested", { id: skill.id, dryRun, status: outcome.status });
      res.json({ ...outcome, dryRun });
    } catch (err) {
      failure(res, err);
    }
  });

  router.post("/:id/run/confirm", async (req, res) => {
    try {
      const body = req.body || {};
      const outcome = await executor.resume(body.runId, { approve: body.approve === true, values: body.values }, { user: req.user, source: "try", conversationId: null });
      res.json(outcome);
    } catch (err) {
      failure(res, err);
    }
  });

  router.get("/:id/runs", async (req, res) => {
    try {
      res.json({ runs: await runs.recent({ skillId: req.params.id, limit: req.query.limit }) });
    } catch (err) {
      failure(res, err);
    }
  });

  return router;
}

function setupSkills(app) {
  app.use("/api/admin/skills", requireRole("admin"), express.json({ limit: "512kb" }), createRouter());
}

/** After the database is ready: load the skills and install or update the built-in pack */
async function startSkills() {
  await store.load();
  let installed = 0;
  let updated = 0;
  for (const spec of builtin.SKILLS) {
    try {
      const outcome = await store.upsertBuiltin(spec);
      if (outcome.action === "installed") installed++;
      if (outcome.action === "updated") updated++;
    } catch (err) {
      console.warn(`[Haegom][skills] could not install the built-in skill '${spec.id}':`, err.message);
    }
  }
  if (installed || updated) console.log(`[Haegom][skills] built-in skills — ${installed} installed, ${updated} updated`);

  // 정해진 시각에 도는 flow 의 크론을 건다 (여러 서버여도 실제 실행은 한 곳에서만)
  scheduler.start();
  // 직원이 말로 등록한 반복 작업 (agent/routines.js)
  require("../agent/routines").start();
  // 챙김 장부 — 정해진 때마다 메일을 훑어보고 챙길 일을 채운다 (agent/ledger.js)
  require("../agent/ledger").start();

  if (!purgeTimer) {
    const purge = () => runs.purgeOlderThan(RUN_RETENTION_DAYS).catch(() => {});
    purge();
    purgeTimer = setInterval(purge, PURGE_INTERVAL_MS);
    if (purgeTimer.unref) purgeTimer.unref();
  }
}

function stopSkills() {
  if (purgeTimer) clearInterval(purgeTimer);
  purgeTimer = null;
  scheduler.stop();
  require("../agent/routines").stop();
  store.stop();
}

module.exports = { setupSkills, startSkills, stopSkills };
