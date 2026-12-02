// ==========================================
// 앱 서버 → 외부(모델·연동 시스템) 호출 전 검사
//   1) 전송 암호화: https 가 아니면 거부 (정책의 예외 호스트만 허용 — 같은 서버의 Ollama 등)
//   2) 접속 대상 제한: 클라우드 메타데이터·링크 로컬 주소는 항상 차단, allowlist 모드면 목록에 있는 곳만
//   3) 연결별 TLS: 사내 CA · 클라이언트 인증서(mTLS) → fetch dispatcher
// 모든 커넥터/모델 어댑터는 integrations/http.js, llm/providers/http.js 를 통해 이 검사를 거친다
// ==========================================
const dns = require("dns").promises;
const net = require("net");
const { getPolicy } = require("./policy");
const tlsConfig = require("./tls");

class OutboundBlockedError extends Error {
  constructor(message) {
    super(message);
    this.status = 403;
    this.code = "outbound_blocked";
    this.retryable = false;
  }
}

function ipv4ToInt(ip) {
  return ip.split(".").reduce((acc, part) => (acc << 8) + Number(part), 0) >>> 0;
}

function inCidr(ip, cidr) {
  const [range, bitsText] = cidr.split("/");
  if (net.isIPv4(ip) && net.isIPv4(range)) {
    const bits = bitsText === undefined ? 32 : Number(bitsText);
    if (bits === 0) return true;
    const mask = (~0 << (32 - bits)) >>> 0;
    return (ipv4ToInt(ip) & mask) === (ipv4ToInt(range) & mask);
  }
  return ip.toLowerCase() === range.toLowerCase().replace(/^\[|\]$/g, "");
}

function unmapIpv6(ip) {
  const m = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  return m ? m[1] : ip;
}

// 항상 막는 주소: 클라우드/가상화 메타데이터(169.254.169.254 등), 링크 로컬, "이 네트워크", 멀티캐스트
function alwaysBlocked(ip) {
  const addr = unmapIpv6(ip);
  if (net.isIPv4(addr)) return ["169.254.0.0/16", "0.0.0.0/8", "224.0.0.0/4", "255.255.255.255/32", "100.100.100.200/32"].some((c) => inCidr(addr, c));
  const lower = addr.toLowerCase();
  return lower.startsWith("fe8") || lower.startsWith("fe9") || lower.startsWith("fea") || lower.startsWith("feb") || lower === "::" || lower.startsWith("ff") || lower === "fd00:ec2::254";
}

// 사내망 주소 — "공개 인터넷만" 으로 나가는 호출(웹 검색·페이지 열람)이 사내로 되돌아오지 못하게.
// 검색 결과의 링크는 우리가 고르지 않으므로, 그 URL 이 사내 주소를 가리키면 SSRF 가 된다.
function privateAddress(ip) {
  const addr = unmapIpv6(ip);
  if (net.isIPv4(addr)) {
    return ["10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "127.0.0.0/8", "100.64.0.0/10", "192.0.0.0/24", "198.18.0.0/15"].some((c) => inCidr(addr, c));
  }
  const lower = addr.toLowerCase();
  return lower === "::1" || lower.startsWith("fc") || lower.startsWith("fd");
}

function hostMatches(pattern, hostname, ips) {
  const p = pattern.toLowerCase().replace(/^\[|\]$/g, "");
  if (p.startsWith("*.")) return hostname.endsWith(p.slice(1)) && hostname.length > p.length - 1;
  if (/^[\d.]+(\/\d+)?$/.test(p) || net.isIPv6(p)) return ips.some((ip) => inCidr(unmapIpv6(ip), p));
  return hostname === p;
}

/** 저장 시점 검사 (DNS 조회 없이): 정책상 http:// 를 쓸 수 없으면 사람이 읽을 메시지, 괜찮으면 null */
function transportProblem(rawUrl, label = "This connection") {
  let url;
  try {
    url = new URL(rawUrl);
  } catch {
    return null;
  }
  if (url.protocol === "https:") return null;
  const policy = getPolicy();
  const hostname = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (!policy.transport.requireHttps) return null;
  if (policy.transport.allowHttpHosts.some((p) => hostMatches(p, hostname, net.isIP(hostname) ? [hostname] : []))) return null;
  return `${label} uses plain http:// (${url.origin}). Haegom only sends data over TLS — use https://, or add ${hostname} as a plain-HTTP exception in Admin › Security › Network.`;
}

/**
 * @param {string} rawUrl
 * @param {{ label?: string, tls?: { caPem, certPem, keyPem, serverName } }} options
 * @returns {Promise<{ dispatcher?: object }>}
 */
async function check(rawUrl, { label = "The service", tls, publicOnly = false } = {}) {
  let url;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new OutboundBlockedError(`${label}: invalid URL`);
  }
  if (url.protocol === "data:") return {};
  const policy = getPolicy();
  const hostname = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");

  const problem = transportProblem(rawUrl, label);
  if (problem) throw new OutboundBlockedError(problem);

  let ips = [];
  if (net.isIP(hostname)) ips = [hostname];
  else {
    try {
      ips = (await dns.lookup(hostname, { all: true, verbatim: true })).map((r) => r.address);
    } catch {
      ips = []; // 이름을 못 찾으면 fetch 가 알아서 실패하게 둔다
    }
  }
  const explicitlyAllowed = policy.egress.allowedHosts.some((p) => hostMatches(p, hostname, ips));
  const blockedIp = ips.find(alwaysBlocked);
  if (blockedIp && !explicitlyAllowed) {
    throw new OutboundBlockedError(`${label}: ${hostname} resolves to ${blockedIp}, a link-local/metadata address that Haegom never connects to.`);
  }
  if (policy.egress.mode === "allowlist" && !explicitlyAllowed) {
    throw new OutboundBlockedError(`${label}: ${hostname} is not on the outbound allowlist (Admin › Security › Network).`);
  }
  // 공개 인터넷 전용 호출은 allowlist 에 들어 있어도 사내 주소로 가지 않는다 —
  // 링크를 우리가 고르지 않기 때문에 예외를 두면 그 자체가 통로가 된다
  if (publicOnly) {
    const privateIp = ips.find(privateAddress);
    if (privateIp) {
      throw new OutboundBlockedError(`${label}: ${hostname} resolves to ${privateIp}, an address inside your network. Internet lookups only go to public addresses.`);
    }
    if (url.protocol !== "https:") throw new OutboundBlockedError(`${label}: internet lookups must use https:// (${url.origin}).`);
  }

  const dispatcher = url.protocol === "https:" && tls ? await tlsConfig.dispatcherFor(tls) : undefined;
  // 확인을 마친 주소도 함께 돌려준다. 호출한 쪽이 이름을 다시 조회하지 않고 이 주소로 바로 붙으면
  // 두 번의 조회 사이에 답이 바뀌는 공격(DNS rebinding)이 통하지 않는다.
  // (fetch 경로는 아직 이름으로 붙는다 — docs/security.md 의 "남은 것" 참고)
  return { dispatcher, ips, hostname };
}

module.exports = { check, transportProblem, OutboundBlockedError, hostMatches, alwaysBlocked, privateAddress, inCidr };
