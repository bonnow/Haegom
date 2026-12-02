// ==========================================
// ServiceNow — 화면에 내보낼 카드와 "다음 한 걸음" 제안
//
//   모델이 레코드를 문장으로 나열하면 매번 모양이 다르고, 필드가 통째로 쏟아진다.
//   (실제로 자산 목록이 "이름 / 자산태그 / 시리얼 / 분류" 네 줄짜리 평평한 목록으로 나왔다.)
//   그래서 "이 레코드는 이렇게 보여라" 를 커넥터가 직접 정한다. present.js 가 길이·개수를 다시 깎는다.
//
//   followUps 는 white glove 다 — 자산 목록을 보여 줬으면 "문제가 있나요 / 새로 필요하세요?"
//   까지가 한 세트다. requires 에 적은 동작이 그 사람에게 꺼져 있으면 그 제안은 나오지 않는다.
// ==========================================

const ASSET_ICONS = [
  [/computer|laptop|notebook|desktop|pc\b/i, "💻"],
  [/phone|mobile|handset/i, "📱"],
  [/tablet|ipad/i, "📲"],
  [/monitor|display/i, "🖥️"],
  [/printer/i, "🖨️"],
  [/server/i, "🗄️"],
  [/software|license/i, "🧾"],
];

function assetIcon(category) {
  const text = String(category || "");
  for (const [re, icon] of ASSET_ICONS) if (re.test(text)) return icon;
  return "🧰";
}

// "2 - High" / "2" 어느 쪽으로 와도 숫자만 본다
function priorityNumber(value) {
  const match = String(value || "").match(/\d/);
  return match ? Number(match[0]) : null;
}

function priorityTone(value) {
  const n = priorityNumber(value);
  if (n === 1) return "alert";
  if (n === 2) return "warn";
  return "neutral";
}

// ISO / ServiceNow 날짜를 'YYYY-MM-DD' 로 (시각까지는 카드에 넣지 않는다)
function day(value) {
  const text = String(value || "").trim();
  const match = text.match(/^(\d{4}-\d{2}-\d{2})/);
  return match ? match[1] : text.slice(0, 10);
}

function daysUntil(value) {
  const stamp = Date.parse(String(value || "").replace(" ", "T"));
  if (!Number.isFinite(stamp)) return null;
  return Math.round((stamp - Date.now()) / 86400000);
}

function field(label, value) {
  return value ? { label, value: String(value) } : null;
}

function fields(...list) {
  return list.filter(Boolean);
}

// ---------- 카드 ----------

function ticketCard(t) {
  return {
    icon: "🎫",
    title: t.title || t.number || "Ticket",
    subtitle: [t.number, t.type].filter(Boolean).join(" · "),
    badge: t.state || undefined,
    tone: priorityTone(t.priority),
    fields: fields(
      field("Priority", t.priority),
      field("Assigned to", t.assignedTo || t.assignmentGroup),
      field("Updated", day(t.updated || t.opened))
    ),
    url: t.url,
  };
}

function assetCard(a) {
  const left = a.warrantyExpires ? daysUntil(a.warrantyExpires) : null;
  return {
    icon: assetIcon(a.category || a.model),
    title: a.name || a.model || a.assetTag || "Asset",
    subtitle: [a.category, a.model && a.model !== a.name ? a.model : null].filter(Boolean).join(" · "),
    badge: a.status || undefined,
    tone: left !== null && left < 0 ? "warn" : "neutral",
    fields: fields(
      field("Asset tag", a.assetTag),
      field("Serial", a.serialNumber),
      field("Warranty", a.warrantyExpires ? `${day(a.warrantyExpires)}${left !== null && left < 0 ? " (expired)" : ""}` : null),
      field("Assigned to", a.assignedTo)
    ),
    url: a.url,
  };
}

function articleCard(a) {
  return {
    icon: "📄",
    title: a.title || a.number || "Article",
    subtitle: [a.number, a.knowledgeBase].filter(Boolean).join(" · "),
    fields: fields(field("Updated", day(a.updated))),
    url: a.url,
  };
}

function approvalCard(a) {
  return {
    icon: "✅",
    title: a.record || "Waiting for approval",
    subtitle: a.table || undefined,
    badge: "Waiting",
    tone: "warn",
    fields: fields(field("Since", day(a.waitingSince))),
    url: a.url,
  };
}

function changeCard(c) {
  return {
    icon: "🔧",
    title: c.title || c.number || "Change",
    subtitle: c.number,
    badge: c.state || undefined,
    fields: fields(field("Starts", day(c.start || c.plannedStart)), field("Assigned to", c.assignedTo)),
    url: c.url,
  };
}

function catalogCard(i) {
  return {
    icon: "🛒",
    title: i.name || "Catalog item",
    subtitle: i.category || undefined,
    fields: fields(field("About", i.description)),
    url: i.url,
  };
}

function resolvedCaseCard(c) {
  return {
    icon: "🧩",
    title: c.title || c.number || "Past case",
    subtitle: [c.number, c.category].filter(Boolean).join(" · "),
    badge: c.similarity ? `${Math.round(Number(c.similarity) * 100)}% alike` : undefined,
    tone: "ok",
    fields: fields(field("Symptom", c.symptom)),
    url: c.url,
  };
}

// 목록 결과 → 카드 배열 (빈 목록이면 카드 없음: 화면에 빈 상자가 생기지 않게)
// 사람 한 명 — 이름만 읽어 주고 이메일을 다시 묻게 하지 않는다.
// (IT 담당자에게만 간다 — 누구에게 보여 줄지는 servicenowActions 의 contactRouting 이 정한다)
function personCard(p) {
  if (!p || !p.name) return null;
  return {
    icon: "👤",
    title: p.name,
    subtitle: p.title || undefined,
    fields: fields(field("Email", p.email)),
  };
}

// 팀의 연락 창구 — 사람 이름은 싣지 않는다
function teamContactCard(team) {
  if (!team || !team.name) return null;
  return {
    icon: "👥",
    title: team.name,
    subtitle: team.description || undefined,
    fields: fields(field("Email", team.email), field("Manager", team.manager)),
    url: team.url,
  };
}

// 방금 만들어진 레코드 — 번호만 글로 던지지 않고, 열어 볼 수 있는 카드로 보여 준다
function createdCard(r) {
  if (!r || !r.number) return null;
  const isRequest = /^REQ/i.test(r.number);
  return {
    icon: isRequest ? "🧾" : "🎫",
    title: r.title || (isRequest ? "Request raised" : "Ticket raised"),
    subtitle: [r.number, r.requestedFor].filter(Boolean).join(" · "),
    badge: r.state || "Submitted",
    tone: "ok",
    fields: fields(
      field("Item", r.item && r.item !== r.title ? r.item : null),
      field("Quantity", r.quantity && r.quantity > 1 ? String(r.quantity) : null),
      field("Opened", day(r.opened)),
      field("Assigned to", r.assignedTo)
    ),
    url: r.url,
  };
}

function listCards(key, build) {
  return (result) => {
    const rows = result && Array.isArray(result[key]) ? result[key] : [];
    return rows.map(build);
  };
}

const has = (key) => (result) => Boolean(result && Array.isArray(result[key]) && result[key].length);
const empty = (key) => (result) => Boolean(result && Array.isArray(result[key]) && !result[key].length);

// ---------- 다음 한 걸음 ----------

const FOLLOW_UPS = {
  myAssets: [
    { label: "Something's wrong with one of these", prompt: "One of my devices isn't working properly. Help me report it.", requires: "create_incident", when: has("assets") },
    { label: "I need new equipment", prompt: "I need new equipment. What can I request?", requires: "search_catalog" },
    { label: "When do these run out?", prompt: "Which of my assets have a warranty or lease ending soon?", requires: "assets_due", when: has("assets") },
  ],
  myTickets: [
    { label: "How was something like this fixed before?", prompt: "Find similar tickets that were already resolved and tell me what worked.", requires: "similar_resolved", when: has("tickets") },
    { label: "Add a note to one of these", prompt: "I want to add a comment to one of my open tickets.", requires: "add_comment", when: has("tickets") },
    { label: "Raise a new ticket", prompt: "I need to report a new problem.", requires: "create_incident" },
  ],
  getTicket: [
    { label: "How were similar ones resolved?", prompt: "Find tickets like this one that were already resolved and tell me what worked.", requires: "similar_resolved" },
    { label: "Add a note", prompt: "Add a comment to this ticket for me.", requires: "add_comment" },
    { label: "It's fixed — close it", prompt: "This is sorted. Mark the ticket resolved.", requires: "resolve_ticket" },
  ],
  knowledge: [
    { label: "This didn't help — raise a ticket", prompt: "None of these solved it. Help me open a ticket.", requires: "create_incident" },
    { label: "Has anyone hit this before?", prompt: "Find resolved tickets about this and tell me what worked.", requires: "similar_resolved" },
  ],
  assigned: [
    { label: "How were similar ones resolved?", prompt: "For the ticket I should pick up first, find similar resolved cases and tell me what worked.", requires: "similar_resolved", when: has("tickets") },
    { label: "Which have gone quiet?", prompt: "Which of my tickets have had no update for a few days?", requires: "stale_tickets" },
  ],
  approvals: [
    { label: "Decide one of these", prompt: "I want to approve or reject one of these.", requires: "decide_approval", when: has("approvals") },
    { label: "Nothing to do here", prompt: "Nothing needs my approval right now. What else is waiting on me?", when: empty("approvals") },
  ],
  // 방금 올린 것 — 다음에 할 만한 일
  created: [
    { label: "Track this one", prompt: "Show me the status of the request I just raised.", requires: "my_tickets" },
    { label: "Add a note to it", prompt: "Add a comment to the request I just raised.", requires: "add_comment" },
  ],
  catalog: [
    { label: "Request one of these", prompt: "I'd like to request one of these items.", requires: "submit_catalog_request", when: has("items") },
  ],
  resolvedCases: [
    { label: "Try this and close the ticket", prompt: "That matches. Mark the ticket resolved with what worked.", requires: "resolve_ticket", when: has("cases") },
    { label: "None of these fit", prompt: "None of those past cases match. What else can we look at?", when: has("cases") },
  ],
};

module.exports = {
  createdCard,
  personCard,
  teamContactCard,
  ticketCard,
  assetCard,
  articleCard,
  approvalCard,
  changeCard,
  catalogCard,
  resolvedCaseCard,
  listCards,
  has,
  empty,
  FOLLOW_UPS,
  assetIcon,
  priorityTone,
  day,
};
