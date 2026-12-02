// ==========================================
// PostgreSQL 연결 (기본 저장소)
//   연결 정보: DATABASE_URL (예: postgresql://haegom_app@db1.corp.local:5432/haegom)
//             또는 PGHOST / PGPORT / PGUSER / PGPASSWORD / PGDATABASE
//   비밀번호  : DATABASE_PASSWORD_FILE (권장 — 파일 권한 600, Docker/K8s secret 마운트) > URL 안의 비밀번호 > PGPASSWORD
//   TLS       : DATABASE_SSLMODE = disable | require | verify-ca | verify-full (운영 기본 verify-full)
//               DATABASE_SSL_CA_FILE (사내 CA), DATABASE_SSL_CERT_FILE + DATABASE_SSL_KEY_FILE (클라이언트 인증서, mTLS)
//               최소 TLS 버전은 DATABASE_TLS_MIN_VERSION (기본 TLSv1.2)
//               (이전 변수 DATABASE_SSL=require / DATABASE_SSL_REJECT_UNAUTHORIZED 도 계속 인식)
//   이중화    : DATABASE_HOSTS=db1.corp:5432,db2.corp:5432 → 쓰기 가능한(primary) 서버를 찾아 연결하고,
//               primary 가 내려가거나 standby 로 바뀌면 다른 서버로 자동 전환 (VIP·HAProxy·PgBouncer 뒤에 둬도 됨)
//   DATABASE_POOL_MAX → 커넥션 풀 크기 (기본 10)
// init(): 연결(재시도) → 스키마 마이그레이션(advisory lock) → pgvector 확인
// ==========================================
const fs = require("fs");
const { EventEmitter } = require("events");
const { Pool, Client } = require("pg");
const { MIGRATIONS } = require("./migrations");

const LOCK_MIGRATE = 7310001;
const HEALTH_INTERVAL_MS = 10 * 1000;
const events = new EventEmitter();
const state = {
  ready: false,
  hasVector: false,
  serverVersion: "",
  database: "",
  host: "",
  connectedAt: null,
  vectorError: "",
  tls: null, // { ssl, version, cipher, mode }
  primary: null, // true/false/null
  hosts: [],
  failovers: 0,
  lastFailoverAt: null,
  lastError: "",
};

let pool = null;
let currentHostIndex = 0;
let healthTimer = null;

// ------------------------------------------
// 연결 설정
// ------------------------------------------
function readFileIf(file, label) {
  if (!file) return undefined;
  try {
    return fs.readFileSync(file, "utf8");
  } catch (err) {
    throw new Error(`${label} (${file}) could not be read: ${err.message}`);
  }
}

function parseHosts(list, defaultPort) {
  return String(list || "")
    .split(",")
    .map((h) => h.trim())
    .filter(Boolean)
    .map((entry) => {
      const m = entry.match(/^\[([^\]]+)\](?::(\d+))?$/) || entry.match(/^([^:]+)(?::(\d+))?$/);
      if (!m) throw new Error(`DATABASE_HOSTS entry '${entry}' must look like host:port`);
      return { host: m[1], port: Number(m[2] || defaultPort || 5432) };
    });
}

function baseSettings() {
  const settings = { user: undefined, password: undefined, database: undefined, hosts: [], params: {} };
  if (process.env.DATABASE_URL) {
    const u = new URL(process.env.DATABASE_URL);
    settings.user = u.username ? decodeURIComponent(u.username) : undefined;
    settings.password = u.password ? decodeURIComponent(u.password) : undefined;
    settings.passwordInUrl = Boolean(u.password);
    settings.database = decodeURIComponent(u.pathname.replace(/^\//, "")) || undefined;
    if (u.hostname) settings.hosts.push({ host: u.hostname.replace(/^\[|\]$/g, ""), port: Number(u.port || 5432) });
    u.searchParams.forEach((value, key) => {
      settings.params[key] = value;
    });
  } else {
    settings.user = process.env.PGUSER;
    settings.password = process.env.PGPASSWORD;
    settings.database = process.env.PGDATABASE || "haegom";
    settings.hosts.push({ host: process.env.PGHOST || "localhost", port: Number(process.env.PGPORT || 5432) });
  }
  if (process.env.DATABASE_HOSTS) settings.hosts = parseHosts(process.env.DATABASE_HOSTS, settings.hosts[0] && settings.hosts[0].port);
  if (process.env.DATABASE_PASSWORD_FILE) settings.password = readFileIf(process.env.DATABASE_PASSWORD_FILE, "DATABASE_PASSWORD_FILE").trim();
  if (!settings.database) settings.database = "haegom";
  return settings;
}

function isLoopback(host) {
  return host === "localhost" || host === "::1" || /^127\./.test(host) || host.startsWith("/");
}

/** TLS 모드 결정 — 운영(NODE_ENV=production)에서 명시하지 않으면 verify-full */
function sslMode(settings) {
  const explicit = process.env.DATABASE_SSLMODE || settings.params.sslmode;
  if (explicit) return explicit;
  if (process.env.DATABASE_SSL === "require") return process.env.DATABASE_SSL_REJECT_UNAUTHORIZED === "false" ? "require" : "verify-full";
  if (process.env.NODE_ENV === "production") return "verify-full";
  return "disable";
}

function sslOptions(mode, host) {
  if (!mode || mode === "disable" || mode === "allow" || mode === "prefer") return false;
  if (!["require", "verify-ca", "verify-full"].includes(mode)) throw new Error(`DATABASE_SSLMODE '${mode}' is not supported (disable, require, verify-ca, verify-full)`);
  const options = {
    minVersion: process.env.DATABASE_TLS_MIN_VERSION || "TLSv1.2",
    rejectUnauthorized: mode !== "require",
    ca: readFileIf(process.env.DATABASE_SSL_CA_FILE, "DATABASE_SSL_CA_FILE"),
    cert: readFileIf(process.env.DATABASE_SSL_CERT_FILE, "DATABASE_SSL_CERT_FILE"),
    key: readFileIf(process.env.DATABASE_SSL_KEY_FILE, "DATABASE_SSL_KEY_FILE"),
  };
  if (process.env.DATABASE_SSL_SERVERNAME) options.servername = process.env.DATABASE_SSL_SERVERNAME;
  // verify-ca: 인증서 체인만 확인, 호스트 이름은 확인하지 않음
  if (mode === "verify-ca") options.checkServerIdentity = () => undefined;
  if (!options.ca) delete options.ca;
  if (!options.cert) delete options.cert;
  if (!options.key) delete options.key;
  return options;
}

function connectionOptions(hostIndex = currentHostIndex) {
  const settings = baseSettings();
  const target = settings.hosts[hostIndex % settings.hosts.length];
  const mode = sslMode(settings);
  return {
    host: target.host,
    port: target.port,
    user: settings.user,
    password: settings.password,
    database: settings.database,
    ssl: sslOptions(mode, target.host),
    max: Number(process.env.DATABASE_POOL_MAX) || 10,
    idleTimeoutMillis: 30 * 1000,
    connectionTimeoutMillis: 10 * 1000,
    application_name: "haegom",
    keepAlive: true,
  };
}

/** 보안 점검용 연결 요약 (비밀번호 제외) */
function connectionSummary() {
  const settings = baseSettings();
  return {
    hosts: settings.hosts.map((h) => `${h.host}:${h.port}`),
    user: settings.user || null,
    database: settings.database,
    sslMode: sslMode(settings),
    caFile: Boolean(process.env.DATABASE_SSL_CA_FILE),
    clientCert: Boolean(process.env.DATABASE_SSL_CERT_FILE && process.env.DATABASE_SSL_KEY_FILE),
    passwordSource: process.env.DATABASE_PASSWORD_FILE ? "file" : settings.passwordInUrl ? "url" : process.env.PGPASSWORD ? "env" : "none",
    allLoopback: settings.hosts.every((h) => isLoopback(h.host)),
  };
}

// 로그에 비밀번호가 남지 않게
function describeTarget(hostIndex = currentHostIndex) {
  try {
    const o = connectionOptions(hostIndex);
    return `${o.host}:${o.port}/${o.database}`;
  } catch {
    return "(DATABASE_URL)";
  }
}

// ------------------------------------------
// 풀 · 페일오버
// ------------------------------------------
// 이 오류가 나면 "지금 붙어 있는 서버가 primary 가 아니거나 죽었다"로 보고 다시 찾는다
const FAILOVER_CODES = new Set(["57P01", "57P02", "57P03", "25006", "08000", "08001", "08003", "08004", "08006", "ECONNREFUSED", "ECONNRESET", "ETIMEDOUT", "EHOSTUNREACH", "ENETUNREACH", "ENOTFOUND", "EPIPE"]);

function isFailoverError(err) {
  if (!err) return false;
  if (FAILOVER_CODES.has(err.code)) return true;
  return /Connection terminated|connection timeout|read-only transaction|server closed the connection/i.test(err.message || "");
}

function createPool(hostIndex) {
  const p = new Pool(connectionOptions(hostIndex));
  p.on("error", (err) => {
    console.error(`[Haegom][db] 유휴 커넥션 오류 (${describeTarget(hostIndex)}):`, err.message);
    if (isFailoverError(err)) scheduleFailover(err);
  });
  return p;
}

function getPool() {
  if (!pool) pool = createPool(currentHostIndex);
  return pool;
}

/** 각 서버에 붙어 보고 primary(쓰기 가능)를 찾는다 → index, 없으면 -1 */
async function findPrimary(startIndex = currentHostIndex) {
  const count = Math.max(1, baseSettings().hosts.length);
  const errors = [];
  for (let n = 0; n < count; n++) {
    const index = (startIndex + n) % count;
    const client = new Client({ ...connectionOptions(index), connectionTimeoutMillis: 5000 });
    client.on("error", () => {});
    try {
      await client.connect();
      const { rows } = await client.query("SELECT pg_is_in_recovery() AS standby");
      if (!rows[0].standby) return { index };
      errors.push(`${describeTarget(index)} is a standby`);
    } catch (err) {
      errors.push(`${describeTarget(index)}: ${[err.code, err.message].filter(Boolean).join(" ")}`);
      if (!errors.code) errors.code = err.code;
    } finally {
      client.end().catch(() => {});
    }
  }
  return { index: -1, errors };
}

let failoverPromise = null;
function scheduleFailover(reason) {
  if (failoverPromise || !state.ready) return failoverPromise;
  failoverPromise = (async () => {
    state.lastError = reason ? reason.message : "";
    const found = await findPrimary(currentHostIndex);
    if (found.index === -1) {
      state.primary = false;
      console.error(`[Haegom][db] 🚨 쓰기 가능한 PostgreSQL 서버를 찾지 못했습니다 — ${found.errors.join("; ")}`);
      return false;
    }
    state.primary = true;
    if (found.index === currentHostIndex && pool) return false;
    const old = pool;
    currentHostIndex = found.index;
    pool = createPool(currentHostIndex);
    state.host = describeTarget();
    state.failovers += 1;
    state.lastFailoverAt = new Date().toISOString();
    console.warn(`[Haegom][db] ⚠️ primary 전환 → ${state.host}`);
    if (old) setTimeout(() => old.end().catch(() => {}), 5000).unref();
    await refreshTlsStatus().catch(() => {});
    events.emit("failover", { host: state.host });
    return true;
  })()
    .catch((err) => {
      console.error("[Haegom][db] 페일오버 처리 실패:", err.message);
      return false;
    })
    .finally(() => {
      setTimeout(() => {
        failoverPromise = null;
      }, 2000).unref();
    });
  return failoverPromise;
}

async function query(text, params) {
  try {
    return await getPool().query(text, params);
  } catch (err) {
    if (isFailoverError(err)) scheduleFailover(err);
    throw err;
  }
}

async function connectClient() {
  try {
    return await getPool().connect();
  } catch (err) {
    if (isFailoverError(err)) scheduleFailover(err);
    throw err;
  }
}

// 트랜잭션: fn(client) 가 던지면 롤백
async function tx(fn) {
  const client = await connectClient();
  try {
    await client.query("BEGIN");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    try {
      await client.query("ROLLBACK");
    } catch {
      // 연결이 끊긴 경우 등
    }
    if (isFailoverError(err)) scheduleFailover(err);
    throw err;
  } finally {
    client.release();
  }
}

/**
 * 여러 서버(인스턴스) 중 하나만 실행해야 하는 작업 (마이그레이션, 정리 작업)
 * @returns fn 결과, 다른 인스턴스가 잡고 있으면 (wait=false 일 때) null
 */
async function withAdvisoryLock(key, fn, { wait = true } = {}) {
  const client = await connectClient();
  try {
    if (wait) {
      await client.query("SELECT pg_advisory_lock($1)", [key]);
    } else {
      const { rows } = await client.query("SELECT pg_try_advisory_lock($1) AS locked", [key]);
      if (!rows[0].locked) return null;
    }
    try {
      return await fn(client);
    } finally {
      await client.query("SELECT pg_advisory_unlock($1)", [key]).catch(() => {});
    }
  } finally {
    client.release();
  }
}

async function connectWithRetry(attempts) {
  let lastError;
  for (let i = 1; i <= attempts; i++) {
    try {
      const found = await findPrimary(currentHostIndex);
      if (found.index === -1) throw Object.assign(new Error(found.errors.join("; ")), { code: found.errors.code });
      if (found.index !== currentHostIndex || !pool) {
        if (pool) pool.end().catch(() => {});
        currentHostIndex = found.index;
        pool = createPool(currentHostIndex);
      }
      const { rows } = await getPool().query("SELECT current_setting('server_version') AS version, current_database() AS database");
      return rows[0];
    } catch (err) {
      lastError = err;
      if (i < attempts) {
        console.warn(`[Haegom][db] ${describeTarget()} 연결 실패 (${err.code || err.message}) — ${i}/${attempts}, 3초 후 재시도`);
        await new Promise((r) => setTimeout(r, 3000));
      }
    }
  }
  throw lastError;
}

// 스키마 변경은 별도 계정으로 할 수 있다 (앱 계정에는 DDL 권한을 주지 않는 최소 권한 구성 — deploy/postgres/roles.sql)
function migrationClientOptions() {
  const options = connectionOptions();
  if (process.env.DATABASE_MIGRATION_USER) {
    options.user = process.env.DATABASE_MIGRATION_USER;
    options.password = process.env.DATABASE_MIGRATION_PASSWORD_FILE
      ? readFileIf(process.env.DATABASE_MIGRATION_PASSWORD_FILE, "DATABASE_MIGRATION_PASSWORD_FILE").trim()
      : process.env.DATABASE_MIGRATION_PASSWORD;
  }
  return options;
}

async function withMigrationClient(fn) {
  if (!process.env.DATABASE_MIGRATION_USER) {
    const client = await connectClient();
    try {
      return await fn(client);
    } finally {
      client.release();
    }
  }
  const client = new Client(migrationClientOptions());
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end().catch(() => {});
  }
}

async function migrate() {
  await withMigrationClient(async (client) => {
    await client.query("SELECT pg_advisory_lock($1)", [LOCK_MIGRATE]);
    try {
      await client.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
        id text PRIMARY KEY,
        applied_at timestamptz NOT NULL DEFAULT now()
      )`);
      const { rows } = await client.query("SELECT id FROM schema_migrations");
      const applied = new Set(rows.map((r) => r.id));
      for (const migration of MIGRATIONS) {
        if (applied.has(migration.id)) continue;
        await client.query("BEGIN");
        try {
          await client.query(migration.sql);
          await client.query("INSERT INTO schema_migrations (id) VALUES ($1)", [migration.id]);
          await client.query("COMMIT");
          console.log(`[Haegom][db] 마이그레이션 적용: ${migration.id}`);
        } catch (err) {
          await client.query("ROLLBACK");
          throw new Error(`Migration ${migration.id} failed: ${err.message}`);
        }
      }
    } finally {
      await client.query("SELECT pg_advisory_unlock($1)", [LOCK_MIGRATE]).catch(() => {});
    }
  });
}

// pgvector: 설치돼 있으면 확장을 켜고, 벡터 컬럼을 만든다 (없어도 나머지 기능은 동작)
async function setupVector() {
  try {
    await withMigrationClient(async (client) => {
      await client.query("CREATE EXTENSION IF NOT EXISTS vector");
    });
  } catch (err) {
    state.vectorError = err.message;
  }
  const { rows } = await query("SELECT to_regtype('vector') IS NOT NULL AS available");
  state.hasVector = Boolean(rows[0].available);
  if (state.hasVector) {
    state.vectorError = "";
    try {
      await withMigrationClient(async (client) => {
        await client.query("ALTER TABLE conversations ADD COLUMN IF NOT EXISTS summary_embedding vector");
        await client.query("ALTER TABLE vector_items ADD COLUMN IF NOT EXISTS embedding_vec vector");
      });
    } catch (err) {
      state.vectorError = err.message;
    }
  } else {
    console.warn(
      `[Haegom][db] ⚠️ pgvector 확장을 쓸 수 없습니다 — 대화 요약 임베딩은 저장하지 않고, 티켓 어시스턴트 벡터 검색은 서버에서 계산합니다. (${state.vectorError || "extension not installed"})`
    );
  }
}

async function refreshTlsStatus() {
  const { rows } = await query("SELECT ssl, version, cipher FROM pg_stat_ssl WHERE pid = pg_backend_pid()");
  const summary = connectionSummary();
  state.tls = rows.length ? { ssl: rows[0].ssl, version: rows[0].version, cipher: rows[0].cipher, mode: summary.sslMode } : { ssl: false, mode: summary.sslMode };
  return state.tls;
}

// primary 가 standby 로 바뀌었는지(수동 전환 등) 주기적으로 확인
function startHealthCheck() {
  if (healthTimer) return;
  healthTimer = setInterval(async () => {
    try {
      const { rows } = await getPool().query("SELECT pg_is_in_recovery() AS standby");
      state.primary = !rows[0].standby;
      if (rows[0].standby) scheduleFailover(new Error("connected server is now a standby"));
    } catch (err) {
      state.primary = null;
      state.lastError = err.message;
      if (isFailoverError(err)) scheduleFailover(err);
    }
  }, HEALTH_INTERVAL_MS);
  if (healthTimer.unref) healthTimer.unref();
}

async function init({ migrateSchema = true, attempts = 10 } = {}) {
  state.hosts = baseSettings().hosts.map((h) => `${h.host}:${h.port}`);
  const info = await connectWithRetry(attempts).catch((err) => {
    const hint =
      err.code === "3D000"
        ? "데이터베이스가 없습니다 — createdb haegom 으로 만들거나 DATABASE_URL 을 확인하세요."
        : err.code === "28P01" || err.code === "28000"
          ? "사용자 이름/비밀번호(DATABASE_PASSWORD_FILE)와 pg_hba.conf 를 확인하세요."
          : /certificate|self[- ]signed|TLS|SSL/i.test(err.message)
            ? "TLS 설정(DATABASE_SSLMODE, DATABASE_SSL_CA_FILE)을 확인하세요."
            : "PostgreSQL 이 실행 중인지, backend/.env 의 DATABASE_URL / DATABASE_HOSTS 가 맞는지 확인하세요.";
    throw new Error(`PostgreSQL(${describeTarget()})에 연결할 수 없습니다: ${err.message}\n   → ${hint}`);
  });
  state.serverVersion = info.version;
  state.database = info.database;
  state.host = describeTarget();
  state.connectedAt = new Date().toISOString();
  state.primary = true;
  const major = Number(String(info.version).split(".")[0]);
  if (major && major < 14) console.warn(`[Haegom][db] ⚠️ PostgreSQL ${info.version} — 14 이상을 권장합니다.`);

  if (migrateSchema) await migrate();
  await setupVector();
  await refreshTlsStatus();
  state.ready = true;
  startHealthCheck();
  const tls = state.tls && state.tls.ssl ? `TLS ${state.tls.version}` : "TLS 없음";
  console.log(`[Haegom][db] PostgreSQL ${info.version} 연결됨 (${describeTarget()}, ${tls}, pgvector ${state.hasVector ? "사용" : "없음"})`);
  return state;
}

// LISTEN 전용 커넥션 (다른 서버가 설정을 바꾸면 캐시 갱신) — 끊기면(페일오버 포함) 현재 primary 로 다시 연결
function listen(channel, onMessage, onReconnect) {
  if (!/^[a-z_][a-z0-9_]*$/.test(channel)) throw new Error(`Invalid channel name ${channel}`);
  let client = null;
  let stopped = false;
  let reconnecting = false;
  function retry() {
    if (stopped || reconnecting) return;
    reconnecting = true;
    setTimeout(() => {
      reconnecting = false;
      connect()
        .then((ok) => ok && onReconnect && onReconnect())
        .catch(() => {});
    }, 5000).unref();
  }
  async function connect() {
    if (stopped) return false;
    client = new Client(connectionOptions());
    client.on("error", () => {});
    client.on("end", retry);
    client.on("notification", (msg) => {
      if (msg.channel === channel) onMessage(msg.payload);
    });
    try {
      await client.connect();
      await client.query(`LISTEN ${channel}`);
      return true;
    } catch (err) {
      console.warn(`[Haegom][db] LISTEN ${channel} 실패 (${err.message}) — 5초 후 재시도`);
      try {
        await client.end();
      } catch {
        // 이미 끊김
      }
      retry();
      return false;
    }
  }
  const onFailover = () => {
    if (client) client.end().catch(() => {});
  };
  events.on("failover", onFailover);
  connect();
  return () => {
    stopped = true;
    events.off("failover", onFailover);
    if (client) client.end().catch(() => {});
  };
}

async function close() {
  if (healthTimer) clearInterval(healthTimer);
  healthTimer = null;
  state.ready = false;
  if (pool) {
    const p = pool;
    pool = null;
    await p.end();
  }
}

function status() {
  return { ...state };
}

module.exports = { init, query, tx, withAdvisoryLock, listen, close, status, getPool, describeTarget, connectionSummary, refreshTlsStatus, events, isFailoverError };
