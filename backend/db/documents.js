// ==========================================
// 설정 문서 저장소 (app_documents)
//   읽기: 메모리 캐시에서 동기로 (요청마다 DB 를 치지 않음)
//   쓰기: mutate(key, fn) — 트랜잭션 안에서 행을 잠그고(FOR UPDATE) 최신 값에 fn 을 적용한 뒤 저장
//         → 여러 관리자/여러 서버가 동시에 바꿔도 변경이 사라지지 않음
//   다른 서버의 변경은 LISTEN/NOTIFY 로 받아 캐시를 갱신
//   + 30초마다 버전을 비교해 놓친 알림(DB 페일오버 중 등)을 보정
//   보안 설정 문서(auth, integrations, llm.registry, security.*)는 무결성 MAC 을 함께 저장·검증 (security/integrity.js)
// ==========================================
const db = require("./index");
const integrity = require("../security/integrity");

const CHANNEL = "haegom_documents";
const RESYNC_INTERVAL_MS = 30 * 1000;
const cache = new Map(); // key → { value, version, updatedAt, tampered }
let loaded = false;
let stopListening = null;
let resyncTimer = null;
const tamperListeners = [];

function clone(value) {
  return value === undefined ? undefined : structuredClone(value);
}

function toEntry(row) {
  const entry = { value: row.value, version: row.version, updatedAt: row.updated_at, tampered: false, digest: row.digest };
  if (integrity.isProtected(row.key) && !integrity.verifyDocument(row.key, row.value, row.mac)) {
    entry.tampered = true;
    const previous = cache.get(row.key);
    if (!previous || !previous.tampered || previous.version !== row.version) {
      console.error(`[Haegom][integrity] 🚨 '${row.key}' 설정의 무결성 검증 실패 — DB 에서 직접 변경된 것으로 보여 사용을 중단합니다`);
      tamperListeners.forEach((fn) => {
        try {
          fn(row.key);
        } catch {
          // 알림 실패는 무시
        }
      });
    }
  }
  return entry;
}

async function reloadKey(key) {
  const { rows } = await db.query("SELECT key, value, version, updated_at, mac, md5(value::text || coalesce(mac, '')) AS digest FROM app_documents WHERE key = $1", [key]);
  if (rows.length) cache.set(key, toEntry(rows[0]));
  else cache.delete(key);
}

// 버전 번호만이 아니라 내용 해시도 비교 — DB 에서 버전은 그대로 두고 값만 바꾼 경우도 30초 안에 잡아낸다
async function resync() {
  const { rows } = await db.query("SELECT key, version, md5(value::text || coalesce(mac, '')) AS digest FROM app_documents");
  const seen = new Set();
  for (const row of rows) {
    seen.add(row.key);
    const entry = cache.get(row.key);
    if (!entry || entry.version !== row.version || entry.digest !== row.digest) await reloadKey(row.key);
  }
  for (const key of [...cache.keys()]) if (!seen.has(key)) cache.delete(key);
}

async function load() {
  const { rows } = await db.query("SELECT key, value, version, updated_at, mac, md5(value::text || coalesce(mac, '')) AS digest FROM app_documents");
  const next = new Map();
  for (const row of rows) next.set(row.key, toEntry(row));
  cache.clear();
  for (const [k, v] of next) cache.set(k, v);
  loaded = true;
  if (!stopListening) {
    stopListening = db.listen(
      CHANNEL,
      (key) => reloadKey(key).catch((err) => console.warn(`[Haegom][db] 설정 캐시 갱신 실패 (${key}):`, err.message)),
      () => load().catch(() => {})
    );
    resyncTimer = setInterval(() => resync().catch(() => {}), RESYNC_INTERVAL_MS);
    if (resyncTimer.unref) resyncTimer.unref();
  }
}

function assertLoaded() {
  if (!loaded) throw new Error("Settings are not loaded yet — call db.init() and documents.load() first");
}

/** 동기 읽기 (복사본). 없으면 fallback (값 또는 함수). 무결성 검증에 실패한 문서는 IntegrityError */
function get(key, fallback) {
  assertLoaded();
  const entry = cache.get(key);
  if (entry && entry.tampered) throw new integrity.IntegrityError(key);
  if (entry) return clone(entry.value);
  return typeof fallback === "function" ? fallback() : clone(fallback);
}

function has(key) {
  assertLoaded();
  return cache.has(key);
}

function meta(key) {
  const entry = cache.get(key);
  return entry ? { version: entry.version, updatedAt: entry.updatedAt, tampered: entry.tampered } : null;
}

/** 무결성 검증에 실패한 문서 키 목록 */
function tamperedKeys() {
  return [...cache.entries()].filter(([, e]) => e.tampered).map(([k]) => k);
}

function onTamper(fn) {
  tamperListeners.push(fn);
}

// 행을 잠그고 compute(draft) → { next, result } 를 저장
async function writeLocked(key, compute, { fallback, updatedBy = null } = {}) {
  assertLoaded();
  const initial = typeof fallback === "function" ? fallback() : fallback === undefined ? {} : clone(fallback);
  const outcome = await db.tx(async (client) => {
    // 행이 없으면 먼저 만들어 두고 잠근다 (동시 생성 경쟁 방지). compute 가 실패하면 롤백으로 함께 사라짐
    const initialMac = integrity.isProtected(key) ? integrity.macDocument(key, initial) : null;
    await client.query("INSERT INTO app_documents (key, value, mac) VALUES ($1, $2::jsonb, $3) ON CONFLICT (key) DO NOTHING", [key, JSON.stringify(initial), initialMac]);
    const { rows } = await client.query("SELECT key, value, version, mac FROM app_documents WHERE key = $1 FOR UPDATE", [key]);
    // 변조된 문서 위에 덮어써서 "세탁"하지 못하게 — 복구는 CLI(reseal) 로만
    if (integrity.isProtected(key) && !integrity.verifyDocument(key, rows[0].value, rows[0].mac)) throw new integrity.IntegrityError(key);
    const { next, result } = await compute(clone(rows[0].value));
    const version = rows[0].version + 1;
    const mac = integrity.isProtected(key) ? integrity.macDocument(key, next) : null;
    const { rows: saved } = await client.query(
      "UPDATE app_documents SET value = $2::jsonb, version = $3, updated_at = now(), updated_by = $4, mac = $5 WHERE key = $1 RETURNING updated_at, md5(value::text || coalesce(mac, '')) AS digest",
      [key, JSON.stringify(next), version, updatedBy, mac]
    );
    await client.query("SELECT pg_notify($1, $2)", [CHANNEL, key]);
    return { next, result, version, updatedAt: saved[0].updated_at, digest: saved[0].digest };
  });
  // 호출한 쪽이 반환값을 고쳐도 캐시가 오염되지 않게 복사본을 둔다
  cache.set(key, { value: clone(outcome.next), version: outcome.version, updatedAt: outcome.updatedAt, tampered: false, digest: outcome.digest });
  return outcome.result;
}

/**
 * 잠금 후 수정: fn(draft) 가 draft 를 바꾸고 원하는 값을 반환
 * @returns fn 의 반환값
 */
function mutate(key, fn, options = {}) {
  return writeLocked(key, async (draft) => ({ next: draft, result: await fn(draft) }), options);
}

/** 전체 교체 */
function set(key, value, options = {}) {
  return writeLocked(key, () => ({ next: value, result: clone(value) }), options);
}

/** 없을 때만 저장 (이전 데이터 가져오기용). 저장했으면 true */
async function insertIfMissing(key, value, updatedBy = "import") {
  const mac = integrity.isProtected(key) ? integrity.macDocument(key, value) : null;
  const { rowCount } = await db.query(
    "INSERT INTO app_documents (key, value, updated_by, mac) VALUES ($1, $2::jsonb, $3, $4) ON CONFLICT (key) DO NOTHING",
    [key, JSON.stringify(value), updatedBy, mac]
  );
  if (rowCount) await reloadKey(key);
  return rowCount > 0;
}

function stop() {
  if (stopListening) stopListening();
  if (resyncTimer) clearInterval(resyncTimer);
  stopListening = null;
  resyncTimer = null;
}

module.exports = { load, resync, get, has, meta, mutate, set, insertIfMissing, stop, tamperedKeys, onTamper, CHANNEL };
