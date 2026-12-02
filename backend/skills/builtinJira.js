// ==========================================
// 기본 제공 flow — Jira
//   Moveworks 마켓플레이스의 Jira 플러그인에 대응하는 것들.
// ==========================================

const JIRA = "type:jira";

const tool = (id, label, action, args, extra = {}) => ({ id, type: "tool", label, integration: JIRA, action, arguments: args || {}, ...extra });
const ai = (id, label, instruction, context, extra = {}) => ({ id, type: "ai", label, instruction, context, ...extra });
const ask = (id, title, show, extra = {}) => ({ id, type: "confirm", label: "Ask the person to confirm", title, show, ...extra });
const reply = (id, message, label = "Answer") => ({ id, type: "reply", label, message });
const ifEmpty = (id, label, left, goto) => ({ id, type: "branch", label, when: [{ left, op: "empty", goto }] });
const notify = (id, label, to, message, extra = {}) => ({ id, type: "notify", label, to, message, channel: "auto", ...extra });
const inp = (key, label, type, opts = {}) => ({ key, label, type, fillBy: "ai", ...opts });

const KEY = inp("key", "Issue key", "string", { required: true, description: "The issue key the person gave, e.g. OPS-123 — do not invent one" });
const PROJECT = inp("project", "Project", "string", { required: false, description: "Only if they named a project, e.g. OPS" });

module.exports = [
  {
    id: "jira_query_issue",
    rev: 1,
    label: "Look up a Jira issue",
    icon: "🔎",
    description: "Use when someone names a Jira issue key and wants its status, who has it, or the latest comments.",
    definition: {
      inputs: [KEY],
      steps: [
        tool("get", "Read the issue", "get_issue", { key: "{{input.key}}" }),
        reply(
          "say",
          "{{steps.get.result.key}} — {{steps.get.result.summary}}\nStatus: {{steps.get.result.status}} · Priority: {{default(steps.get.result.priority, \"none\")}} · Type: {{steps.get.result.type}}\nAssignee: {{steps.get.result.assignee}}\nUpdated {{steps.get.result.updated}}\n\n{{steps.get.result.url}}"
        ),
      ],
    },
  },

  {
    id: "jira_my_tasks",
    rev: 1,
    label: "My Jira tasks",
    icon: "📋",
    description:
      "Use when someone asks what Jira work is on their plate, what is overdue, or what is due this week. " +
      "Use My Jira issues when they also want the ones they reported.",
    definition: {
      inputs: [
        inp("scope", "Which ones", "select", {
          required: false,
          default: "all",
          description: "Overdue or due_soon only when they ask about deadlines",
          options: [
            { value: "all", label: "Everything open" },
            { value: "overdue", label: "Overdue" },
            { value: "due_soon", label: "Due this week" },
            { value: "recent", label: "Recently updated" },
          ],
        }),
      ],
      steps: [
        tool("mine", "Look up my tasks", "my_tasks", { scope: "{{default(input.scope, \"all\")}}", limit: 25 }),
        ifEmpty("none", "Nothing assigned", "{{steps.mine.result.issues}}", "empty"),
        reply("say", "{{steps.mine.result.count}} issue(s) ({{steps.mine.result.scope}}):\n\n{{json(steps.mine.result.issues)}}"),
        reply("empty", "Nothing matches — your Jira queue is clear for that."),
      ],
    },
  },

  {
    id: "jira_issue_status_options",
    rev: 1,
    label: "Where a Jira issue can go next",
    icon: "🔀",
    description: "Use when someone asks what statuses an issue can move to, or what the next step in its workflow is.",
    definition: {
      inputs: [KEY],
      steps: [
        tool("options", "Look up the transitions", "list_transitions", { key: "{{input.key}}" }),
        reply("say", "{{steps.options.result.key}} can move to:\n\n{{json(steps.options.result.transitions)}}"),
      ],
    },
  },

  {
    id: "jira_update_status",
    rev: 1,
    label: "Move a Jira issue to another status",
    icon: "➡️",
    description:
      "Use when someone says to move an issue along — start it, put it in review, mark it done. " +
      "Use Close a Jira issue when they specifically want it resolved or closed.",
    definition: {
      inputs: [KEY, inp("status", "New status", "string", { required: true, description: "The status the person named, e.g. In Progress" })],
      steps: [
        tool("get", "Read the issue", "get_issue", { key: "{{input.key}}" }),
        ask("check", "Move this issue", [
          { label: "Issue", value: "{{steps.get.result.key}} — {{steps.get.result.summary}}" },
          { label: "From", value: "{{steps.get.result.status}}" },
          { label: "To", field: "status", editable: true },
        ], { confirmLabel: "Move it" }),
        tool("move", "Move it", "update_status", { key: "{{input.key}}", status: "{{input.status}}" }),
        reply("say", "{{steps.move.result.key}} is now {{steps.move.result.status}}. {{steps.move.result.url}}"),
      ],
    },
  },

  {
    id: "jira_close_issue",
    rev: 1,
    label: "Close a Jira issue",
    icon: "✅",
    description: "Use when someone says a Jira issue is finished, fixed or can be closed, and they have said what was done.",
    definition: {
      inputs: [
        KEY,
        inp("note", "What was done", "text", { required: true, description: "In the person's own words — added as a comment before closing" }),
        inp("status", "Closing status", "string", { required: false, default: "Done", description: "Only if they named one, e.g. Resolved" }),
      ],
      steps: [
        tool("get", "Read the issue", "get_issue", { key: "{{input.key}}" }),
        ask("check", "Close this issue", [
          { label: "Issue", value: "{{steps.get.result.key}} — {{steps.get.result.summary}}" },
          { label: "Currently", value: "{{steps.get.result.status}}" },
          { label: "Closing note", field: "note", editable: true },
          { label: "Closing status", field: "status", editable: true },
        ], { confirmLabel: "Close it" }),
        tool("comment", "Leave the note", "add_comment", { key: "{{input.key}}", comment: "{{input.note}}" }),
        tool("move", "Close it", "update_status", { key: "{{input.key}}", status: "{{default(input.status, \"Done\")}}" }),
        reply("say", "{{steps.move.result.key}} is now {{steps.move.result.status}}. {{steps.move.result.url}}"),
      ],
    },
  },

  {
    id: "jira_reopen_issue",
    rev: 1,
    label: "Reopen a Jira issue",
    icon: "↩️",
    description: "Use when someone says a closed Jira issue is not actually fixed and should be reopened.",
    definition: {
      inputs: [
        KEY,
        inp("reason", "Why it should be reopened", "text", { required: true, description: "In the person's own words" }),
        inp("status", "Status to move to", "string", { required: false, default: "To Do", description: "Only if they named one" }),
      ],
      steps: [
        tool("get", "Read the issue", "get_issue", { key: "{{input.key}}" }),
        ask("check", "Reopen this issue", [
          { label: "Issue", value: "{{steps.get.result.key}} — {{steps.get.result.summary}}" },
          { label: "Currently", value: "{{steps.get.result.status}}" },
          { label: "Reason", field: "reason", editable: true },
        ], { confirmLabel: "Reopen it" }),
        tool("comment", "Leave the reason", "add_comment", { key: "{{input.key}}", comment: "Reopened: {{input.reason}}" }),
        tool("move", "Reopen it", "update_status", { key: "{{input.key}}", status: "{{default(input.status, \"To Do\")}}" }),
        reply("say", "{{steps.move.result.key}} is open again ({{steps.move.result.status}}). {{steps.move.result.url}}"),
      ],
    },
  },

  {
    id: "jira_assign_issue",
    rev: 1,
    label: "Assign Jira issues to someone",
    icon: "🙋",
    description:
      "Use when someone says to give an issue — or several — to a named person. They must give the person's email or a name you can turn into one.",
    definition: {
      inputs: [
        inp("keys", "Issue keys", "string", { required: true, description: "One key or several separated by commas, exactly as the person said" }),
        inp("assignee_email", "Assignee", "string", { required: true, description: "The assignee's work email" }),
      ],
      steps: [
        ask("check", "Assign these issues", [
          { label: "Issues", field: "keys", editable: true },
          { label: "Assign to", field: "assignee_email", editable: true },
        ], { confirmLabel: "Assign them" }),
        tool("assign", "Assign them", "assign_issue", { keys: "{{input.keys}}", assignee_email: "{{input.assignee_email}}" }),
        reply("say", "Assigned {{join(steps.assign.result.updated, \", \")}} to {{steps.assign.result.assignee}}.{{default(steps.assign.result.failed, \"\")}}"),
      ],
    },
  },

  {
    id: "jira_unassigned",
    rev: 1,
    label: "Unassigned Jira issues",
    icon: "🆓",
    description: "Use when someone asks what is unassigned, what nobody has picked up, or what is free to take.",
    definition: {
      inputs: [PROJECT],
      steps: [
        tool("list", "Look up unassigned issues", "unassigned_issues", { project: "{{input.project}}", limit: 25 }),
        ifEmpty("none", "Nothing unassigned", "{{steps.list.result.issues}}", "empty"),
        reply("say", "{{steps.list.result.count}} unassigned issue(s):\n\n{{json(steps.list.result.issues)}}"),
        reply("empty", "Everything open has somebody on it."),
      ],
    },
  },

  {
    id: "jira_epic_issues",
    rev: 1,
    label: "What is under an epic",
    icon: "🧵",
    description: "Use when someone asks what work sits under an epic, or how an epic is progressing.",
    definition: {
      inputs: [inp("epic_key", "Epic", "string", { required: true, description: "The epic key, e.g. OPS-10" })],
      steps: [
        tool("list", "Look up the epic's issues", "epic_issues", { epic_key: "{{input.epic_key}}", limit: 50 }),
        ifEmpty("none", "Nothing under it", "{{steps.list.result.issues}}", "empty"),
        reply("say", "{{steps.list.result.count}} issue(s) under {{steps.list.result.epic}}:\n\n{{json(steps.list.result.issues)}}"),
        reply("empty", "Nothing is linked to {{input.epic_key}} yet."),
      ],
    },
  },

  {
    id: "jira_open_epics",
    rev: 1,
    label: "Open epics",
    icon: "📚",
    description: "Use when someone asks which epics are still running, what the big pieces of work are, or which epics are theirs.",
    definition: {
      inputs: [PROJECT, inp("mine", "Mine only", "boolean", { required: false, description: "True when they ask about their own epics" })],
      steps: [
        tool("list", "Look up open epics", "open_epics", { project: "{{input.project}}", mine: "{{input.mine}}", limit: 30 }),
        ifEmpty("none", "Nothing open", "{{steps.list.result.issues}}", "empty"),
        reply("say", "{{steps.list.result.count}} open epic(s):\n\n{{json(steps.list.result.issues)}}"),
        reply("empty", "No epics are open."),
      ],
    },
  },

  {
    id: "jira_sprint_health",
    rev: 1,
    label: "How is the sprint going",
    icon: "🏃",
    description:
      "Use when someone asks how the sprint is going, what is left in it, or whether anything is blocked — a summary of the open sprint rather than a list.",
    definition: {
      inputs: [PROJECT],
      steps: [
        tool("sprint", "Read the open sprint", "sprint_issues", { project: "{{input.project}}", limit: 100 }),
        ifEmpty("none", "No open sprint", "{{steps.sprint.result.issues}}", "empty"),
        ai(
          "summary",
          "Summarize the sprint",
          "Write a short sprint health note from this material: how many issues there are and how they split by status, what looks blocked, and the two or three things most at risk of not landing. Keep it under ten lines and use only what is here.",
          { counts_by_status: "{{steps.sprint.result.byStatus}}", blocked: "{{steps.sprint.result.blocked}}", issues: "{{steps.sprint.result.issues}}" },
          { saveAs: "summary", maxChars: 1500 }
        ),
        reply("say", "{{steps.sprint.result.count}} issue(s) in the open sprint.\n\n{{vars.summary}}"),
        reply("empty", "There is no open sprint with issues in it."),
      ],
    },
  },

  {
    id: "jira_high_severity",
    rev: 1,
    label: "High-severity Jira issues",
    icon: "🚩",
    description: "Use when someone asks what critical or high-priority issues have come in recently, or what the serious ones are.",
    definition: {
      inputs: [PROJECT, inp("days", "Last how many days", "integer", { required: false, default: 7, min: 1, max: 90, description: "Only if they gave a period" })],
      steps: [
        tool("list", "Look up high-severity issues", "high_severity_issues", { project: "{{input.project}}", days: "{{default(input.days, 7)}}", limit: 30 }),
        ifEmpty("none", "Nothing high", "{{steps.list.result.issues}}", "empty"),
        reply("say", "{{steps.list.result.count}} high-severity issue(s) in the last {{steps.list.result.days}} days:\n\n{{json(steps.list.result.issues)}}"),
        reply("empty", "Nothing at that priority in the last {{default(input.days, 7)}} days."),
      ],
    },
  },

  {
    id: "jira_find_by_keyword",
    rev: 1,
    label: "Find Jira issues about something",
    icon: "🔬",
    description:
      "Use when someone describes a subject and wants to know whether there are issues about it, without naming a key. Not for one known issue key.",
    definition: {
      inputs: [inp("text", "What to look for", "string", { required: true, description: "The words the person used" }), PROJECT],
      steps: [
        tool("find", "Search issues", "issues_by_keyword", { text: "{{input.text}}", project: "{{input.project}}", limit: 25 }),
        ifEmpty("none", "Nothing found", "{{steps.find.result.issues}}", "empty"),
        reply("say", "{{steps.find.result.count}} issue(s) matching \"{{input.text}}\":\n\n{{json(steps.find.result.issues)}}"),
        reply("empty", "Nothing matching \"{{input.text}}\"."),
      ],
    },
  },

  {
    id: "jira_due_reminders",
    rev: 1,
    label: "What Jira work is due",
    icon: "⏳",
    description: "Use when someone asks what of theirs is due, what is overdue, or what deadlines are coming up in Jira.",
    definition: {
      inputs: [],
      steps: [
        tool("over", "Find overdue work", "my_tasks", { scope: "overdue", limit: 25 }),
        tool("soon", "Find work due this week", "my_tasks", { scope: "due_soon", limit: 25 }),
        reply(
          "say",
          "Overdue ({{steps.over.result.count}}):\n{{json(steps.over.result.issues)}}\n\nDue this week ({{steps.soon.result.count}}):\n{{json(steps.soon.result.issues)}}"
        ),
      ],
    },
  },

  {
    id: "jira_set_due_date",
    rev: 1,
    label: "Set a due date on Jira issues",
    icon: "📆",
    description: "Use when someone gives one or more issue keys and a date they should be done by.",
    definition: {
      inputs: [
        inp("keys", "Issue keys", "string", { required: true, description: "One key or several separated by commas" }),
        inp("due_date", "Due date", "string", { required: true, description: "As the person said it, e.g. 2026-03-01" }),
      ],
      steps: [
        ask("check", "Set this due date", [
          { label: "Issues", field: "keys", editable: true },
          { label: "Due", field: "due_date", editable: true },
        ], { confirmLabel: "Set the date" }),
        tool("set", "Set the due date", "update_due_date", { keys: "{{input.keys}}", due_date: "{{input.due_date}}" }),
        reply("say", "Set {{join(steps.set.result.updated, \", \")}} due {{steps.set.result.dueDate}}."),
      ],
    },
  },

  {
    id: "jira_set_priority",
    rev: 1,
    label: "Change the priority of Jira issues",
    icon: "🔺",
    description: "Use when someone says one or more issues should be more or less urgent and names the priority.",
    definition: {
      inputs: [
        inp("keys", "Issue keys", "string", { required: true, description: "One key or several separated by commas" }),
        inp("priority", "Priority", "string", { required: true, description: "The priority name the person used, e.g. High" }),
      ],
      steps: [
        ask("check", "Change the priority", [
          { label: "Issues", field: "keys", editable: true },
          { label: "Priority", field: "priority", editable: true },
        ], { confirmLabel: "Change it" }),
        tool("set", "Set the priority", "update_priority", { keys: "{{input.keys}}", priority: "{{input.priority}}" }),
        reply("say", "{{join(steps.set.result.updated, \", \")}} set to {{steps.set.result.priority}}."),
      ],
    },
  },

  {
    id: "jira_nudge_stale",
    rev: 1,
    label: "Nudge Jira assignees about stale issues (scheduled)",
    icon: "👋",
    description: "Runs on a schedule. Finds open Jira issues nobody has touched for a week and messages the people they are assigned to. Not something a person asks for in chat.",
    definition: {
      trigger: { mode: "schedule", every: "week", atHour: 9, atMinute: 30, weekday: 1 },
      inputs: [],
      steps: [
        tool("stale", "Find untouched issues", "stale_issues", { days: 7, limit: 50 }),
        ifEmpty("none", "Nothing stale", "{{steps.stale.result.assigneeEmails}}", "quiet"),
        notify(
          "tell",
          "Message the assignees",
          "{{steps.stale.result.assigneeEmails}}",
          "Some Jira issues assigned to you haven't moved in {{steps.stale.result.days}} days. A quick status comment — or moving them on — keeps the board honest.",
          { title: "Jira issues sitting still", maxRecipients: 50 }
        ),
        reply("say", "Nudged {{steps.tell.result.sent}} assignee(s) about {{steps.stale.result.count}} stale issue(s).", "Done"),
        reply("quiet", "Nothing has gone stale this week.", "Nothing to send"),
      ],
    },
  },
];
