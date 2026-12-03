// ==========================================
// 회사 밖으로 나가는 연결에 지금 어떤 보호가 걸려 있는가
//   화면이 config 를 다시 해석하면 기본값이 어긋나기 쉽다 (예: fetchPages 는 없으면 켜짐).
//   그래서 한 곳에서만 계산하고, 관리자 화면은 그 결과만 그린다.
// ==========================================
const { getConnector } = require("./connectors");

/**
 * 회사 밖으로 나가는 연결의 보호 상태 요약.
 * 화면이 config 를 다시 해석하면 기본값이 어긋나기 쉬우므로 여기서 한 번만 계산한다.
 */
function externalAccess(integration) {
  const connector = getConnector(integration.type);
  if (!connector.publicOnly) return undefined;
  const config = integration.config || {};
  const list = (value) => String(value || "").split(/[,\n;]+/).map((v) => v.trim()).filter(Boolean);
  const states = integration.tools || {};
  // 확인을 물어야 하는 것은 "회사 정보가 실려 나가는" 동작이다 —
  // 검색어는 사람이 쓴 문장이라 묻고, 결과 링크를 여는 것은 우리가 보낼 것이 없으므로 묻지 않는다.
  const outbound = (connector.actions || []).filter((a) => a.carriesText === true || a.confirmByDefault === true);
  const confirmed = outbound.filter((a) => {
    const state = states[a.name];
    return state ? state.confirm === true : a.confirmByDefault === true;
  });
  return {
    allowedDomains: list(config.allowedDomains).length,
    blockedDomains: list(config.blockedDomains).length,
    fetchPages: config.fetchPages !== false,
    internalFirst: config.internalFirst !== false,
    onSensitive: config.onSensitive === "redact" ? "redact" : "block",
    confirmBeforeLeaving: outbound.length > 0 && confirmed.length === outbound.length,
    restrictedToGroups: (integration.allowedGroups || []).length > 0,
  };
}

module.exports = { externalAccess };
