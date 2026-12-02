// ==========================================
// 서비스 토큰 — 사람이 아닌 시스템(ServiceNow 등)이 Haegom API 를 부를 때
//   형식: dsn_<id>_<secret>   (secret 은 32바이트 난수, 발급 화면에서 한 번만 보여준다)
//   저장: token_hash = HMAC(index 키, 토큰) → DB 를 봐도 토큰을 알 수 없고, 만들어 넣을 수도 없다
//         mac = 무결성 MAC (scope·허용 네트워크·만료·폐기 여부를 DB 에서 고치면 토큰이 거부된다)
//   제한: scope(쓸 수 있는 API), 허용 IP/CIDR, 만료일
// ==========================================
const crypto = require("crypto");
const net = require("net");
const db = require("../db");
const fieldCrypto = require("./fieldCrypto");
const integrity = require("./integrity");
const { safeEqual } = require("./primitives");
const { inCidr } = require("./outbound");

const SCOPES = {
  "servicenow.assist": {
    label: "ServiceNow 티켓 도우미",
    description: "POST /api/assist 와 GET /api/mapping — ServiceNow 양식의 AI 버튼이 불러요.",
  },
};

const TOKEN_RE = /^dsn_([a-f0-9]{16})_([A-Za-z0-9_-]{43})$/;
const CACHE_MS = 30 * 1000;
const cache = new Map(); // token hash → { row, at }

class TokenError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

function macOf(row) {
  const iso = (v) => (v ? new Date(v).toISOString() : "");
  return integrity.macRecord("api_token", row.id, row.token_hash, (row.scopes || []).join(","), (row.allowed_cidrs || []).join(","), iso(row.expires_at), iso(row.revoked_at));
}

function verifyMac(row) {
  const iso = (v) => (v ? new Date(v).toISOString() : "");
  return integrity.verifyRecord(row.mac, "api_token", row.id, row.token_hash, (row.scopes || []).join(","), (row.allowed_cidrs || []).join(","), iso(row.expires_at), iso(row.revoked_at));
}

function normalizeCidrs(value) {
  const list = (Array.isArray(value) ? value : String(value || "").split(/[,\n]/)).map((v) => String(v).trim()).filter(Boolean);
  for (const item of list) {
    const [ip, bits] = item.split("/");
    if (!net.isIP(ip) || (bits !== undefined && (!/^\d+$/.test(bits) || Number(bits) > (net.isIPv4(ip) ? 32 : 128)))) {
      throw new TokenError(`'${item}' 은(는) IP 주소나 CIDR 범위가 아니에요 (예: 10.20.0.0/16)`);
    }
  }
  if (list.length > 20) throw new TokenError("허용 네트워크는 최대 20개까지 돼요");
  return [...new Set(list)];
}

function publicRow(r) {
  const iso = (v) => (v ? new Date(v).toISOString() : null);
  return {
    id: r.id,
    name: r.name,
    prefix: `dsn_${r.id}_…`,
    scopes: r.scopes,
    allowedCidrs: r.allowed_cidrs,
    createdBy: r.created_by ? safeOpen(r.created_by) : null,
    createdAt: iso(r.created_at),
    expiresAt: iso(r.expires_at),
    lastUsedAt: iso(r.last_used_at),
    revokedAt: iso(r.revoked_at),
    status: r.revoked_at ? "revoked" : r.expires_at && new Date(r.expires_at) < new Date() ? "expired" : !verifyMac(r) ? "tampered" : "active",
  };
}

function safeOpen(value) {
  try {
    return fieldCrypto.openText("api_tokens.created_by", value);
  } catch {
    return null;
  }
}

async function list() {
  const { rows } = await db.query("SELECT * FROM api_tokens ORDER BY created_at DESC");
  return rows.map(publicRow);
}

async function create({ name, scopes, allowedCidrs, expiresInDays, by }) {
  const label = String(name || "").trim();
  if (!label || label.length > 60) throw new TokenError("토큰 이름을 입력해 주세요 (최대 60자)");
  const scopeList = [...new Set((Array.isArray(scopes) ? scopes : []).map(String))];
  if (!scopeList.length) throw new TokenError("권한을 하나 이상 골라 주세요");
  scopeList.forEach((s) => {
    if (!SCOPES[s]) throw new TokenError(`알 수 없는 권한 '${s}'`);
  });
  const cidrs = normalizeCidrs(allowedCidrs);
  const days = expiresInDays === null || expiresInDays === undefined || expiresInDays === "" ? 365 : Number(expiresInDays);
  if (!Number.isInteger(days) || days < 1 || days > 730) throw new TokenError("만료 기간은 1일에서 730일 사이여야 해요");

  const id = crypto.randomBytes(8).toString("hex");
  const token = `dsn_${id}_${crypto.randomBytes(32).toString("base64url")}`;
  const row = {
    id,
    name: label,
    token_hash: fieldCrypto.indexHash("api-token", token),
    scopes: scopeList,
    allowed_cidrs: cidrs,
    expires_at: new Date(Date.now() + days * 86400 * 1000),
    revoked_at: null,
  };
  row.mac = macOf(row);
  const { rows } = await db.query(
    `INSERT INTO api_tokens (id, name, token_hash, scopes, allowed_cidrs, created_by, expires_at, mac)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *`,
    [row.id, row.name, row.token_hash, row.scopes, row.allowed_cidrs, by ? fieldCrypto.sealText("api_tokens.created_by", by) : null, row.expires_at, row.mac]
  );
  return { token, info: publicRow(rows[0]) };
}

async function revoke(id) {
  const { rows } = await db.query("SELECT * FROM api_tokens WHERE id = $1", [id]);
  if (!rows.length) throw new TokenError("토큰을 찾을 수 없어요", 404);
  const row = rows[0];
  if (row.revoked_at) return publicRow(row);
  row.revoked_at = new Date();
  row.mac = macOf(row);
  const { rows: updated } = await db.query("UPDATE api_tokens SET revoked_at = $2, mac = $3 WHERE id = $1 RETURNING *", [id, row.revoked_at, row.mac]);
  cache.clear();
  return publicRow(updated[0]);
}

/**
 * Authorization: Bearer 토큰 확인
 * @returns 토큰 정보 또는 null (토큰 없음). 잘못된 토큰이면 TokenError(401/403)
 */
async function authenticate(req, scope) {
  const header = req.headers.authorization || "";
  const m = /^Bearer\s+(\S+)$/i.exec(header);
  if (!m) return null;
  const token = m[1];
  const parsed = TOKEN_RE.exec(token);
  if (!parsed) throw new TokenError("토큰이 올바르지 않아요", 401);
  const hash = fieldCrypto.indexHash("api-token", token);

  let row;
  const cached = cache.get(hash);
  if (cached && Date.now() - cached.at < CACHE_MS) row = cached.row;
  else {
    const { rows } = await db.query("SELECT * FROM api_tokens WHERE id = $1", [parsed[1]]);
    row = rows[0];
    if (row) {
      if (cache.size > 1000) cache.clear();
      cache.set(hash, { row, at: Date.now() });
    }
  }
  if (!row || !safeEqual(row.token_hash, hash)) throw new TokenError("토큰이 올바르지 않아요", 401);
  if (!verifyMac(row)) throw new TokenError("이 토큰의 기록이 해곰 밖에서 바뀌어서 쓸 수 없어요", 401);
  if (row.revoked_at) throw new TokenError("폐기된 토큰이에요", 401);
  if (row.expires_at && new Date(row.expires_at) < new Date()) throw new TokenError("만료된 토큰이에요", 401);
  if (!row.scopes.includes(scope)) throw new TokenError("이 토큰은 이 API 를 부를 수 없어요", 403);
  if (row.allowed_cidrs.length) {
    const ip = String(req.ip || "").replace(/^::ffff:/, "");
    if (!row.allowed_cidrs.some((c) => inCidr(ip, c))) throw new TokenError("이 토큰은 이 네트워크에서 쓸 수 없어요", 403);
  }
  if (!row.last_used_at || Date.now() - new Date(row.last_used_at).getTime() > 60 * 1000) {
    row.last_used_at = new Date();
    db.query("UPDATE api_tokens SET last_used_at = now() WHERE id = $1", [row.id]).catch(() => {});
  }
  return { id: row.id, name: row.name, scopes: row.scopes };
}

/** 로그인한 관리자 세션 또는 scope 를 가진 서비스 토큰 */
function requireSessionOrToken(scope, { sessionRole = "admin" } = {}) {
  return async function (req, res, next) {
    try {
      const token = await authenticate(req, scope);
      if (token) {
        req.serviceToken = token;
        return next();
      }
    } catch (err) {
      return res.status(err.status || 401).json({ error: err.message });
    }
    if (req.user && (!sessionRole || req.user.role === sessionRole)) return next();
    return res.status(401).json({ error: "로그인하거나 서비스 토큰으로 불러 주세요 (Authorization: Bearer …)" });
  };
}

module.exports = { SCOPES, TokenError, list, create, revoke, authenticate, requireSessionOrToken };
