// ==========================================
// 위젯 레이아웃 저장소 (PostgreSQL)
//   app_documents 'widgets.default-layout'  — 관리자 기본 레이아웃 (locked 포함)
//   user_widget_layouts                     — 사용자별 커스텀 레이아웃
// 사용자가 한 번도 편집하지 않았다면 기본 레이아웃을 그대로 따라가고,
// 편집했더라도 관리자가 고정(locked)한 위젯은 항상 포함된다.
// 사용자에게 보이지 않는 위젯(게시 중단·공개 대상 아님)은 조회 시점에 빠진다.
// ==========================================
const db = require("../db");
const fc = require("../security/fieldCrypto");
const documents = require("../db/documents");
const { getCatalogByType, FACTORY_DEFAULT_LAYOUT } = require("./catalog");
const { sanitizeLayout, resolveOverlaps, getBottom } = require("./layout");

const DEFAULT_KEY = "widgets.default-layout";

// ------------------------------------------
// 기본 레이아웃 (관리자)
// ------------------------------------------
function factoryDefault() {
  return { layout: FACTORY_DEFAULT_LAYOUT.map((item) => ({ ...item })), version: 0, updatedAt: null, updatedBy: null };
}

function readDefaultConfig() {
  const config = documents.get(DEFAULT_KEY, null);
  return config && Array.isArray(config.layout) ? config : factoryDefault();
}

/** @param catalogByType 보여줄 수 있는 위젯 타입 (사용자별 또는 관리자 전체) */
function getDefaultLayout(catalogByType) {
  return readDefaultConfig()
    .layout.filter((item) => catalogByType.has(item.type))
    .map((item) => ({ ...item, locked: item.locked === true }));
}

function saveDefaultLayout(input, updatedBy) {
  const layout = sanitizeLayout(input, getCatalogByType(null), { allowLocked: true });
  return documents.mutate(
    DEFAULT_KEY,
    (previous) => {
      const config = {
        layout,
        version: ((previous && previous.version) || 0) + 1,
        updatedAt: new Date().toISOString(),
        updatedBy,
      };
      Object.keys(previous).forEach((k) => delete previous[k]);
      Object.assign(previous, config);
      return config;
    },
    { fallback: factoryDefault, updatedBy }
  );
}

// ------------------------------------------
// 사용자 레이아웃
// ------------------------------------------
// 사용자 레이아웃에 관리자 고정 위젯을 합친다
function mergeLockedWidgets(userLayout, defaultLayout, catalogByType) {
  const lockedDefaults = defaultLayout.filter((item) => item.locked);
  const lockedIds = new Set(lockedDefaults.map((item) => item.i));

  let layout = userLayout
    .filter((item) => catalogByType.has(item.type))
    .map((item) => ({ ...item, locked: lockedIds.has(item.i) }));

  for (const locked of lockedDefaults) {
    if (layout.some((item) => item.i === locked.i)) continue;
    // 같은 타입을 사용자가 이미 배치했다면 그 자리를 고정 위젯으로 인정 (중복 방지)
    const sameType = layout.find((item) => item.type === locked.type && !item.locked);
    if (sameType) {
      sameType.i = locked.i;
      sameType.locked = true;
      continue;
    }
    layout.push({ ...locked, y: getBottom(layout) });
  }
  layout = resolveOverlaps(layout);
  return layout;
}

async function readUserEntry(userId) {
  const { rows } = await db.query("SELECT layout, updated_at FROM user_widget_layouts WHERE user_id = $1", [userId]);
  return rows.length ? { layout: rows[0].layout, updatedAt: rows[0].updated_at } : null;
}

async function getUserView(user) {
  const catalogByType = getCatalogByType(user);
  const defaultLayout = getDefaultLayout(catalogByType);
  const entry = await readUserEntry(fc.userKey(user));
  const base = { catalog: [...catalogByType.values()], defaultLayout };
  if (!entry) {
    return { ...base, layout: defaultLayout, customized: false };
  }
  return {
    ...base,
    layout: mergeLockedWidgets(entry.layout, defaultLayout, catalogByType),
    customized: true,
    updatedAt: entry.updatedAt,
  };
}

async function saveUserLayout(user, input) {
  const catalogByType = getCatalogByType(user);
  const sanitized = sanitizeLayout(input, catalogByType, { allowLocked: false });
  const merged = mergeLockedWidgets(sanitized, getDefaultLayout(catalogByType), catalogByType);
  // locked 여부는 저장하지 않고 조회 시점의 관리자 설정으로 계산
  const layout = merged.map((item) => ({ i: item.i, type: item.type, x: item.x, y: item.y, w: item.w, h: item.h }));
  await db.query(
    `INSERT INTO user_widget_layouts (user_id, layout, updated_at) VALUES ($1, $2::jsonb, now())
     ON CONFLICT (user_id) DO UPDATE SET layout = EXCLUDED.layout, updated_at = now()`,
    [fc.userKey(user), JSON.stringify(layout)]
  );
  return getUserView(user);
}

async function resetUserLayout(user) {
  await db.query("DELETE FROM user_widget_layouts WHERE user_id = $1", [fc.userKey(user)]);
  return getUserView(user);
}

module.exports = { readDefaultConfig, getDefaultLayout, saveDefaultLayout, getUserView, saveUserLayout, resetUserLayout };
