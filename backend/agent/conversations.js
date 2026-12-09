// ==========================================
// 대화 저장소 (PostgreSQL conversations / conversation_messages)
// - 도구 결과를 브라우저가 조작하지 못하도록 대화 내용은 서버에만 둔다
// - 모델에는 최근 40개 메시지만 보낸다 (사용자 메시지에서 시작하도록 자름)
// - 동시에 같은 대화에 두 요청이 들어오지 않게 busy_until 로 잠근다 (여러 서버에서도 동작, 3분마다 연장)
// - 보관 기간이 지난 대화는 요약만 남는다 (db/retention.js)
// ==========================================
const crypto = require("crypto");
const db = require("../db");
const { publicSteps, compactSteps } = require("./format");
const fc = require("../security/fieldCrypto");

// 개인정보가 섞일 수 있는 컬럼은 security/catalog.js 정책에 따라 암호화해서 저장한다.
// 대화 소유자(user_id)는 사용자 ID 대신 HMAC(blind index)
const C = {
  title: "conversations.title",
  summary: "conversations.summary",
  pending: "conversations.pending",
  userName: "conversations.user_name",
  content: "conversation_messages.content",
  toolCalls: "conversation_messages.tool_calls",
  providerData: "conversation_messages.provider_data",
  meta: "conversation_messages.meta",
};
const SEARCH_PAGE = 100;
const SEARCH_MAX_SCAN = 1000;

const HISTORY_LIMIT = 40;
const LOCK_SECONDS = 180;
const MAX_MESSAGES = 1000;

class ConversationError extends Error {
  constructor(message, status = 409) {
    super(message);
    this.status = status;
  }
}

function toNeutral(row) {
  const content = fc.openText(C.content, row.content);
  if (row.role === "user") return { role: "user", content };
  if (row.role === "tool") return { role: "tool", toolCallId: row.tool_call_id, name: row.tool_name, content, isError: row.is_error };
  const message = { role: "assistant", content };
  const toolCalls = fc.openJson(C.toolCalls, row.tool_calls);
  const providerData = fc.openJson(C.providerData, row.provider_data);
  if (toolCalls) message.toolCalls = toolCalls;
  if (providerData) message.providerData = providerData;
  return message;
}

function fromRow(row, messages) {
  return {
    id: row.id,
    userId: row.user_id,
    source: row.source,
    title: fc.openTextSafe(C.title, row.title),
    status: row.status,
    mode: row.mode,
    pending: fc.openJson(C.pending, row.pending),
    messageCount: row.message_count,
    messages,
    unsaved: [],
  };
}

function titleFrom(text) {
  const line = String(text || "")
    .replace(/\s+/g, " ")
    .trim();
  return line.length > 80 ? `${line.slice(0, 79)}…` : line;
}

// 모델에 보낼 창: 최근 HISTORY_LIMIT 개, 사용자 메시지에서 시작
function historyWindow(messages, limit = HISTORY_LIMIT) {
  if (messages.length <= limit) return messages;
  let start = messages.length - limit;
  while (start < messages.length && messages[start].role !== "user") start++;
  return messages.slice(start);
}

/**
 * 지난 도구 호출·결과를 평범한 글로 눕힌다.
 *
 *   모델마다 채팅 템플릿이 다르고, 어떤 템플릿은 지난 턴의 도구 호출·결과가 조금만 어긋나도
 *   (id 가 없다거나, 결과가 호출 바로 뒤에 오지 않는다거나) 다음 질문에 **빈 응답**을 돌려준다.
 *   그럴 때 도구 메시지를 통째로 없애고 한 번 다시 시키기 위한 변환이다 — 내용은 그대로 남기고
 *   모양만 평범한 대화로 바꾼다.
 */
function flattenToolExchanges(messages) {
  const out = [];
  let buffer = null;
  const flush = () => {
    if (!buffer) return;
    out.push({ role: "assistant", content: buffer.join("\n") });
    buffer = null;
  };
  for (const m of messages) {
    if (m.role === "assistant" && m.toolCalls && m.toolCalls.length) {
      if (!buffer) buffer = ["[what I looked up earlier]"];
      if (m.content) buffer.push(m.content);
      for (const tc of m.toolCalls) buffer.push(`I called ${tc.name} with ${JSON.stringify(tc.arguments || {})}`);
      continue;
    }
    if (m.role === "tool") {
      if (!buffer) buffer = ["[what I looked up earlier]"];
      buffer.push(`${m.name} returned: ${m.content}`);
      continue;
    }
    flush();
    out.push(m);
  }
  flush();
  return out;
}

// ------------------------------------------
// 임시 대화 — 어디에도 저장하지 않는다 (2026-12-09)
//   DB 에 쓰지 않고 이 프로세스의 메모리에만 둔다. 그래서 지난 대화 목록 · 검색 · 요약 · 보관 어디에도 안 나온다.
//   해곰을 다시 켜거나, 두 시간 동안 말이 없거나, 본인이 새 대화를 시작하면 사라진다.
//   (기억해 두기도 하지 않는다 — agent/runner.js 가 conversation.temporary 를 보고 뺀다.)
// ------------------------------------------
const TEMP_IDLE_MS = 2 * 60 * 60 * 1000;
const TEMP_MAX_PER_PERSON = 3;
const tempStore = new Map(); // id → { conversation, owner, source, busyUntil, usedAt }

function isTemporary(id) {
  return typeof id === "string" && /^tmp[a-f0-9]{21}$/.test(id);
}

function sweepTemporary(now = Date.now()) {
  for (const [id, entry] of tempStore) if (now - entry.usedAt > TEMP_IDLE_MS) tempStore.delete(id);
}

function createTemporary(user, source) {
  sweepTemporary();
  const owner = fc.userKey(user);
  // 한 사람이 여러 개를 열어 두면 오래된 것부터 버린다
  const mine = [...tempStore.entries()].filter(([, e]) => e.owner === owner && e.source === source).sort((a, b) => a[1].usedAt - b[1].usedAt);
  while (mine.length >= TEMP_MAX_PER_PERSON) tempStore.delete(mine.shift()[0]);
  const id = `tmp${crypto.randomBytes(11).toString("hex").slice(0, 21)}`;
  const conversation = { id, userId: owner, source, title: "", status: "active", mode: "native", pending: null, messageCount: 0, messages: [], unsaved: [], temporary: true };
  tempStore.set(id, { conversation, owner, source, busyUntil: Date.now() + LOCK_SECONDS * 1000, usedAt: Date.now() });
  return conversation;
}

function openTemporary(id, user, source) {
  sweepTemporary();
  const entry = tempStore.get(id);
  if (!entry || entry.owner !== fc.userKey(user) || entry.source !== source) return null;
  if (entry.busyUntil && entry.busyUntil > Date.now()) throw new ConversationError("Still working on the previous message — wait for it to finish.");
  entry.busyUntil = Date.now() + LOCK_SECONDS * 1000;
  entry.usedAt = Date.now();
  entry.conversation.messages = historyWindow(entry.conversation.messages, HISTORY_LIMIT * 2);
  return entry.conversation;
}

/** 새 대화 (잠근 상태로 만든다). temporary 면 저장하지 않는 임시 대화 */
async function create(user, source, { temporary = false } = {}) {
  if (temporary) return createTemporary(user, source);
  const id = crypto.randomBytes(12).toString("hex");
  const { rows } = await db.query(
    `INSERT INTO conversations (id, user_id, user_name, source, busy_until)
     VALUES ($1, $2, $3, $4, now() + make_interval(secs => $5)) RETURNING *`,
    [id, fc.userKey(user), fc.sealText(C.userName, user.username), source, LOCK_SECONDS]
  );
  return fromRow(rows[0], []);
}

/**
 * 기존 대화를 잠그고 불러온다
 * @returns 대화, 없거나 내 것이 아니면 null. 다른 요청이 처리 중이면 ConversationError(409)
 */
async function open(id, user, source) {
  if (isTemporary(id)) return openTemporary(id, user, source);
  if (typeof id !== "string" || !/^[a-f0-9]{24}$/.test(id)) return null;
  const { rows } = await db.query(
    `UPDATE conversations SET busy_until = now() + make_interval(secs => $4)
     WHERE id = $1 AND user_id = $2 AND source = $3 AND (busy_until IS NULL OR busy_until < now())
     RETURNING *`,
    [id, fc.userKey(user), source, LOCK_SECONDS]
  );
  if (!rows.length) {
    const exists = await db.query("SELECT 1 FROM conversations WHERE id = $1 AND user_id = $2 AND source = $3", [id, fc.userKey(user), source]);
    if (exists.rows.length) throw new ConversationError("Still working on the previous message — wait for it to finish.");
    return null;
  }
  const { rows: messageRows } = await db.query(
    `SELECT * FROM (
       SELECT * FROM conversation_messages WHERE conversation_id = $1 ORDER BY id DESC LIMIT $2
     ) recent ORDER BY id`,
    [id, HISTORY_LIMIT * 2]
  );
  return fromRow(rows[0], historyWindow(messageRows.map(toNeutral), HISTORY_LIMIT * 2));
}

async function renew(conversation) {
  if (conversation.temporary) {
    const entry = tempStore.get(conversation.id);
    if (entry) entry.busyUntil = Date.now() + LOCK_SECONDS * 1000;
    return;
  }
  await db.query("UPDATE conversations SET busy_until = now() + make_interval(secs => $2) WHERE id = $1", [conversation.id, LOCK_SECONDS]);
}

async function release(conversation) {
  if (conversation.temporary) {
    const entry = tempStore.get(conversation.id);
    if (entry) {
      entry.busyUntil = null;
      entry.usedAt = Date.now();
    }
    return;
  }
  await db.query("UPDATE conversations SET busy_until = NULL WHERE id = $1", [conversation.id]).catch((err) =>
    console.warn("[Haegom][agent] 대화 잠금 해제 실패:", err.message)
  );
}

/** 이번 턴의 메시지를 추가 (메모리 + 저장 대기열) */
function append(conversation, message, meta) {
  conversation.messages.push(message);
  conversation.unsaved.push({ message, meta });
}

/** 저장 대기 중인 메시지 + 대화 상태(모드, 확인 대기, 제목)를 한 트랜잭션으로 저장 */
async function persist(conversation) {
  if (conversation.temporary) {
    // 임시 대화는 적을 곳이 없다 — 메모리의 대화 객체가 전부다
    conversation.messageCount += conversation.unsaved.length;
    conversation.unsaved = [];
    return;
  }
  const batch = conversation.unsaved;
  conversation.unsaved = [];
  const firstUser = batch.find((b) => b.message.role === "user");
  const pending = conversation.pending
    ? { ...conversation.pending, turn: { ...conversation.pending.turn, steps: compactSteps(conversation.pending.turn.steps) } }
    : null;
  try {
    await db.tx(async (client) => {
      for (const { message: m, meta } of batch) {
        await client.query(
          `INSERT INTO conversation_messages (conversation_id, role, content, tool_calls, tool_call_id, tool_name, is_error, provider_data, meta)
           VALUES ($1, $2, $3, $4::jsonb, $5, $6, $7, $8::jsonb, $9::jsonb)`,
          [
            conversation.id,
            m.role,
            fc.sealText(C.content, m.content || ""),
            m.toolCalls && m.toolCalls.length ? fc.sealJson(C.toolCalls, m.toolCalls.map(({ id, name, arguments: args }) => ({ id, name, arguments: args }))) : null,
            m.toolCallId || null,
            m.name || null,
            Boolean(m.isError),
            m.providerData ? fc.sealJson(C.providerData, m.providerData) : null,
            meta ? fc.sealJson(C.meta, meta) : null,
          ]
        );
      }
      await client.query(
        `UPDATE conversations SET
           mode = $2,
           pending = $3::jsonb,
           message_count = message_count + $4,
           title = CASE WHEN title = '' THEN $5 ELSE title END,
           updated_at = now()
         WHERE id = $1`,
        [conversation.id, conversation.mode, pending ? fc.sealJson(C.pending, pending) : null, batch.length, firstUser ? fc.sealText(C.title, titleFrom(firstUser.message.content)) : ""]
      );
    });
    conversation.messageCount += batch.length;
  } catch (err) {
    conversation.unsaved = batch.concat(conversation.unsaved);
    throw err;
  }
}

// ------------------------------------------
// 대화 기록 화면용
// ------------------------------------------
/** 목록 미리보기: Markdown 기호를 걷어낸 한 줄 */
function plainPreview(text) {
  return String(text || "")
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^\s{0,3}(#{1,6}\s+|>\s?|[-*+]\s+|\d+\.\s+)/gm, "")
    .replace(/(\*\*|__|`|~~)/g, "")
    .replace(/\|/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 180);
}

function toListItem(r) {
  const summary = r.summary ? fc.openTextSafe(C.summary, r.summary) : r.summary;
  return {
    id: r.id,
    title: fc.openTextSafe(C.title, r.title) || "Untitled conversation",
    status: r.status,
    messageCount: r.message_count,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    hasPending: r.has_pending,
    preview: plainPreview(r.status === "summarized" ? summary : fc.openTextSafe(C.content, r.last_reply, "")),
    _summary: summary,
  };
}

const LIST_COLUMNS = `c.id, c.title, c.status, c.message_count, c.created_at, c.updated_at, c.summary, c.pending IS NOT NULL AS has_pending,
       (SELECT m.content FROM conversation_messages m
         WHERE m.conversation_id = c.id AND m.role = 'assistant' AND m.tool_calls IS NULL AND m.content <> ''
         ORDER BY m.id DESC LIMIT 1) AS last_reply`;

async function listPage(user, source, before, limit) {
  const params = [fc.userKey(user), source];
  const where = ["c.user_id = $1", "c.source = $2", "(c.message_count > 0 OR c.status = 'summarized')"];
  if (before) {
    params.push(new Date(before));
    where.push(`c.updated_at < $${params.length}`);
  }
  params.push(limit);
  const { rows } = await db.query(
    `SELECT ${LIST_COLUMNS}
     FROM conversations c
     WHERE ${where.join(" AND ")}
     ORDER BY c.updated_at DESC
     LIMIT $${params.length}`,
    params
  );
  return rows;
}

const strip = ({ _summary, ...item }) => item;

/**
 * 대화 목록 / 검색
 * 제목·요약·메시지가 암호화돼 있으므로 검색은 DB(ILIKE)가 아니라 서버에서 복호화한 뒤 비교한다.
 * 사용자당 대화 수가 보관 정책(기본 300개)으로 제한돼 있어 최근 대화부터 최대 1,000개까지만 훑는다.
 */
async function list(user, { q = "", before = null, limit = 30, source = "portal" } = {}) {
  const text = String(q || "").trim().slice(0, 200);
  if (!text) {
    const rows = await listPage(user, source, before, limit + 1);
    const items = rows.slice(0, limit).map((r) => strip(toListItem(r)));
    return { items, nextBefore: rows.length > limit ? items[items.length - 1].updatedAt : null };
  }

  const needle = text.toLocaleLowerCase();
  const has = (value) => typeof value === "string" && value.toLocaleLowerCase().includes(needle);
  const found = [];
  let cursor = before;
  let scanned = 0;
  let exhausted = false;
  while (found.length <= limit && scanned < SEARCH_MAX_SCAN) {
    const rows = await listPage(user, source, cursor, SEARCH_PAGE);
    if (!rows.length) {
      exhausted = true;
      break;
    }
    scanned += rows.length;
    cursor = rows[rows.length - 1].updated_at;
    const items = rows.map(toListItem);
    const unmatched = items.filter((item) => !has(item.title) && !has(item._summary)).map((item) => item.id);
    const bodyMatches = new Set();
    if (unmatched.length) {
      const { rows: messages } = await db.query(
        "SELECT conversation_id, content FROM conversation_messages WHERE conversation_id = ANY($1::text[]) AND role IN ('user', 'assistant') AND content <> ''",
        [unmatched]
      );
      for (const m of messages) {
        if (bodyMatches.has(m.conversation_id)) continue;
        if (has(fc.openTextSafe(C.content, m.content, ""))) bodyMatches.add(m.conversation_id);
      }
    }
    for (const item of items) {
      if (has(item.title) || has(item._summary) || bodyMatches.has(item.id)) found.push(strip(item));
      if (found.length > limit) break;
    }
    if (rows.length < SEARCH_PAGE) {
      exhausted = true;
      break;
    }
  }
  const items = found.slice(0, limit);
  let nextBefore = null;
  if (found.length > limit) nextBefore = items[items.length - 1].updatedAt;
  else if (!exhausted && cursor) nextBefore = cursor; // 훑을 수 있는 한도에 닿음 → 이어서 찾기
  return { items, nextBefore };
}

async function transcript(id, user, source = "portal") {
  const { rows } = await db.query("SELECT * FROM conversations WHERE id = $1 AND user_id = $2 AND source = $3", [id, fc.userKey(user), source]);
  if (!rows.length) return null;
  const c = rows[0];
  c.pending = fc.openJsonSafe(C.pending, c.pending);
  const base = {
    id: c.id,
    title: fc.openTextSafe(C.title, c.title) || "Untitled conversation",
    status: c.status,
    createdAt: c.created_at,
    updatedAt: c.updated_at,
    summary: c.summary ? fc.openTextSafe(C.summary, c.summary) : c.summary,
    summarizedAt: c.summarized_at,
    messages: [],
  };
  if (c.status === "summarized") return base;

  const { rows: messageRows } = await db.query(
    "SELECT id, role, content, tool_calls, meta, created_at FROM conversation_messages WHERE conversation_id = $1 ORDER BY id LIMIT $2",
    [id, MAX_MESSAGES]
  );
  for (const m of messageRows) {
    const content = fc.openTextSafe(C.content, m.content);
    if (m.role === "user") base.messages.push({ id: `m${m.id}`, role: "user", content, createdAt: m.created_at });
    else if (m.role === "assistant" && !m.tool_calls && m.content) {
      const meta = fc.openJsonSafe(C.meta, m.meta);
      base.messages.push({ id: `m${m.id}`, role: "bot", content, steps: (meta && meta.steps) || [], cards: (meta && meta.cards) || [], ...(meta && meta.sources ? { sources: meta.sources } : {}), ...(meta && meta.answeredBy ? { answeredBy: meta.answeredBy } : {}), ...(meta && meta.process ? { process: meta.process } : {}), ...(meta && meta.remembered ? { remembered: meta.remembered } : {}), createdAt: m.created_at });
    }
  }
  if (c.pending) {
    base.messages.push({
      id: "pending",
      role: "bot",
      content: "",
      steps: publicSteps(c.pending.turn && c.pending.turn.steps),
      pending: { id: c.pending.id, ...c.pending.view },
    });
  }
  return base;
}

async function remove(id, user, source) {
  if (isTemporary(id)) {
    const entry = tempStore.get(id);
    if (!entry || entry.owner !== fc.userKey(user) || entry.source !== source) return false;
    return tempStore.delete(id);
  }
  const { rowCount } = await db.query("DELETE FROM conversations WHERE id = $1 AND user_id = $2 AND source = $3", [id, fc.userKey(user), source]);
  return rowCount > 0;
}

async function removeAll(user, source = "portal") {
  const { rowCount } = await db.query("DELETE FROM conversations WHERE user_id = $1 AND source = $2", [fc.userKey(user), source]);
  return rowCount;
}

module.exports = {
  isTemporary,
  temporaryInternals: { tempStore, sweepTemporary, TEMP_IDLE_MS, TEMP_MAX_PER_PERSON },
  flattenToolExchanges,
  ConversationError,
  HISTORY_LIMIT,
  MAX_MESSAGES,
  historyWindow,
  create,
  open,
  renew,
  release,
  append,
  persist,
  list,
  transcript,
  remove,
  removeAll,
};
