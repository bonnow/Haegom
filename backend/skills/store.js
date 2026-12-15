// ==========================================
// Skill store (PostgreSQL skills / skill_versions)
//   Reads come from an in-memory cache — the agent builds its tool list every turn,
//   so it must not hit the database each time.
//   Writes refresh the cache and tell the other servers over LISTEN/NOTIFY.
// ==========================================
const crypto = require("crypto");
const db = require("../db");
const { getConnector, actionsOf, describe } = require("../integrations/connectors");
const integrations = require("../integrations/store");
const { SkillError, normalizeDefinition, validate, str, strList } = require("./schema");

const CHANNEL = "haegom_skills";
const ID_RE = /^[a-z][a-z0-9_-]{1,39}$/;
const RESERVED_IDS = ["new", "agent", "assistant", "activity", "runs", "test", "validate", "publish", "actions"];

let cache = new Map(); // id -> skill
let loaded = false;
let stopListening = null;

function clone(value) {
  return value === undefined ? undefined : structuredClone(value);
}

function rowToSkill(row) {
  return {
    id: row.id,
    label: row.label,
    icon: row.icon || "",
    description: row.description || "",
    integrations: row.integrations || [],
    allowedGroups: row.allowed_groups || [],
    source: row.source,
    forkedFrom: row.forked_from || null,
    builtinRev: row.builtin_rev || 0,
    status: row.status,
    version: row.version,
    definition: row.definition || { inputs: [], steps: [] },
    definitionDigest: row.definition_digest || null,
    createdBy: row.created_by || null,
    updatedBy: row.updated_by || null,
    createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : row.created_at,
    updatedAt: row.updated_at instanceof Date ? row.updated_at.toISOString() : row.updated_at,
  };
}

async function reloadOne(id) {
  const { rows } = await db.query("SELECT *, md5(definition::text) AS definition_digest FROM skills WHERE id = $1", [id]);
  if (rows.length) cache.set(id, rowToSkill(rows[0]));
  else cache.delete(id);
}

// 알림(LISTEN)은 조용히 끊길 수 있다 (반쯤 닫힌 TCP 는 "end" 이벤트도 안 온다).
// 그러면 그 노드는 관리자가 방금 폐기한 flow 를 계속 제공하고 계속 예약 실행한다.
// db/documents.js 와 같은 방식으로 주기적으로 맞춰 본다.
const RESYNC_INTERVAL_MS = 30 * 1000;
let resyncTimer = null;

async function resync() {
  const { rows } = await db.query("SELECT id, version, status, md5(definition::text) AS digest, updated_at FROM skills");
  const seen = new Set();
  for (const row of rows) {
    seen.add(row.id);
    const current = cache.get(row.id);
    const stale =
      !current ||
      current.version !== row.version ||
      current.status !== row.status ||
      current.definitionDigest !== row.digest;
    if (stale) await reloadOne(row.id);
  }
  for (const id of [...cache.keys()]) if (!seen.has(id)) cache.delete(id);
}

async function load() {
  const { rows } = await db.query("SELECT *, md5(definition::text) AS definition_digest FROM skills ORDER BY label");
  const next = new Map();
  for (const row of rows) next.set(row.id, rowToSkill(row));
  cache = next;
  loaded = true;
  if (!stopListening) {
    stopListening = db.listen(
      CHANNEL,
      (id) => reloadOne(id).catch((err) => console.warn(`[Haegom][skills] could not refresh the cache for ${id}:`, err.message)),
      () => load().catch(() => {})
    );
    resyncTimer = setInterval(() => resync().catch(() => {}), RESYNC_INTERVAL_MS);
    if (resyncTimer.unref) resyncTimer.unref();
  }
}

function assertLoaded() {
  if (!loaded) throw new SkillError("The skills are not loaded yet", 503);
}

function stop() {
  if (stopListening) stopListening();
  stopListening = null;
  if (resyncTimer) clearInterval(resyncTimer);
  resyncTimer = null;
}

// ------------------------------------------
// Reading
// ------------------------------------------
function list() {
  assertLoaded();
  return [...cache.values()].map(clone);
}

function get(id) {
  assertLoaded();
  const skill = cache.get(id);
  if (!skill) throw new SkillError("Skill not found", 404);
  return clone(skill);
}

function find(id) {
  assertLoaded();
  const skill = cache.get(id);
  return skill ? clone(skill) : null;
}

/** The published skills this person is allowed to use */
function listForUser(user) {
  // 외부(고객사) 사용자에게는 flow 를 주지 않는다 — flow 는 직원 업무 절차이고, 안에서 부르는 동작이
  // 고객용 경계를 지나는지 일일이 따질 수 없다 (auth/external.js)
  if (user && user.kind === "external") return [];
  return list().filter((skill) => {
    if (skill.status !== "published") return false;
    if (!usableBy(skill, user)) return false;
    return true;
  });
}

function userInGroups(user, allowed) {
  if (!allowed || !allowed.length) return true;
  const groups = ((user && user.groups) || []).map((g) => String(g).toLowerCase());
  return allowed.some((g) => groups.includes(String(g).toLowerCase()));
}

/**
 * Resolve a connection reference.
 *   "servicenow"       -> the connection with that ID
 *   "type:servicenow"  -> the primary connection of that type, else the first enabled one
 * Built-in skills use the type: form because the connection ID differs per installation.
 */
// 종류로 가리키기 — "kind:mail" 은 메일을 어떻게 연결했든(메일 주소+비밀번호 · Google 로그인) 그 연결을 뜻한다.
//   일반 업무 flow(skills/builtinOffice.js)가 쓴다: 두 연결은 동작 이름과 결과 모양이 같다 (search_mail · read_mail · send_mail · list_events).
const KINDS = { mail: ["mail", "google"] };

// 해곰에 들어 있는 동작 (해곰 캘린더) — 연결이 아니지만 flow 에서는 연결처럼 가리킨다: integration "haegom"
const HAEGOM = { id: "haegom", name: "해곰 캘린더", type: "haegom", enabled: true, allowedGroups: [], tools: {} };
const haegomActions = () => require("../agent/calendar").ACTIONS;
/** 연결의 동작 목록 — 해곰 자신의 것도 같은 모양으로 */
const actionsFor = (integration) => (integration && integration.type === "haegom" ? haegomActions() : actionsOf(integration));

function resolveRef(ref, list, user = null) {
  const all = list || integrations.listIntegrations();
  const raw = String(ref || "");
  if (!raw) return null;
  if (raw === "haegom") return HAEGOM;
  if (raw.startsWith("kind:")) {
    const types = KINDS[raw.slice(5)] || [];
    const candidates = all.filter((i) => types.includes(i.type));
    const on = candidates.filter((i) => i.enabled);
    // 이 사람이 자기 계정을 연결해 둔 쪽을 먼저 고른다
    if (user) {
      const identity = require("../integrations/identity");
      const mine = on.find((i) => identity.resolve(i, user).ok);
      if (mine) return mine;
    }
    return on[0] || candidates[0] || null;
  }
  if (raw.startsWith("type:")) {
    const type = raw.slice(5);
    const candidates = all.filter((i) => i.type === type);
    return candidates.find((i) => i.primary && i.enabled) || candidates.find((i) => i.enabled) || candidates[0] || null;
  }
  return all.find((i) => i.id === raw) || null;
}

/** The skill's own group limit, plus the limit of every connection it uses (the intersection) */
function usableBy(skill, user) {
  if (!userInGroups(user, skill.allowedGroups)) return false;
  const all = integrations.listIntegrations();
  for (const ref of usedIntegrations(skill)) {
    const integration = resolveRef(ref, all, user);
    if (!integration || !integration.enabled) return false;
    if (!userInGroups(user, integration.allowedGroups)) return false;
    // 연결에 없는 동작을 쓰는 flow 는 내놓지 않는다 — 연결에서 그 모듈을 끈 경우
    // (끄면 그 모듈의 기본 flow 가 어시스턴트에게 보였다가 실행 때 실패한다)
    if (!hasActions(integration, skill, ref)) return false;
    if (!moduleAllows(integration, skill, ref, user)) return false;
  }
  return true;
}

/** 모듈별 사용자 제한 (이 모듈은 이 팀만 등) — flow 가 부르는 동작 모두에 대해 */
function moduleAllows(integration, skill, ref, user) {
  let connector;
  try {
    connector = getConnector(integration.type);
  } catch {
    return false;
  }
  if (!connector.allowedFor) return true;
  const actions = actionsOf(integration);
  return ((skill.definition && skill.definition.steps) || []).every((step) => {
    if (step.type !== "tool" || step.integration !== ref) return true;
    const action = actions.find((a) => a.name === step.action);
    return !action || connector.allowedFor(integration, action, user);
  });
}

/** 이 flow 가 쓰는 연결이 모두 켜져 있고, 부르는 동작이 모두 그 연결에 있는가 (사람 권한은 보지 않는다) */
function actionsAvailable(skill) {
  const all = integrations.listIntegrations();
  return usedIntegrations(skill).every((ref) => {
    const integration = resolveRef(ref, all);
    return Boolean(integration && integration.enabled && hasActions(integration, skill, ref));
  });
}

function hasActions(integration, skill, ref) {
  let names;
  try {
    names = new Set(actionsFor(integration).map((a) => a.name));
  } catch {
    return false;
  }
  return ((skill.definition && skill.definition.steps) || []).every((step) => step.type !== "tool" || step.integration !== ref || names.has(step.action));
}

function usedIntegrations(skill) {
  const ids = new Set();
  for (const step of (skill.definition && skill.definition.steps) || []) {
    if (step.type === "tool" && step.integration) ids.add(step.integration);
  }
  return [...ids];
}

// ------------------------------------------
// The action list the editor and the validator work from
// ------------------------------------------
function buildCatalog() {
  const catalog = { integrations: {}, byType: {}, resolve: (ref) => resolveRef(ref) };
  for (const integration of [HAEGOM, ...integrations.listIntegrations()]) {
    let actions = [];
    try {
      actions = actionsFor(integration);
    } catch {
      continue;
    }
    catalog.integrations[integration.id] = {
      id: integration.id,
      name: integration.name,
      type: integration.type,
      enabled: integration.enabled,
      icon: (() => {
        try {
          return getConnector(integration.type).icon;
        } catch {
          return "";
        }
      })(),
      actions: Object.fromEntries(actions.map((a) => [a.name, a])),
      // 게시 검사에서 "꺼 둔 동작", "확인이 걸린 동작" 을 알아보려면 상태도 필요하다
      states: Object.fromEntries(
        actions.map((a) => [a.name, (integration.tools && integration.tools[a.name]) || { enabled: true, confirm: a.risk === "write" }])
      ),
    };
    (catalog.byType[integration.type] = catalog.byType[integration.type] || []).push(integration.id);
  }
  return catalog;
}

/** The action list sent to the editor screen (functions stripped out) */
function publicCatalog() {
  const catalog = buildCatalog();
  return Object.values(catalog.integrations).map((integration) => ({
    id: integration.id,
    name: integration.name,
    type: integration.type,
    icon: integration.icon,
    enabled: integration.enabled,
    actions: Object.values(integration.actions).map((a) => ({
      name: a.name,
      label: a.label,
      risk: a.risk,
      description: typeof a.description === "function" ? describe(a, { id: integration.id, name: integration.name }) : a.description,
      parameters: a.parameters || { type: "object", properties: {} },
    })),
  }));
}

function validateSkill(skill) {
  return validate(skill, buildCatalog());
}

// ------------------------------------------
// Writing
// ------------------------------------------
function slug(value) {
  const s = String(value || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 36);
  return ID_RE.test(s) && !RESERVED_IDS.includes(s) ? s : `skill_${crypto.randomBytes(3).toString("hex")}`;
}

function uniqueId(base) {
  let id = base;
  for (let n = 2; cache.has(id) || RESERVED_IDS.includes(id); n++) id = `${base}_${n}`.slice(0, 40);
  return id;
}

function normalizeMeta(body, existing) {
  return {
    label: str(body.label !== undefined ? body.label : existing && existing.label, 80, "Name", { required: true }),
    icon: str(body.icon !== undefined ? body.icon : existing && existing.icon, 8, "Icon"),
    description: str(body.description !== undefined ? body.description : existing && existing.description, 1000, "Description"),
    allowedGroups: body.allowedGroups !== undefined ? strList(body.allowedGroups, 50, "Group") : (existing && existing.allowedGroups) || [],
  };
}

async function notify(client, id) {
  await client.query("SELECT pg_notify($1, $2)", [CHANNEL, id]);
}

async function create(body, actor) {
  assertLoaded();
  const input = body || {};
  let base = { definition: { inputs: [], steps: [] }, source: "custom", forkedFrom: null };

  if (input.from) {
    const origin = get(String(input.from));
    base = {
      definition: clone(origin.definition),
      source: origin.source === "builtin" ? "forked" : "custom",
      forkedFrom: origin.source === "builtin" ? origin.id : origin.forkedFrom || null,
    };
    if (input.label === undefined) input.label = `${origin.label} (copy)`;
    if (input.description === undefined) input.description = origin.description;
    if (input.icon === undefined) input.icon = origin.icon;
  }

  const meta = normalizeMeta(input, null);
  const definition = input.definition !== undefined ? normalizeDefinition(input.definition) : base.definition;
  const id = uniqueId(slug(input.id || meta.label));

  const skill = {
    id,
    ...meta,
    integrations: usedIntegrations({ definition }),
    source: base.source,
    forkedFrom: base.forkedFrom,
    status: "draft",
    version: 1,
    definition,
  };

  const { rows } = await db.tx(async (client) => {
    const result = await client.query(
      `INSERT INTO skills (id, label, icon, description, integrations, allowed_groups, source, forked_from, status, version, definition, created_by, updated_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12,$12) RETURNING *`,
      [skill.id, skill.label, skill.icon, skill.description, skill.integrations, skill.allowedGroups, skill.source, skill.forkedFrom, skill.status, skill.version, JSON.stringify(skill.definition), actor || null]
    );
    await notify(client, skill.id);
    return result;
  });
  cache.set(skill.id, rowToSkill(rows[0]));
  return get(skill.id);
}

/** 내용을 저장한다. 게시 상태면 곧바로 라이브가 되므로 게시 검사를 다시 통과해야 한다 */
async function update(id, body, actor) {
  const existing = get(id);
  if (existing.source === "builtin") {
    throw new SkillError("A built-in skill can't be edited. Use \"Duplicate to edit\" to make your own copy.", 409);
  }
  const input = body || {};
  const meta = normalizeMeta(input, existing);
  const definition = input.definition !== undefined ? normalizeDefinition(input.definition) : existing.definition;

  // 게시된 flow 의 definition 은 곧 실행되는 definition 이다 (따로 초안 칸이 없다).
  // 그래서 "게시할 때만" 하던 검사를 여기서도 해야 한다 — 안 그러면 게시 검사를 우회하는 길이 된다.
  if (existing.status === "published") {
    const report = validateSkill({ ...existing, ...meta, definition });
    if (!report.ok) {
      const err = new SkillError("This flow is published, so it has to stay valid — there is something to fix", 400);
      err.report = report;
      throw err;
    }
  }

  const { rows } = await db.tx(async (client) => {
    const result = await client.query(
      `UPDATE skills SET label=$2, icon=$3, description=$4, integrations=$5, allowed_groups=$6, definition=$7::jsonb, updated_by=$8, updated_at=now()
       WHERE id=$1 RETURNING *`,
      [id, meta.label, meta.icon, meta.description, usedIntegrations({ definition }), meta.allowedGroups, JSON.stringify(definition), actor || null]
    );
    if (!result.rows.length) throw new SkillError("Skill not found", 404);
    await notify(client, id);
    return result;
  });
  cache.set(id, rowToSkill(rows[0]));
  return get(id);
}

async function publish(id, actor) {
  const skill = get(id);
  const report = validateSkill(skill);
  if (!report.ok) {
    const err = new SkillError("There is something to fix before publishing", 400);
    err.report = report;
    throw err;
  }
  const nextVersion = skill.status === "published" ? skill.version + 1 : skill.version;
  const { rows } = await db.tx(async (client) => {
    const result = await client.query(
      `UPDATE skills SET status='published', version=$2, updated_by=$3, updated_at=now() WHERE id=$1 RETURNING *`,
      [id, nextVersion, actor || null]
    );
    await client.query(
      `INSERT INTO skill_versions (skill_id, version, definition, label, published_by)
       VALUES ($1,$2,$3::jsonb,$4,$5)
       ON CONFLICT (skill_id, version) DO UPDATE SET definition = EXCLUDED.definition, label = EXCLUDED.label, published_at = now(), published_by = EXCLUDED.published_by`,
      [id, nextVersion, JSON.stringify(skill.definition), skill.label, actor || null]
    );
    await notify(client, id);
    return result;
  });
  cache.set(id, rowToSkill(rows[0]));
  return { skill: get(id), report };
}

async function setStatus(id, status, actor) {
  const skill = get(id);
  if (!["published", "disabled"].includes(status)) throw new SkillError("The status must be published or disabled");
  // draft 든 disabled 든, 다시 켜는 것은 게시다 — 같은 검사를 통과해야 한다
  if (status === "published" && skill.status !== "published") return publish(id, actor).then((r) => r.skill);
  const { rows } = await db.tx(async (client) => {
    const result = await client.query(`UPDATE skills SET status=$2, updated_by=$3, updated_at=now() WHERE id=$1 RETURNING *`, [id, status, actor || null]);
    await notify(client, id);
    return result;
  });
  cache.set(id, rowToSkill(rows[0]));
  return get(id);
}

async function listVersions(id) {
  get(id);
  const { rows } = await db.query("SELECT version, label, published_at, published_by FROM skill_versions WHERE skill_id = $1 ORDER BY version DESC", [id]);
  return rows.map((r) => ({
    version: r.version,
    label: r.label,
    publishedAt: r.published_at instanceof Date ? r.published_at.toISOString() : r.published_at,
    publishedBy: r.published_by,
  }));
}

async function rollback(id, version, actor) {
  const skill = get(id);
  if (skill.source === "builtin") throw new SkillError("A built-in skill can't be rolled back", 409);
  const { rows: versions } = await db.query("SELECT definition FROM skill_versions WHERE skill_id = $1 AND version = $2", [id, Number(version)]);
  if (!versions.length) throw new SkillError("That version doesn't exist", 404);
  const definition = normalizeDefinition(versions[0].definition);
  // 그 사이에 연동이나 action 이 바뀌었을 수 있다 — 예전 정의가 지금도 유효한지 확인한다
  const report = validateSkill({ ...skill, definition });
  if (!report.ok) {
    const err = new SkillError("That version doesn't work with the connections you have now", 400);
    err.report = report;
    throw err;
  }
  const nextVersion = skill.version + 1;
  const { rows } = await db.tx(async (client) => {
    const result = await client.query(
      `UPDATE skills SET definition=$2::jsonb, integrations=$3, version=$4, status='published', updated_by=$5, updated_at=now() WHERE id=$1 RETURNING *`,
      [id, JSON.stringify(definition), usedIntegrations({ definition }), nextVersion, actor || null]
    );
    await client.query(
      `INSERT INTO skill_versions (skill_id, version, definition, label, published_by) VALUES ($1,$2,$3::jsonb,$4,$5)
       ON CONFLICT (skill_id, version) DO NOTHING`,
      [id, nextVersion, JSON.stringify(definition), skill.label, actor || null]
    );
    await notify(client, id);
    return result;
  });
  cache.set(id, rowToSkill(rows[0]));
  return get(id);
}

async function remove(id) {
  const skill = get(id);
  if (skill.source === "builtin") throw new SkillError("A built-in skill can't be deleted — switch it off instead.", 409);
  await db.tx(async (client) => {
    await client.query("DELETE FROM skills WHERE id = $1", [id]);
    await notify(client, id);
  });
  cache.delete(id);
  return true;
}

/** Install or update a built-in skill (called from builtin.js on start-up) */
async function upsertBuiltin(spec) {
  const definition = normalizeDefinition(spec.definition);
  const existing = cache.get(spec.id);
  if (existing && existing.source !== "builtin") return { id: spec.id, action: "skipped" };
  if (existing && existing.builtinRev >= spec.rev) return { id: spec.id, action: "current" };

  const { rows } = await db.tx(async (client) => {
    const result = await client.query(
      `INSERT INTO skills (id, label, icon, description, integrations, allowed_groups, source, builtin_rev, status, version, definition, created_by, updated_by)
       VALUES ($1,$2,$3,$4,$5,'{}','builtin',$6,$7,$8,$9::jsonb,'builtin','builtin')
       ON CONFLICT (id) DO UPDATE SET label=EXCLUDED.label, icon=EXCLUDED.icon, description=EXCLUDED.description,
         integrations=EXCLUDED.integrations, builtin_rev=EXCLUDED.builtin_rev, version=skills.version + 1,
         definition=EXCLUDED.definition, updated_by='builtin', updated_at=now()
       WHERE skills.source = 'builtin'
       RETURNING *`,
      [spec.id, spec.label, spec.icon || "", spec.description, usedIntegrations({ definition }), spec.rev, spec.status || "published", 1, JSON.stringify(definition)]
    );
    if (result.rows.length) await notify(client, spec.id);
    return result;
  });
  if (!rows.length) return { id: spec.id, action: "skipped" };
  cache.set(spec.id, rowToSkill(rows[0]));
  return { id: spec.id, action: existing ? "updated" : "installed" };
}

/** Used to tell a forked skill that the built-in it came from has changed */
function builtinRevOf(id) {
  const skill = cache.get(id);
  return skill && skill.source === "builtin" ? skill.builtinRev : null;
}

module.exports = {
  SkillError,
  resolveRef,
  load,
  stop,
  list,
  get,
  find,
  listForUser,
  usableBy,
  usedIntegrations,
  buildCatalog,
  publicCatalog,
  validateSkill,
  create,
  update,
  publish,
  setStatus,
  listVersions,
  rollback,
  remove,
  upsertBuiltin,
  builtinRevOf,
  actionsAvailable,
};
