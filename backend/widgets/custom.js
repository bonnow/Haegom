// ==========================================
// 커스텀(업로드) 위젯 저장소 (PostgreSQL)
//   app_documents 'widgets.custom'  — 메타데이터, 버전 목록, 게시 상태
//   custom_widget_files             — 업로드된 HTML 원본 (버전별)
// 흐름: 생성(draft) → HTML 업로드(버전 추가) → 버전 게시(published) → 필요 시 게시 중단/롤백
// ==========================================
const crypto = require("crypto");
const db = require("../db");
const documents = require("../db/documents");

const DOC_KEY = "widgets.custom";
const TYPE_RE = /^custom_[a-z0-9_]{2,40}$/;
const MAX_HTML_BYTES = 512 * 1024;
const MAX_VERSIONS = 10;
const GRID_COLS = 12;
const MAX_ROWS = 12;

class CustomWidgetError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

// ------------------------------------------
// 저장소
// ------------------------------------------
function emptyRegistry() {
  return { widgets: [] };
}

function readRegistry() {
  const data = documents.get(DOC_KEY, emptyRegistry);
  return data && Array.isArray(data.widgets) ? data : emptyRegistry();
}

function checkVersion(type, version) {
  if (!TYPE_RE.test(type) || !Number.isInteger(version) || version < 1) {
    throw new CustomWidgetError("위젯 버전이 올바르지 않아요");
  }
}

// ------------------------------------------
// 검증
// ------------------------------------------
function str(value, max, label, { required = false } = {}) {
  const text = typeof value === "string" ? value.trim() : "";
  if (required && !text) throw new CustomWidgetError(`${label} 을(를) 입력해 주세요`);
  if (text.length > max) throw new CustomWidgetError(`${label} 은(는) ${max}자 이하여야 해요`);
  return text;
}

function size(value, label) {
  const w = Number(value && value.w);
  const h = Number(value && value.h);
  if (!Number.isInteger(w) || w < 1 || w > GRID_COLS) throw new CustomWidgetError(`${label} 너비는 1–${GRID_COLS}칸이어야 해요`);
  if (!Number.isInteger(h) || h < 1 || h > MAX_ROWS) throw new CustomWidgetError(`${label} 높이는 1–${MAX_ROWS}줄이어야 해요`);
  return { w, h };
}

function normalizeMetadata(input) {
  const body = input || {};
  const minSize = size(body.minSize, "Minimum size");
  const defaultSize = size(body.defaultSize, "Default size");
  const maxSize = size(body.maxSize, "Maximum size");
  if (minSize.w > defaultSize.w || defaultSize.w > maxSize.w || minSize.h > defaultSize.h || defaultSize.h > maxSize.h) {
    throw new CustomWidgetError("크기는 최소 ≤ 기본 ≤ 최대여야 해요");
  }

  const visibilityIn = body.visibility || {};
  const mode = visibilityIn.mode === "groups" ? "groups" : "all";
  const groupsRaw = Array.isArray(visibilityIn.groups)
    ? visibilityIn.groups
    : String(visibilityIn.groups || "").split(/[,\n]/);
  const groups = groupsRaw.map((g) => String(g).trim()).filter(Boolean);
  if (groups.length > 50 || groups.some((g) => g.length > 200)) throw new CustomWidgetError("그룹 이름이 너무 많거나 길어요");
  if (mode === "groups" && groups.length === 0) throw new CustomWidgetError("그룹을 하나 이상 넣거나, 위젯을 모두에게 보이게 해 주세요");

  return {
    title: str(body.title, 60, "Name", { required: true }),
    description: str(body.description, 200, "Description"),
    icon: str(body.icon, 8, "Icon") || "🧩",
    defaultSize,
    minSize,
    maxSize,
    visibility: { mode, groups: mode === "groups" ? groups : [] },
  };
}

function validateHtml(html) {
  if (typeof html !== "string" || html.trim().length === 0) throw new CustomWidgetError("HTML 파일이 비어 있어요");
  const bytes = Buffer.byteLength(html, "utf8");
  if (bytes > MAX_HTML_BYTES) throw new CustomWidgetError(`HTML 파일은 ${MAX_HTML_BYTES / 1024} KB 이하여야 해요`, 413);
  if (html.includes("\u0000")) throw new CustomWidgetError("글자로 된 HTML 파일이 아닌 것 같아요");
  return bytes;
}

function slugify(title) {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 32);
  return slug.length >= 2 ? slug : crypto.randomBytes(3).toString("hex");
}

// ------------------------------------------
// 조회
// ------------------------------------------
function isVisibleTo(widget, user) {
  if (widget.visibility.mode === "all") return true;
  const userGroups = ((user && user.groups) || []).map((g) => g.toLowerCase());
  return widget.visibility.groups.some((g) => userGroups.includes(g.toLowerCase()));
}

function toCatalogEntry(widget) {
  return {
    type: widget.type,
    title: widget.title,
    description: widget.description,
    icon: widget.icon,
    defaultSize: widget.defaultSize,
    minSize: widget.minSize,
    maxSize: widget.maxSize,
    source: "custom",
    version: widget.publishedVersion,
    frameUrl: `/api/widgets/custom/${widget.type}/frame?v=${widget.publishedVersion}`,
  };
}

/**
 * 카탈로그에 넣을 게시된 커스텀 위젯
 * @param user   null 이면 공개 대상과 무관하게 전부 (관리자 기본 레이아웃 편집용)
 */
function listPublishedCatalog(user) {
  return readRegistry()
    .widgets.filter((w) => w.status === "published" && w.publishedVersion)
    .filter((w) => user === null || isVisibleTo(w, user))
    .map(toCatalogEntry);
}

function listWidgets() {
  return readRegistry().widgets;
}

function getWidget(type) {
  const widget = readRegistry().widgets.find((w) => w.type === type);
  if (!widget) throw new CustomWidgetError("직접 만든 위젯을 찾을 수 없어요", 404);
  return widget;
}

// ------------------------------------------
// 변경
// ------------------------------------------
function createWidget(input, actor) {
  const metadata = normalizeMetadata(input);
  return documents.mutate(
    DOC_KEY,
    (registry) => {
      if (!Array.isArray(registry.widgets)) registry.widgets = [];
      const base = `custom_${slugify(metadata.title)}`;
      let type = base;
      for (let n = 2; registry.widgets.some((w) => w.type === type); n++) type = `${base}_${n}`;

      const now = new Date().toISOString();
      const widget = {
        type,
        ...metadata,
        status: "draft",
        publishedVersion: null,
        versions: [],
        createdAt: now,
        createdBy: actor,
        updatedAt: now,
        updatedBy: actor,
      };
      registry.widgets.push(widget);
      return widget;
    },
    { fallback: emptyRegistry, updatedBy: actor }
  );
}

// 위젯 하나를 잠금 상태에서 수정
function mutate(type, actor, fn) {
  return documents.mutate(
    DOC_KEY,
    async (registry) => {
      const widget = (registry.widgets || []).find((w) => w.type === type);
      if (!widget) throw new CustomWidgetError("직접 만든 위젯을 찾을 수 없어요", 404);
      await fn(widget, registry);
      widget.updatedAt = new Date().toISOString();
      widget.updatedBy = actor;
      return widget;
    },
    { fallback: emptyRegistry, updatedBy: actor }
  );
}

function updateMetadata(type, input, actor) {
  const metadata = normalizeMetadata(input);
  return mutate(type, actor, (widget) => Object.assign(widget, metadata));
}

async function addVersion(type, html, filename, actor) {
  const bytes = validateHtml(html);
  const safeName = String(filename || "widget.html").replace(/[^\p{L}\p{N}._\- ]+/gu, "_").slice(0, 120);
  let removedVersions = [];
  const widget = await mutate(type, actor, async (w) => {
    const version = w.versions.reduce((max, v) => Math.max(max, v.version), 0) + 1;
    checkVersion(type, version);
    // HTML 을 먼저 저장. 메타데이터 저장이 실패해도 목록에 없는 버전이라 보이지 않고, 다음 업로드 때 덮어쓴다
    await db.query(
      "INSERT INTO custom_widget_files (widget_type, version, html) VALUES ($1, $2, $3) ON CONFLICT (widget_type, version) DO UPDATE SET html = EXCLUDED.html, created_at = now()",
      [type, version, html]
    );
    w.versions.push({
      version,
      filename: safeName,
      bytes,
      sha256: crypto.createHash("sha256").update(html, "utf8").digest("hex"),
      uploadedAt: new Date().toISOString(),
      uploadedBy: actor,
    });

    // 오래된 버전 정리 (게시 중인 버전은 유지)
    removedVersions = [];
    while (w.versions.length > MAX_VERSIONS) {
      const index = w.versions.findIndex((v) => v.version !== w.publishedVersion);
      const [removed] = w.versions.splice(index, 1);
      removedVersions.push(removed.version);
    }
  });
  if (removedVersions.length) {
    await db.query("DELETE FROM custom_widget_files WHERE widget_type = $1 AND version = ANY($2::int[])", [type, removedVersions]);
  }
  return widget;
}

function publishVersion(type, version, actor) {
  return mutate(type, actor, (widget) => {
    const number = Number(version);
    if (!widget.versions.some((v) => v.version === number)) throw new CustomWidgetError("그 버전은 없어요");
    widget.publishedVersion = number;
    widget.status = "published";
  });
}

function unpublish(type, actor) {
  return mutate(type, actor, (widget) => {
    if (widget.status !== "published") throw new CustomWidgetError("위젯이 게시되지 않았어요");
    widget.status = "unpublished";
  });
}

async function deleteWidget(type) {
  await documents.mutate(
    DOC_KEY,
    (registry) => {
      const before = (registry.widgets || []).length;
      registry.widgets = (registry.widgets || []).filter((w) => w.type !== type);
      if (registry.widgets.length === before) throw new CustomWidgetError("직접 만든 위젯을 찾을 수 없어요", 404);
    },
    { fallback: emptyRegistry }
  );
  await db.query("DELETE FROM custom_widget_files WHERE widget_type = $1", [type]);
}

async function readVersionHtml(type, version) {
  checkVersion(type, version);
  const { rows } = await db.query("SELECT html FROM custom_widget_files WHERE widget_type = $1 AND version = $2", [type, version]);
  if (!rows.length) throw new CustomWidgetError("위젯 파일을 찾을 수 없어요", 404);
  return rows[0].html;
}

module.exports = {
  TYPE_RE,
  MAX_HTML_BYTES,
  CustomWidgetError,
  isVisibleTo,
  listPublishedCatalog,
  listWidgets,
  getWidget,
  createWidget,
  updateMetadata,
  addVersion,
  publishVersion,
  unpublish,
  deleteWidget,
  readVersionHtml,
};
