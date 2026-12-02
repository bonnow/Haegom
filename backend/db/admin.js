// ==========================================
// 관리자 > Data & Storage API: /api/admin/data  (admin)
//   GET  /api/admin/data                   DB 상태, 저장 공간, 보관 정책, 마지막 정리 결과, 이전 데이터 가져오기 결과
//   PUT  /api/admin/data/retention         보관 정책 저장
//   POST /api/admin/data/retention/run     지금 정리
// ==========================================
const express = require("express");
const { requireRole } = require("../auth/index.js");
const db = require("./index");
const retention = require("./retention");
const { getImportReport } = require("./legacyImport");

const securityAudit = require("../security/audit");

function audit(req, event, detail) {
  securityAudit.record({ event, req, detail: detail || {} }).catch(() => {});
}

function createRouter() {
  const router = express.Router();

  router.get("/", async (req, res) => {
    const [storage, lastRun, legacyImport] = await Promise.all([retention.getStorage(), retention.getLastRun(), getImportReport()]);
    const pool = db.getPool();
    res.json({
      database: { ...db.status(), pool: { total: pool.totalCount, idle: pool.idleCount, waiting: pool.waitingCount, max: pool.options ? pool.options.max : undefined } },
      storage,
      policy: retention.getPolicy(),
      defaults: retention.DEFAULT_POLICY,
      limits: retention.LIMITS,
      lastRun,
      nextRunAt: retention.getNextRunAt(),
      legacyImport,
    });
  });

  router.put("/retention", async (req, res) => {
    const policy = await retention.updatePolicy(req.body, req.user.username);
    audit(req, "data.retention.updated", policy);
    res.json(policy);
  });

  router.post("/retention/run", async (req, res) => {
    audit(req, "data.retention.run", {});
    const report = await retention.runCleanup({ trigger: "manual", by: req.user.username });
    if (report.skipped) return res.status(409).json({ error: "Cleanup is already running on another server. Try again in a few minutes." });
    res.json({ report, storage: await retention.getStorage() });
  });

  return router;
}

function setupDataAdmin(app) {
  app.use("/api/admin/data", requireRole("admin"), createRouter());
}

module.exports = { setupDataAdmin, startRetention: retention.start, stopRetention: retention.stop };
