// ==========================================
// 퀵 링크 — 관리자 링크 + 사용자가 담은 링크
//   user_quick_links.links   사용자가 직접 넣은 링크 (암호화 대상: security/catalog.js)
//   user_quick_links.hidden  관리자 링크 중 숨긴 것의 id
//
// 위젯 레이아웃과 같은 규칙:
//   · 관리자가 고정(locked)한 링크는 숨길 수 없다
//   · 관리자가 링크를 추가하면 이미 저장한 사용자에게도 바로 보인다
//   · 사용자가 저장한 적이 없으면 관리자 링크를 그대로 따라간다
// ==========================================
const db = require("../db");
const fc = require("../security/fieldCrypto");
const portalContent = require("./portalContent");

const MAX_OWN_LINKS = 20;
const COLUMN = "user_quick_links.links";

function normalizeOwn(input) {
  const list = Array.isArray(input) ? input : [];
  const seen = new Set();
  const out = [];
  for (const raw of list) {
    if (!raw || typeof raw !== "object") continue;
    const link = {
      id: portalContent.id(raw.id, "mine"),
      label: portalContent.text(raw.label, 60),
      icon: portalContent.text(raw.icon, 8),
      url: portalContent.safeUrl(raw.url),
    };
    if (!link.label || !link.url) continue;
    if (seen.has(link.id)) link.id = portalContent.id(null, "mine");
    seen.add(link.id);
    out.push(link);
    if (out.length >= MAX_OWN_LINKS) break;
  }
  return out;
}

function normalizeHidden(input, adminLinks) {
  // 숨길 수 있는 것은 "지금 나에게 보이는, 고정되지 않은 관리자 링크" 뿐
  const hideable = new Set(adminLinks.filter((link) => !link.locked).map((link) => link.id));
  const list = Array.isArray(input) ? input : [];
  return [...new Set(list.map((value) => String(value)).filter((value) => hideable.has(value)))];
}

async function readEntry(user) {
  const { rows } = await db.query("SELECT links, hidden, updated_at FROM user_quick_links WHERE user_id = $1", [fc.userKey(user)]);
  if (!rows.length) return null;
  return {
    own: normalizeOwn(fc.openJsonSafe(COLUMN, rows[0].links, [])),
    hidden: Array.isArray(rows[0].hidden) ? rows[0].hidden.map(String) : [],
    updatedAt: rows[0].updated_at,
  };
}

/** 위젯에 내려줄 모양: 관리자 링크(숨긴 것 제외) + 내 링크 */
async function forUser(user) {
  const adminLinks = portalContent.forUser("quickLinks", user);
  const entry = await readEntry(user);
  const hidden = new Set(entry ? normalizeHidden(entry.hidden, adminLinks) : []);
  const fromAdmin = adminLinks
    .filter((link) => !hidden.has(link.id))
    .map((link) => ({ id: link.id, label: link.label, icon: link.icon, url: link.url, source: "admin", locked: link.locked }));
  const own = (entry ? entry.own : []).map((link) => ({ ...link, source: "mine", locked: false }));
  return {
    links: [...fromAdmin, ...own],
    own,
    hidden: [...hidden],
    // 다시 보이게 할 수 있도록 숨긴 관리자 링크도 이름과 함께 알려 준다
    hiddenLinks: adminLinks.filter((link) => hidden.has(link.id)).map((link) => ({ id: link.id, label: link.label, icon: link.icon })),
    customized: Boolean(entry),
    maxOwn: MAX_OWN_LINKS,
  };
}

/** 사용자가 위젯에서 저장 — 내 링크 전체와 숨긴 관리자 링크 id 를 함께 받는다 */
async function save(user, input) {
  const adminLinks = portalContent.forUser("quickLinks", user);
  const own = normalizeOwn(input && input.own);
  const hidden = normalizeHidden(input && input.hidden, adminLinks);
  await db.query(
    `INSERT INTO user_quick_links (user_id, links, hidden, updated_at) VALUES ($1, $2::jsonb, $3::jsonb, now())
     ON CONFLICT (user_id) DO UPDATE SET links = EXCLUDED.links, hidden = EXCLUDED.hidden, updated_at = now()`,
    // sealJson 은 이미 jsonb 파라미터용 텍스트를 돌려준다 (다시 stringify 하지 않는다)
    [fc.userKey(user), fc.sealJson(COLUMN, own), JSON.stringify(hidden)]
  );
  return forUser(user);
}

/** 내 설정 지우기 → 관리자 링크만 다시 따라간다 */
async function reset(user) {
  await db.query("DELETE FROM user_quick_links WHERE user_id = $1", [fc.userKey(user)]);
  return forUser(user);
}

module.exports = { forUser, save, reset, MAX_OWN_LINKS, normalizeOwn, normalizeHidden };
