// ==========================================
// 사용자 권한 점검:  npm run identity:check
//
//   원칙(docs/permissions.md): 각 시스템의 권한은 그 시스템이 판단한다.
//   그래서 여기서 계속 확인한다.
//     (1) 위임 자격이 없으면 통합 계정 데이터가 대신 나가지 않는다
//     (2) 관리자가 명시적으로 허용했을 때만 통합 계정으로 떨어진다
//     (3) 커넥터가 못 하는 모드는 저장되지 않는다
//     (4) 어느 신원으로 불렀는지 기록에 남는다
// ==========================================
const storePath = require.resolve("./store");
let integrations = [];
require.cache[storePath] = {
  id: storePath,
  filename: storePath,
  loaded: true,
  exports: {
    listIntegrations: () => integrations,
    toRuntime: (integration) => ({ ...integration, secrets: {} }),
    // 가짜 저장소 — 도구 상태는 저장된 그대로 쓴다 (실제 규칙은 websearchCheck 가 본다)
    normalizeToolStates: (integration, states) => states || {},
  },
};

const activityPath = require.resolve("./activity");
const recorded = [];
require.cache[activityPath] = {
  id: activityPath,
  filename: activityPath,
  loaded: true,
  exports: { record: (entry) => recorded.push(entry) },
};

const identity = require("./identity");
const tools = require("./tools");

const user = { username: "kim", displayName: "Kim", email: "kim@example.com", groups: ["staff"] };
const noEmail = { username: "local-admin", displayName: "Admin", groups: [] };

function serviceNow(extra = {}) {
  return {
    id: "sn",
    name: "ServiceNow",
    type: "servicenow",
    enabled: true,
    allowedGroups: [],
    config: { instanceUrl: "https://x.service-now.com", username: "int", helperPath: "/api/x/haegom" },
    tools: {},
    ...extra,
  };
}

let ran = 0;
function entryFor(integration) {
  return {
    name: "sn__my_tickets",
    integration,
    connector: { type: "servicenow" },
    action: {
      name: "my_tickets",
      label: "List my tickets",
      risk: "read",
      run: async (ctx) => {
        ran += 1;
        return { as: ctx.identity.kind };
      },
    },
    state: { enabled: true, confirm: false },
  };
}

let pass = 0;
const fails = [];
async function check(name, fn) {
  ran = 0;
  recorded.length = 0;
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

async function run() {
  await check("통합 계정 모드는 지금까지처럼 동작한다", async () => {
    const integration = serviceNow({ authMode: "service" });
    const outcome = await tools.execute(entryFor(integration), {}, { user });
    return (outcome.ok && outcome.result.as === "service" && ran === 1) || JSON.stringify(outcome);
  });

  await check("대행 모드는 사용자 신원으로 부른다", async () => {
    const integration = serviceNow({ authMode: "impersonate" });
    const outcome = await tools.execute(entryFor(integration), {}, { user });
    return (outcome.ok && outcome.result.as === "impersonate") || JSON.stringify(outcome);
  });

  await check("자격이 없으면 커넥터를 아예 부르지 않는다", async () => {
    const integration = serviceNow({ authMode: "impersonate" });
    const outcome = await tools.execute(entryFor(integration), {}, { user: noEmail });
    return (!outcome.ok && outcome.needsConnection === "no_email" && ran === 0) || JSON.stringify({ outcome, ran });
  });

  await check("helper 가 없으면 대행할 수 없다고 말한다", async () => {
    const integration = serviceNow({ authMode: "impersonate", config: { instanceUrl: "https://x", username: "int" } });
    const outcome = await tools.execute(entryFor(integration), {}, { user });
    return (!outcome.ok && outcome.needsConnection === "helper_missing" && ran === 0) || JSON.stringify(outcome);
  });

  await check("관리자가 허용했을 때만 통합 계정으로 떨어진다", async () => {
    const integration = serviceNow({ authMode: "impersonate", whenNoDelegated: "service" });
    const outcome = await tools.execute(entryFor(integration), {}, { user: noEmail });
    return (outcome.ok && outcome.result.as === "service") || JSON.stringify(outcome);
  });

  await check("막힌 호출도 어느 신원이었는지 기록에 남는다", async () => {
    const integration = serviceNow({ authMode: "impersonate" });
    await tools.execute(entryFor(integration), {}, { user: noEmail });
    const entry = recorded[0];
    return (entry && entry.ok === false && entry.identity === "denied") || JSON.stringify(entry);
  });

  await check("폴백은 기록에서 구분된다", async () => {
    const integration = serviceNow({ authMode: "impersonate", whenNoDelegated: "service" });
    await tools.execute(entryFor(integration), {}, { user: noEmail });
    return recorded[0].identity === "service:fallback-from-impersonate" || recorded[0].identity;
  });

  await check("자격이 없으면 도구 목록에서 빠지고 이유가 남는다", async () => {
    integrations = [serviceNow({ authMode: "impersonate" })];
    const toolset = tools.buildToolset(noEmail);
    return (
      (toolset.tools.length === 0 && toolset.blocked.length === 1 && toolset.blocked[0].reason === "no_email") ||
      JSON.stringify(toolset.blocked)
    );
  });

  await check("폴백을 허용하면 도구는 그대로 보인다", async () => {
    integrations = [serviceNow({ authMode: "impersonate", whenNoDelegated: "service" })];
    const toolset = tools.buildToolset(noEmail);
    return (toolset.tools.length > 0 && toolset.blocked.length === 0) || JSON.stringify(toolset.blocked);
  });

  await check("커넥터가 못 하는 모드는 service 로 본다", async () => {
    const jira = { id: "jira", name: "Jira", type: "jira", authMode: "impersonate", config: {} };
    return identity.modeOf(jira) === "service" || identity.modeOf(jira);
  });

  await check("통합 계정 모드는 원본 권한을 확인하지 않는다고 표시한다", async () => {
    const off = identity.describe(serviceNow({ authMode: "service" }));
    const on = identity.describe(serviceNow({ authMode: "impersonate" }));
    return (off.enforcesSourcePermissions === false && on.enforcesSourcePermissions === true) || JSON.stringify({ off, on });
  });

  const total = pass + fails.length;
  console.log(`\n사용자 권한: ${pass}/${total} 통과`);
  if (fails.length) {
    for (const f of fails) console.error("  ✗", f);
    process.exitCode = 1;
  }
}

run();
