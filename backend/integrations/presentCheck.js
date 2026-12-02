// ==========================================
// 카드 · 다음 한 걸음 점검:  npm run cards:check
//
//   여기는 "도구 결과를 포털로 내려보내지 않는다" 는 원칙의 예외다.
//   그래서 (1) 커넥터가 선언한 모양이 실제로 지켜지는지, (2) 잘못 만든 카드가 화면까지 가지 않는지,
//   (3) 꺼진 동작을 권하지 않는지 를 여기서 계속 확인한다.
// ==========================================
const present = require("./present");
const { toolName } = require("./toolNames");
const { getConnector, listConnectors, actionsOf } = require("./connectors");

// 커넥터마다 "지금 켜졌는지" 와 무관하게 선언 자체를 본다
const TYPES = listConnectors().map((c) => c.type);
// 연결 설정으로 켜고 끄는 모듈이 생기면 여기서 전부 켠다 — 모든 액션의 카드를 검사하려고
const ALL_MODULES = {};
const actionsOfType = (type) => actionsOf({ type, id: type, config: ALL_MODULES }) || [];

let pass = 0;
const fails = [];
function check(name, fn) {
  try {
    const r = fn();
    if (r === true) { pass += 1; return; }
    fails.push(`${name} — ${r || "false"}`);
  } catch (err) {
    fails.push(`${name} — ${err.message}`);
  }
}

const integration = { id: "servicenow", name: "ServiceNow", type: "servicenow" };
function entryFor(type, actionName) {
  const action = actionsOf({ type, id: type, config: ALL_MODULES }).find((a) => a.name === actionName);
  if (!action) throw new Error(`no action ${actionName} on ${type}`);
  return { integration: { ...integration, type, id: type }, action };
}
function toolsetWith(type, names) {
  const byName = {};
  for (const n of names) byName[toolName({ id: type }, { name: n })] = true;
  return { byName };
}

// ---------- 형태를 깎는다 ----------
check("제목 없는 카드는 버린다", () => (present.normalizeCard({ subtitle: "x" }) === null ? true : "kept"));
check("카드가 아닌 것도 버린다", () => (present.normalizeCard("oops") === null && present.normalizeCard(null) === null ? true : "kept"));
check("긴 제목은 잘린다", () => {
  const card = present.normalizeCard({ title: "가".repeat(400) });
  return card.title.length <= 120 || `len ${card.title.length}`;
});
check("항목은 4개까지만", () => {
  const card = present.normalizeCard({ title: "t", fields: Array.from({ length: 9 }, (_, i) => ({ label: `l${i}`, value: `v${i}` })) });
  return card.fields.length === present.MAX_FIELDS || `len ${card.fields.length}`;
});
check("값이 빈 항목은 빠진다", () => {
  const card = present.normalizeCard({ title: "t", fields: [{ label: "a", value: "" }, { label: "", value: "b" }, { label: "c", value: "d" }] });
  return card.fields.length === 1 || JSON.stringify(card.fields);
});
check("http(s) 가 아닌 주소는 버린다", () => {
  const bad = ["javascript:alert(1)", "data:text/html,x", "/relative", "file:///etc/passwd"];
  return bad.every((u) => !present.normalizeCard({ title: "t", url: u }).url) || "a bad url survived";
});
check("모르는 tone 은 무시한다", () => (present.normalizeCard({ title: "t", tone: "rainbow" }).tone === undefined ? true : "kept"));
check("줄바꿈은 한 줄로 눕힌다", () => (present.normalizeCard({ title: "a\nb\n\nc" }).title === "a b c" ? true : "not flattened"));

// ---------- 커넥터가 실수해도 답변은 나간다 ----------
check("카드 생성이 터져도 빈 배열", () => {
  const entry = { action: { name: "boom", cards: () => { throw new Error("nope"); } } };
  const warn = console.warn;
  console.warn = () => {}; // 여기서 나는 경고는 일부러 낸 것이다
  try {
    return Array.isArray(present.cardsFor(entry, {})) && present.cardsFor(entry, {}).length === 0;
  } finally {
    console.warn = warn;
  }
});
check("배열이 아닌 것을 돌려줘도 빈 배열", () => present.cardsFor({ action: { name: "x", cards: () => ({}) } }, {}).length === 0);
check("카드 수는 상한을 넘지 않는다", () => {
  const entry = { action: { name: "x", cards: () => Array.from({ length: 50 }, (_, i) => ({ title: `t${i}` })) } };
  return present.cardsFor(entry, {}).length === present.MAX_CARDS;
});

// ---------- 실제 커넥터 선언 ----------
check("자산 목록이 카드가 된다", () => {
  const entry = entryFor("servicenow", "my_assets");
  const cards = present.cardsFor(entry, {
    assets: [{ name: 'Apple MacBook Air 13"', assetTag: "P1000666", serialNumber: "VNU-432", category: "Computer", status: "In use", url: "https://example.service-now.com/x" }],
  });
  const card = cards[0];
  return (cards.length === 1 && card.title.includes("MacBook") && card.fields.some((f) => f.value === "P1000666") && Boolean(card.url)) || JSON.stringify(cards);
});
check("자산이 없으면 카드도 없다 (빈 상자를 그리지 않게)", () => present.cardsFor(entryFor("servicenow", "my_assets"), { assets: [] }).length === 0);
check("티켓 우선순위가 색으로 나온다", () => {
  const entry = entryFor("servicenow", "my_tickets");
  const [p1] = present.cardsFor(entry, { tickets: [{ number: "INC1", title: "t", priority: "1 - Critical" }] });
  const [p4] = present.cardsFor(entry, { tickets: [{ number: "INC2", title: "t", priority: "4 - Low" }] });
  return (p1.tone === "alert" && p4.tone === "neutral") || `${p1.tone} / ${p4.tone}`;
});
check("티켓 한 건 조회도 카드 한 장", () => present.cardsFor(entryFor("servicenow", "get_ticket"), { number: "INC0010035", title: "메일 안 됨", state: "In Progress" }).length === 1);
check("Jira 이슈도 카드가 된다", () => {
  const cards = present.cardsFor(entryFor("jira", "my_issues"), { issues: [{ key: "OPS-12", summary: "배포 실패", status: "In Progress", type: "Bug", url: "https://example.atlassian.net/browse/OPS-12" }] });
  return (cards.length === 1 && cards[0].icon === "🐞" && cards[0].subtitle.includes("OPS-12")) === true || JSON.stringify(cards);
});

// ---------- 다음 한 걸음 ----------
check("켜져 있는 동작만 권한다", () => {
  const entry = entryFor("servicenow", "my_assets");
  const result = { assets: [{ name: "a" }] };
  const all = present.followUpsFor(entry, result, toolsetWith("servicenow", ["create_incident", "search_catalog", "assets_due"]));
  const none = present.followUpsFor(entry, result, toolsetWith("servicenow", []));
  return (all.length > 0 && none.length === 0) || `${all.length} / ${none.length}`;
});
check("결과가 비면 그 상황에 맞는 것만 나온다", () => {
  const entry = entryFor("servicenow", "my_assets");
  const toolset = toolsetWith("servicenow", ["create_incident", "search_catalog", "assets_due"]);
  const withAssets = present.followUpsFor(entry, { assets: [{ name: "a" }] }, toolset).map((f) => f.label);
  const without = present.followUpsFor(entry, { assets: [] }, toolset).map((f) => f.label);
  return (withAssets.length > without.length && without.every((l) => !/wrong with/i.test(l))) || `${withAssets} | ${without}`;
});
check("제안은 3개를 넘지 않는다", () => {
  const entry = { integration, action: { name: "x", followUps: Array.from({ length: 9 }, (_, i) => ({ label: `l${i}`, prompt: `p${i}` })) } };
  return present.followUpsFor(entry, {}, null).length === present.MAX_FOLLOW_UPS;
});
check("when 이 터지면 그 제안은 빠진다", () => {
  const entry = { integration, action: { name: "x", followUps: [{ label: "a", prompt: "p", when: () => { throw new Error("x"); } }, { label: "b", prompt: "q" }] } };
  const out = present.followUpsFor(entry, {}, null);
  return (out.length === 1 && out[0].label === "b") || JSON.stringify(out);
});
check("label 이나 prompt 가 없으면 제안이 아니다", () => {
  const entry = { integration, action: { name: "x", followUps: [{ label: "a" }, { prompt: "p" }, {}] } };
  return present.followUpsFor(entry, {}, null).length === 0;
});
check("모든 제안 문구는 사람이 읽는 말이다 (도구 이름이 새지 않는다)", () => {
  const leaked = [];
  for (const type of TYPES) {
    for (const action of actionsOfType(type)) {
      for (const f of action.followUps || []) {
        if (/__|\b[a-z]+_[a-z_]+\b/.test(`${f.label} ${f.prompt}`)) leaked.push(`${type}.${action.name}: ${f.label}`);
      }
    }
  }
  return leaked.length === 0 || leaked.join(", ");
});
check("requires 는 실제로 있는 동작을 가리킨다", () => {
  const broken = [];
  for (const type of TYPES) {
    const names = new Set(actionsOfType(type).map((a) => a.name));
    for (const action of actionsOfType(type)) {
      for (const f of action.followUps || []) {
        if (f.requires && !names.has(f.requires)) broken.push(`${type}.${action.name} → ${f.requires}`);
      }
    }
  }
  return broken.length === 0 || broken.join(", ");
});
// 쓰기 동작도 카드를 낼 수 있다 — 단 "방금 내가 만든 그 레코드" 만.
// 번호만 글로 던지면 사람은 그것을 또 찾아야 하고, 모델이 번호를 잘못 옮겨 적으면 알 길이 없다.
// 그래서 허용하되, 남의 레코드를 카드로 흘리는 일이 없도록 여기서 목록을 고정한다.
const WRITE_ACTIONS_WITH_CARDS = new Set([
  "servicenow.create_incident",
  "servicenow.submit_catalog_request",
]);

check("쓰기 동작의 카드는 허용된 것만 (방금 만든 레코드)", () => {
  const unexpected = [];
  for (const type of TYPES) {
    for (const action of actionsOfType(type)) {
      if (action.cards && action.risk !== "read" && !WRITE_ACTIONS_WITH_CARDS.has(`${type}.${action.name}`)) {
        unexpected.push(`${type}.${action.name}`);
      }
    }
  }
  return unexpected.length === 0 || unexpected.join(", ");
});

check("쓰기 동작의 카드는 자기가 만든 것 한 장만 낸다", () => {
  const made = [
    entryFor("servicenow", "create_incident").action.cards({ created: true, number: "INC0012345", url: "https://x/1" }),
    entryFor("servicenow", "submit_catalog_request").action.cards({ created: true, number: "REQ0010064", url: "https://x/2" }),
  ];
  const tooMany = made.filter((list) => list.length !== 1);
  // 만들어지지 않았으면 카드도 없다
  const nothing = entryFor("servicenow", "create_incident").action.cards({ created: false });
  return (tooMany.length === 0 && nothing.length === 0) || JSON.stringify({ made, nothing });
});

check("제안에 '쓰려던 도구' 가 함께 온다 (다음 턴에 그 도구를 바로 쥐여 주려고)", () => {
  const entry = entryFor("servicenow", "my_assets");
  const toolset = toolsetWith("servicenow", ["create_incident", "search_catalog", "assets_due"]);
  const equipment = present.followUpsFor(entry, { assets: [{ name: "a" }] }, toolset).find((f) => /new equipment/i.test(f.label));
  return (equipment && equipment.tool === "servicenow__search_catalog") || JSON.stringify(equipment);
});
check("가리키는 동작이 없는 제안에는 도구 이름이 붙지 않는다", () => {
  const entry = { integration, action: { name: "x", followUps: [{ label: "a", prompt: "p" }] } };
  return present.followUpsFor(entry, {}, null)[0].tool === undefined || "tool set";
});
check("도구 이름은 서버가 받아들이는 모양이다", () => {
  const bad = [];
  for (const type of TYPES) {
    for (const action of actionsOfType(type)) {
      for (const f of action.followUps || []) {
        if (!f.requires) continue;
        const name = toolName({ id: type }, { name: f.requires });
        if (!/^[A-Za-z0-9_]{1,64}$/.test(name)) bad.push(name);
      }
    }
  }
  return bad.length === 0 || bad.join(", ");
});

// ---------- 모델에게 주는 안내 ----------
check("카드로 보여 준 것은 모델에게 '다시 나열하지 말라' 고 알린다", () => {
  const note = present.shownNote(3);
  return (/3 records/.test(note) && /Do not list those fields again/.test(note)) || note;
});

// ---------- 출처 ----------
check("인터넷 검색 결과에 번호가 붙고, 모델이 보는 결과에도 같은 번호가 달린다", () => {
  const turn = {};
  const result = { searchedFor: "2026 최저임금", results: [{ title: "고시", url: "https://www.moel.go.kr/a", site: "moel.go.kr" }, { title: "기사", url: "https://news.example.com/b", site: "news.example.com" }] };
  const added = present.addSources(turn, entryFor("websearch", "web_search"), { query: "x" }, result);
  const pub = present.publicSources(turn);
  return (added === 2 && result.results[0].ref === 1 && result.results[1].ref === 2 && pub.searches[0] === "2026 최저임금" && pub.items.length === 2 && !pub.items[0].read) || JSON.stringify(pub);
});
check("검색에 나온 곳을 열어 읽으면 번호는 그대로, '읽음' 표시만 붙는다 · 두 번째 검색은 번호가 이어진다", () => {
  const turn = {};
  const search = entryFor("websearch", "web_search");
  present.addSources(turn, search, {}, { searchedFor: "a", results: [{ title: "A", url: "https://a.example.com/1", site: "a.example.com" }] });
  const page = { url: "https://a.example.com/1", site: "a.example.com", title: "A 본문" };
  present.addSources(turn, entryFor("websearch", "web_fetch"), {}, page);
  present.addSources(turn, search, {}, { searchedFor: "b", results: [{ title: "A", url: "https://a.example.com/1" }, { title: "B", url: "https://b.example.com/2" }] });
  const pub = present.publicSources(turn);
  return (page.ref === 1 && pub.items.length === 2 && pub.items[0].read === true && pub.items[1].n === 2 && pub.searches.join() === "a,b") || JSON.stringify(pub);
});
check("주소가 이상한 출처는 버리고, 개수는 한도를 넘지 않는다", () => {
  const turn = {};
  const entry = { action: { name: "x", sources: () => [{ url: "javascript:alert(1)", title: "x" }, ...Array.from({ length: 40 }, (_, i) => ({ url: `https://s${i}.example.com/`, title: `t${i}` }))] } };
  present.addSources(turn, entry, {}, {});
  const pub = present.publicSources(turn);
  return (pub.items.length === present.MAX_SOURCES && pub.items.every((s) => /^https:/.test(s.url))) || JSON.stringify(pub.items.length);
});
check("출처가 없는 답변에는 출처를 내려보내지 않는다 · 출처 생성이 터져도 답변은 나간다", () => {
  const boom = { action: { name: "boom", sources: () => { throw new Error("nope"); } } };
  const prev = console.warn;
  console.warn = () => {};
  try {
    const turn = {};
    return present.addSources(turn, boom, {}, {}) === 0 && present.publicSources(turn) === null && present.publicSources({}) === null;
  } finally {
    console.warn = prev;
  }
});
check("모델에게 번호를 달라고 알리고, 출처 목록을 직접 쓰지 말라고 한다", () => /\[1\]/.test(present.sourcesNote()) && /do not write a sources list/.test(present.sourcesNote()));

const total = pass + fails.length;
console.log(`\n레코드 카드 · 다음 한 걸음: ${pass}/${total} 통과`);
if (fails.length) {
  for (const f of fails) console.error("  ✗", f);
  process.exitCode = 1;
} else {
  let cards = 0;
  let follows = 0;
  for (const type of TYPES) {
    for (const a of actionsOfType(type)) {
      if (a.cards) cards += 1;
      if (a.followUps) follows += 1;
    }
  }
  console.log(`  카드를 선언한 동작 ${cards}개 · 다음 한 걸음을 선언한 동작 ${follows}개`);
}
