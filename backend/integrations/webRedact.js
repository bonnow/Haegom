// ==========================================
// 밖으로 나가는 검색어 검사
//
//   사내 시스템에 연결된 어시스턴트에게 물은 질문은 사내 정보를 그대로 담고 있는 일이 많다.
//   "INC0012345 가 왜 안 풀리지" 를 그대로 외부 검색 엔진에 보내면, 그 검색어는 우리 것이 아니게 된다.
//   그래서 나가기 전에 한 번 본다 — 막을지 지울지는 관리자가 연결에서 고른다.
//
//   ⚠️ 이건 완벽한 차단 장치가 아니다. 사람이 문장으로 적어 넣은 사내 정보까지 잡을 수는 없다.
//      "실수로 붙여 넣은 식별자" 를 걸러내는 그물이고, 최종 방어선은 사용자 확인 카드다.
// ==========================================

// 라벨은 사람에게 그대로 보여 준다 — 무엇 때문에 막혔는지 알 수 있어야 고쳐 쓴다
const BUILT_IN = [
  { kind: "ticket number", re: /\b(INC|RITM|REQ|CHG|PRB|SCTASK|TASK|KB)\d{5,}\b/gi },
  { kind: "email address", re: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g },
  { kind: "internal host name", re: /\b[a-z0-9-]+\.(local|internal|intra|intranet|corp|lan|priv)\b/gi },
  { kind: "private IP address", re: /\b(?:10\.\d{1,3}|192\.168|172\.(?:1[6-9]|2\d|3[01]))\.\d{1,3}\.\d{1,3}\b/g },
  { kind: "long number", re: /\b\d{9,}\b/g },
  { kind: "resident registration number", re: /\b\d{6}[-\s]?[1-4]\d{6}\b/g },
  { kind: "card number", re: /\b(?:\d{4}[-\s]?){3}\d{4}\b/g },
  { kind: "credential", re: /\b(api[_-]?key|secret|password|passwd|token)\s*[:=]\s*\S+/gi },
];

function compile(patterns) {
  const out = [];
  for (const raw of Array.isArray(patterns) ? patterns : String(patterns || "").split(/\n+/)) {
    const text = String(raw || "").trim();
    if (!text) continue;
    try {
      out.push({ kind: "the pattern your administrator added", re: new RegExp(text, "gi") });
    } catch {
      // 관리자가 잘못 적은 정규식 때문에 검색 자체가 죽으면 안 된다 — 그 줄만 무시한다
      console.warn(`[Haegom][websearch] 관리자가 넣은 패턴을 읽을 수 없습니다: ${text.slice(0, 60)}`);
    }
  }
  return out;
}

function sample(value) {
  const text = String(value);
  return text.length <= 6 ? text : `${text.slice(0, 3)}…${text.slice(-2)}`;
}

/**
 * @returns {{ clean: string, findings: Array<{kind: string, sample: string}> }}
 */
function inspect(query, { extraPatterns = "", extraHosts = [] } = {}) {
  let clean = String(query || "");
  const findings = [];
  const hostRules = (Array.isArray(extraHosts) ? extraHosts : [])
    .map((h) => String(h || "").trim().toLowerCase())
    .filter(Boolean)
    .map((host) => ({ kind: "your own system's address", re: new RegExp(host.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi") }));

  for (const rule of [...BUILT_IN, ...hostRules, ...compile(extraPatterns)]) {
    clean = clean.replace(rule.re, (match) => {
      findings.push({ kind: rule.kind, sample: sample(match) });
      return "[removed]";
    });
  }
  return { clean: clean.replace(/\s+/g, " ").trim(), findings };
}

/** 검색어가 나갈 수 있는가 — mode: "block" | "redact" */
function gate(query, { mode = "block", extraPatterns = "", extraHosts = [] } = {}) {
  const { clean, findings } = inspect(query, { extraPatterns, extraHosts });
  if (!findings.length) return { ok: true, query: clean, findings: [] };
  if (mode === "redact") {
    // 다 지우고 나면 검색할 말이 남지 않는 경우가 있다 — 그때는 막는 것과 같다
    if (clean.replace(/\[removed\]/g, "").trim().length < 2) {
      return { ok: false, findings, reason: "nothing_left" };
    }
    return { ok: true, query: clean, findings, redacted: true };
  }
  return { ok: false, findings, reason: "blocked" };
}

function describe(findings) {
  const kinds = [...new Set(findings.map((f) => f.kind))];
  return kinds.join(", ");
}

module.exports = { inspect, gate, describe, BUILT_IN };
