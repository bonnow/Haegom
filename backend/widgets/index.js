// ==========================================
// 위젯 API
//   /api/widgets              (로그인 사용자) 카탈로그 + 내 레이아웃, 커스텀 위젯 프레임
//   /api/admin/widgets        (admin)        기본 레이아웃 / 고정 위젯 / 커스텀 위젯 관리
// ==========================================
const express = require("express");
const { requireAuth, requireRole } = require("../auth/index.js");
const { getCatalog, getCatalogByType } = require("./catalog");
const { requireInternal } = require("../auth/middleware");
const { GRID_COLS } = require("./layout");
const store = require("./store");
const custom = require("./custom");
const portalContent = require("./portalContent");
const quickLinks = require("./quickLinks");
const widgetData = require("./data");
const { sendFrame } = require("./frame");

function actorName(req) {
  return req.user.displayName || req.user.username;
}

// 관리자 변경 사항 → 보안 감사 로그 (해시 체인, 암호화) + stdout 한 줄
function audit(req, event, detail) {
  require("../security/audit").record({ event, req, detail: detail || {} }).catch(() => {});
}

function createUserRouter() {
  const router = express.Router();
  // 외부(고객사) 사용자는 위젯이 없다 (catalog 가 빈다) — 레이아웃·퀵 링크·위젯 동작 쓰기도 닫아 둔다
  router.use((req, res, next) => (req.method === "GET" ? next() : requireInternal(req, res, next)));

  router.get("/", async (req, res) => {
    res.json({ cols: GRID_COLS, ...(await store.getUserView(req.user)) });
  });

  router.put("/layout", async (req, res) => {
    const body = req.body || {};
    res.json({ cols: GRID_COLS, ...(await store.saveUserLayout(req.user, body.layout)) });
  });

  // 내 레이아웃 삭제 → 관리자 기본 레이아웃으로 복귀
  router.delete("/layout", async (req, res) => {
    res.json({ cols: GRID_COLS, ...(await store.resetUserLayout(req.user)) });
  });

  // 위젯 본문 데이터 — 관리자가 켜 둔 읽기 도구와 관리자가 등록한 포털 콘텐츠에서
  router.get("/data/:type", async (req, res) => {
    const payload = await widgetData.getWidgetData(req.user, req.params.type, { fresh: req.query.fresh === "1" });
    if (!payload) return res.status(404).json({ error: "이 위젯은 자체 데이터가 없어요." });
    res.json(payload);
  });

  // 위젯의 버튼으로 시작하는 쓰기 동작 (허용 목록만, 누른 것이 곧 확인)
  router.post("/actions/:type/:action", async (req, res) => {
    try {
      const result = await widgetData.runWidgetAction(req.user, req.params.type, req.params.action, req.body || {});
      audit(req, "widgets.action", { widget: req.params.type, action: req.params.action });
      res.json({ ok: true, result });
    } catch (err) {
      res.status(err.status || 500).json({ error: err.message || "The action failed." });
    }
  });

  // 내 퀵 링크 — 내가 담은 링크와, 숨긴 관리자 링크
  router.put("/quick-links", async (req, res) => {
    const view = await quickLinks.save(req.user, req.body || {});
    widgetData.invalidate(req.user);
    res.json({ status: view.links.length ? "ok" : "empty", ...view });
  });

  router.delete("/quick-links", async (req, res) => {
    const view = await quickLinks.reset(req.user);
    widgetData.invalidate(req.user);
    res.json({ status: view.links.length ? "ok" : "empty", ...view });
  });

  // 커스텀 위젯 HTML (sandbox iframe 용)
  //  - 일반: 게시된 버전 + 공개 대상인 사용자만
  //  - ?preview=1&version=N: 관리자 미리보기 (게시 전 버전 포함)
  router.get("/custom/:type/frame", async (req, res) => {
    const { type } = req.params;
    if (!custom.TYPE_RE.test(type)) return res.status(404).send("Not found");

    if (req.query.preview === "1") {
      if (req.user.role !== "admin") return res.status(403).send("Forbidden");
      const widget = custom.getWidget(type);
      const version = Number(req.query.version) || widget.publishedVersion || (widget.versions.at(-1) || {}).version;
      if (!widget.versions.some((v) => v.version === version)) return res.status(404).send("Not found");
      return sendFrame(res, await custom.readVersionHtml(type, version), { cacheable: false });
    }

    const entry = getCatalogByType(req.user).get(type);
    if (!entry) return res.status(404).send("Not found");
    return sendFrame(res, await custom.readVersionHtml(type, entry.version), { cacheable: true });
  });

  return router;
}

function createAdminRouter() {
  const router = express.Router();

  // ---------- 기본 레이아웃 ----------
  router.get("/default", (req, res) => {
    const config = store.readDefaultConfig();
    const catalogByType = getCatalogByType(null);
    res.json({
      cols: GRID_COLS,
      catalog: getCatalog(null),
      layout: store.getDefaultLayout(catalogByType),
      version: config.version,
      updatedAt: config.updatedAt,
      updatedBy: config.updatedBy,
    });
  });

  router.put("/default", async (req, res) => {
    const body = req.body || {};
    const config = await store.saveDefaultLayout(body.layout, actorName(req));
    audit(req, "widgets.default.updated", {
      version: config.version,
      widgets: config.layout.length,
      locked: config.layout.filter((i) => i.locked).length,
    });
    res.json({ cols: GRID_COLS, catalog: getCatalog(null), ...config });
  });

  // ---------- 포털 콘텐츠 (공지 / 추천 앱 / 퀵 링크) ----------
  router.get("/content", (req, res) => {
    res.json({ ...portalContent.read(), sections: portalContent.SECTIONS, maxItems: portalContent.MAX_ITEMS });
  });

  router.put("/content/:section", async (req, res) => {
    const { section } = req.params;
    if (!portalContent.SECTIONS.includes(section)) return res.status(404).json({ error: "알 수 없는 영역" });
    const body = req.body || {};
    const saved = await portalContent.saveSection(section, body.items, actorName(req));
    audit(req, "widgets.content.updated", { section, items: saved[section].length });
    res.json({ ...saved, sections: portalContent.SECTIONS, maxItems: portalContent.MAX_ITEMS });
  });

  // ---------- 커스텀 위젯 ----------
  router.get("/custom", (req, res) => {
    res.json({ widgets: custom.listWidgets(), maxHtmlBytes: custom.MAX_HTML_BYTES });
  });

  router.post("/custom", async (req, res) => {
    const widget = await custom.createWidget(req.body, actorName(req));
    audit(req, "widgets.custom.created", { type: widget.type });
    res.status(201).json(widget);
  });

  router.get("/custom/:type", (req, res) => {
    res.json(custom.getWidget(req.params.type));
  });

  router.put("/custom/:type", async (req, res) => {
    const widget = await custom.updateMetadata(req.params.type, req.body, actorName(req));
    audit(req, "widgets.custom.updated", { type: widget.type });
    res.json(widget);
  });

  // HTML 업로드 → 새 버전 (본문: text/html 원문, 파일명은 X-Filename 헤더)
  router.post(
    "/custom/:type/versions",
    express.text({ type: ["text/html", "text/plain"], limit: custom.MAX_HTML_BYTES + 64 * 1024 }),
    async (req, res) => {
      if (typeof req.body !== "string") {
        return res.status(415).json({ error: "위젯을 HTML 파일로 올려 주세요" });
      }
      let filename = String(req.headers["x-filename"] || "widget.html");
      try {
        filename = decodeURIComponent(filename);
      } catch {
        // 잘못 인코딩된 파일명은 그대로 사용 (저장 시 안전한 문자로 치환됨)
      }
      const widget = await custom.addVersion(req.params.type, req.body, filename, actorName(req));
      const latest = widget.versions[widget.versions.length - 1];
      audit(req, "widgets.custom.version_uploaded", { type: widget.type, version: latest.version, bytes: latest.bytes });
      res.status(201).json(widget);
    }
  );

  router.post("/custom/:type/publish", async (req, res) => {
    const body = req.body || {};
    const widget = await custom.publishVersion(req.params.type, body.version, actorName(req));
    audit(req, "widgets.custom.published", { type: widget.type, version: widget.publishedVersion });
    res.json(widget);
  });

  router.post("/custom/:type/unpublish", async (req, res) => {
    const widget = await custom.unpublish(req.params.type, actorName(req));
    audit(req, "widgets.custom.unpublished", { type: widget.type });
    res.json(widget);
  });

  router.delete("/custom/:type", async (req, res) => {
    await custom.deleteWidget(req.params.type);
    audit(req, "widgets.custom.deleted", { type: req.params.type });
    res.json({ success: true });
  });

  return router;
}

function setupWidgets(app) {
  app.use("/api/widgets", requireAuth, createUserRouter());
  app.use("/api/admin/widgets", requireRole("admin"), createAdminRouter());
}

module.exports = { setupWidgets };
