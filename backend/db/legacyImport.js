// ==========================================
// 이전 JSON 파일 → PostgreSQL 한 번만 가져오기
//   auth.json, data/llm/registry.json · usage.json, data/integrations/integrations.json · activity.json,
//   data/widgets/default-layout.json · user-layouts.json · custom/(registry.json + HTML), mapping.json, schedule.json
// DB 에 이미 있는 항목은 건드리지 않는다. 원래 파일은 지우지 않으니 확인 후 직접 정리할 것 (auth.json 등에는 시크릿이 있음)
// ==========================================
const fs = require("fs");
const path = require("path");
const db = require("./index");
const documents = require("./documents");

const ROOT = path.join(__dirname, "..");
const LOCK_IMPORT = 7310002;
const META_KEY = "legacy_import";

function readJsonIfExists(file) {
  if (!fs.existsSync(file)) return null;
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (err) {
    console.warn(`[Haegom][db] ${file} 을 읽지 못해 건너뜁니다: ${err.message}`);
    return null;
  }
}

function paths() {
  const data = path.join(ROOT, "data");
  return {
    auth: process.env.HAEGOM_AUTH_FILE || path.join(ROOT, "auth.json"),
    llmRegistry: path.join(process.env.HAEGOM_LLM_DATA_DIR || path.join(data, "llm"), "registry.json"),
    llmUsage: path.join(process.env.HAEGOM_LLM_DATA_DIR || path.join(data, "llm"), "usage.json"),
    integrations: path.join(process.env.HAEGOM_INTEGRATIONS_DATA_DIR || path.join(data, "integrations"), "integrations.json"),
    activity: path.join(process.env.HAEGOM_INTEGRATIONS_DATA_DIR || path.join(data, "integrations"), "activity.json"),
    widgetDir: process.env.HAEGOM_WIDGET_DATA_DIR || path.join(data, "widgets"),
    mapping: path.join(ROOT, "mapping.json"),
    schedule: path.join(ROOT, "schedule.json"),
  };
}

async function importDocuments(p, report) {
  const docs = [
    ["auth", p.auth],
    ["llm.registry", p.llmRegistry],
    ["integrations", p.integrations],
    ["widgets.default-layout", path.join(p.widgetDir, "default-layout.json")],
    ["widgets.custom", path.join(p.widgetDir, "custom", "registry.json")],
    ["servicenow.mapping", p.mapping],
    ["servicenow.schedule", p.schedule],
  ];
  for (const [key, file] of docs) {
    const value = readJsonIfExists(file);
    if (value === null) continue;
    if (await documents.insertIfMissing(key, value)) report.documents.push(key);
  }
}

async function importWidgetFiles(p, report) {
  const registry = readJsonIfExists(path.join(p.widgetDir, "custom", "registry.json"));
  for (const widget of (registry && registry.widgets) || []) {
    for (const version of widget.versions || []) {
      const file = path.join(p.widgetDir, "custom", widget.type, `v${version.version}.html`);
      if (!fs.existsSync(file)) continue;
      const { rowCount } = await db.query(
        "INSERT INTO custom_widget_files (widget_type, version, html) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING",
        [widget.type, version.version, fs.readFileSync(file, "utf8")]
      );
      report.widgetFiles += rowCount;
    }
  }
  const users = readJsonIfExists(path.join(p.widgetDir, "user-layouts.json"));
  for (const [userId, entry] of Object.entries((users && users.users) || {})) {
    const { rowCount } = await db.query(
      "INSERT INTO user_widget_layouts (user_id, layout, updated_at) VALUES ($1, $2::jsonb, $3) ON CONFLICT DO NOTHING",
      [userId, JSON.stringify(entry.layout || []), entry.updatedAt ? new Date(entry.updatedAt) : new Date()]
    );
    report.userLayouts += rowCount;
  }
}

async function importUsage(p, report) {
  const usage = readJsonIfExists(p.llmUsage);
  for (const [day, bucket] of Object.entries((usage && usage.days) || {})) {
    for (const [key, row] of Object.entries(bucket)) {
      const [modelId, purpose] = key.split("|");
      const { rowCount } = await db.query(
        `INSERT INTO llm_usage_daily (day, model_id, purpose, requests, errors, prompt_tokens, completion_tokens, latency_ms_total, fallbacks, cost_usd, priced_requests)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) ON CONFLICT DO NOTHING`,
        [day, modelId, purpose || "chat", row.requests || 0, row.errors || 0, row.promptTokens || 0, row.completionTokens || 0, row.latencyMsTotal || 0, row.fallbacks || 0, row.costUsd || 0, row.pricedRequests || 0]
      );
      report.usageRows += rowCount;
    }
  }
}

async function importActivity(p, report) {
  const entries = readJsonIfExists(p.activity);
  if (!Array.isArray(entries) || !entries.length) return;
  const { rows } = await db.query("SELECT count(*)::int AS n FROM tool_activity");
  if (rows[0].n > 0) return;
  for (const e of entries) {
    await db.query(
      `INSERT INTO tool_activity (at, source, conversation_id, user_name, user_display_name, integration_id, integration_name, integration_type, action, action_label, risk, confirmed, ok, error, latency_ms, arguments)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)`,
      [
        e.at ? new Date(e.at) : new Date(),
        e.source || "portal",
        e.conversationId || null,
        e.user || null,
        e.userName || null,
        e.integrationId || null,
        e.integrationName || null,
        e.integrationType || null,
        e.action || null,
        e.actionLabel || null,
        e.risk || null,
        typeof e.confirmed === "boolean" ? e.confirmed : null,
        Boolean(e.ok),
        e.error || null,
        Number(e.latencyMs) || 0,
        e.arguments || null,
      ]
    );
    report.activityRows += 1;
  }
}

async function runLegacyImport() {
  return db.withAdvisoryLock(LOCK_IMPORT, async () => {
    const { rows } = await db.query("SELECT value FROM app_meta WHERE key = $1", [META_KEY]);
    if (rows.length) return null;
    const p = paths();
    const report = { documents: [], widgetFiles: 0, userLayouts: 0, usageRows: 0, activityRows: 0, importedAt: new Date().toISOString() };
    await importDocuments(p, report);
    await importWidgetFiles(p, report);
    await importUsage(p, report);
    await importActivity(p, report);
    await db.query("INSERT INTO app_meta (key, value) VALUES ($1, $2::jsonb) ON CONFLICT (key) DO NOTHING", [META_KEY, JSON.stringify(report)]);
    const imported = report.documents.length + report.widgetFiles + report.userLayouts + report.usageRows + report.activityRows;
    if (imported) {
      console.log(
        `[Haegom][db] 이전 JSON 데이터를 PostgreSQL 로 가져왔습니다: 설정 ${report.documents.join(", ") || "없음"}, 위젯 파일 ${report.widgetFiles}, 사용자 배치 ${report.userLayouts}, 사용량 ${report.usageRows}, 실행 기록 ${report.activityRows}`
      );
      console.log("[Haegom][db] 원래 파일(auth.json, data/*.json)은 그대로 두었습니다. 확인 후 백업하고 지워도 됩니다.");
    }
    return report;
  });
}

async function getImportReport() {
  const { rows } = await db.query("SELECT value FROM app_meta WHERE key = $1", [META_KEY]);
  return rows.length ? rows[0].value : null;
}

module.exports = { runLegacyImport, getImportReport };
