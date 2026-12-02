// ==========================================
// Jira — 화면에 내보낼 카드와 "다음 한 걸음" 제안 (servicenowCards.js 와 같은 규칙)
// ==========================================

const TYPE_ICONS = [
  [/bug|defect|장애/i, "🐞"],
  [/story|기능/i, "📗"],
  [/epic/i, "🏔️"],
  [/task|작업/i, "📋"],
  [/incident|outage/i, "🚨"],
];

function typeIcon(type) {
  const text = String(type || "");
  for (const [re, icon] of TYPE_ICONS) if (re.test(text)) return icon;
  return "📌";
}

function priorityTone(priority) {
  return /highest|blocker|critical|highest/i.test(String(priority || "")) ? "alert" : /high|major/i.test(String(priority || "")) ? "warn" : "neutral";
}

function day(value) {
  const text = String(value || "").trim();
  const match = text.match(/^(\d{4}-\d{2}-\d{2})/);
  return match ? match[1] : text.slice(0, 10);
}

function issueCard(i) {
  const fields = [];
  if (i.priority) fields.push({ label: "Priority", value: String(i.priority) });
  if (i.assignee) fields.push({ label: "Assignee", value: String(i.assignee) });
  if (i.updated) fields.push({ label: "Updated", value: day(i.updated) });
  return {
    icon: typeIcon(i.type),
    title: i.summary || i.key || "Issue",
    subtitle: [i.key, i.project].filter(Boolean).join(" · "),
    badge: i.status || undefined,
    tone: priorityTone(i.priority),
    fields,
    url: i.url,
  };
}

const issueCards = (result) => (result && Array.isArray(result.issues) ? result.issues.map(issueCard) : []);
const hasIssues = (result) => Boolean(result && Array.isArray(result.issues) && result.issues.length);

const FOLLOW_UPS = {
  issues: [
    { label: "Move one of these along", prompt: "I want to change the status of one of these issues.", requires: "update_status", when: hasIssues },
    { label: "Add a comment", prompt: "Add a comment to one of these issues for me.", requires: "add_comment", when: hasIssues },
    { label: "Raise a new issue", prompt: "I need to raise a new Jira issue.", requires: "create_issue" },
  ],
  queue: [
    { label: "Which have gone quiet?", prompt: "Which of these issues have had no update for a few days?", requires: "stale_issues" },
    { label: "Give one to someone", prompt: "I want to assign one of these issues to someone.", requires: "assign_issue", when: hasIssues },
  ],
};

module.exports = { issueCard, issueCards, hasIssues, FOLLOW_UPS, typeIcon };
