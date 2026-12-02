// ==========================================
// 포털 콘텐츠 (관리자가 직접 등록하는 위젯 내용)
//   app_documents 'widgets.portal-content'
//     announcements — Company updates 위젯
//     featuredApps  — Featured apps 위젯
//     quickLinks    — Quick links 위젯
//   항목마다 공개 대상(allowedGroups)을 둘 수 있고, 비어 있으면 전 직원에게 보인다.
// ==========================================
const documents = require("../db/documents");

const KEY = "widgets.portal-content";
const SECTIONS = ["announcements", "featuredApps", "quickLinks"];
const MAX_ITEMS = 50;

function empty() {
  return { announcements: [], featuredApps: [], quickLinks: [], version: 0, updatedAt: null, updatedBy: null };
}

function text(value, max) {
  if (value === undefined || value === null) return "";
  return String(value).replace(/\s+/g, " ").trim().slice(0, max);
}

function multiline(value, max) {
  if (value === undefined || value === null) return "";
  return String(value).replace(/\r\n/g, "\n").trim().slice(0, max);
}

// 위젯에서 여는 링크는 http(s) 와 같은 오리진의 경로만 (javascript:, data: 차단)
function safeUrl(value) {
  const raw = text(value, 2000);
  if (!raw) return "";
  if (raw.startsWith("/") && !raw.startsWith("//")) return raw;
  try {
    const parsed = new URL(raw);
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed.toString() : "";
  } catch {
    return "";
  }
}

function groups(value) {
  const list = Array.isArray(value) ? value : String(value || "").split(/[,\n;]+/);
  return [...new Set(list.map((g) => text(g, 120)).filter(Boolean))].slice(0, 20);
}

function id(value, prefix) {
  const cleaned = text(value, 40).replace(/[^a-zA-Z0-9_-]/g, "");
  return cleaned || `${prefix}-${Math.random().toString(36).slice(2, 10)}`;
}

function isoDate(value) {
  const raw = text(value, 40);
  if (!raw) return null;
  const parsed = new Date(raw);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

// ------------------------------------------
// 정규화 (저장 전에 항상 통과)
// ------------------------------------------
const NORMALIZERS = {
  announcements: (item) => ({
    id: id(item.id, "ann"),
    title: text(item.title, 160),
    body: multiline(item.body, 4000),
    category: text(item.category, 40),
    url: safeUrl(item.url),
    pinned: item.pinned === true,
    publishedAt: isoDate(item.publishedAt) || new Date().toISOString(),
    allowedGroups: groups(item.allowedGroups),
  }),
  featuredApps: (item) => ({
    id: id(item.id, "app"),
    name: text(item.name, 80),
    description: text(item.description, 200),
    icon: text(item.icon, 8),
    url: safeUrl(item.url),
    allowedGroups: groups(item.allowedGroups),
  }),
  quickLinks: (item) => ({
    id: id(item.id, "link"),
    label: text(item.label, 60),
    icon: text(item.icon, 8),
    url: safeUrl(item.url),
    // 고정한 링크는 사용자가 숨길 수 없다 (위젯 레이아웃의 locked 와 같은 뜻)
    locked: item.locked === true,
    allowedGroups: groups(item.allowedGroups),
  }),
};

// 내용이 비어 있는 항목은 버린다 (제목/이름 + 링크가 최소 조건)
const REQUIRED = {
  announcements: (item) => Boolean(item.title),
  featuredApps: (item) => Boolean(item.name && item.url),
  quickLinks: (item) => Boolean(item.label && item.url),
};

function normalizeSection(section, input) {
  const list = Array.isArray(input) ? input : [];
  const seen = new Set();
  const out = [];
  for (const raw of list) {
    if (!raw || typeof raw !== "object") continue;
    const item = NORMALIZERS[section](raw);
    if (!REQUIRED[section](item)) continue;
    if (seen.has(item.id)) item.id = id(null, section.slice(0, 3));
    seen.add(item.id);
    out.push(item);
    if (out.length >= MAX_ITEMS) break;
  }
  return out;
}

function read() {
  const stored = documents.get(KEY, null);
  const base = empty();
  if (!stored || typeof stored !== "object") return base;
  for (const section of SECTIONS) base[section] = normalizeSection(section, stored[section]);
  base.version = Number(stored.version) || 0;
  base.updatedAt = stored.updatedAt || null;
  base.updatedBy = stored.updatedBy || null;
  return base;
}

/** 한 섹션 통째로 저장 (관리자 화면은 섹션 단위로 편집한다) */
function saveSection(section, items, updatedBy) {
  if (!SECTIONS.includes(section)) {
    const err = new Error(`알 수 없는 영역 '${section}'`);
    err.status = 400;
    throw err;
  }
  const normalized = normalizeSection(section, items);
  return documents.mutate(
    KEY,
    (previous) => {
      for (const key of SECTIONS) if (!Array.isArray(previous[key])) previous[key] = [];
      previous[section] = normalized;
      previous.version = (Number(previous.version) || 0) + 1;
      previous.updatedAt = new Date().toISOString();
      previous.updatedBy = updatedBy || null;
      return { ...previous };
    },
    { fallback: empty, updatedBy }
  );
}

function visibleTo(item, user) {
  // 공지·추천 앱·퀵 링크는 직원용이다 — "비우면 전 직원" 이 외부(고객사) 사람까지 뜻하지 않게
  if (user && user.kind === "external") return false;
  const allowed = item.allowedGroups || [];
  if (!allowed.length) return true;
  const mine = ((user && user.groups) || []).map((g) => String(g).toLowerCase());
  return allowed.some((g) => mine.includes(String(g).toLowerCase()));
}

/** 사용자에게 보이는 항목만 (공지는 고정 → 최신 순) */
function forUser(section, user) {
  const items = read()[section].filter((item) => visibleTo(item, user));
  if (section !== "announcements") return items;
  return items.sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    return String(b.publishedAt).localeCompare(String(a.publishedAt));
  });
}

module.exports = { KEY, SECTIONS, MAX_ITEMS, read, saveSection, forUser, empty, safeUrl, text, id };
