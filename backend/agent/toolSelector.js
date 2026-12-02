// ==========================================
// 도구 선별 — 모델에게 주는 목록을 "카탈로그의 크기" 가 아니라 "이번 질문" 의 함수로 만든다
//
//   연동이 늘수록 flow·action 은 수백 개가 된다. 그걸 전부 프롬프트에 실으면
//   (1) 컨텍스트를 넘겨 앞이 잘리고 (2) 소형 모델은 고르기를 실패한다.
//   그래서 질문을 임베딩해 설명과 비교하고 가까운 것 몇 개만 진짜 도구로 넘긴다.
//
//   놓쳤을 때를 위해 세 가지를 항상 함께 준다:
//     · 고정 세트      — 어디서나 쓰이는 조회 도구
//     · 최근 쓴 도구    — 후속 질문에서 빠지면 안 되니까
//     · find_tool     — 모델이 직접 카탈로그를 뒤질 수 있는 메타 도구
//
//   고른 목록은 "보여 주는" 것만 제한한다. 실행은 언제나 전체 목록에서 찾으므로,
//   find_tool 로 알아낸 이름을 바로 불러도 동작한다.
// ==========================================
const crypto = require("crypto");
const gateway = require("../llm/gateway");
const vectors = require("../db/vectors");

// 사용자마다 쓸 수 있는 도구가 다르다. 예전에는 컬렉션이 하나뿐이라 권한이 다른 두 사람이
// 번갈아 말하면 메시지마다 전체를 다시 임베딩하고 표를 갈아엎었다 (그리고 진행 중인 색인을
// 다른 사람이 자기 것인 양 기다렸다). 이제 도구 목록의 지문으로 컬렉션을 나눈다.
const COLLECTION_PREFIX = "agent_tools";
const FIND_TOOL = "find_tool";
const OPEN_SYSTEM = "open_system";
const DEFAULT_LIMIT = 12;
// 이 점수 밑이면 질문과 상관없는 도구로 본다 (코사인 유사도)
const MIN_SCORE = 0.15;
// 기본 고정 세트 — 연결 ID 는 설치마다 다르므로 action 이름의 꼬리로 맞춘다
const DEFAULT_ALWAYS = ["search_knowledge", "my_tickets", "my_issues"];

const MAX_INDEXES = 8; // 지문이 8개를 넘으면 오래된 것부터 잊는다 (메모리에 남는 것은 상태뿐)
/** fingerprint → { count, building, failed, collection, usedAt } */
const indexes = new Map();

function collectionFor(fingerprint) {
  return `${COLLECTION_PREFIX}:${fingerprint.slice(0, 16)}`;
}

function indexFor(fingerprint) {
  let entry = indexes.get(fingerprint);
  if (!entry) {
    entry = { count: 0, building: null, failed: false, collection: collectionFor(fingerprint), usedAt: 0 };
    indexes.set(fingerprint, entry);
    // 오래 안 쓴 것부터 버린다 (벡터 표의 행은 남지만 다음 색인 때 그 컬렉션만 덮어쓴다)
    while (indexes.size > MAX_INDEXES) {
      let oldestKey = null;
      let oldest = Infinity;
      for (const [key, value] of indexes) if (value.usedAt < oldest && !value.building) { oldest = value.usedAt; oldestKey = key; }
      if (oldestKey === null) break;
      indexes.delete(oldestKey);
    }
  }
  entry.usedAt = Date.now();
  return entry;
}

function fingerprintOf(tools) {
  const text = tools.map((t) => `${t.name}|${t.description}`).sort().join("\n");
  return crypto.createHash("sha1").update(text).digest("hex");
}

function textFor(tool) {
  // 이름에도 뜻이 담겨 있다 (servicenow_1__my_tickets) — 밑줄을 띄어 써서 같이 태운다
  const words = String(tool.name).replace(/_+/g, " ");
  return `${words}. ${tool.description || ""}`.slice(0, 2000);
}

/** 카탈로그가 바뀌었으면 설명을 다시 임베딩한다 (같은 내용이면 아무 것도 하지 않는다) */
/** @returns {Promise<string|null>} 쓸 수 있는 컬렉션 이름, 색인이 없으면 null */
async function ensureIndex(tools) {
  const fingerprint = fingerprintOf(tools);
  const entry = indexFor(fingerprint);
  if (entry.count && !entry.failed) return entry.collection;
  if (entry.building) return entry.building;

  entry.building = (async () => {
    try {
      const items = [];
      for (const tool of tools) {
        const vector = await gateway.embedText(textFor(tool));
        if (vector) items.push({ text: tool.name, metadata: { name: tool.name }, vector });
      }
      if (!items.length) throw new Error("no embeddings were produced");
      await vectors.replaceCollection(entry.collection, items);
      entry.count = items.length;
      entry.failed = false;
      entry.building = null;
      console.log(`[Haegom][agent] 도구 ${items.length}개를 검색용으로 색인했습니다 (${entry.collection})`);
      return entry.collection;
    } catch (err) {
      // 임베딩 모델이 없거나 실패 — 의미 검색만 건너뛴다. 고르는 일은 시스템 라우팅이 이어받는다.
      entry.count = 0;
      entry.failed = true;
      entry.building = null;
      console.warn(`[Haegom][agent] 도구 색인 없음 — 시스템 라우팅으로 진행합니다 (${err.message})`);
      return null;
    }
  })();
  return entry.building;
}

function matchesAlways(name, always) {
  // servicenow_1__my_tickets → my_tickets  (연결 ID 에 밑줄이 섞여 있어도 마지막 "__" 까지 잘라낸다)
  const tail = String(name).replace(/^.*__/, "");
  return always.some((a) => tail === a || String(name) === a);
}

// ==========================================
// 계층 라우팅 — 116개 중 1개를 고르게 하지 말고, 쉬운 선택 여러 번으로 나눈다
//
//   1단계: 어느 시스템인가 (ServiceNow / Jira / Slack … ≈8개, ≈200토큰)
//   2단계: 모듈이 나뉜 시스템이면 어느 모듈(group)인가
//          (ServiceNow: ITSM · 지식 · 자산 · 변경 — 커넥터의 groups / 액션의 group)
//   3단계: 그 모듈 안에서 무엇인가 (≈5~20개)
//
//   연동이 30개로 늘어도 1단계만 30개가 되고, 한 시스템이 커져도 모듈 목록만 늘어난다.
//   임베딩 모델이 없어도, 질문이 무슨 언어든 동작한다 — 고르는 주체가 모델 자신이기 때문이다.
// ==========================================

const OTHER_GROUP = { id: "other", label: "Other", description: "Everything else in this system." };

/** flow 가 속한 모듈 — 그 flow 가 이 연결에서 부르는 첫 동작의 group */
function groupOfSkill(skill, integrationId, connector) {
  if (!connector || !Array.isArray(connector.actions)) return null;
  for (const step of (skill.definition && skill.definition.steps) || []) {
    if (step.type !== "tool") continue;
    const ref = String(step.integration || "");
    const mine = ref === integrationId || (ref.startsWith("type:") && ref.slice(5) === connector.type);
    if (!mine) continue;
    const action = connector.actions.find((a) => a.name === step.action);
    if (action && action.group) return action.group;
  }
  return null;
}

/** 도구를 시스템별로 묶는다. flow 는 그것이 쓰는 연동 아래에 놓는다. 모듈이 있으면 모듈별로도 묶는다 */
function systemsOf(full) {
  const systems = new Map();
  const put = (id, label, tool, meta = {}) => {
    if (!systems.has(id)) systems.set(id, { id, label, tools: [], groupDefs: meta.groupDefs || [], groupOf: new Map(), integration: meta.integration || null, connector: meta.connector || null });
    const system = systems.get(id);
    system.tools.push(tool);
    if (meta.group) system.groupOf.set(tool.name, meta.group);
  };

  // 연결 ID → 커넥터 (flow 의 모듈을 알아내려고)
  const connectorOf = new Map();
  for (const t of full.tools) {
    const e = full.byName[t.name];
    if (e && e.integration && e.connector && !connectorOf.has(e.integration.id)) connectorOf.set(e.integration.id, e.connector);
  }

  for (const tool of full.tools) {
    const entry = full.byName[tool.name];
    if (!entry) continue;
    if (entry.integration) {
      const connector = entry.connector || null;
      put(entry.integration.id, entry.integration.name, tool, {
        groupDefs: (connector && connector.groups) || [],
        group: entry.action && entry.action.group,
        integration: entry.integration,
        connector,
      });
    } else if (entry.skill) {
      // flow 는 여러 연동을 쓸 수 있다 — 첫 번째 것 아래에 놓고, 없으면 따로 모은다
      const used = (entry.skill.integrations || []).find((ref) => full.tools.some((t) => {
        const e = full.byName[t.name];
        return e && e.integration && e.integration.id === ref;
      }));
      if (used) {
        const e = full.tools.map((t) => full.byName[t.name]).find((x) => x && x.integration && x.integration.id === used);
        const connector = connectorOf.get(used);
        put(used, e.integration.name, tool, {
          groupDefs: (connector && connector.groups) || [],
          group: groupOfSkill(entry.skill, used, connector),
        });
      } else {
        put("tasks", "Ready-made tasks", tool);
      }
    }
  }

  const nameWords = (tools) =>
    tools
      .map((t) => String(t.name).replace(/^.*__/, "").replace(/_/g, " "))
      .slice(0, 6)
      .join(", ");

  return [...systems.values()]
    .map((system) => {
      // 모듈별로 나눈다 — 실제로 도구가 있는 모듈만 (끈 모듈·권한 밖 모듈은 보이지 않는다)
      const byGroup = new Map();
      for (const tool of system.tools) {
        const id = system.groupOf.get(tool.name) || OTHER_GROUP.id;
        if (!byGroup.has(id)) byGroup.set(id, []);
        byGroup.get(id).push(tool);
      }
      const defs = [...system.groupDefs, OTHER_GROUP];
      const groups = system.groupDefs.length
        ? defs
            .filter((d) => byGroup.has(d.id))
            .map((d) => ({ id: d.id, label: d.label, description: d.description || "", count: byGroup.get(d.id).length, tools: byGroup.get(d.id) }))
        : [];
      const grouped = groups.length > 1;
      // 이 시스템에 원래 있는데 지금 쓸 수 없는 모듈 — 목록에서 그냥 사라지면 모델은
      // "ServiceNow 는 프로젝트를 다루지 않는다" 처럼 시스템 자체를 틀리게 설명한다 (실제로 그랬다).
      // 없다고 말하되, 왜 없는지(관리자가 꺼 둠 / 이 사람에게 허용 안 됨)를 같이 준다.
      // 외부(고객사) 사용자에게는 "쓸 수 없는 내부 모듈" 목록을 주지 않는다 — 내부 구조를 설명할 이유가 없다
      const unavailable = (full.external ? [] : system.groupDefs)
        .filter((d) => !byGroup.has(d.id))
        .map((d) => {
          let reason = "not available to this person";
          try {
            const on = system.connector && system.connector.enabledGroups ? system.connector.enabledGroups(system.integration) : null;
            if (on && !on.has(d.id)) reason = "switched off in Haegom for this connection";
          } catch {
            /* 이유를 모르면 기본 문구 */
          }
          return { id: d.id, label: d.label, description: d.description || "", reason };
        });
      return {
        id: system.id,
        label: system.label,
        tools: system.tools,
        count: system.tools.length,
        groups: grouped ? groups : [],
        unavailable,
        // 한 줄 요약: 모듈이 있으면 모듈 이름, 없으면 할 수 있는 일 몇 가지
        summary:
          (grouped ? `modules: ${groups.map((g) => g.id).join(", ")}` : nameWords(system.tools)) +
          (unavailable.length ? `; not usable here: ${unavailable.map((u) => u.id).join(", ")}` : ""),
      };
    })
    .sort((a, b) => b.count - a.count);
}

/** 1단계 도구 — "어느 시스템인가" (모듈이 있는 시스템은 다음에 "어느 모듈인가") 를 묻는다 */
function openSystemTool(systems) {
  const lines = systems.map((s) => `${s.id} (${s.label}, ${s.count}): ${s.summary}`).join(" | ");
  const groupIds = [...new Set(systems.flatMap((s) => (s.groups || []).map((g) => g.id)))];
  const properties = { system: { type: "string", enum: systems.map((s) => s.id), description: "Which system to open" } };
  if (groupIds.length) {
    properties.group = {
      type: "string",
      enum: groupIds,
      description: "For a system split into modules: which module. Leave it out the first time to see the modules and what each covers.",
    };
  }
  return {
    name: OPEN_SYSTEM,
    description:
      "List everything you can do in one connected system, then call what you need from it. " +
      "Use this first whenever the tools you were given do not cover the question. " +
      (groupIds.length ? "Some systems are split into modules — open the system to see its modules, then open it again with the module that fits. " : "") +
      `Systems — ${lines}`.slice(0, 3000),
    parameters: { type: "object", properties, required: ["system"] },
  };
}

function isOpenSystem(name) {
  return name === OPEN_SYSTEM;
}

/** flow(할 일 단위)를 앞에 둔다 — 낱개 동작보다 먼저 눈에 띄어야 한다 */
function skillsFirst(tools) {
  return [...tools].sort((a, b) => {
    const aSkill = String(a.description || "").startsWith("[Skill]") ? 0 : 1;
    const bSkill = String(b.description || "").startsWith("[Skill]") ? 0 : 1;
    return aSkill - bSkill;
  });
}

/**
 * open_system 실행
 *   · 모듈이 없는 시스템 → 그 시스템의 도구 이름과 설명
 *   · 모듈이 있는 시스템 + group 없음 → 모듈 목록 (도구는 아직 주지 않는다)
 *   · 모듈이 있는 시스템 + group → 그 모듈의 도구만
 *   (실행은 모델이 다음 라운드에)
 */
function listSystem(systemId, full, limit = 30, groupId = "") {
  const systems = systemsOf(full);
  const found = systems.find((s) => s.id === String(systemId));
  if (!found) {
    return {
      tools: [],
      note: `There is no system called "${String(systemId).slice(0, 40)}". Available: ${systems.map((s) => s.id).join(", ")}`,
    };
  }

  let pool = found.tools;
  let where = found.label;
  if (found.groups.length) {
    const wanted = String(groupId || "").trim().toLowerCase();
    const group = wanted && found.groups.find((g) => g.id === wanted);
    if (!group) {
      const off = found.unavailable.find((u) => u.id === wanted);
      return {
        system: found.label,
        tools: [],
        groups: found.groups.map((g) => ({ group: g.id, label: g.label, covers: g.description, count: g.count })),
        ...(found.unavailable.length ? { notUsableHere: found.unavailable.map((u) => ({ group: u.id, label: u.label, covers: u.description, why: u.reason })) } : {}),
        note:
          (off
            ? `The ${off.label} module is ${off.reason}. `
            : wanted
              ? `${found.label} has no module called "${wanted.slice(0, 30)}". `
              : `${found.label} is split into modules. `) +
          `You have not looked anything up yet — do not answer from general knowledge about ${found.label}. ` +
          `Pick the module that fits the question and call open_system again with system "${found.id}" and that group; its actions are listed then. ` +
          (found.unavailable.length
            ? `If the question belongs to a module under notUsableHere, do not say ${found.label} cannot do it — ` +
              `say that part of ${found.label} is not set up in this assistant (give the reason) and that an administrator can turn it on.`
            : ""),
      };
    }
    pool = group.tools;
    where = `${found.label} › ${group.label}`;
  }

  const ordered = skillsFirst(pool);
  const shown = ordered.slice(0, limit);
  const more = ordered.length - shown.length;
  return {
    system: where,
    tools: shown.map((t) => ({ name: t.name, description: t.description })),
    // 잘라 놓고 말하지 않으면, 모델은 없는 줄 알고 "못 한다" 고 답한다
    note: more
      ? `Call one of these by name. ${more} more exist in ${where} — use find_tool with a few words if none of these fits.`
      : found.groups.length
        ? "Call one of these by name. If none fits, open another module of this system."
        : "Call one of these by name.",
  };
}

/** 모델이 카탈로그를 직접 뒤질 때 쓰는 메타 도구 */
function findTool() {
  return {
    name: FIND_TOOL,
    description:
      "Search everything this assistant can do, by describing the task in a few words. " +
      "Use it when none of the tools you were given fits what the person asked. " +
      "It returns tool names you can then call directly.",
    parameters: {
      type: "object",
      properties: { query: { type: "string", description: "What you are trying to do, e.g. 'reopen a closed ticket'" } },
      required: ["query"],
    },
  };
}

function isFindTool(name) {
  return name === FIND_TOOL;
}

/** find_tool 실행 — 이름과 설명만 돌려준다 (실행은 모델이 다음 라운드에 직접 부른다) */
async function searchCatalog(query, full, limit = 8) {
  const collection = await ensureIndex(full.tools);
  const text = String(query || "").trim();
  if (!text) return { matches: [], note: "Say what you are trying to do." };

  let names = [];
  if (collection) {
    try {
      const vector = await gateway.embedText(text);
      const hits = await vectors.search(collection, vector, limit);
      names = hits.map((h) => (h.metadata && h.metadata.name) || h.text).filter(Boolean);
    } catch (err) {
      names = [];
    }
  }
  if (!names.length) {
    // 색인이 없거나 실패 — 단어가 겹치는 것으로 찾는다
    const words = text.toLowerCase().split(/\s+/).filter((w) => w.length > 2);
    names = full.tools
      .map((t) => ({ name: t.name, score: words.filter((w) => `${t.name} ${t.description}`.toLowerCase().includes(w)).length }))
      .filter((t) => t.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, limit)
      .map((t) => t.name);
  }

  const byName = new Map(full.tools.map((t) => [t.name, t]));
  const matches = names.map((name) => byName.get(name)).filter(Boolean).map((t) => ({ name: t.name, description: t.description }));
  return {
    matches,
    note: matches.length ? "Call one of these by name." : "Nothing matched. Tell the person you can't do that one.",
  };
}

/**
 * 이번 질문에 줄 도구를 고른다
 * @param full      전체 도구 (buildToolset 결과)
 * @param question  사용자의 마지막 메시지
 * @param options   { limit, always, keep }  keep = 최근 쓴·find_tool 로 찾은 이름
 * @returns { tools, byName, hasSkills, selection: { mode, offered, total, picked } }
 */
async function select(full, question, { limit = DEFAULT_LIMIT, always = DEFAULT_ALWAYS, keep = [] } = {}) {
  const everything = { ...full, selection: { mode: "all", offered: full.tools.length, total: full.tools.length, picked: [] } };
  if (!full.tools.length) return everything;

  // 카탈로그가 애초에 작으면 그대로 다 준다 — 선별할 이유가 없다
  if (full.tools.length <= limit) return everything;

  const chosen = new Map();
  const add = (name, why) => {
    const tool = full.tools.find((t) => t.name === name);
    if (tool && !chosen.has(name)) chosen.set(name, { tool, why });
  };

  // 1) 고정 세트 — 어디서나 쓰이는 조회
  for (const tool of full.tools) if (matchesAlways(tool.name, always)) add(tool.name, "always");
  // 2) 이번 대화에서 이미 쓴 것 / find_tool 로 찾은 것
  for (const name of keep) add(name, "recent");
  // 3) 질문과 가까운 것 — 임베딩이 될 때만. 안 되면 이 단계만 건너뛴다.
  //    예전에는 여기서 실패하면 "전체 도구를 그대로 넘긴다" 로 물러섰다.
  //    그게 116개를 통째로 던져 컨텍스트를 넘기는 원인이었다. 이제는 라우팅이 바닥을 받친다.
  let semantic = false;
  const collection = await ensureIndex(full.tools);
  if (collection) {
    try {
      const vector = await gateway.embedText(String(question || "").slice(0, 2000));
      const hits = await vectors.search(collection, vector, limit * 2);
      for (const hit of hits) {
        if (chosen.size >= limit) break;
        if (hit.score < MIN_SCORE) continue;
        add((hit.metadata && hit.metadata.name) || hit.text, "match");
      }
      semantic = true;
    } catch (err) {
      console.warn(`[Haegom][agent] 질문 임베딩 실패 — 시스템 라우팅으로 진행합니다 (${err.message})`);
    }
  }

  // 고른 것 + 빠져나갈 길 두 개: 시스템을 열어 보거나(1단계), 말로 찾거나
  const systems = systemsOf(full);
  const tools = [...chosen.values()].map((c) => c.tool);
  if (systems.length) tools.push(openSystemTool(systems));
  tools.push(findTool());

  const byName = {};
  for (const tool of tools) if (full.byName[tool.name]) byName[tool.name] = full.byName[tool.name];

  return {
    tools,
    byName,
    hasSkills: tools.some((t) => String(t.description || "").startsWith("[Skill]")),
    selection: {
      mode: "smart",
      routed: !semantic,
      systems: systems.length,
      offered: tools.length,
      total: full.tools.length,
      picked: [...chosen.entries()].map(([name, c]) => ({ name, why: c.why })),
    },
  };
}

function status() {
  let indexed = 0;
  let failed = false;
  for (const entry of indexes.values()) {
    indexed = Math.max(indexed, entry.count);
    if (entry.failed) failed = true;
  }
  return { indexed, failed, indexes: indexes.size };
}

/** 색인을 버린다 — 다음 질문에서 다시 만든다 (임베딩 모델을 바꾼 뒤 등) */
function resetIndex() {
  indexes.clear();
}

module.exports = { select, searchCatalog, findTool, isFindTool, systemsOf, openSystemTool, isOpenSystem, listSystem, status, resetIndex, FIND_TOOL, OPEN_SYSTEM, DEFAULT_LIMIT, DEFAULT_ALWAYS };
