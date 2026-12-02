// ==========================================
// 관리자 > System (/api/admin/system)
//   구성요소 상태를 모아서 내려주고, 허용된 동작만 실행한다.
//   모든 실행은 감사 로그에 남는다 — 누가 무엇을 껐다 켰는지는 나중에 반드시 물어보게 된다.
// ==========================================
const express = require("express");
const { requireRole } = require("../auth/middleware");
const audit = require("../security/audit");
const health = require("./health");
const actions = require("./actions");
const supervisor = require("./supervisor");

const UNIT_OPS = ["start", "stop", "restart"];

function record(req, event, detail, outcome = "ok") {
  return audit.record({ event, req, outcome, detail }).catch(() => {});
}

function fail(res, err) {
  const status = err instanceof actions.ActionError ? err.status : 500;
  if (status >= 500) console.warn("[Haegom][system]", err.message);
  res.status(status).json({ error: err.message });
}

function createRouter() {
  const router = express.Router();

  router.get("/", async (req, res) => {
    try {
      const view = await health.collect();
      res.json({ ...view, actions: actions.catalogue(), unitOps: UNIT_OPS });
    } catch (err) {
      fail(res, err);
    }
  });

  // 프로세스 안에서 끝나는 동작 + 이 서버 재시작
  router.post("/actions/:id", async (req, res) => {
    const id = String(req.params.id);
    try {
      // 재시작은 이 프로세스를 400ms 뒤에 죽인다 — 기록이 먼저 들어가야 한다.
      // (DB 가 느릴 때가 바로 사람이 재시작을 누르는 때다)
      const result = await actions.run(id, { actor: req.user.username, beforeRestart: () => record(req, "system.action", { id, restarting: true }) });
      if (!result.restarting) await record(req, "system.action", { id, restarting: false });
      res.json({ ok: true, ...result });
    } catch (err) {
      record(req, "system.action", { id, error: err.message }, "failed");
      fail(res, err);
    }
  });

  // 감독자가 관리하는 다른 프로세스
  router.post("/units/:unit/:op", async (req, res) => {
    const unit = String(req.params.unit);
    const op = String(req.params.op);
    if (!UNIT_OPS.includes(op)) return res.status(400).json({ error: `"${op}" is not start, stop or restart.` });
    try {
      const result = await actions.runUnit(op, unit, { actor: req.user.username });
      record(req, "system.unit", { unit, op });
      res.json({ ok: true, ...result });
    } catch (err) {
      record(req, "system.unit", { unit, op, error: err.message }, "failed");
      fail(res, err);
    }
  });

  return router;
}

function setupSystem(app) {
  app.use("/api/admin/system", requireRole("admin"), createRouter());
}

module.exports = { setupSystem, supervisor };
