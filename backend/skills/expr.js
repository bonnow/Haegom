// ==========================================
// Skill expressions — inside {{ ... }} only path lookups and a fixed set of functions are allowed
//   {{input.quantity}}                     an input value
//   {{steps.find_item.result.items[0].x}}  the result of an earlier step
//   {{user.email}} {{user.displayName}}    the signed-in person
//   {{now.date}} {{now.time}}              server time
//   {{default(input.reason, "not given")}} a function (nestable, up to depth 4)
//
// Arbitrary JavaScript is never evaluated: on an on-premise server, taking over an admin
// account must not turn into running code. Operators (+, ?:, !) are not supported either —
// do the computing in a set / branch step instead.
// ==========================================

const MAX_DEPTH = 4;
const MAX_STRING = 20000;
const ROOTS = ["input", "steps", "user", "now", "vars"];

class ExprError extends Error {}

// ------------------------------------------
// The function list — any other name is an error
// ------------------------------------------
const FUNCTIONS = {
  default: (v, fallback) => (v === undefined || v === null || v === "" ? fallback : v),
  join: (list, sep) => (Array.isArray(list) ? list : [list]).filter((x) => x !== undefined && x !== null).map(toText).join(sep === undefined ? ", " : toText(sep)),
  upper: (v) => toText(v).toUpperCase(),
  lower: (v) => toText(v).toLowerCase(),
  trim: (v) => toText(v).trim(),
  truncate: (v, n) => {
    const s = toText(v);
    const max = Math.max(1, Math.min(Number(n) || 100, MAX_STRING));
    return s.length > max ? `${s.slice(0, max)}…` : s;
  },
  count: (list) => (Array.isArray(list) ? list.length : list === undefined || list === null ? 0 : 1),
  first: (list) => (Array.isArray(list) ? list[0] : list),
  json: (v) => {
    try {
      return JSON.stringify(v);
    } catch {
      return "";
    }
  },
  date: (v) => {
    const d = v === undefined ? new Date() : new Date(v);
    return Number.isNaN(d.getTime()) ? toText(v) : d.toISOString().slice(0, 10);
  },
  // "김 과장 <kim@corp.kr>, lee@corp.kr" → "kim@corp.kr, lee@corp.kr" — 메일 주소만 꺼낸다 (답장 · 안내 메일의 받는 사람).
  //   주소가 하나도 없으면 빈 글 — 보내는 동작이 "받는 사람 주소를 알려 주세요" 로 멈춘다 (엉뚱한 곳으로 나가지 않는다)
  address: (v) => {
    const text = (Array.isArray(v) ? v : [v]).map(toText).join(", ");
    const found = text.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g) || [];
    return [...new Set(found.map((a) => a.toLowerCase()))].slice(0, 20).join(", ");
  },
  // "2026-12-16T15:00" → "12월 16일 (수) 15:00", "2026-12-16" → "12월 16일 (수)" — 적힌 그대로의 시각 (시간대를 바꾸지 않는다)
  when: (v) => {
    const m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2}))?/.exec(toText(v).trim());
    if (!m) return toText(v);
    const day = "일월화수목금토"[new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))).getUTCDay()];
    return `${Number(m[2])}월 ${Number(m[3])}일 (${day})${m[4] ? ` ${m[4]}:${m[5]}` : ""}`;
  },
};

const FUNCTION_NAMES = Object.keys(FUNCTIONS);

function toText(value) {
  if (value === undefined || value === null) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

// ------------------------------------------
// A very small parser: literal | path | name(args)
// ------------------------------------------
function parse(source) {
  const text = String(source || "").trim();
  let pos = 0;

  function skip() {
    while (pos < text.length && /\s/.test(text[pos])) pos++;
  }

  function parseString(quote) {
    let out = "";
    pos++; // opening quote
    while (pos < text.length) {
      const ch = text[pos];
      if (ch === "\\" && pos + 1 < text.length) {
        out += text[pos + 1];
        pos += 2;
        continue;
      }
      if (ch === quote) {
        pos++;
        return { kind: "literal", value: out };
      }
      out += ch;
      pos++;
    }
    throw new ExprError("A quote is never closed");
  }

  function parseNode(depth) {
    if (depth > MAX_DEPTH) throw new ExprError("This expression nests too deeply");
    skip();
    if (pos >= text.length) throw new ExprError("Empty expression");
    const ch = text[pos];
    if (ch === '"' || ch === "'") return parseString(ch);

    const word = /^[A-Za-z_$][A-Za-z0-9_$]*/.exec(text.slice(pos));
    if (!word) {
      const num = /^-?\d+(\.\d+)?/.exec(text.slice(pos));
      if (num) {
        pos += num[0].length;
        return { kind: "literal", value: Number(num[0]) };
      }
      throw new ExprError(`Can't read this expression: ${text.slice(pos, pos + 20)}`);
    }

    // A function call?
    const afterWord = pos + word[0].length;
    let probe = afterWord;
    while (probe < text.length && /\s/.test(text[probe])) probe++;
    if (text[probe] === "(") {
      const name = word[0];
      if (!FUNCTIONS[name]) throw new ExprError(`${name}() is not a function you can use here (available: ${FUNCTION_NAMES.join(", ")})`);
      pos = probe + 1;
      const args = [];
      skip();
      if (text[pos] === ")") {
        pos++;
      } else {
        for (;;) {
          args.push(parseNode(depth + 1));
          skip();
          if (text[pos] === ",") {
            pos++;
            continue;
          }
          if (text[pos] === ")") {
            pos++;
            break;
          }
          throw new ExprError(`The argument list of ${name}() is malformed`);
        }
      }
      return { kind: "call", name, args };
    }

    // A path
    const pathMatch = /^[A-Za-z_$][A-Za-z0-9_$]*(\s*(\.\s*[A-Za-z_$][A-Za-z0-9_$]*|\[\s*\d+\s*\]))*/.exec(text.slice(pos));
    const raw = pathMatch[0];
    pos += raw.length;
    const segments = [];
    const re = /[A-Za-z_$][A-Za-z0-9_$]*|\[\s*(\d+)\s*\]/g;
    let m;
    while ((m = re.exec(raw))) segments.push(m[1] !== undefined ? Number(m[1]) : m[0]);
    if (["true", "false", "null"].includes(raw) && segments.length === 1) {
      return { kind: "literal", value: raw === "true" ? true : raw === "false" ? false : null };
    }
    return { kind: "path", segments, raw: raw.replace(/\s+/g, "") };
  }

  const node = parseNode(0);
  skip();
  if (pos < text.length) throw new ExprError(`There is something unreadable after the expression: ${text.slice(pos, pos + 20)}`);
  return node;
}

function readPath(segments, scope) {
  let value = scope;
  for (const segment of segments) {
    if (value === undefined || value === null) return undefined;
    if (typeof segment === "number") {
      if (!Array.isArray(value)) return undefined;
      value = value[segment];
      continue;
    }
    if (typeof value !== "object") return undefined;
    // Guard against prototype pollution
    if (segment === "__proto__" || segment === "constructor" || segment === "prototype") return undefined;
    value = Object.prototype.hasOwnProperty.call(value, segment) ? value[segment] : undefined;
  }
  return value;
}

function evaluate(node, scope) {
  if (node.kind === "literal") return node.value;
  if (node.kind === "path") return readPath(node.segments, scope);
  const args = node.args.map((a) => evaluate(a, scope));
  return FUNCTIONS[node.name](...args);
}

const HOLE = /\{\{([^{}]*)\}\}/g;

/** Is the whole string exactly one {{ ... }}? */
function isWholeHole(template) {
  const s = String(template || "").trim();
  if (!s.startsWith("{{") || !s.endsWith("}}")) return false;
  return s.slice(2, -2).indexOf("{{") === -1 && s.slice(2, -2).indexOf("}}") === -1;
}

/**
 * Resolve one value.
 * - A whole {{ }} keeps its original type (number, object, array)
 * - A mixed string is interpolated into text
 * - Objects and arrays are resolved recursively
 */
function resolve(template, scope) {
  if (Array.isArray(template)) return template.map((item) => resolve(item, scope));
  if (template && typeof template === "object") {
    const out = {};
    for (const [key, value] of Object.entries(template)) out[key] = resolve(value, scope);
    return out;
  }
  if (typeof template !== "string") return template;
  if (!template.includes("{{")) return template;

  if (isWholeHole(template)) {
    return evaluate(parse(template.trim().slice(2, -2)), scope);
  }
  let out = template.replace(HOLE, (_, inner) => toText(evaluate(parse(inner), scope)));
  if (out.length > MAX_STRING) out = out.slice(0, MAX_STRING);
  return out;
}

/** For places that must not throw (previews and the like) */
function resolveSafe(template, scope, fallback = "") {
  try {
    return resolve(template, scope);
  } catch {
    return fallback;
  }
}

// ------------------------------------------
// For the publish check — collect every reference in a template
// ------------------------------------------
function collectFromNode(node, out) {
  if (node.kind === "path") out.push(node);
  else if (node.kind === "call") node.args.forEach((a) => collectFromNode(a, out));
}

/**
 * @returns {{ refs: Array<{root, segments, raw}>, errors: string[] }}
 */
function inspect(template) {
  const refs = [];
  const errors = [];
  const walk = (value) => {
    if (Array.isArray(value)) return value.forEach(walk);
    if (value && typeof value === "object") return Object.values(value).forEach(walk);
    if (typeof value !== "string" || !value.includes("{{")) return;
    const holes = [];
    let m;
    HOLE.lastIndex = 0;
    while ((m = HOLE.exec(value))) holes.push(m[1]);
    if (!holes.length && /\{\{|\}\}/.test(value)) errors.push(`The braces don't match: ${value.slice(0, 60)}`);
    for (const hole of holes) {
      let node;
      try {
        node = parse(hole);
      } catch (err) {
        errors.push(`{{${hole}}} — ${err.message}`);
        continue;
      }
      const found = [];
      collectFromNode(node, found);
      for (const ref of found) {
        const root = ref.segments[0];
        if (!ROOTS.includes(root)) {
          errors.push(`{{${hole.trim()}}} — '${root}' can't be used here (available: ${ROOTS.join(", ")})`);
          continue;
        }
        refs.push({ root, segments: ref.segments, raw: ref.raw });
      }
    }
  };
  walk(template);
  return { refs, errors };
}

module.exports = { resolve, resolveSafe, inspect, toText, ExprError, FUNCTION_NAMES, ROOTS };
