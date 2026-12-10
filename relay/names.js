// ==========================================
// 주소 이름 규칙 — 등록 서버와 해곰(사무실 PC)이 같은 파일을 쓴다
//   회사.haegom.com 의 "회사" 자리에 올 수 있는 이름
// ==========================================
const crypto = require("crypto");

// 우리가 쓰거나, 사람을 속이는 데 쓰일 수 있는 이름
const RESERVED = new Set(
  `www mail email smtp imap pop ftp ssh api app apps admin administrator root system relay tunnel register registry
   login logout signin signup auth sso account accounts billing pay payment payments subscribe status help support docs
   blog news about contact static assets cdn img images files download downloads update updates install setup test demo
   dev stage staging prod internal local localhost office home my me you ns ns1 ns2 mx dns web host server secure security
   haegom guud guudgood official team staff master owner manager`.split(/\s+/).filter(Boolean)
);

// 널리 알려진 이름 — 그 회사인 척하는 주소를 막는다 (전부는 못 막는다. 신고받으면 회수한다)
const BRANDS = `samsung lg sk hyundai kia lotte hanwha posco kt naver kakao daum coupang baemin toss kbank kakaobank
  shinhan kookmin kb woori hana nonghyup nh ibk google gmail microsoft outlook apple icloud amazon aws meta facebook
  instagram openai chatgpt anthropic claude gemini paypal visa mastercard hometax nts gov police bank`.split(/\s+/).filter(Boolean);

/** 이름을 쓸 수 있는 모양인가 → null 이면 괜찮다, 아니면 이유 코드 */
function problemWith(raw) {
  const name = String(raw || "");
  if (name.length < 3) return "too_short";
  if (name.length > 30) return "too_long";
  if (!/^[a-z0-9-]+$/.test(name)) return "bad_characters";
  if (name.startsWith("-") || name.endsWith("-") || name.includes("--")) return "bad_hyphen";
  if (/^\d+$/.test(name)) return "only_digits";
  if (RESERVED.has(name)) return "reserved";
  const parts = name.split("-");
  if (BRANDS.some((brand) => name === brand || parts.includes(brand))) return "brand";
  return null;
}

const normalize = (raw) => String(raw || "").trim().toLowerCase();

/** 이름을 정하지 않은 사무실에 주는 임의 이름 — 헷갈리는 글자(0 o 1 l i)는 뺀다 */
function randomName() {
  const letters = "abcdefghjkmnpqrstuvwxyz23456789";
  const bytes = crypto.randomBytes(6);
  let tail = "";
  for (const b of bytes) tail += letters[b % letters.length];
  return `gom-${tail}`;
}

module.exports = { problemWith, normalize, randomName, RESERVED, BRANDS };
