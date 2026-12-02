// 도구 사용 단계(steps) → 화면/저장용 형태
function publicSteps(steps, { trace = false } = {}) {
  return (steps || []).map((s) => {
    const base = {
      skillId: s.skillId,
      integration: s.integration,
      integrationType: s.integrationType,
      label: s.label,
      risk: s.risk,
      ok: s.ok,
      error: s.error,
      latencyMs: s.latencyMs,
      confirmed: s.confirmed,
      declined: s.declined,
    };
    if (!trace) return base;
    let preview = typeof s.result === "string" ? s.result : undefined;
    if (preview === undefined && s.result !== undefined) {
      try {
        preview = JSON.stringify(s.result, null, 2);
      } catch {
        preview = undefined;
      }
    }
    return { ...base, tool: s.tool, arguments: s.arguments, result: preview && preview.length > 4000 ? `${preview.slice(0, 4000)}…` : preview };
  });
}

// DB 에 넣기 전: 도구 결과 본문은 테스트 화면용 미리보기(4,000자)만 남긴다
function compactSteps(steps) {
  return (steps || []).map((s) => {
    if (s.result === undefined || typeof s.result === "string") return s;
    let preview;
    try {
      preview = JSON.stringify(s.result, null, 2);
    } catch {
      preview = undefined;
    }
    return { ...s, result: preview && preview.length > 4000 ? `${preview.slice(0, 4000)}…` : preview };
  });
}

module.exports = { publicSteps, compactSteps };
