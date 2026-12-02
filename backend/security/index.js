// ==========================================
// 보안 모듈 진입점
//   init()          DB 연결 직후: 키 계층 로드/생성 + 보안 설정 문서 무결성 봉인
//   start()         설정 로드 후: 시작 점검(preflight) + 암호화 정리 작업 예약
//   setupHealth()   /healthz (살아 있음) · /readyz (DB primary·키·설정 준비됨) — 로드밸런서용
//   setupHttp()     보안 헤더 · CSRF · 요청 수 제한
//   setupAdmin()    /api/admin/security/*  (admin)
// ==========================================
const os = require("os");
const express = require("express");
const db = require("../db");
const documents = require("../db/documents");
const keyring = require("./keyring");
const integrity = require("./integrity");
const catalog = require("./catalog");
const fieldCrypto = require("./fieldCrypto");
const maintenance = require("./maintenance");
const preflight = require("./preflight");
const policy = require("./policy");
const apiTokens = require("./apiTokens");
const audit = require("./audit");
const tlsConfig = require("./tls");
const { securityHeaders, csrfGuard, rateLimit } = require("./httpGuards");
const { requireRole } = require("../auth/middleware");

const NODE = process.env.HAEGOM_NODE_NAME || os.hostname();
let integrityState = { markerValid: true, sealed: 0 };

async function init() {
  await keyring.init(db, { allowGenerate: !preflight.strictMode() });
  integrityState = await integrity.ensureSealed(db);
  documents.onTamper((key) => {
    audit.record({ event: "security.integrity.violation", outcome: "failed", actor: "system", detail: { key } }).catch(() => {});
  });
  // DB primary 가 바뀌면 키·설정을 새 primary 에서 다시 읽는다 (알림(NOTIFY)은 복제되지 않음)
  db.events.on("failover", () => {
    keyring.reload(db).catch(() => {});
    documents.load().catch(() => {});
  });
}

async function start() {
  preflight.check();
  maintenance.start();
  audit.record({ event: "system.start", actor: "system", detail: { node: NODE, kek: keyring.status().kekSource && keyring.status().kekSource.type } }).catch(() => {});
}

function stop() {
  maintenance.stop();
  keyring.stop();
}

// ------------------------------------------
// 상태 확인
// ------------------------------------------
function setupHealth(app) {
  app.get("/healthz", (req, res) => res.json({ ok: true }));
  app.get("/readyz", (req, res) => {
    const d = db.status();
    const ready = d.ready && d.primary !== false && keyring.status().ready;
    res.status(ready ? 200 : 503).json({ ready, node: NODE });
  });
}

function setupHttp(app) {
  app.use(securityHeaders);
  app.use("/api", rateLimit({ name: "api", windowMs: 60 * 1000, max: Number(process.env.API_RATE_LIMIT_PER_MINUTE) || 1200 }));
  app.use(csrfGuard);
}

// ------------------------------------------
// 관리자 API
// ------------------------------------------
function transportReport() {
  const out = [];
  try {
    const registry = require("../llm/registry").readRegistry();
    for (const c of registry.connections || []) {
      const problem = require("./outbound").transportProblem(c.baseUrl, c.name);
      out.push({ kind: "model", id: c.id, name: c.name, url: c.baseUrl, https: c.baseUrl.startsWith("https:"), customCa: Boolean(c.tlsCaPem), clientCert: Boolean(c.tlsClientCertPem), blocked: problem });
    }
  } catch (err) {
    out.push({ kind: "model", error: err.message });
  }
  try {
    const { connector } = { connector: require("../integrations/connectors") };
    const store = require("../integrations/store").readStore();
    for (const i of store.integrations || []) {
      const urlField = connector.getConnector(i.type).fields.find((f) => f.type === "url" && i.config[f.key]);
      const url = urlField ? i.config[urlField.key] : null;
      out.push({
        kind: "integration",
        id: i.id,
        name: i.name,
        url,
        https: url ? url.startsWith("https:") : true,
        customCa: Boolean(i.config.tlsCaPem),
        clientCert: Boolean(i.config.tlsClientCertPem),
        blocked: url ? require("./outbound").transportProblem(url, i.name) : null,
      });
    }
  } catch (err) {
    out.push({ kind: "integration", error: err.message });
  }
  return out;
}

function encryptionView(status) {
  const chosen = fieldCrypto.policy();
  return {
    classes: catalog.CLASSES,
    columns: catalog.COLUMNS.map((c) => ({
      id: c.id,
      table: c.table,
      column: c.column,
      class: c.class,
      label: c.label,
      description: c.description,
      mandatory: catalog.isMandatory(c),
      immutable: Boolean(c.immutable),
      method: c.hash ? "keyed-hash" : "aes-256-gcm",
      enabled: fieldCrypto.isEnabled(c.id),
      chosen: typeof chosen[c.id] === "boolean" ? chosen[c.id] : null,
      status: status ? status[c.id] : undefined,
    })),
    documentFields: catalog.DOCUMENT_FIELDS.filter((f) => f.id !== "auth.localAdmins.mfa"),
  };
}

function createRouter() {
  const router = express.Router();
  const record = (req, event, detail) => audit.record({ event, req, detail }).catch(() => {});

  router.get("/", async (req, res) => {
    const d = db.status();
    const chain = await audit.verifyChain({ limit: 2000 }).catch((err) => ({ ok: false, error: err.message }));
    res.json({
      node: NODE,
      preflight: preflight.last(),
      keys: keyring.status(),
      database: {
        hosts: d.hosts,
        current: d.host,
        primary: d.primary,
        failovers: d.failovers,
        lastFailoverAt: d.lastFailoverAt,
        tls: d.tls,
        connection: db.connectionSummary(),
        vector: d.hasVector,
      },
      web: { ...tlsConfig.status(), requestSecure: req.secure },
      integrity: { protectedKeys: [...integrity.PROTECTED_KEYS], tampered: documents.tamperedKeys(), markerValid: integrityState.markerValid },
      transport: transportReport(),
      audit: chain,
      maintenance: { running: maintenance.isRunning(), last: await maintenance.lastReport() },
    });
  });

  // ---------- 컬럼 암호화 ----------
  router.get("/encryption", async (req, res) => {
    const status = req.query.counts === "0" ? null : await maintenance.columnStatus();
    res.json({ ...encryptionView(status), maintenance: { running: maintenance.isRunning(), last: await maintenance.lastReport() } });
  });

  router.put("/encryption", async (req, res) => {
    const input = (req.body && req.body.columns) || {};
    const changes = {};
    for (const [id, value] of Object.entries(input)) {
      const col = catalog.byId.get(id);
      if (!col) return res.status(400).json({ error: `Unknown column ${id}` });
      if (catalog.isMandatory(col)) {
        if (value !== true) return res.status(400).json({ error: `${col.label} is always encrypted` });
        continue;
      }
      if (typeof value !== "boolean") return res.status(400).json({ error: `${col.label}: choose on or off` });
      changes[id] = value;
    }
    const before = fieldCrypto.policy();
    await documents.mutate(
      fieldCrypto.POLICY_KEY,
      (draft) => {
        draft.columns = { ...(draft.columns || {}), ...changes };
      },
      { fallback: { columns: {} }, updatedBy: req.user.username }
    );
    const diff = Object.fromEntries(Object.entries(changes).filter(([id, v]) => before[id] !== v));
    record(req, "security.encryption.updated", { changes: diff });
    maintenance.run({ trigger: "policy" }).catch(() => {});
    res.json({ ...encryptionView(null), maintenance: { running: true, last: await maintenance.lastReport() } });
  });

  router.post("/encryption/run", async (req, res) => {
    record(req, "security.encryption.run", {});
    const report = await maintenance.run({ trigger: "manual" });
    if (report && report.skipped) return res.status(409).json({ error: "Already running on another server — try again in a few minutes." });
    res.json({ report });
  });

  // ---------- 키 ----------
  router.post("/keys/:purpose/rotate", async (req, res) => {
    const purpose = req.params.purpose;
    const result = await keyring.rotate(db, purpose);
    record(req, "security.key.rotated", { purpose, newKey: result.id });
    if (purpose === "integrity") {
      // 보호 문서의 MAC 을 새 키로 다시 계산 (이전 키는 감사 로그 검증용으로 남음)
      for (const key of integrity.PROTECTED_KEYS) {
        if (documents.has(key) && !documents.meta(key).tampered) await documents.mutate(key, () => undefined, { updatedBy: req.user.username });
      }
    }
    if (purpose === "data") maintenance.run({ trigger: "key-rotation" }).catch(() => {});
    res.json({ keys: keyring.status() });
  });

  // ---------- 서비스 토큰 ----------
  router.get("/tokens", async (req, res) => {
    res.json({ tokens: await apiTokens.list(), scopes: apiTokens.SCOPES });
  });

  router.post("/tokens", async (req, res) => {
    const body = req.body || {};
    const { token, info } = await apiTokens.create({ name: body.name, scopes: body.scopes, allowedCidrs: body.allowedCidrs, expiresInDays: body.expiresInDays, by: req.user.username });
    record(req, "security.token.created", { id: info.id, name: info.name, scopes: info.scopes, allowedCidrs: info.allowedCidrs, expiresAt: info.expiresAt });
    res.status(201).json({ token, info });
  });

  router.delete("/tokens/:id", async (req, res) => {
    const info = await apiTokens.revoke(req.params.id);
    record(req, "security.token.revoked", { id: info.id, name: info.name });
    res.json({ info });
  });

  // ---------- 네트워크 정책 ----------
  router.get("/policy", (req, res) => {
    res.json({ policy: policy.getPolicy(), defaults: policy.DEFAULT_POLICY });
  });

  router.put("/policy", async (req, res) => {
    const before = policy.getPolicy();
    const saved = await policy.updatePolicy(req.body, req.user.username);
    record(req, "security.policy.updated", { before, after: saved });
    res.json({ policy: saved, transport: transportReport() });
  });

  // ---------- 감사 로그 ----------
  router.get("/audit", async (req, res) => {
    res.json(await audit.recent({ limit: req.query.limit, event: req.query.event ? String(req.query.event).slice(0, 100) : undefined }));
  });

  return router;
}

function setupAdmin(app) {
  app.use("/api/admin/security", requireRole("admin"), createRouter());
}

module.exports = { init, start, stop, setupHealth, setupHttp, setupAdmin };
