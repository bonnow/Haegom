// ==========================================
// 기본 제공 flow 점검 — DB 없이 정의만 검사한다
//   · 스키마(스텝/입력값 형식)
//   · 참조(존재하지 않는 action·인자·스텝 id·입력 키)
//   · 발행 전 검사와 같은 규칙 (변경 action 앞의 confirm, 스케줄 flow 규칙 …)
//   실행: npm run flows:check
// ==========================================
const { SKILLS } = require("./builtin");
const { normalizeDefinition, validate } = require("./schema");
const { listConnectors, getConnector } = require("../integrations/connectors");

// 모든 커넥터가 하나씩 연결돼 있다고 가정한 카탈로그
function fakeCatalog() {
  const integrations = {};
  const byType = {};
  for (const summary of listConnectors()) {
    // listConnectors() 는 화면용 요약이라 parameters 가 빠져 있다 — 원본 커넥터를 쓴다
    const connector = getConnector(summary.type) || summary;
    const id = `${connector.type}1`;
    const actions = {};
    for (const action of connector.actions || []) actions[action.name] = action;
    integrations[id] = { id, name: connector.label, type: connector.type, enabled: true, actions };
    byType[connector.type] = integrations[id];
  }
  // 해곰에 들어 있는 동작 (해곰 캘린더) — 연결은 아니지만 flow 에서는 "haegom" 으로 가리킨다
  integrations.haegom = { id: "haegom", name: "해곰 캘린더", type: "haegom", enabled: true, actions: Object.fromEntries(require("../agent/calendar").ACTIONS.map((a) => [a.name, a])) };
  return {
    integrations,
    byType,
    // "kind:mail" = 메일을 어떻게 연결했든 (여기서는 메일 주소 연결로 본다)
    resolve: (ref) => (String(ref) === "kind:mail" ? byType.mail || null : String(ref).startsWith("type:") ? byType[String(ref).slice(5)] || null : integrations[ref] || null),
  };
}

const catalog = fakeCatalog();
let failed = 0;
let warned = 0;
const seen = new Set();

console.log(`\n기본 제공 flow ${SKILLS.length}개 점검\n`);

for (const spec of SKILLS) {
  const problems = [];
  if (seen.has(spec.id)) problems.push("ID가 중복입니다");
  seen.add(spec.id);
  if (!spec.description || spec.description.length < 40) problems.push("설명이 너무 짧습니다 (모델이 이걸 보고 고릅니다)");

  let definition = null;
  try {
    definition = normalizeDefinition(spec.definition);
  } catch (err) {
    problems.push(`형식 오류: ${err.message}`);
  }

  let warnings = [];
  if (definition) {
    const result = validate({ ...spec, definition }, catalog);
    problems.push(...result.errors);
    warnings = result.warnings.filter((w) => !/no \w+ connection yet|starts working once one is connected/.test(w));
  }

  if (problems.length) {
    failed += 1;
    console.log(`  ❌ ${spec.id}`);
    problems.forEach((p) => console.log(`       ${p}`));
  } else if (warnings.length) {
    warned += 1;
    console.log(`  ⚠️  ${spec.id}`);
    warnings.forEach((w) => console.log(`       ${w}`));
  } else {
    console.log(`  ✅ ${spec.id}`);
  }
}

const scheduled = SKILLS.filter((s) => s.definition.trigger && s.definition.trigger.mode === "schedule");
console.log(`\n정해진 시각에 도는 flow: ${scheduled.length}개 (${scheduled.map((s) => s.id).join(", ")})`);
console.log(failed === 0 ? `\n오류 없음 ✅ (경고 ${warned}건)` : `\n오류 ${failed}건 ❌`);
process.exit(failed === 0 ? 0 : 1);
