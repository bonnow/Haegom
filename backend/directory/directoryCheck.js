// ==========================================
// 담당자 안내 점검:  npm run directory:check
//
//   "인프라팀이 누구예요?" 는 묻는 사람에 따라 답이 달라야 한다.
//     IT 담당자    → 팀 사람을 알려줘도 된다
//     일반 사용자  → 사람 이름 대신 요청을 대신 올려 주는 것이 맞다 (티켓 우선)
//   그래서 여기서 계속 확인한다.
//     (1) 판단이 안 되면 일반 사용자로 본다 (모르면 덜 알려주는 쪽)
//     (2) 일반 사용자에게는 사람 이름·이메일이 결과에 실리지 않는다
//     (3) 명단을 직접 묻는 도구(group_members)로 우회해도 같은 답이 나온다
// ==========================================

// ---------- 대역 ----------
const documentsPath = require.resolve("../db/documents");
let settings = null;
require.cache[documentsPath] = {
  id: documentsPath,
  filename: documentsPath,
  loaded: true,
  exports: {
    get: (key, fallback) => (settings === null ? (typeof fallback === "function" ? fallback() : fallback) : structuredClone(settings)),
    mutate: async (key, fn, { fallback }) => {
      const draft = settings === null ? (typeof fallback === "function" ? fallback() : {}) : structuredClone(settings);
      const result = await fn(draft);
      settings = structuredClone(draft);
      return result;
    },
  },
};

const integration = { id: "sn", name: "ServiceNow", type: "servicenow", enabled: true, config: {}, secrets: {} };
const storePath = require.resolve("../integrations/store");
let integrations = [integration];
require.cache[storePath] = {
  id: storePath,
  filename: storePath,
  loaded: true,
  exports: { listIntegrations: () => integrations, toRuntime: (i) => ({ ...i, secrets: {} }) },
};

let people = {};
let teams = {};
let lookupThrows = false;
const connectorsPath = require.resolve("../integrations/connectors");
require.cache[connectorsPath] = {
  id: connectorsPath,
  filename: connectorsPath,
  loaded: true,
  exports: {
    getConnector: () => ({
      type: "servicenow",
      directory: {
        person: async (ctx, { email }) => {
          if (lookupThrows) throw new Error("ServiceNow is unreachable");
          return people[email] || null;
        },
        team: async (ctx, { name, withMembers }) => {
          const found = teams[name];
          if (!found) return null;
          if (found.ambiguous) return found;
          return withMembers ? found : { ...found, members: undefined };
        },
      },
    }),
  },
};

const outboundPath = require.resolve("../security/outboundContext");
require.cache[outboundPath] = {
  id: outboundPath,
  filename: outboundPath,
  loaded: true,
  exports: { run: (_opts, fn) => fn() },
};

const directory = require("./index");

const agent = { username: "lee", displayName: "Lee", email: "lee@example.com" };
const employee = { username: "kim", displayName: "Kim", email: "kim@example.com" };

function reset() {
  directory.clearCache();
  settings = null;
  integrations = [integration];
  lookupThrows = false;
  people = {
    "lee@example.com": { name: "Lee", email: "lee@example.com", roles: ["itil"], groups: ["Service Desk"] },
    "kim@example.com": { name: "Kim", email: "kim@example.com", roles: [], groups: ["Finance"] },
  };
  teams = {
    Infrastructure: {
      name: "Infrastructure",
      description: "Servers, network and data centre",
      email: "infra@example.com",
      manager: "Park",
      url: "https://x.service-now.com/nav_to.do?uri=sys_user_group.do",
      members: [
        { name: "Park", email: "park@example.com", title: "Lead" },
        { name: "Choi", email: "choi@example.com", title: "Engineer" },
      ],
    },
    Support: { ambiguous: [{ name: "Support EU" }, { name: "Support APAC" }] },
  };
}

let pass = 0;
const fails = [];
async function check(name, fn) {
  reset();
  try {
    const result = await fn();
    if (result === true) {
      pass += 1;
      return;
    }
    fails.push(`${name} — ${result || "false"}`);
  } catch (err) {
    fails.push(`${name} — ${err.message}`);
  }
}

// 결과 어디에도 사람 이름·이메일이 없어야 한다
function leaksPeople(payload) {
  const text = JSON.stringify(payload);
  return ["Park", "Choi", "park@", "choi@"].filter((needle) => text.includes(needle));
}

// 카드도 화면으로 나가는 경로다 — 여기로 사람이 새면 결과에 없어도 소용없다
function cardsOf(name, result) {
  const action = require("../integrations/connectors/servicenow").actions.find((a) => a.name === name);
  return action && action.cards ? action.cards(result) : [];
}

async function run() {
  await check("담당자 역할이 있으면 staff", async () => {
    const verdict = await directory.audienceFor(agent);
    return (verdict.audience === "staff" && verdict.reason === "role:itil") || JSON.stringify(verdict);
  });

  await check("역할이 없으면 일반 사용자", async () => {
    const verdict = await directory.audienceFor(employee);
    return (verdict.audience === "end_user" && verdict.reason === "no_staff_role") || JSON.stringify(verdict);
  });

  await check("관리자가 지정한 팀 소속이면 staff", async () => {
    await directory.save({ staffRoles: [], staffGroups: ["finance"] }, "tester");
    const verdict = await directory.audienceFor(employee);
    return (verdict.audience === "staff" && verdict.reason === "group:finance") || JSON.stringify(verdict);
  });

  await check("기준 시스템이 없으면 일반 사용자로 본다", async () => {
    integrations = [];
    const verdict = await directory.audienceFor(agent);
    return (verdict.audience === "end_user" && verdict.reason === "no_source") || JSON.stringify(verdict);
  });

  await check("조회가 실패해도 명단 쪽으로 기울지 않는다", async () => {
    lookupThrows = true;
    const verdict = await directory.audienceFor(agent);
    return (verdict.audience === "end_user" && verdict.reason === "lookup_failed") || JSON.stringify(verdict);
  });

  await check("이메일이 없으면 일반 사용자", async () => {
    const verdict = await directory.audienceFor({ username: "local-admin" });
    return (verdict.audience === "end_user" && verdict.reason === "no_email") || JSON.stringify(verdict);
  });

  await check("일반 사용자에게는 구성원을 내려주지 않는다", async () => {
    const team = await directory.lookupTeam(employee, "Infrastructure", { withMembers: false });
    return team.members === undefined || JSON.stringify(team);
  });

  await check("이름이 여러 팀에 걸리면 되묻는다", async () => {
    const team = await directory.lookupTeam(employee, "Support", { withMembers: false });
    return (Array.isArray(team.ambiguous) && team.ambiguous.length === 2) || JSON.stringify(team);
  });

  // ---------- 커넥터 액션 ----------
  // 실제 who_to_contact / group_members 가 위 판단을 따르는지
  const servicenow = require("../integrations/connectors/servicenow");
  const ctx = { integration, config: {}, secrets: {}, user: employee, timeoutMs: 5000 };
  const action = (name) => servicenow.actions.find((a) => a.name === name);

  await check("일반 사용자의 who_to_contact 에는 사람이 안 실린다", async () => {
    const result = await action("who_to_contact").run(ctx, { team: "Infrastructure" });
    const leaked = leaksPeople(result);
    return (
      (result.audience === "end_user" &&
        !leaked.length &&
        result.team.email === "infra@example.com" &&
        result.suggested[0] === "raise_a_request" &&
        /do NOT list individual people/.test(result.note)) ||
      JSON.stringify({ result, leaked })
    );
  });

  await check("일반 사용자에게는 카드로도 사람이 새지 않는다", async () => {
    const result = await action("who_to_contact").run(ctx, { team: "Infrastructure" });
    const leaked = leaksPeople(cardsOf("who_to_contact", result));
    const cards = cardsOf("who_to_contact", result);
    return (
      (!leaked.length && cards.length === 1 && cards[0].title === "Infrastructure" && cards[0].fields[0].value === "infra@example.com") ||
      JSON.stringify({ cards, leaked })
    );
  });

  await check("명단 도구로 우회해도 카드가 비어 있다", async () => {
    const result = await action("group_members").run(ctx, { group: "Infrastructure" });
    return cardsOf("group_members", result).length === 0 || JSON.stringify(cardsOf("group_members", result));
  });

  await check("IT 담당자에게는 이메일까지 카드로 준다", async () => {
    const result = await action("who_to_contact").run({ ...ctx, user: agent }, { team: "Infrastructure" });
    const cards = cardsOf("who_to_contact", result);
    return (
      (cards.length === 2 && cards[0].title === "Park" && cards[0].fields[0].value === "park@example.com") || JSON.stringify(cards)
    );
  });

  await check("IT 담당자에게는 구성원과 매니저가 실린다", async () => {
    const result = await action("who_to_contact").run({ ...ctx, user: agent }, { team: "Infrastructure" });
    return (
      (result.audience === "staff" && result.team.manager === "Park" && result.team.members.length === 2 && result.team.members[0].email === "park@example.com") ||
      JSON.stringify(result)
    );
  });

  await check("명단을 직접 묻는 도구로 우회해도 같은 답", async () => {
    const result = await action("group_members").run(ctx, { group: "Infrastructure" });
    const leaked = leaksPeople(result);
    return (result.audience === "end_user" && !leaked.length && /raise/.test(result.note)) || JSON.stringify({ result, leaked });
  });

  await check("없는 팀이면 되묻고, 그래도 사람은 안 알려준다", async () => {
    const result = await action("who_to_contact").run(ctx, { team: "Nonesuch" });
    return (result.team === null && /do NOT list individual people/.test(result.note)) || JSON.stringify(result);
  });

  const total = pass + fails.length;
  console.log(`\n담당자 안내: ${pass}/${total} 통과`);
  if (fails.length) {
    for (const f of fails) console.error("  ✗", f);
    process.exitCode = 1;
  }
}

run();
