// ==========================================
// Skills as LLM tools
// Tool name: skill__<skill ID>   (a connector action is <connection ID>__<action>)
//
// The model only sees "when to use it" (description) and the inputs it must fill (parameters).
// Fixed values and values taken from the signed-in person are left out of the schema
// entirely, so the model cannot set them.
// ==========================================
const store = require("./store");

const PREFIX = "skill__";

function toolName(skill) {
  return `${PREFIX}${String(skill.id).replace(/[^a-zA-Z0-9_]/g, "_")}`.slice(0, 64);
}

function isSkillTool(name) {
  return typeof name === "string" && name.startsWith(PREFIX);
}

function parametersFor(skill) {
  const properties = {};
  const required = [];
  for (const input of (skill.definition && skill.definition.inputs) || []) {
    if (input.fillBy === "fixed" || input.fillBy === "context") continue; // never shown to the model
    const property = { type: input.type === "text" ? "string" : input.type === "select" ? "string" : input.type };
    const notes = [];
    if (input.description) notes.push(input.description);
    if (input.type === "select" && input.options && input.options.length) {
      property.enum = input.options.map((o) => String(o.value));
      notes.push(`one of: ${input.options.map((o) => `${o.value}${o.label && o.label !== o.value ? ` (${o.label})` : ""}`).join(", ")}`);
    }
    if (input.min !== undefined) notes.push(`minimum ${input.min}`);
    if (input.max !== undefined) notes.push(`maximum ${input.max}`);
    if (input.default !== undefined) notes.push(`default ${input.default}`);
    if (input.fillBy === "user") notes.push("only put in what the person actually said; leave it out otherwise");
    property.description = `${input.label}${notes.length ? ` — ${notes.join(", ")}` : ""}`.slice(0, 400);
    properties[input.key] = property;
    if (input.required) required.push(input.key);
  }
  return { type: "object", properties, ...(required.length ? { required } : {}) };
}

function describe(skill) {
  const parts = [skill.description || skill.label];
  return `[Skill] ${parts.join(" ")}`.slice(0, 1000);
}

/**
 * The skill tools this person may use
 * @returns {{ tools: Array, byName: Object }}
 */
function buildSkillToolset(user) {
  const tools = [];
  const byName = {};
  let skills = [];
  try {
    skills = store.listForUser(user);
  } catch {
    return { tools, byName }; // not loaded yet
  }
  for (const skill of skills) {
    if (!(skill.definition && (skill.definition.steps || []).length)) continue;
    const name = toolName(skill);
    tools.push({ name, description: describe(skill), parameters: parametersFor(skill) });
    byName[name] = { name, skill };
  }
  return { tools, byName };
}

module.exports = { PREFIX, toolName, isSkillTool, buildSkillToolset, parametersFor };
