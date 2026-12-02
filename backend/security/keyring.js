// ==========================================
// 키 계층 (Envelope encryption)
//
//   KEK (Key Encryption Key)  ─ DB 밖에 있다: 파일(권한 600) / 외부 명령(HSM·Vault·OS 키체인) / 환경변수
//     │  AES-256-GCM 으로 감싸서(wrap)
//     ▼
//   DEK (Data Encryption Keys) ─ DB crypto_keys 테이블에 "감싼 상태"로만 저장
//     data       컬럼·시크릿 암호화 (교체 가능, 이전 버전은 복호화용으로 보관)
//     index      검색용 해시(blind index) — 사용자 ID·토큰 조회용 (교체 불가, KEK 교체 시 다시 감싸기만)
//     integrity  설정 문서·감사 로그 위·변조 탐지 MAC
//     session    로그인 쿠키 서명 (교체 시 이전 키로 서명된 쿠키도 만료 전까지 인정)
//
// → DB 덤프(백업·복제본 포함)만 가져가서는 어떤 값도 복호화할 수 없다. KEK 가 있는 앱 서버까지 뚫려야 한다.
// 여러 서버: 모든 서버가 같은 KEK 를 쓰고, DEK 는 DB 복제로 자동 공유. 교체는 NOTIFY 로 즉시 반영.
// ==========================================
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { execSync } = require("child_process");
const { b64u, unb64u, aeadEncrypt, aeadDecrypt, hmac } = require("./primitives");

const DATA_DIR = path.join(__dirname, "..", "data");
const PURPOSES = ["data", "index", "integrity", "session"];
const ROTATABLE = ["data", "integrity", "session"];
const CHANNEL = "haegom_keys";
const LOCK_KEYS = 7310010;
const RELOAD_INTERVAL_MS = 60 * 1000;
const SESSION_GRACE_MS = 7 * 24 * 60 * 60 * 1000;

class KeyringError extends Error {
  constructor(message, status = 500) {
    super(message);
    this.status = status;
  }
}

const state = {
  kek: null,
  kekId: "",
  kekSource: null, // { type, detail }
  legacyKey: null, // enc:v1 복호화용 (이전 버전의 master.key)
  keys: new Map(), // id → { id, purpose, version, key, status, createdAt, retiredAt }
  active: {},
  ready: false,
  loadedAt: null,
  createdThisBoot: false, // 이번 시작에서 키를 처음 만들었는지 (= 신규 설치 또는 이전 버전에서 업그레이드)
};

let stopListening = null;
let reloadTimer = null;

// ------------------------------------------
// KEK 불러오기
// ------------------------------------------
function decodeKey(raw, label) {
  const text = String(raw || "").trim();
  const key = Buffer.from(text, /^[0-9a-f]{64}$/i.test(text) ? "hex" : "base64");
  if (key.length !== 32) throw new KeyringError(`${label} must be 32 bytes (base64 or hex). Generate one with: openssl rand -base64 32`);
  return key;
}

function filePermissionProblem(file) {
  if (process.platform === "win32") return null;
  try {
    const mode = fs.statSync(file).mode & 0o777;
    return mode & 0o077 ? `${file} is readable by other accounts (mode ${mode.toString(8)}) — run: chmod 600 ${file}` : null;
  } catch {
    return null;
  }
}

function legacyKeyFile() {
  return process.env.HAEGOM_MASTER_KEY_FILE || path.join(DATA_DIR, "master.key");
}

function readLegacyKey() {
  if (process.env.HAEGOM_MASTER_KEY) return { key: decodeKey(process.env.HAEGOM_MASTER_KEY, "HAEGOM_MASTER_KEY"), type: "legacy-env" };
  const file = legacyKeyFile();
  if (fs.existsSync(file)) return { key: decodeKey(fs.readFileSync(file, "utf8"), file), type: "legacy-file", detail: file };
  return null;
}

function loadKek({ allowGenerate }) {
  const legacy = readLegacyKey();
  let kek = null;
  let source = null;

  if (process.env.HAEGOM_KEK_COMMAND) {
    // 예: vault kv get -field=kek secret/haegom · security find-generic-password -s haegom-kek -w · pkcs11-tool ...
    let out;
    try {
      out = execSync(process.env.HAEGOM_KEK_COMMAND, { timeout: 15000, stdio: ["ignore", "pipe", "pipe"] }).toString("utf8");
    } catch (err) {
      throw new KeyringError(`HAEGOM_KEK_COMMAND failed: ${(err.stderr && err.stderr.toString().trim()) || err.message}`);
    }
    kek = decodeKey(out, "HAEGOM_KEK_COMMAND output");
    source = { type: "command", detail: "HAEGOM_KEK_COMMAND" };
  } else if (process.env.HAEGOM_KEK_FILE) {
    const file = process.env.HAEGOM_KEK_FILE;
    if (!fs.existsSync(file)) throw new KeyringError(`HAEGOM_KEK_FILE ${file} does not exist`);
    kek = decodeKey(fs.readFileSync(file, "utf8"), file);
    source = { type: "file", detail: file, permissionProblem: filePermissionProblem(file) };
  } else if (process.env.HAEGOM_KEK) {
    kek = decodeKey(process.env.HAEGOM_KEK, "HAEGOM_KEK");
    source = { type: "env", detail: "HAEGOM_KEK" };
  } else if (legacy) {
    // 이전 버전 설치: master.key 를 그대로 KEK 로 사용 (운영 전환 시 HAEGOM_KEK_FILE 로 옮기기)
    kek = legacy.key;
    source = { type: legacy.type, detail: legacy.detail || "HAEGOM_MASTER_KEY", permissionProblem: legacy.detail ? filePermissionProblem(legacy.detail) : null };
  } else {
    const file = path.join(DATA_DIR, "kek.key");
    if (fs.existsSync(file)) {
      kek = decodeKey(fs.readFileSync(file, "utf8"), file);
    } else {
      if (!allowGenerate) {
        throw new KeyringError("No key encryption key configured. Set HAEGOM_KEK_FILE (recommended) or HAEGOM_KEK_COMMAND — see docs/security.md");
      }
      kek = crypto.randomBytes(32);
      fs.mkdirSync(DATA_DIR, { recursive: true });
      fs.writeFileSync(file, kek.toString("base64"), { encoding: "utf8", mode: 0o600 });
      console.log(`[Haegom][keys] 개발용 KEK 생성: ${file} — 운영에서는 HAEGOM_KEK_FILE / HAEGOM_KEK_COMMAND 를 사용하세요`);
    }
    source = { type: "generated", detail: file, permissionProblem: filePermissionProblem(file) };
  }
  return { kek, source, legacyKey: legacy ? legacy.key : null };
}

function kekIdOf(kek) {
  // ⚠️ 이 값은 DB 에 저장돼 있고 서버가 뜰 때마다 대조한다 — hmac 의 계산 방식을 바꾸면 서버가 뜨지 않는다
  return hmac(kek, "haegom/kek-id").toString("hex").slice(0, 16);
}

// ------------------------------------------
// DEK 감싸기 / 풀기
// ------------------------------------------
function wrap(kek, id, keyBytes) {
  const { iv, tag, data } = aeadEncrypt(kek, keyBytes, `haegom/key/${id}`);
  return `w1:${b64u(iv)}:${b64u(tag)}:${b64u(data)}`;
}

function unwrap(kek, id, wrapped) {
  const [version, iv, tag, data] = String(wrapped).split(":");
  if (version !== "w1") throw new KeyringError(`Unknown wrapped key format for ${id}`);
  return aeadDecrypt(kek, { iv: unb64u(iv), tag: unb64u(tag), data: unb64u(data) }, `haegom/key/${id}`);
}

function idOf(purpose, version) {
  return `${purpose}.${version}`;
}

// 세션 서명 키는 express-session 에 문자열로 넘기므로 ASCII(hex) 문자열의 바이트로 보관
function sessionMaterial() {
  return Buffer.from(crypto.randomBytes(48).toString("hex"), "utf8");
}

function initialMaterial(purpose) {
  if (purpose === "session") {
    // 이전 버전의 세션 서명 키를 가져와 기존 로그인이 끊기지 않게
    if (process.env.SESSION_SECRET) return { key: Buffer.from(process.env.SESSION_SECRET, "utf8"), imported: "SESSION_SECRET" };
    const file = process.env.HAEGOM_SESSION_SECRET_FILE || path.join(DATA_DIR, "session.secret");
    if (fs.existsSync(file)) return { key: Buffer.from(fs.readFileSync(file, "utf8").trim(), "utf8"), imported: file };
    return { key: sessionMaterial() };
  }
  return { key: crypto.randomBytes(32) };
}

// ------------------------------------------
// 로드 / 생성
// ------------------------------------------
function applyRows(rows) {
  const keys = new Map();
  const active = {};
  for (const row of rows) {
    if (row.kek_id !== state.kekId) {
      throw new KeyringError(
        `The key encryption key (KEK ${state.kekId}) does not match the one the database was set up with (KEK ${row.kek_id}). ` +
          "Every server must use the same HAEGOM_KEK_FILE / HAEGOM_KEK_COMMAND."
      );
    }
    let key;
    try {
      key = unwrap(state.kek, row.id, row.wrapped_key);
    } catch (err) {
      throw new KeyringError(`Could not unwrap key ${row.id} — it was modified or the KEK is wrong (${err.message})`);
    }
    keys.set(row.id, { id: row.id, purpose: row.purpose, version: row.version, key, status: row.status, createdAt: row.created_at, retiredAt: row.retired_at });
    if (row.status === "active") active[row.purpose] = row.id;
  }
  state.keys = keys;
  state.active = active;
  state.loadedAt = new Date();
}

async function reload(db) {
  const { rows } = await db.query("SELECT * FROM crypto_keys ORDER BY purpose, version");
  applyRows(rows);
}

async function init(db, { allowGenerate = true } = {}) {
  const { kek, source, legacyKey } = loadKek({ allowGenerate });
  state.kek = kek;
  state.kekId = kekIdOf(kek);
  state.kekSource = source;
  state.legacyKey = legacyKey;

  const imported = [];
  await db.withAdvisoryLock(LOCK_KEYS, async (client) => {
    const { rows } = await client.query("SELECT * FROM crypto_keys ORDER BY purpose, version");
    applyRows(rows);
    for (const purpose of PURPOSES) {
      if (state.active[purpose]) continue;
      const hasAny = rows.some((r) => r.purpose === purpose);
      if (hasAny) throw new KeyringError(`No active ${purpose} key in crypto_keys — the table was modified`);
      const id = idOf(purpose, 1);
      const material = initialMaterial(purpose);
      if (purpose === "data") state.createdThisBoot = true;
      if (material.imported) imported.push(material.imported);
      await client.query(
        "INSERT INTO crypto_keys (id, purpose, version, wrapped_key, kek_id, status) VALUES ($1, $2, 1, $3, $4, 'active') ON CONFLICT (id) DO NOTHING",
        [id, purpose, wrap(kek, id, material.key), state.kekId]
      );
    }
    const { rows: fresh } = await client.query("SELECT * FROM crypto_keys ORDER BY purpose, version");
    applyRows(fresh);
  });
  imported.forEach((from) => console.log(`[Haegom][keys] 세션 서명 키를 ${from} 에서 DB 로 옮겼습니다 — 확인 후 ${from} 은 지우세요`));

  state.ready = true;
  if (!stopListening) {
    stopListening = db.listen(
      CHANNEL,
      () => reload(db).catch((err) => console.error("[Haegom][keys] 키 다시 읽기 실패:", err.message)),
      () => reload(db).catch(() => {})
    );
    reloadTimer = setInterval(() => reload(db).catch(() => {}), RELOAD_INTERVAL_MS);
    if (reloadTimer.unref) reloadTimer.unref();
  }
  return status();
}

function stop() {
  if (stopListening) stopListening();
  if (reloadTimer) clearInterval(reloadTimer);
  stopListening = null;
  reloadTimer = null;
}

function assertReady() {
  if (!state.ready) throw new KeyringError("Encryption keys are not loaded yet", 503);
}

function activeKey(purpose) {
  assertReady();
  const id = state.active[purpose];
  if (!id) throw new KeyringError(`No active ${purpose} key`, 503);
  return state.keys.get(id);
}

function keyById(id) {
  assertReady();
  const entry = state.keys.get(id);
  if (!entry) throw new KeyringError(`Encryption key ${id} is not available on this server (reload pending?)`, 503);
  return entry;
}

function createdThisBoot() {
  return state.createdThisBoot;
}

function legacyKey() {
  return state.legacyKey;
}

/** express-session secret 배열: [현재 키, 최근 교체된 키…] */
function sessionSecrets() {
  const active = activeKey("session");
  const list = [active.key.toString("utf8")];
  for (const entry of state.keys.values()) {
    if (entry.purpose !== "session" || entry.id === active.id) continue;
    if (entry.retiredAt && Date.now() - new Date(entry.retiredAt).getTime() < SESSION_GRACE_MS) list.push(entry.key.toString("utf8"));
  }
  return list;
}

// ------------------------------------------
// 교체 (관리자 화면 / CLI)
// ------------------------------------------
async function rotate(db, purpose) {
  if (!ROTATABLE.includes(purpose)) throw new KeyringError(`The ${purpose} key can't be rotated (rotate the KEK instead)`, 400);
  assertReady();
  const result = await db.withAdvisoryLock(LOCK_KEYS, async (client) => {
    await client.query("BEGIN");
    try {
      const { rows } = await client.query("SELECT coalesce(max(version), 0) AS v FROM crypto_keys WHERE purpose = $1", [purpose]);
      const version = Number(rows[0].v) + 1;
      const id = idOf(purpose, version);
      await client.query("UPDATE crypto_keys SET status = 'retired', retired_at = now() WHERE purpose = $1 AND status = 'active'", [purpose]);
      await client.query("INSERT INTO crypto_keys (id, purpose, version, wrapped_key, kek_id, status) VALUES ($1, $2, $3, $4, $5, 'active')", [
        id,
        purpose,
        version,
        wrap(state.kek, id, purpose === "session" ? sessionMaterial() : crypto.randomBytes(32)),
        state.kekId,
      ]);
      await client.query("SELECT pg_notify($1, $2)", [CHANNEL, id]);
      await client.query("COMMIT");
      return { id, version };
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    }
  });
  await reload(db);
  return result;
}

/** KEK 교체: 모든 DEK 를 새 KEK 로 다시 감싼다 (데이터 자체는 다시 암호화할 필요 없음) */
async function rewrapAll(db, newKek) {
  assertReady();
  const newId = kekIdOf(newKek);
  await db.withAdvisoryLock(LOCK_KEYS, async (client) => {
    await client.query("BEGIN");
    try {
      for (const entry of state.keys.values()) {
        await client.query("UPDATE crypto_keys SET wrapped_key = $2, kek_id = $3 WHERE id = $1", [entry.id, wrap(newKek, entry.id, entry.key), newId]);
      }
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    }
  });
  return newId;
}

function status() {
  const byPurpose = {};
  for (const purpose of PURPOSES) {
    const versions = [...state.keys.values()].filter((k) => k.purpose === purpose);
    const active = versions.find((k) => k.status === "active");
    byPurpose[purpose] = {
      activeId: active ? active.id : null,
      activeVersion: active ? active.version : null,
      activeSince: active ? active.createdAt : null,
      retired: versions.filter((k) => k.status !== "active").length,
      rotatable: ROTATABLE.includes(purpose),
    };
  }
  return {
    ready: state.ready,
    kekId: state.kekId,
    kekSource: state.kekSource ? { type: state.kekSource.type, detail: state.kekSource.detail, permissionProblem: state.kekSource.permissionProblem || null } : null,
    legacyKeyPresent: Boolean(state.legacyKey),
    purposes: byPurpose,
    loadedAt: state.loadedAt,
  };
}

module.exports = { init, stop, reload, rotate, rewrapAll, activeKey, keyById, legacyKey, createdThisBoot, sessionSecrets, status, loadKek, kekIdOf, KeyringError, PURPOSES, CHANNEL };
