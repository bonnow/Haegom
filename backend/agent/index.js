// ==========================================
// 포털 어시스턴트 API: /api/agent/*  (로그인 필요)
//   POST   /api/agent/chat                  { conversationId?, message, hint? }
//   POST   /api/agent/chat/confirm          { conversationId, pendingId, approve, values? }  values = what the person edited on the confirmation card
//   GET    /api/agent/conversations?q=&before=   내 대화 기록 (검색·페이지)
//   GET    /api/agent/conversations/:id     대화 내용 (이어서 하기)
//   DELETE /api/agent/conversations/:id     대화 삭제
//   DELETE /api/agent/conversations         내 대화 전체 삭제
// 응답: { conversationId, status: 'done'|'confirm', reply, steps[], pending }
// ==========================================
const express = require("express");
const { requireAuth } = require("../auth/index.js");
const routines = require("./routines");
const profile = require("./profile");
const memory = require("./memory");
const calendar = require("./calendar");
const proactive = require("./proactive");
const holidays = require("./holidays");
const progress = require("../lib/progress");
const stop = require("../lib/stop");

// 지금 답을 만들고 있는 요청들 — "멈추기" 가 이것을 찾아 신호를 보낸다 (요청 id → { controller, owner })
const running = new Map();
const REQUEST_ID = /^[A-Za-z0-9_-]{8,40}$/;
const ownerKey = (user) => `${user.authType || ""}:${user.username || user.email || user.id || ""}`;
const actions = require("./actions");
const runner = require("./runner");
const conversations = require("./conversations");
const retention = require("../db/retention");

function failure(res, err) {
  if (err instanceof runner.AgentError || err instanceof conversations.ConversationError) {
    return res.status(err.status).json({ error: err.message });
  }
  console.warn("[Haegom][agent] 실패:", err.message);
  // 모델/연동 쪽 401·403 이 포털 세션 만료로 처리되지 않도록 항상 502
  return res.status(502).json({ error: err.message || "The assistant couldn't answer." });
}

/** 대화 열기(잠금). 없으면 새로 만든다 → { conversation, restarted } */
/** @param temporary 저장하지 않는 임시 대화로 시작한다 (이미 있는 대화를 이어 갈 때는 그 대화가 임시인지를 따른다) */
async function openOrCreate(conversationId, user, source, { temporary = false } = {}) {
  if (conversationId) {
    const existing = await conversations.open(conversationId, user, source);
    if (existing) return { conversation: existing, restarted: false };
    // 임시 대화가 사라졌으면 (해곰을 다시 켰거나 오래 쉬었다) 새 임시 대화로 잇는다 — 조용히 저장되는 대화로 바뀌면 안 된다
    return { conversation: await conversations.create(user, source, { temporary: temporary || conversations.isTemporary(conversationId) }), restarted: true };
  }
  return { conversation: await conversations.create(user, source, { temporary }), restarted: false };
}

// 쓰는 대로 보내기 (text/event-stream) — 한 줄에 조각 하나: data: {"type":"stage"|"delta"|"reset"|"done"|"error", …}
//   화면이 떠나도 답은 끝까지 만든다 (예전 방식과 같다 — 휴대폰에서 다른 앱에 다녀와도 대화에는 남는다)
function openStream(res) {
  res.status(200);
  res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("X-Accel-Buffering", "no");
  if (typeof res.flushHeaders === "function") res.flushHeaders();
  const open = () => !res.writableEnded && !res.destroyed;
  const write = (text) => {
    if (open()) res.write(text);
  };
  // 오래 조용하면 중간의 장비가 연결을 끊는다 — 15초마다 빈 줄을 보낸다
  const beat = setInterval(() => write(": keep\n\n"), 15000);
  if (beat.unref) beat.unref();
  const send = (event) => write(`data: ${JSON.stringify(event)}\n\n`);
  return {
    send,
    end(event) {
      clearInterval(beat);
      send(event);
      if (open()) res.end();
    },
  };
}

function createRouter() {
  const router = express.Router();

  router.post("/chat", async (req, res) => {
    const message = String((req.body && req.body.message) || "").trim().slice(0, 8000);
    if (!message) return res.status(400).json({ error: "Type a message" });
    try {
      const { conversation, restarted } = await openOrCreate(req.body.conversationId, req.user, "portal", { temporary: req.body.temporary === true });
      // hint: 후속 제안 칩이 알려 준 도구 이름 (있으면 그 도구를 이번 턴에 꼭 보여 준다)
      const hint = String((req.body && req.body.hint) || "");
      // requestId: 화면이 붙여 보낸 이름표 — 답을 기다리는 동안 "멈추기" 가 이 이름으로 찾아온다
      const requestId = REQUEST_ID.test(String(req.body.requestId || "")) ? String(req.body.requestId) : null;
      const controller = new AbortController();
      if (requestId) running.set(requestId, { controller, owner: ownerKey(req.user) });
      // stream: 화면이 "쓰는 대로 보여 달라" 고 했다 — 지금 하는 일과 글자를 조각으로 보내고, 끝에 예전과 같은 결과를 한 번 보낸다
      const live = req.body.stream === true ? openStream(res) : null;
      let result;
      try {
        // modelId: 대화창에서 고른 두뇌 (없으면 해곰이 알아서 고른다)
        result = await progress.run(live ? live.send : null, () =>
          stop.run(controller.signal, () => runner.sendMessage({ conversation, text: message, user: req.user, source: "portal", hint, modelId: req.body.modelId || null }))
        );
      } catch (err) {
        if (!live) throw err;
        const known = err instanceof runner.AgentError || err instanceof conversations.ConversationError;
        if (!known) console.warn("[Haegom][agent] 실패:", err.message);
        return live.end({ type: "error", status: known ? err.status : 502, error: err.message || "The assistant couldn't answer." });
      } finally {
        if (requestId) running.delete(requestId);
      }
      const body = { ...result, restarted, ...(conversation.temporary ? { temporary: true } : {}) };
      if (live) return live.end({ type: "done", result: body });
      res.json(body);
    } catch (err) {
      failure(res, err);
    }
  });

  // 답 밑의 좋아요 / 별로예요 — 본인의 답에만. 질문과 답은 본인이 "개선용으로 보내기" 를 골랐을 때만 남는다 (agent/quality.js)
  router.post("/chat/feedback", async (req, res) => {
    try {
      const b = req.body || {};
      res.json(await require("./quality").rate(req.user, { turnId: b.turnId, rating: b.rating === null ? null : String(b.rating || ""), reason: b.reason, share: b.share === true, question: b.question, answer: b.answer }));
    } catch (err) {
      if (err.status === 400 || err.status === 404) return res.status(err.status).json({ error: err.message });
      failure(res, err);
    }
  });

  // 대화창의 두뇌 고르기에 보일 목록 — 이 PC 에 받아 둔 두뇌와 연결한 바깥 AI
  router.get("/chat/brains", async (req, res) => {
    try {
      res.json({ brains: await require("../easy").brainChoices() });
    } catch (err) {
      console.warn("[Haegom][agent] 두뇌 목록을 만들지 못했습니다:", err.message);
      res.json({ brains: [] });
    }
  });

  // 멈추기 — 본인이 보낸 요청만. 멈춘 결과는 기다리고 있던 /chat 응답으로 돌아간다 (status: "stopped")
  router.post("/chat/stop", (req, res) => {
    const entry = running.get(String((req.body && req.body.requestId) || ""));
    if (!entry || entry.owner !== ownerKey(req.user)) return res.json({ stopping: false });
    entry.controller.abort();
    return res.json({ stopping: true });
  });

  router.post("/chat/confirm", async (req, res) => {
    try {
      const conversation = await conversations.open(req.body && req.body.conversationId, req.user, "portal");
      if (!conversation) return res.status(409).json({ error: "This conversation no longer exists. Ask again to start a new one." });
      res.json(
        await runner.resolvePending({
          conversation,
          pendingId: req.body.pendingId,
          approve: req.body.approve === true,
          values: req.body.values && typeof req.body.values === "object" && !Array.isArray(req.body.values) ? req.body.values : undefined,
          user: req.user,
          source: "portal",
        })
      );
    } catch (err) {
      failure(res, err);
    }
  });

  router.get("/conversations", async (req, res) => {
    const before = req.query.before && !Number.isNaN(Date.parse(req.query.before)) ? req.query.before : null;
    const { chats } = retention.getPolicy();
    res.json({
      ...(await conversations.list(req.user, { q: req.query.q, before })),
      // 화면 안내용: 대화 원문 보관 기간 / 요약 보관 기간
      retention: { activeDays: chats.activeDays, summaryDays: chats.summaryDays },
    });
  });

  router.get("/conversations/:id", async (req, res) => {
    const conversation = await conversations.transcript(req.params.id, req.user, "portal");
    if (!conversation) return res.status(404).json({ error: "Conversation not found" });
    // 해곰이 혼자 해 둔 일의 결과였다면, 열어 본 것으로 적는다
    await routines.markSeen(req.user.username, { conversationId: conversation.id }).catch(() => {});
    res.json(conversation);
  });

  router.delete("/conversations/:id", async (req, res) => {
    const removed = await conversations.remove(req.params.id, req.user, "portal");
    if (!removed) return res.status(404).json({ error: "Conversation not found" });
    res.json({ success: true });
  });

  router.delete("/conversations", async (req, res) => {
    const removed = await conversations.removeAll(req.user, "portal");
    res.json({ success: true, removed });
  });

  return router;
}

// 내 반복 작업 (agent/routines.js) — 본인 것만 보고, 멈추고, 지우고, 지금 한 번 해 본다. 관리자도 남의 것은 못 본다
function createRoutinesRouter() {
  const router = express.Router();
  const fail = (res, err) => res.status(err.status && err.status < 500 ? err.status : 500).json({ error: err.status && err.status < 500 ? err.message : "처리하지 못했어요" });
  router.get("/", (req, res) => res.json({ routines: routines.mine(req.user.username), limit: routines.MAX_PER_PERSON }));
  // 해곰이 해 둔 일 — 혼자 한 일 중 아직 안 본 것
  router.get("/inbox", (req, res) => res.json(routines.inbox(req.user.username)));
  router.post("/inbox/seen", async (req, res) => {
    try {
      const body = req.body || {};
      const ids = Array.isArray(body.ids) ? body.ids.filter((x) => typeof x === "string").slice(0, 50) : null;
      const conversationId = typeof body.conversationId === "string" ? body.conversationId : null;
      res.json(await routines.markSeen(req.user.username, { ids, conversationId, all: body.all === true }));
    } catch (err) {
      fail(res, err);
    }
  });
  router.put("/:id", async (req, res) => {
    try {
      res.json({ routine: await routines.setEnabled(req.user.username, req.params.id, Boolean(req.body && req.body.enabled)) });
    } catch (err) {
      fail(res, err);
    }
  });
  router.delete("/:id", async (req, res) => {
    try {
      await routines.remove(req.user.username, req.params.id);
      res.json({ routines: routines.mine(req.user.username) });
    } catch (err) {
      fail(res, err);
    }
  });
  router.post("/:id/run", async (req, res) => {
    try {
      const out = await routines.runNow(req.user.username, req.params.id);
      res.json({ ok: out.ok, delivery: out.delivery || null, error: out.error || null, conversationId: out.conversationId || null, routine: out.routine });
    } catch (err) {
      fail(res, err);
    }
  });
  return router;
}

// 내 프로필 (agent/profile.js) — 본인 것만 보고 고친다. 남의 것을 보는 길은 없다 (관리자도)
function createProfileRouter() {
  const router = express.Router();
  const mine = (req) => ({ profile: profile.get(req.user.username), ...profile.choices() });
  router.get("/", (req, res) => res.json(mine(req)));
  router.put("/", async (req, res) => {
    if (req.user.kind === "external") return res.status(403).json({ error: "고객 계정에서는 쓸 수 없어요" });
    try {
      await profile.save(req.user.username, req.body && req.body.profile);
      res.json(mine(req));
    } catch (err) {
      res.status(err.status === 400 ? 400 : 500).json({ error: err.status === 400 ? err.message : "저장하지 못했어요" });
    }
  });
  return router;
}

// 해곰이 기억하는 것 (agent/memory.js) — 본인 것만 보고, 지우고, 직접 적고, 끈다. 남의 것을 보는 길은 없다 (관리자도)
function createMemoryRouter() {
  const router = express.Router();
  const fail = (res, err) => res.status(err.status && err.status < 500 ? err.status : 500).json({ error: err.status && err.status < 500 ? err.message : "처리하지 못했어요" });
  router.use((req, res, next) => (req.user.kind === "external" ? res.status(403).json({ error: "고객 계정에서는 쓸 수 없어요" }) : next()));
  router.get("/", (req, res) => res.json(memory.mine(req.user.username)));
  router.post("/", async (req, res) => {
    try {
      await memory.add(req.user.username, req.body && req.body.text, { by: "me" });
      res.json(memory.mine(req.user.username));
    } catch (err) {
      fail(res, err);
    }
  });
  router.put("/paused", async (req, res) => {
    try {
      await memory.setPaused(req.user.username, Boolean(req.body && req.body.paused));
      res.json(memory.mine(req.user.username));
    } catch (err) {
      fail(res, err);
    }
  });
  router.delete("/", async (req, res) => {
    try {
      await memory.clear(req.user.username);
      res.json(memory.mine(req.user.username));
    } catch (err) {
      fail(res, err);
    }
  });
  router.delete("/:id", async (req, res) => {
    try {
      await memory.remove(req.user.username, String(req.params.id));
      res.json(memory.mine(req.user.username));
    } catch (err) {
      fail(res, err);
    }
  });
  return router;
}

// 저장한 작업 (agent/actions.js) — 본인 것과 모두에게 적용한 것만 보인다. 남의 개인 작업을 보는 길은 없다 (관리자도)
function createActionsRouter() {
  const router = express.Router();
  const fail = (res, err) => res.status(err.status && err.status < 500 ? err.status : 500).json({ error: err.status && err.status < 500 ? err.message : "처리하지 못했어요" });
  router.use((req, res, next) => (req.user.kind === "external" ? res.status(403).json({ error: "고객 계정에서는 쓸 수 없어요" }) : next()));
  const canShare = (user) => user.authType === "local" && (user.rank === "owner" || user.rank === "admin");
  const all = (req) => ({ actions: actions.list(req.user), canShare: canShare(req.user), when: Object.entries(actions.WHEN).map(([value, w]) => ({ value, label: w.label, auto: w.auto })), placeholders: actions.PLACEHOLDERS });
  router.get("/", (req, res) => res.json(all(req)));
  router.post("/", async (req, res) => {
    try {
      await actions.save(req.user, req.body || {}, { origin: "screen" });
      res.json(all(req));
    } catch (err) {
      fail(res, err);
    }
  });
  router.put("/:id", async (req, res) => {
    try {
      await actions.update(req.user, String(req.params.id), req.body || {});
      res.json(all(req));
    } catch (err) {
      fail(res, err);
    }
  });
  router.delete("/:id", async (req, res) => {
    try {
      if (!(await actions.remove(req.user, String(req.params.id)))) return res.status(404).json({ error: "그 작업을 찾지 못했어요" });
      res.json(all(req));
    } catch (err) {
      fail(res, err);
    }
  });
  return router;
}

// 해곰 캘린더 (agent/calendar.js) — 공용 일정 + 내 일정. 화면에서 보고, 넣고, 뺀다
function createCalendarRouter() {
  const router = express.Router();
  const fail = (res, err) => res.status(err.status && err.status < 500 ? err.status : 500).json({ error: err.status && err.status < 500 ? err.message : "처리하지 못했어요" });
  router.use((req, res, next) => (req.user.kind === "external" ? res.status(403).json({ error: "고객 계정에서는 쓸 수 없어요" }) : next()));
  router.get("/", async (req, res) => {
    const from = typeof req.query.from === "string" && !Number.isNaN(Date.parse(req.query.from)) ? req.query.from : undefined;
    const to = typeof req.query.to === "string" && !Number.isNaN(Date.parse(req.query.to)) ? req.query.to : undefined;
    // 본인이 연결한 캘린더(Google 등)의 일정도 같이 — 읽기만 한다 (agent/linkedCalendars.js)
    const linked = await require("./linkedCalendars").list(req.user, { from, to }).catch(() => ({ events: [], from: [], problems: [] }));
    // bookingAction: 내가 예약을 넣으면 고객에게 나가는 저장한 작업의 이름 (없으면 null) — 화면이 미리 말해 준다
    const mine = actions.list(req.user).filter((a) => a.when === "booking_added" && a.enabled);
    const applies = mine.find((a) => a.mine && !a.shop) || mine.find((a) => a.shop) || null;
    const events = [...calendar.list(req.user, { from, to }), ...linked.events].sort((a, b) => String(a.start).localeCompare(String(b.start)));
    res.json({ events, bookingAction: applies ? applies.name : null, linkedFrom: linked.from, linkedProblems: linked.problems });
  });
  // 쉬는 날 (agent/holidays.js) — 공휴일 표 + 회사가 따로 쉬는 날. 누구나 보고, 관리자만 고친다
  const boss = (req) => req.user.role === "admin";
  const daysOff = (req, extra = {}) => {
    const ok = (v) => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v);
    return { days: ok(req.query.from) && ok(req.query.to) ? holidays.between(req.query.from, req.query.to) : [], ...holidays.settings(), canEdit: boss(req), ...extra };
  };
  const changed = (res) => (proactive.forget(), res.json({ success: true, ...holidays.settings() }));
  router.get("/holidays", (req, res) => res.json(daysOff(req)));
  router.put("/holidays", async (req, res) => {
    if (!boss(req)) return res.status(403).json({ error: "관리자만 바꿀 수 있어요" });
    await holidays.setWork(Boolean(req.body && req.body.work), { updatedBy: req.user.username });
    changed(res);
  });
  router.post("/holidays", async (req, res) => {
    if (!boss(req)) return res.status(403).json({ error: "관리자만 바꿀 수 있어요" });
    try {
      await holidays.addExtra(req.body || {}, { updatedBy: req.user.username });
      changed(res);
    } catch (err) {
      fail(res, err);
    }
  });
  router.delete("/holidays/:date", async (req, res) => {
    if (!boss(req)) return res.status(403).json({ error: "관리자만 바꿀 수 있어요" });
    await holidays.removeExtra(String(req.params.date), { updatedBy: req.user.username });
    changed(res);
  });
  router.post("/", async (req, res) => {
    try {
      res.json({ event: await calendar.add(req.user, req.body || {}, { source: "screen" }) });
    } catch (err) {
      fail(res, err);
    }
  });
  router.delete("/:id", async (req, res) => {
    try {
      const gone = await calendar.cancel(req.user, String(req.params.id));
      if (!gone) return res.status(404).json({ error: "그 일정을 찾지 못했어요" });
      res.json({ success: true });
    } catch (err) {
      fail(res, err);
    }
  });
  return router;
}

// 챙김 장부 (agent/ledger.js) — 해곰이 알아서 채운 챙길 일. 본인 것만 보고, 본인만 치운다
function createLedgerRouter() {
  const ledger = require("./ledger");
  const router = express.Router();
  const fail = (res, err) => res.status(err.status && err.status < 500 ? err.status : 500).json({ error: err.status && err.status < 500 ? err.message : "처리하지 못했어요" });
  router.use((req, res, next) => (req.user.kind === "external" ? res.status(403).json({ error: "고객 계정에서는 쓸 수 없어요" }) : next()));
  const lastScan = new Map(); // username → 마지막으로 "지금 훑어보기" 를 누른 때
  router.get("/", (req, res) => res.json(ledger.view(req.user)));
  // 지금 훑어보기 — 메일 서버를 두드리는 일이라 한 사람이 1분에 한 번만
  router.post("/scan", async (req, res) => {
    try {
      const before = lastScan.get(req.user.username) || 0;
      if (Date.now() - before < 60 * 1000) return res.status(429).json({ error: "방금 훑어봤어요. 조금 뒤에 다시 눌러 주세요" });
      lastScan.set(req.user.username, Date.now());
      const result = await ledger.sync(req.user);
      res.json({ ...ledger.view(req.user), result });
    } catch (err) {
      fail(res, err);
    }
  });
  router.post("/items", async (req, res) => {
    try {
      await ledger.addNote(req.user, req.body || {});
      res.json(ledger.view(req.user));
    } catch (err) {
      fail(res, err);
    }
  });
  router.post("/items/:id", async (req, res) => {
    try {
      await ledger.act(req.user.username, String(req.params.id), String((req.body && req.body.action) || ""));
      res.json(ledger.view(req.user));
    } catch (err) {
      fail(res, err);
    }
  });
  // 사업자 질문 세 개 — 사무실에 하나라서 관리자만 답한다
  router.put("/business", async (req, res) => {
    if (req.user.role !== "admin") return res.status(403).json({ error: "관리자만 바꿀 수 있어요" });
    try {
      await ledger.setBusiness(req.body || {}, { updatedBy: req.user.username });
      await ledger.sync(req.user);
      res.json(ledger.view(req.user));
    } catch (err) {
      fail(res, err);
    }
  });
  router.put("/settings", async (req, res) => {
    try {
      await ledger.setRemindByMail(req.user.username, Boolean(req.body && req.body.remindByMail));
      res.json(ledger.view(req.user));
    } catch (err) {
      fail(res, err);
    }
  });
  return router;
}

function setupAgent(app) {
  app.use("/api/agent/ledger", requireAuth, express.json({ limit: "8kb" }), createLedgerRouter());
  app.use("/api/agent/calendar", requireAuth, express.json({ limit: "16kb" }), createCalendarRouter());

  // 해곰이 먼저 말 걸기 (agent/proactive.js) — 아침 인사. 본인 것만 보고, 본인만 끄고 켠다
  const proactiveRouter = express.Router();
  proactiveRouter.get("/", async (req, res) => {
    try {
      res.json({ on: proactive.isOn(req.user.username), card: await proactive.morning(req.user) });
    } catch (err) {
      console.error("[Haegom][proactive]", err.message);
      res.json({ on: proactive.isOn(req.user.username), card: null });
    }
  });
  proactiveRouter.post("/dismiss", async (req, res) => {
    await proactive.dismiss(req.user.username);
    res.json({ ok: true });
  });
  proactiveRouter.put("/", async (req, res) => {
    await proactive.setOn(req.user.username, Boolean(req.body && req.body.on));
    res.json({ on: proactive.isOn(req.user.username) });
  });
  app.use("/api/agent/proactive", requireAuth, express.json({ limit: "4kb" }), proactiveRouter);
  app.use("/api/agent/actions", requireAuth, express.json({ limit: "16kb" }), createActionsRouter());
  app.use("/api/agent/memory", requireAuth, express.json({ limit: "16kb" }), createMemoryRouter());
  app.use("/api/agent/profile", requireAuth, express.json({ limit: "16kb" }), createProfileRouter());
  app.use("/api/agent/routines", requireAuth, express.json({ limit: "16kb" }), createRoutinesRouter());
  app.use("/api/agent", requireAuth, express.json({ limit: "256kb" }), createRouter());
}

module.exports = { setupAgent, openOrCreate, _internals: { createRouter, openStream } };
