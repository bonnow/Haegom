// ==========================================
// 구성요소 상태 모으기 — 관리자 > System 화면이 보는 것
//
//   "어시스턴트가 왜 안 되지?" 의 답은 대개 여섯 군데 중 하나에 있다:
//   앱 서버 / PostgreSQL / 벡터 / 암호화 키 / 모델 서버 / 연동 시스템 / 예약 작업.
//   여기서는 권한 없이 확인할 수 있는 것만 본다 — 깊은 점검은 각 화면의 Test 버튼이 한다.
// ==========================================
const fs = require("fs");
const os = require("os");
const path = require("path");

const db = require("../db");
const keyring = require("../security/keyring");
const preflight = require("../security/preflight");
const registry = require("../llm/registry");
const gateway = require("../llm/gateway");
const store = require("../integrations/store");
const { getConnector } = require("../integrations/connectors");
const scheduler = require("../skills/scheduler");
const skillStore = require("../skills/store");
const toolSelector = require("../agent/toolSelector");
const probe = require("./probe");
const supervisor = require("./supervisor");
const staticSite = require("./staticSite");

const NODE = process.env.HAEGOM_NODE_NAME || os.hostname();
const DATA_DIR = path.join(__dirname, "..", "data");

function rounded(n, digits = 1) {
  return Number.isFinite(n) ? Number(n.toFixed(digits)) : null;
}

function gib(bytes) {
  return Number.isFinite(bytes) ? `${rounded(bytes / 1024 ** 3, 1)} GB` : "unknown";
}

function duration(seconds) {
  if (!Number.isFinite(seconds)) return "unknown";
  const d = Math.floor(seconds / 86400);
  const h = Math.floor((seconds % 86400) / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  if (d) return `${d}d ${h}h`;
  if (h) return `${h}h ${m}m`;
  return `${m}m`;
}

// ------------------------------------------
// 1. 이 앱 서버
// ------------------------------------------
function appComponent() {
  const mem = process.memoryUsage();
  let findings = [];
  try {
    findings = (preflight.last().findings || []).filter((f) => f.severity === "critical");
  } catch {
    findings = [];
  }
  return {
    id: "app",
    group: "core",
    label: "앱 서버",
    // 이 응답을 만들고 있다는 것 자체가 살아 있다는 증거다
    state: findings.length ? "warn" : "ok",
    summary: findings.length
      ? `Running, but the security preflight found ${findings.length} thing${findings.length === 1 ? "" : "s"} to fix before going live.`
      : `Running on ${NODE} for ${duration(process.uptime())}.`,
    detail: [
      ["Node name", NODE],
      ["Uptime", duration(process.uptime())],
      ["Process", `pid ${process.pid} · Node ${process.version}`],
      ["Mode", process.env.NODE_ENV || "development"],
      ["TLS", process.env.TLS_CERT_FILE ? "Terminated here" : "Terminated by the reverse proxy"],
      ["Screens", staticSite.built() ? "Served by this server (no separate web server needed)" : "Not built here — a reverse proxy or the Vite dev server is serving them"],
      ["Memory", `${rounded(mem.rss / 1024 ** 2, 0)} MB resident`],
      ...(findings.length ? [["Preflight", findings.slice(0, 3).map((f) => f.title).join(" · ")]] : []),
    ],
  };
}

// ------------------------------------------
// 2. PostgreSQL
// ------------------------------------------
async function databaseComponent() {
  const s = db.status();
  const conn = db.connectionSummary();
  const detail = [
    ["Target", db.describeTarget()],
    ["Hosts", conn.hosts.join(", ") || "—"],
    ["TLS", s.tls && s.tls.ssl ? `${s.tls.version || "on"} (${conn.sslMode})` : `off (${conn.sslMode})`],
    ["Role", s.primary === false ? "Standby — writes will fail" : s.primary === true ? "Primary" : "unknown"],
  ];
  if (s.failovers) detail.push(["Failovers since start", `${s.failovers}${s.lastFailoverAt ? ` · last ${s.lastFailoverAt}` : ""}`]);

  if (!s.ready) {
    return {
      id: "database",
      group: "core",
      label: "PostgreSQL",
      state: "down",
      summary: s.lastError ? `Not connected: ${s.lastError}` : "Not connected.",
      detail,
    };
  }

  let latencyMs = null;
  let size = null;
  try {
    const started = Date.now();
    const { rows } = await db.query("SELECT pg_database_size(current_database())::bigint AS bytes");
    latencyMs = Date.now() - started;
    size = Number(rows[0].bytes);
  } catch (err) {
    detail.push(["Last error", err.message]);
  }

  detail.splice(1, 0, ["Server version", s.serverVersion || "unknown"]);
  if (latencyMs !== null) detail.push(["Round trip", `${latencyMs} ms`]);
  if (size !== null) detail.push(["Database size", gib(size)]);

  return {
    id: "database",
    group: "core",
    label: "PostgreSQL",
    state: s.primary === false ? "warn" : "ok",
    summary:
      s.primary === false
        ? "Connected to a standby — Haegom can read but not write."
        : `Connected to ${db.describeTarget()}${latencyMs !== null ? ` (${latencyMs} ms)` : ""}.`,
    detail,
  };
}

// ------------------------------------------
// 3. 벡터 검색
// ------------------------------------------
async function vectorComponent() {
  const s = db.status();
  const detail = [["Engine", s.hasVector ? "pgvector (in PostgreSQL)" : "JavaScript fallback (no pgvector)"]];
  let rows = null;
  if (s.ready) {
    try {
      const result = await db.query("SELECT count(*)::int AS n FROM vector_items");
      rows = result.rows[0].n;
      detail.push(["Stored vectors", String(rows)]);
    } catch (err) {
      detail.push(["Last error", err.message]);
    }
  }
  const selector = toolSelector.status();
  detail.push(["Tool search index", selector.failed ? "not built — the assistant sees every tool" : `${selector.indexed} tools`]);
  if (s.vectorError) detail.push(["pgvector", s.vectorError]);

  return {
    id: "vectors",
    group: "core",
    label: "벡터 검색",
    state: !s.ready ? "unknown" : s.hasVector ? "ok" : "warn",
    summary: !s.ready
      ? "Waiting for the database."
      : s.hasVector
      ? `pgvector is in use${rows !== null ? ` · ${rows} vectors` : ""}.`
      : "pgvector is not installed — searches fall back to comparing in JavaScript, which is slow above a few thousand rows.",
    detail,
  };
}

// ------------------------------------------
// 4. 암호화 키
// ------------------------------------------
function keyComponent() {
  const k = keyring.status();
  const source = k.kekSource ? k.kekSource.type : "none";
  const problem = k.kekSource && k.kekSource.permissionProblem;
  return {
    id: "keys",
    group: "core",
    label: "암호화 키",
    state: !k.ready ? "down" : problem ? "warn" : "ok",
    summary: !k.ready
      ? "The key hierarchy is not ready — stored credentials cannot be opened."
      : problem
      ? `Key in use, but the key file has a permission problem: ${problem}`
      : `Key in use, held ${source === "file" ? "in a file outside the database" : source}.`,
    detail: [
      ["Key id", k.kekId || "—"],
      ["Key source", source],
      ["Legacy key present", k.legacyKeyPresent ? "yes — some rows still use it" : "no"],
      ...Object.entries(k.purposes || {}).map(([purpose, v]) => [purpose, v.activeVersion ? `v${v.activeVersion}${v.retired ? ` (+${v.retired} retired)` : ""}` : "none"]),
    ],
  };
}

// ------------------------------------------
// 5. 저장 공간
// ------------------------------------------
function storageComponent() {
  const detail = [["Data directory", DATA_DIR]];
  let state = "ok";
  let summary = "Writable.";
  try {
    fs.accessSync(DATA_DIR, fs.constants.W_OK);
  } catch {
    state = "down";
    summary = "The data directory is not writable by the app server.";
  }
  try {
    if (typeof fs.statfsSync === "function") {
      const st = fs.statfsSync(DATA_DIR);
      const free = st.bavail * st.bsize;
      const total = st.blocks * st.bsize;
      const pct = total ? (free / total) * 100 : null;
      detail.push(["Free space", `${gib(free)} of ${gib(total)}${pct !== null ? ` (${rounded(pct, 0)}%)` : ""}`]);
      if (pct !== null && pct < 10 && state === "ok") {
        state = "warn";
        summary = `Only ${rounded(pct, 0)}% of the disk is free — PostgreSQL and the model server will fail before Haegom does.`;
      }
    }
  } catch {
    /* statfs 가 없는 환경 — 용량은 생략 */
  }
  return { id: "storage", group: "core", label: "디스크", state, summary, detail };
}

// ------------------------------------------
// 6. AI 모델 연결
// ------------------------------------------
function urlFieldOf(connector, config) {
  const field = (connector.fields || []).find((f) => f.type === "url" && config[f.key]);
  return field ? config[field.key] : "";
}

async function modelComponents() {
  if (!registry.registryExists()) {
    return [
      {
        id: "models",
        group: "models",
        label: "AI 모델",
        state: "warn",
        summary: "아직 모델 연결이 없어서 해곰이 답할 수 없어요.",
        detail: [],
      },
    ];
  }
  const data = registry.readRegistry();
  const routes = {};
  for (const purpose of registry.PURPOSES) routes[purpose] = gateway.describeRoute(purpose);

  const probes = await Promise.all(
    data.connections.map((connection) => probe.reachable(connection.baseUrl, { label: connection.name }))
  );

  return data.connections.map((connection, i) => {
    const models = data.models.filter((m) => m.connectionId === connection.id);
    const reach = probes[i];
    const usedFor = registry.PURPOSES.filter((p) => (routes[p] || []).some((r) => models.some((m) => m.id === r.modelId)));
    const external = registry.isExternal(connection);
    return {
      id: `model:${connection.id}`,
      group: "models",
      label: connection.name,
      state: reach.ok ? (models.length ? "ok" : "warn") : "down",
      summary: reach.ok
        ? models.length
          ? `Reachable · ${models.length} model${models.length === 1 ? "" : "s"}${usedFor.length ? ` · answering: ${usedFor.join(", ")}` : " · not routed to any purpose"}`
          : "Reachable, but no model has been added on it."
        : `Not reachable: ${reach.reason}`,
      detail: [
        ["Provider", connection.type],
        ["Address", connection.baseUrl],
        ["Network", external ? "Leaves the company network" : "Stays inside the network"],
        ["Models", models.map((m) => m.displayName || m.model).join(", ") || "—"],
        ["Probe", reach.ok ? `connected in ${reach.latencyMs} ms` : reach.reason],
      ],
    };
  });
}

// ------------------------------------------
// 7. 연동 시스템
// ------------------------------------------
async function integrationComponents() {
  if (!store.storeExists()) return [];
  const integrations = store.listIntegrations();
  const probes = await Promise.all(
    integrations.map((integration) => {
      const connector = getConnector(integration.type);
      const url = urlFieldOf(connector, integration.config || {});
      return url ? probe.reachable(url, { label: integration.name }) : Promise.resolve(null);
    })
  );

  return integrations.map((integration, i) => {
    const connector = getConnector(integration.type);
    const reach = probes[i];
    const state = !integration.enabled ? "off" : !reach ? "unknown" : reach.ok ? "ok" : "down";
    return {
      id: `integration:${integration.id}`,
      group: "integrations",
      label: integration.name,
      state,
      summary: !integration.enabled
        ? "Switched off — the assistant is not offered anything from this system."
        : !reach
        ? "No address to check; use Test on the connection page."
        : reach.ok
        ? `Reachable in ${reach.latencyMs} ms.`
        : `Not reachable: ${reach.reason}`,
      detail: [
        ["System", connector.label],
        ["Address", urlFieldOf(connector, integration.config || {}) || "—"],
        ["Actions", `${(integration.actions || []).length}`],
      ],
      link: `/admin/integrations/${encodeURIComponent(integration.id)}`,
    };
  });
}

// ------------------------------------------
// 8. 예약 작업
// ------------------------------------------
function schedulerComponent() {
  let flows = [];
  try {
    flows = scheduler.scheduledFlows();
  } catch {
    flows = [];
  }
  const detail = flows.slice(0, 8).map((flow) => [flow.name, scheduler.describe(flow.definition.trigger)]);
  let published = 0;
  try {
    published = skillStore.list().filter((f) => f.status === "published").length;
  } catch {
    /* 아직 로드 전 */
  }
  return {
    id: "scheduler",
    group: "work",
    label: "예약 플로우",
    state: "ok",
    summary: flows.length
      ? `${flows.length} flow${flows.length === 1 ? "" : "s"} run on a schedule (of ${published} published).`
      : `Nothing runs on a schedule. ${published} flow${published === 1 ? "" : "s"} published.`,
    detail: detail.length ? detail : [["Published flows", String(published)]],
    link: "/admin/flows",
  };
}

// ------------------------------------------
// 전체
// ------------------------------------------
const GROUPS = [
  { id: "core", label: "해곰", description: "앱 서버와 시작하는 데 필요한 것." },
  { id: "models", label: "AI 모델", description: "답변과 임베딩이 나오는 곳." },
  { id: "integrations", label: "연결한 시스템", description: "해곰이 찾아볼 수 있는 곳." },
  { id: "work", label: "예약 작업", description: "아무도 요청하지 않아도 실행되는 플로우." },
  { id: "services", label: "이 서버의 서비스", description: "관리 프로세스가 시작하고 멈출 수 있는 프로세스." },
];

async function settle(promise, id, label, group) {
  try {
    return await promise;
  } catch (err) {
    return { id, group, label, state: "unknown", summary: `확인하지 못했어요: ${err.message}`, detail: [] };
  }
}

async function collect() {
  const [database, vectors, models, integrations, sup] = await Promise.all([
    settle(databaseComponent(), "database", "PostgreSQL", "core"),
    settle(vectorComponent(), "vectors", "Vector search", "core"),
    settle(modelComponents(), "models", "AI models", "models"),
    settle(integrationComponents(), "integrations", "Connected systems", "integrations"),
    supervisor.describe(),
  ]);

  const serviceComponents = (sup.units || []).map((unit) => ({
    id: `unit:${unit.id}`,
    group: "services",
    label: unit.label || unit.id,
    state: unit.state === "running" ? "ok" : unit.state === "stopped" ? "off" : unit.state === "failed" ? "down" : "unknown",
    summary: unit.detail || (unit.state === "running" ? "Running." : unit.state === "stopped" ? "Stopped." : "State unknown."),
    detail: [
      ["Managed as", `${sup.mode || "?"} · ${unit.unit || unit.id}`],
      ...(unit.since ? [["Since", unit.since]] : []),
    ],
    unit: unit.id,
    // 감독자가 허용한 동작만 버튼으로 그린다 — 눌러도 거절당할 버튼을 보여 주지 않는다
    allow: Array.isArray(unit.allow) ? unit.allow : [],
    controllable: true,
  }));

  const components = [
    appComponent(),
    database,
    vectors,
    keyComponent(),
    storageComponent(),
    ...(Array.isArray(models) ? models : [models]),
    ...(Array.isArray(integrations) ? integrations : [integrations]),
    schedulerComponent(),
    ...serviceComponents,
  ];

  const selfRestart = supervisor.managed();
  return {
    checkedAt: new Date().toISOString(),
    node: NODE,
    groups: GROUPS.filter((g) => components.some((c) => c.group === g.id)),
    components,
    supervisor: {
      connected: sup.connected,
      mode: sup.mode,
      socket: sup.socket,
      // 앱 서버가 죽었을 때 쓰는 최후의 화면 — 필요해지기 전에 주소를 알려 둔다
      console: sup.console ? `http://${sup.console.bind}:${sup.console.port}` : null,
      error: sup.error,
      // 감독자가 없으면 버튼 대신 설명을 보여 준다
      why: sup.connected
        ? null
        : sup.error
        ? sup.error
        : "No supervisor is running beside this server, so Haegom cannot start or stop other services. See docs/operations.md.",
    },
    selfRestart: {
      available: Boolean(selfRestart),
      manager: selfRestart,
      why: selfRestart
        ? null
        : "This server was started by hand, so nothing would bring it back after it stops. Run it under systemd or Docker (or set HAEGOM_SELF_RESTART=1 if something else restarts it).",
    },
  };
}

module.exports = { collect, GROUPS };
