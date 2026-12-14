// ==========================================
// Shape checks for a skill definition — on save (format) and on publish (references too)
// definition = { inputs: [...], steps: [...] }
// ==========================================
const expr = require("./expr");

class SkillError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

const KEY_RE = /^[a-z][a-z0-9_]{0,39}$/;
// Tool argument names come from the connector, so camelCase happens (e.g. issueType)
const ARG_KEY_RE = /^[A-Za-z_][A-Za-z0-9_]{0,59}$/;
const ID_RE = /^[a-z][a-z0-9_-]{1,39}$/;

const INPUT_TYPES = ["string", "text", "integer", "number", "boolean", "select"];
const FILL_BY = ["ai", "user", "fixed", "context"];
const STEP_TYPES = ["tool", "ai", "notify", "set", "branch", "confirm", "reply", "stop"];
const AI_OUTPUTS = ["text", "json"];
const NOTIFY_CHANNELS = ["auto", "slack", "teams"];
// 사람이 묻지 않아도 서버가 알아서 도는 flow
const TRIGGER_MODES = ["chat", "schedule"];
const SCHEDULE_EVERY = ["hour", "day", "weekday", "week"];
const OPERATORS = ["eq", "ne", "gt", "gte", "lt", "lte", "contains", "empty", "not_empty"];

function str(value, max, label, { required = false, lower = false } = {}) {
  let v = typeof value === "string" ? value.trim() : value === undefined || value === null ? "" : String(value);
  if (lower) v = v.toLowerCase();
  if (required && !v) throw new SkillError(`${label} is required`);
  if (v.length > max) throw new SkillError(`${label}: ${max} characters or fewer`);
  return v;
}

function list(value) {
  return Array.isArray(value) ? value : [];
}

function strList(value, max, label) {
  const seen = new Set();
  return list(value)
    .map((v) => String(v || "").trim())
    .filter((v) => v && !seen.has(v) && seen.add(v))
    .slice(0, max)
    .map((v) => str(v, 200, label));
}

// ------------------------------------------
// Inputs
// ------------------------------------------
function normalizeInput(raw, index) {
  const label = `Input ${index + 1}`;
  const key = str(raw && raw.key, 40, `${label} key`, { required: true });
  if (!KEY_RE.test(key)) throw new SkillError(`${label}: the key must start with a lower-case letter and use only lower-case letters, digits and _ (${key})`);
  const type = INPUT_TYPES.includes(raw.type) ? raw.type : "string";
  const fillBy = FILL_BY.includes(raw.fillBy) ? raw.fillBy : "ai";

  const input = {
    key,
    label: str(raw.label, 80, `${label} name`) || key,
    description: str(raw.description, 400, `${label} note`),
    type,
    fillBy,
    required: Boolean(raw.required),
  };

  if (type === "select") {
    input.options = list(raw.options)
      .map((o) => (o && typeof o === "object" ? { value: str(o.value, 200, "Choice value", { required: true }), label: str(o.label, 200, "Choice label") || str(o.value, 200, "Choice value") } : { value: str(o, 200, "Choice value"), label: str(o, 200, "Choice value") }))
      .filter((o) => o.value)
      .slice(0, 50);
  }
  if (type === "integer" || type === "number") {
    if (raw.min !== undefined && raw.min !== null && raw.min !== "") input.min = Number(raw.min);
    if (raw.max !== undefined && raw.max !== null && raw.max !== "") input.max = Number(raw.max);
    if (input.min !== undefined && !Number.isFinite(input.min)) throw new SkillError(`${label}: the minimum is not a number`);
    if (input.max !== undefined && !Number.isFinite(input.max)) throw new SkillError(`${label}: the maximum is not a number`);
  }
  if (raw.default !== undefined && raw.default !== null && raw.default !== "") input.default = raw.default;

  // fixed / context use the value the administrator set — never shown to the model
  if (fillBy === "fixed" || fillBy === "context") {
    input.value = raw.value === undefined || raw.value === null ? "" : raw.value;
    if (typeof input.value === "string" && input.value.length > 2000) throw new SkillError(`${label}: the value is too long`);
    if (fillBy === "context" && typeof input.value === "string" && !input.value.includes("{{")) {
      throw new SkillError(`${label}: write a value like {{user.email}} for this`);
    }
  }
  return input;
}

// ------------------------------------------
// Steps
// ------------------------------------------
function normalizeOnError(raw) {
  const value = str(raw, 60, "Error handling") || "stop";
  if (value === "stop" || value === "continue") return value;
  const m = /^goto:(.+)$/.exec(value);
  if (m && ID_RE.test(m[1])) return `goto:${m[1]}`;
  throw new SkillError(`That is not a valid way to handle an error: ${value}`);
}

function normalizeStep(raw, index) {
  const where = `Step ${index + 1}`;
  const id = str(raw && raw.id, 40, `${where} ID`, { required: true, lower: true });
  if (!ID_RE.test(id)) throw new SkillError(`${where}: the ID must start with a lower-case letter and use only lower-case letters, digits, _ and - (${id})`);
  const type = raw.type;
  if (!STEP_TYPES.includes(type)) throw new SkillError(`${where}: unknown step type '${type}' (available: ${STEP_TYPES.join(", ")})`);

  const step = {
    id,
    type,
    label: str(raw.label, 80, `${where} name`),
    onError: normalizeOnError(raw.onError),
  };
  if (raw.if !== undefined && raw.if !== null && String(raw.if).trim()) step.if = normalizeCondition(raw.if, where);

  switch (type) {
    case "tool": {
      step.integration = str(raw.integration, 40, `${where} system`, { required: true });
      step.action = str(raw.action, 80, `${where} action`, { required: true });
      const args = raw.arguments && typeof raw.arguments === "object" && !Array.isArray(raw.arguments) ? raw.arguments : {};
      step.arguments = {};
      for (const [key, value] of Object.entries(args)) {
        if (!ARG_KEY_RE.test(key)) throw new SkillError(`${where}: that is not a valid argument name (${key})`);
        step.arguments[key] = typeof value === "string" ? str(value, 4000, `${where} argument ${key}`) : value;
      }
      break;
    }
    case "ai": {
      // 모델에게 딱 한 가지만 시킨다 — 요약·분류·초안. 도구를 부르지 않고 텍스트(또는 JSON)만 돌려준다.
      step.instruction = str(raw.instruction, 4000, `${where} instruction`, { required: true });
      const context = raw.context && typeof raw.context === "object" && !Array.isArray(raw.context) ? raw.context : {};
      step.context = {};
      for (const [key, value] of Object.entries(context)) {
        if (!KEY_RE.test(key)) throw new SkillError(`${where}: that is not a valid context name (${key})`);
        step.context[key] = typeof value === "string" ? str(value, 4000, `${where} context ${key}`) : value;
      }
      step.output = AI_OUTPUTS.includes(raw.output) ? raw.output : "text";
      const saveAs = str(raw.saveAs, 40, `${where} value name`, { lower: true });
      if (saveAs && !KEY_RE.test(saveAs)) throw new SkillError(`${where}: that is not a valid value name (${saveAs})`);
      step.saveAs = saveAs || id;
      const maxChars = Number(raw.maxChars);
      step.maxChars = Number.isFinite(maxChars) ? Math.min(8000, Math.max(200, Math.round(maxChars))) : 2000;
      break;
    }
    case "notify": {
      // 한 번에 여러 사람에게 보내는 유일한 스텝. 반복문이 아니라 상한이 정해진 발송이다.
      step.to = str(raw.to, 4000, `${where} recipients`, { required: true });
      step.message = str(raw.message, 4000, `${where} message`, { required: true });
      step.title = str(raw.title, 160, `${where} title`);
      step.channel = NOTIFY_CHANNELS.includes(raw.channel) ? raw.channel : "auto";
      const max = Number(raw.maxRecipients);
      step.maxRecipients = Number.isFinite(max) ? Math.min(50, Math.max(1, Math.round(max))) : 25;
      break;
    }
    case "set": {
      const assign = raw.assign && typeof raw.assign === "object" && !Array.isArray(raw.assign) ? raw.assign : {};
      step.assign = {};
      for (const [key, value] of Object.entries(assign)) {
        if (!KEY_RE.test(key)) throw new SkillError(`${where}: that is not a valid value name (${key})`);
        step.assign[key] = typeof value === "string" ? str(value, 4000, `${where} value ${key}`) : value;
      }
      if (!Object.keys(step.assign).length) throw new SkillError(`${where}: there is nothing to set`);
      break;
    }
    case "branch": {
      step.when = list(raw.when).slice(0, 20).map((rule, i) => {
        const cond = normalizeCondition(rule, `${where} condition ${i + 1}`);
        const goto = str(rule && rule.goto, 40, `${where} condition ${i + 1} target`, { required: true, lower: true });
        if (!ID_RE.test(goto)) throw new SkillError(`${where}: that is not a valid step ID to go to (${goto})`);
        return { ...cond, goto };
      });
      if (!step.when.length) throw new SkillError(`${where}: there are no conditions`);
      if (raw.else) {
        const goto = str(raw.else, 40, `${where} otherwise target`, { lower: true });
        if (goto) {
          if (!ID_RE.test(goto)) throw new SkillError(`${where}: that is not a valid step ID to go to (${goto})`);
          step.else = goto;
        }
      }
      break;
    }
    case "confirm": {
      step.title = str(raw.title, 160, `${where} card title`, { required: true });
      step.note = str(raw.note, 400, `${where} note`);
      step.show = list(raw.show).slice(0, 20).map((item, i) => {
        const source = item && typeof item === "object" ? item : { value: item };
        const value = typeof source.value === "string" ? str(source.value, 2000, `${where} shown item ${i + 1}`, { required: true }) : source.value;
        const field = str(source.field, 40, `${where} shown item ${i + 1} input`, { lower: true });
        if (field && !KEY_RE.test(field)) throw new SkillError(`${where}: that is not a valid input key for a shown item (${field})`);
        return {
          label: str(source.label, 80, `${where} shown item ${i + 1} label`) || field || `Item ${i + 1}`,
          field: field || undefined,
          value,
          editable: Boolean(source.editable) && Boolean(field),
        };
      });
      if (!step.show.length) throw new SkillError(`${where}: the confirmation card has nothing to show`);
      step.confirmLabel = str(raw.confirmLabel, 40, `${where} approve button`) || "";
      step.onDecline = ["stop", "ask"].includes(raw.onDecline) ? raw.onDecline : "stop";
      break;
    }
    case "reply": {
      step.message = str(raw.message, 4000, `${where} reply`, { required: true });
      break;
    }
    case "stop": {
      step.message = str(raw.message, 2000, `${where} note`);
      break;
    }
    default:
      break;
  }
  return step;
}

function normalizeCondition(raw, where) {
  const source = raw && typeof raw === "object" ? raw : { left: raw, op: "not_empty" };
  const op = OPERATORS.includes(source.op) ? source.op : "eq";
  const left = typeof source.left === "string" ? str(source.left, 2000, `${where} left side`, { required: true }) : source.left;
  if (left === undefined || left === null || left === "") throw new SkillError(`${where}: there is nothing to compare`);
  const condition = { left, op };
  if (op !== "empty" && op !== "not_empty") {
    condition.right = typeof source.right === "string" ? str(source.right, 2000, `${where} right side`) : source.right === undefined ? "" : source.right;
  }
  return condition;
}

/** The format check used when saving a draft — references are not looked at */
function normalizeDefinition(raw) {
  const body = raw && typeof raw === "object" ? raw : {};
  const inputs = list(body.inputs).slice(0, 30).map(normalizeInput);
  const seenKeys = new Set();
  for (const input of inputs) {
    if (seenKeys.has(input.key)) throw new SkillError(`Two inputs share the key ${input.key}`);
    seenKeys.add(input.key);
  }
  const trigger = normalizeTrigger(body.trigger);
  const steps = list(body.steps).slice(0, 40).map(normalizeStep);
  const seenIds = new Set();
  for (const step of steps) {
    if (seenIds.has(step.id)) throw new SkillError(`Two steps share the ID ${step.id}`);
    seenIds.add(step.id);
  }
  return { inputs, steps, trigger };
}

/** 언제 도는가 — 사람이 물어볼 때(chat) 또는 정해진 시각(schedule) */
function normalizeTrigger(raw) {
  const body = raw && typeof raw === "object" ? raw : {};
  const mode = TRIGGER_MODES.includes(body.mode) ? body.mode : "chat";
  if (mode !== "schedule") return { mode: "chat" };
  const int = (value, min, max, fallback) => {
    const n = Number(value);
    return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : fallback;
  };
  return {
    mode: "schedule",
    every: SCHEDULE_EVERY.includes(body.every) ? body.every : "day",
    atHour: int(body.atHour, 0, 23, 8),
    atMinute: int(body.atMinute, 0, 59, 0),
    weekday: int(body.weekday, 0, 6, 1),
  };
}

// ------------------------------------------
// The publish check — every reference must actually exist
// catalog: { integrations: { <id>: { name, actions: { <name>: action } } }, byType, resolve }
// ------------------------------------------
/** 이 스텝이 실제로 부르게 될 action 의 상태 (없으면 null) */
function actionStateFor(step, catalog) {
  const refs = [];
  if (step.type === "tool") refs.push({ ref: step.integration, action: step.action });
  else if (step.type === "notify") {
    const types = step.channel === "auto" || !step.channel ? ["slack", "teams"] : [step.channel];
    for (const type of types) refs.push({ ref: `type:${type}`, action: type === "slack" ? "send_dm" : "post_message" });
  }
  for (const { ref, action } of refs) {
    let integration = catalog.integrations[ref];
    if (!integration && catalog.resolve) {
      const resolved = catalog.resolve(ref);
      if (resolved) integration = catalog.integrations[resolved.id];
    }
    if (!integration || !integration.states) continue;
    const state = integration.states[action];
    if (state) return { state, label: (integration.actions && integration.actions[action] && integration.actions[action].label) || action, integration };
  }
  return null;
}

/** 예약 flow 가 "실행 전 확인" 이 켜진 동작을 부르면 그 이름을 돌려준다 */
function confirmRequiredFor(step, catalog) {
  if (step.type !== "tool") return null;
  const found = actionStateFor(step, catalog);
  return found && found.state.confirm ? `${found.integration.name} › ${found.label}` : null;
}

function validate(skill, catalog = { integrations: {} }) {
  const errors = [];
  const warnings = [];
  const definition = skill.definition || { inputs: [], steps: [] };
  const inputs = definition.inputs || [];
  const steps = definition.steps || [];
  const inputKeys = new Set(inputs.map((i) => i.key));
  const stepIds = steps.map((s) => s.id);
  const stepIndex = new Map(steps.map((s, i) => [s.id, i]));

  if (!String(skill.description || "").trim()) errors.push("The description is empty — it is what the model reads to decide when to use this skill");
  if (!steps.length) errors.push("There are no steps");
  if (steps.length && !steps.some((s) => s.type === "reply" || s.type === "stop")) {
    warnings.push("There is no reply step, so the person is never told what happened");
  }

  // Reference checks
  const checkRefs = (value, where, allowedStepIds) => {
    const { refs, errors: syntax } = expr.inspect(value);
    syntax.forEach((message) => errors.push(`${where}: ${message}`));
    for (const ref of refs) {
      const [root, second] = ref.segments;
      if (root === "input") {
        if (second === undefined) continue;
        if (!inputKeys.has(second)) errors.push(`${where}: there is no input called '${second}'`);
      } else if (root === "steps") {
        if (second === undefined) continue;
        if (!stepIndex.has(second)) errors.push(`${where}: there is no step called '${second}'`);
        else if (allowedStepIds && !allowedStepIds.has(second)) errors.push(`${where}: step '${second}' has not run yet at this point`);
      } else if (root === "vars") {
        continue; // which set step fills a var is hard to know statically, so no warning
      }
    }
  };

  const before = new Set();
  // ai 스텝이 만든 값은 모델이 쓴 글이다 — 시스템에서 읽어온 내용(티켓 본문 등)이 그 안에 섞여 들어올 수 있다.
  // 그 값이 데이터를 바꾸는 action 의 인자로 그대로 들어가면 프롬프트 인젝션이 곧 실행이 되므로 경고한다.
  const aiOutputs = new Set();
  const usesAiOutput = (value) => {
    const text = JSON.stringify(value === undefined ? "" : value);
    return [...aiOutputs].some((key) => text.includes(`{{vars.${key}`) || text.includes(`{{steps.${key}.`));
  };

  steps.forEach((step, index) => {
    const where = `Step ${index + 1} (${step.label || step.id})`;
    if (step.if) checkRefs([step.if.left, step.if.right], `${where} run condition`, before);

    // 관리자가 Actions 화면에서 끈 동작은 실행되지 않는다 — 게시할 때 알려 준다
    const found = actionStateFor(step, catalog);
    if (found && found.state.enabled === false) {
      errors.push(`${where}: '${found.integration.name} › ${found.label}' is switched off in Flow & Action › Actions, so this step cannot run`);
    }

    switch (step.type) {
      case "tool": {
        let integration = catalog.integrations[step.integration];
        if (!integration && /^(type|kind):/.test(String(step.integration))) {
          const type = String(step.integration).slice(5);
          const resolved = catalog.resolve ? catalog.resolve(step.integration) : null;
          if (resolved) integration = catalog.integrations[resolved.id];
          else if (!(catalog.byType && catalog.byType[type])) {
            warnings.push(`${where}: no ${type} connection yet — this skill starts working once one is connected`);
            integration = null;
          }
        }
        if (!integration) {
          if (!/^(type|kind):/.test(String(step.integration))) errors.push(`${where}: there is no connection called '${step.integration}'`);
        } else {
          const action = integration.actions[step.action];
          if (!action) {
            errors.push(`${where}: '${integration.name}' has no action called '${step.action}'`);
          } else {
            const properties = (action.parameters && action.parameters.properties) || {};
            for (const key of Object.keys(step.arguments || {})) {
              if (!properties[key]) warnings.push(`${where}: '${key}' is not an argument of ${step.action} — it will be ignored`);
            }
            for (const key of (action.parameters && action.parameters.required) || []) {
              const provided = step.arguments && step.arguments[key] !== undefined && step.arguments[key] !== "";
              if (!provided) errors.push(`${where}: the required argument '${key}' is empty`);
            }
            if (action.risk === "write") {
              const hasConfirm = steps.slice(0, index).some((s) => s.type === "confirm");
              if (!hasConfirm) warnings.push(`${where}: this changes data but no confirm step comes before it`);
              if (usesAiOutput(step.arguments)) {
                warnings.push(
                  `${where}: an argument comes from an AI step. Text the model wrote can be steered by content in the source system — show it on a confirm step before it is sent`
                );
              }
            }
          }
        }
        checkRefs(step.arguments, `${where} arguments`, before);
        break;
      }
      case "ai":
        checkRefs([step.instruction], `${where} instruction`, before);
        checkRefs(step.context, `${where} context`, before);
        aiOutputs.add(step.saveAs);
        aiOutputs.add(step.id);
        break;
      case "notify": {
        checkRefs([step.to, step.message, step.title], `${where} message`, before);
        // 받는 사람과 본문이 모델이 쓴 글에서 오면, 티켓 본문 하나로 누구에게 무엇을 보낼지가 정해진다
        if (usesAiOutput([step.to, step.message, step.title])) {
          const line = `${where}: who this goes to, or what it says, comes from an AI step. Text the model wrote can be steered by content in the source system`;
          if ((definition.trigger || {}).mode === "schedule") errors.push(`${line} — a scheduled flow has nobody to check it, so this is not allowed`);
          else warnings.push(`${line} — show it on a confirm step before it is sent`);
        }
        const channels = step.channel === "auto" ? ["slack", "teams"] : [step.channel];
        const connected = channels.some((type) => catalog.byType && catalog.byType[type]);
        if (!connected) {
          warnings.push(`${where}: no ${channels.join(" or ")} connection yet — nothing is sent until one is connected`);
        }
        break;
      }
      case "set":
        checkRefs(step.assign, `${where} values`, before);
        break;
      case "branch":
        for (const rule of step.when) {
          checkRefs([rule.left, rule.right], `${where} condition`, before);
          if (!stepIndex.has(rule.goto)) errors.push(`${where}: there is no step '${rule.goto}' to go to`);
        }
        if (step.else && !stepIndex.has(step.else)) errors.push(`${where}: there is no step '${step.else}' to go to`);
        break;
      case "confirm":
        for (const item of step.show) {
          if (item.field && !inputKeys.has(item.field)) errors.push(`${where}: the shown item '${item.field}' is not one of the inputs`);
          checkRefs(item.value, `${where} shown item '${item.label}'`, before);
        }
        checkRefs([step.title, step.note], `${where} wording`, before);
        break;
      case "reply":
      case "stop":
        checkRefs(step.message, `${where} wording`, before);
        break;
      default:
        break;
    }

    if (step.onError && step.onError.startsWith("goto:")) {
      const target = step.onError.slice(5);
      if (!stepIndex.has(target)) errors.push(`${where}: there is no step '${target}' to go to on an error`);
    }
    before.add(step.id);
  });

  // 정해진 시각에 도는 flow 에는 답해 줄 사람이 없다
  const trigger = definition.trigger || { mode: "chat" };
  if (trigger.mode === "schedule") {
    for (const step of steps) {
      if (step.type === "confirm") {
        errors.push(`Step '${step.label || step.id}': a scheduled flow runs with nobody watching, so it cannot ask for confirmation`);
      }
    }
    for (const input of inputs) {
      if (input.required && (input.fillBy === "ai" || input.fillBy === "user")) {
        errors.push(`Input '${input.label || input.key}': a scheduled flow has no conversation to take this from — make it a fixed value or drop the requirement`);
      }
    }
    if (!steps.some((s) => s.type === "notify")) {
      warnings.push("A scheduled flow with no notify step does its work and tells nobody");
    }
    // 예약 실행에는 승인할 사람이 없다. "실행 전 확인" 이 켜진 동작을 부르면 run 이 멈춰 버리므로,
    // 새벽에 조용히 멈추는 대신 게시할 때 알려 준다.
    for (const step of steps) {
      const asked = confirmRequiredFor(step, catalog);
      if (asked) {
        errors.push(
          `Step '${step.label || step.id}': '${asked}' is set to ask before running, and a scheduled flow has nobody to ask. ` +
            `Turn "ask first" off for that action in Flow & Action › Actions, or take this flow off the schedule.`
        );
      }
    }
    // 예약 실행에는 요청한 사람이 없다. {{user.email}} 은 빈 문자열이 되고,
    // ServiceNow 에서 `assigned_to=` 는 "조건 없음" 으로 읽힌다 — 실패가 아니라 전 사원 대상 조회가 된다.
    const userRef = /\{\{\s*user\./;
    for (const step of steps) {
      const { id, type, label, ...rest } = step;
      if (userRef.test(JSON.stringify(rest))) {
        errors.push(
          `Step '${label || id}': it uses {{user.…}}, but a scheduled flow has nobody signed in — that would quietly become an empty value. ` +
            `Use a fixed value, or take this flow off the schedule.`
        );
      }
    }
    for (const input of inputs) {
      if (userRef.test(JSON.stringify(input.value === undefined ? "" : input.value))) {
        errors.push(`Input '${input.label || input.key}': {{user.…}} is empty in a scheduled flow — use a fixed value.`);
      }
    }
    if (steps.some((s) => s.type === "tool")) {
      warnings.push("A scheduled flow runs unattended — check every action it calls is one you are happy to run without anyone looking");
    }
  }

  // A required input nobody can fill
  for (const input of inputs) {
    if (input.required && input.fillBy === "fixed" && (input.value === "" || input.value === undefined)) {
      errors.push(`The input '${input.label}' is required but its fixed value is empty`);
    }
  }

  // Steps nothing can reach (a step used only as a branch target is fine)
  const reachable = new Set();
  const walk = (index) => {
    for (let i = index; i < steps.length; i++) {
      const step = steps[i];
      if (reachable.has(step.id)) return;
      reachable.add(step.id);
      if (step.type === "branch") {
        step.when.forEach((r) => walk(stepIndex.get(r.goto)));
        if (step.else) {
          walk(stepIndex.get(step.else));
          return;
        }
      }
      if (step.type === "reply" || step.type === "stop") return;
      if (step.onError && step.onError.startsWith("goto:")) walk(stepIndex.get(step.onError.slice(5)));
    }
  };
  if (steps.length) walk(0);
  for (const id of stepIds) {
    if (!reachable.has(id)) warnings.push(`Step '${id}' is never reached on any path`);
  }

  return { errors, warnings, ok: errors.length === 0 };
}

module.exports = { SkillError, ARG_KEY_RE, AI_OUTPUTS, NOTIFY_CHANNELS, TRIGGER_MODES, SCHEDULE_EVERY, normalizeTrigger, normalizeDefinition, normalizeStep, normalizeInput, validate, STEP_TYPES, INPUT_TYPES, FILL_BY, OPERATORS, KEY_RE, ID_RE, str, strList };
