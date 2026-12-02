// ==========================================
// 기본 제공 flow — ServiceNow
//   Moveworks 마켓플레이스의 ServiceNow 플러그인에 대응하는 것들.
//   연결은 type 으로 참조한다 (설치마다 연결 ID 가 다르므로).
//   여기 있는 것은 모두 source: 'builtin' 으로 들어가 읽기 전용이 된다 — 고객사는 "복제해서 수정".
// ==========================================

const SN = "type:servicenow";

// ---------- 짧게 쓰기 위한 도우미 ----------
const tool = (id, label, action, args, extra = {}) => ({ id, type: "tool", label, integration: SN, action, arguments: args || {}, ...extra });
const ai = (id, label, instruction, context, extra = {}) => ({ id, type: "ai", label, instruction, context, ...extra });
const ask = (id, title, show, extra = {}) => ({ id, type: "confirm", label: "Ask the person to confirm", title, show, ...extra });
const reply = (id, message, label = "Answer") => ({ id, type: "reply", label, message });
const ifEmpty = (id, label, left, goto) => ({ id, type: "branch", label, when: [{ left, op: "empty", goto }] });
const notify = (id, label, to, message, extra = {}) => ({ id, type: "notify", label, to, message, channel: "auto", ...extra });
const inp = (key, label, type, opts = {}) => ({ key, label, type, fillBy: "ai", ...opts });

const TICKET = inp("number", "Ticket number", "string", { required: true, description: "The ticket number the person gave, e.g. INC0012345 — do not invent one" });

module.exports = [
  // ==========================================
  // 과거 사례로 해결 방법 제안 — 이 제품의 핵심 값어치
  // ==========================================
  {
    id: "sn_how_to_resolve",
    rev: 1,
    label: "How to resolve this ticket",
    icon: "🧭",
    description:
      "Use when someone asks how to fix, resolve or troubleshoot a ticket — “INC0010035 어떻게 해결해?”, “what should I try for this one?”. " +
      "Finds past incidents that were actually resolved with a similar problem, and what fixed them. " +
      "Not for asking where a ticket stands (that is Look up a ticket).",
    definition: {
      inputs: [TICKET],
      steps: [
        tool("get", "Read the ticket", "get_ticket", { number: "{{input.number}}" }),
        tool(
          "past",
          "Find how similar ones were solved",
          "similar_resolved",
          { number: "{{input.number}}", limit: 5 },
          { onError: "continue" }
        ),
        tool(
          "kb",
          "Look for a knowledge article",
          "search_knowledge",
          { query: "{{steps.get.result.title}}", limit: 3 },
          { onError: "continue" }
        ),
        ifEmpty("any", "Nothing to go on?", "{{steps.past.result.cases}}", "nothing"),
        ai(
          "advise",
          "Work out what to try",
          [
            "You are helping an IT person work on a ticket. Below are past incidents that were actually resolved, with what the closing agent wrote, and any knowledge articles.",
            "Write a short plan of what to try, most likely first.",
            "Rules:",
            "- Use ONLY what is in the material. Do not invent steps, systems or settings.",
            "- After each suggestion, name where it came from, like (INC0009812).",
            "- If the past cases disagree, say so rather than picking one.",
            "- If the material does not really match this ticket, say that plainly instead of stretching it.",
            "- Keep it under 10 lines. No preamble.",
          ].join("\n"),
          {
            this_ticket: "{{steps.get.result.title}} — {{steps.get.result.description}}",
            past_cases: "{{steps.past.result.cases}}",
            knowledge: "{{steps.kb.result.articles}}",
          },
          { maxChars: 2000 }
        ),
        reply(
          "say",
          "{{steps.get.result.number}} — {{steps.get.result.title}}\n\n{{vars.advise}}\n\n_Based on {{steps.past.result.count}} past resolved incident(s). Check the source tickets before acting — a similar-looking problem can have a different cause._"
        ),
        { id: "nothing", type: "reply", label: "Nothing found", message: "I couldn't find past incidents resolved with a similar problem for {{steps.get.result.number}} — {{steps.get.result.title}}.\n\nEither the golden dataset hasn't been collected yet (an administrator runs that in Integrations › ServiceNow › Data Sync), or this one is genuinely new." },
      ],
    },
  },

  // ==========================================
  // 티켓 조회 · 요약
  // ==========================================
  {
    id: "sn_look_up_ticket",
    rev: 1,
    label: "Look up a ticket",
    icon: "🔎",
    description:
      "Use when someone names a ticket number and wants to know where it stands — status, who has it, the latest comments. " +
      "Not for listing their own tickets (that is My tickets).",
    definition: {
      inputs: [TICKET],
      steps: [
        tool("get", "Read the ticket", "get_ticket", { number: "{{input.number}}" }),
        reply(
          "say",
          "{{steps.get.result.number}} — {{steps.get.result.title}}\nState: {{steps.get.result.state}} · Priority: {{steps.get.result.priority}}\nAssigned to: {{default(steps.get.result.assignedTo, \"nobody yet\")}} ({{default(steps.get.result.assignmentGroup, \"no group\")}})\nLast updated {{steps.get.result.updated}}\n\n{{steps.get.result.url}}"
        ),
      ],
    },
  },

  {
    id: "sn_summarize_incident",
    rev: 1,
    label: "Summarize a ticket",
    icon: "📝",
    description:
      "Use when someone asks what has happened on a ticket, for a catch-up or a handover — a short summary of the problem, what has been tried and where it stands. " +
      "Use Look up a ticket when they only want the current status.",
    definition: {
      inputs: [TICKET],
      steps: [
        tool("get", "Read the ticket", "get_ticket", { number: "{{input.number}}" }),
        ai(
          "summary",
          "Write the summary",
          "Summarize this ticket for a support lead in at most five short lines: what the problem is, what has been done so far, what it is waiting on, and anything that looks risky. Do not invent anything that is not in the material.",
          { ticket: "{{steps.get.result}}" },
          { saveAs: "summary", maxChars: 1200 }
        ),
        reply("say", "{{steps.get.result.number}} — {{steps.get.result.title}}\n\n{{vars.summary}}\n\n{{steps.get.result.url}}"),
      ],
    },
  },

  {
    id: "sn_suggest_category",
    rev: 1,
    label: "Suggest a category for a ticket",
    icon: "🏷️",
    description:
      "Use when an agent asks how a ticket should be categorised, or which team it belongs to. Suggests a category and subcategory from what the ticket says — it does not change the ticket.",
    definition: {
      inputs: [TICKET],
      steps: [
        tool("get", "Read the ticket", "get_ticket", { number: "{{input.number}}" }),
        ai(
          "suggest",
          "Work out the category",
          "From this ticket, suggest the most likely ServiceNow category and subcategory, and the kind of team that should own it. Give three lines: Category, Subcategory, Suggested group — each with a few words of reasoning. If the ticket is too vague to tell, say what is missing instead of guessing.",
          { ticket: "{{steps.get.result}}" },
          { saveAs: "suggestion", maxChars: 800 }
        ),
        reply("say", "For {{steps.get.result.number}}:\n\n{{vars.suggestion}}\n\nThis is a suggestion only — nothing on the ticket has changed."),
      ],
    },
  },

  {
    id: "sn_draft_resolution",
    rev: 1,
    label: "Draft a resolution from similar tickets",
    icon: "💡",
    description:
      "Use when an agent is stuck on a ticket and wants a starting point — looks for tickets with a similar description and for knowledge articles, then drafts a resolution note. It only drafts; it does not resolve anything.",
    definition: {
      inputs: [TICKET],
      steps: [
        tool("get", "Read the ticket", "get_ticket", { number: "{{input.number}}" }),
        tool("similar", "Find similar incidents", "search_incidents", { query: "{{steps.get.result.title}}", open_only: false, limit: 5 }, { onError: "continue" }),
        tool("kb", "Search the knowledge base", "search_knowledge", { query: "{{steps.get.result.title}}", limit: 3 }, { onError: "continue" }),
        ai(
          "draft",
          "Draft the resolution",
          "Draft a resolution note for the ticket, based only on the similar tickets and knowledge articles given. Say which of them you are drawing on. If none of them actually fits, say that plainly instead of inventing steps.",
          { ticket: "{{steps.get.result}}", similar_tickets: "{{steps.similar.result.tickets}}", knowledge: "{{steps.kb.result.articles}}" },
          { saveAs: "draft", maxChars: 1500 }
        ),
        reply("say", "Draft for {{steps.get.result.number}} — check it before you use it:\n\n{{vars.draft}}"),
      ],
    },
  },

  // ==========================================
  // 티켓 라이프사이클
  // ==========================================
  {
    id: "sn_resolve_ticket",
    rev: 1,
    label: "Resolve a ticket",
    icon: "✅",
    description:
      "Use when an agent says a ticket is fixed and wants to close it out, and they have said what the fix was. Only works on incidents they raised or are assigned.",
    definition: {
      inputs: [
        TICKET,
        inp("resolution", "What the fix was", "text", { required: true, description: "In the agent's own words — this is what the requester will read. Do not invent it" }),
        inp("close_code", "Close code", "string", { required: false, description: "Only if they said one" }),
      ],
      steps: [
        tool("get", "Read the ticket", "get_ticket", { number: "{{input.number}}" }),
        ask("check", "Resolve this ticket", [
          { label: "Ticket", value: "{{steps.get.result.number}} — {{steps.get.result.title}}" },
          { label: "Currently", value: "{{steps.get.result.state}}" },
          { label: "Resolution", field: "resolution", editable: true },
        ], { note: "The requester is told the ticket is resolved and sees this text.", confirmLabel: "Resolve it" }),
        tool("resolve", "Resolve it", "resolve_ticket", { number: "{{input.number}}", resolution_notes: "{{input.resolution}}", close_code: "{{input.close_code}}" }),
        reply("say", "{{steps.resolve.result.number}} is resolved. {{steps.resolve.result.url}}"),
      ],
    },
  },

  {
    id: "sn_reopen_ticket",
    rev: 1,
    label: "Reopen a ticket",
    icon: "↩️",
    description: "Use when someone says a ticket was closed but the problem is back or was never fixed, and they want it reopened.",
    definition: {
      inputs: [TICKET, inp("reason", "Why it should be reopened", "text", { required: true, description: "In the person's own words" })],
      steps: [
        tool("get", "Read the ticket", "get_ticket", { number: "{{input.number}}" }),
        ask("check", "Reopen this ticket", [
          { label: "Ticket", value: "{{steps.get.result.number}} — {{steps.get.result.title}}" },
          { label: "Currently", value: "{{steps.get.result.state}}" },
          { label: "Reason", field: "reason", editable: true },
        ], { confirmLabel: "Reopen it" }),
        tool("reopen", "Reopen it", "reopen_ticket", { number: "{{input.number}}", reason: "{{input.reason}}" }),
        reply("say", "{{steps.reopen.result.number}} is open again and back with the assignment group. {{steps.reopen.result.url}}"),
      ],
    },
  },

  {
    id: "sn_update_ticket",
    rev: 1,
    label: "Change a ticket's details",
    icon: "✏️",
    description:
      "Use when someone wants to correct or add to a ticket — its summary, urgency, category, or which group owns it. " +
      "Not for adding a comment the requester should see (that is Add to a ticket), and not for resolving it.",
    definition: {
      inputs: [
        TICKET,
        inp("summary", "New summary", "string", { required: false, description: "Only if they asked to change it" }),
        inp("urgency", "Urgency", "select", {
          required: false,
          description: "Only when they say it is more or less urgent",
          options: [
            { value: "1", label: "1 — High" },
            { value: "2", label: "2 — Medium" },
            { value: "3", label: "3 — Low" },
          ],
        }),
        inp("group", "Assignment group", "string", { required: false, description: "Only if they named a team it should go to" }),
        inp("note", "Work note", "text", { required: false, description: "An internal note for the agents, not the requester" }),
      ],
      steps: [
        tool("get", "Read the ticket", "get_ticket", { number: "{{input.number}}" }),
        ask("check", "Change this ticket", [
          { label: "Ticket", value: "{{steps.get.result.number}} — {{steps.get.result.title}}" },
          { label: "New summary", field: "summary", editable: true },
          { label: "Urgency", field: "urgency", editable: true },
          { label: "Move to group", field: "group", editable: true },
          { label: "Work note", field: "note", editable: true },
        ], { note: "Anything left empty stays as it is.", confirmLabel: "Save the changes" }),
        tool("update", "Apply the changes", "update_ticket", {
          number: "{{input.number}}",
          short_description: "{{input.summary}}",
          urgency: "{{input.urgency}}",
          assignment_group: "{{input.group}}",
          work_notes: "{{input.note}}",
        }),
        reply("say", "Updated {{steps.update.result.number}} — changed {{join(steps.update.result.changed, \", \")}}. {{steps.update.result.url}}"),
      ],
    },
  },

  // ==========================================
  // 담당자 · 큐
  // ==========================================
  {
    id: "sn_my_assigned_tickets",
    rev: 1,
    label: "Tickets assigned to me",
    icon: "📥",
    description:
      "Use when an agent asks what is on their plate, what they are working on, or what is assigned to them. " +
      "Use My tickets instead when the person means tickets they raised for themselves.",
    definition: {
      inputs: [],
      steps: [
        tool("mine", "Look up my queue", "assigned_to_me", { limit: 15 }),
        ifEmpty("none", "Nothing assigned", "{{steps.mine.result.tickets}}", "empty"),
        reply("say", "You have {{steps.mine.result.count}} open ticket(s):\n\n{{json(steps.mine.result.tickets)}}"),
        reply("empty", "Nothing is assigned to you at the moment."),
      ],
    },
  },

  {
    id: "sn_group_queue",
    rev: 1,
    label: "My team's ticket queue",
    icon: "👥",
    description:
      "Use when someone asks what is in their team's queue, what their assignment group has open, or what is unassigned in it. They can name a group or leave it to their own groups.",
    definition: {
      inputs: [
        inp("group", "Group", "string", { required: false, description: "Only if they named a specific assignment group" }),
        inp("unassigned_only", "Unassigned only", "boolean", { required: false, description: "True only when they ask for tickets with nobody on them" }),
      ],
      steps: [
        tool("queue", "Look up the queue", "group_tickets", { group: "{{input.group}}", unassigned: "{{input.unassigned_only}}", limit: 25 }),
        ifEmpty("none", "Nothing in the queue", "{{steps.queue.result.tickets}}", "empty"),
        reply("say", "{{steps.queue.result.count}} ticket(s) in the queue:\n\n{{json(steps.queue.result.tickets)}}"),
        reply("empty", "Nothing open in that queue right now."),
      ],
    },
  },

  {
    id: "sn_group_members",
    rev: 1,
    label: "Who is in an assignment group",
    icon: "🧑‍🤝‍🧑",
    description: "Use when someone asks who is in a team or assignment group, or who they should contact in it.",
    definition: {
      inputs: [inp("group", "Group", "string", { required: true, description: "The group name the person said" })],
      steps: [
        tool("members", "Look up the members", "group_members", { group: "{{input.group}}", limit: 50 }),
        reply("say", "{{input.group}} has {{steps.members.result.count}} member(s):\n\n{{json(steps.members.result.members)}}"),
      ],
    },
  },

  {
    id: "sn_search_incidents",
    rev: 1,
    label: "Find tickets by description",
    icon: "🔬",
    description:
      "Use when someone describes a problem and wants to know whether it has been reported before, or asks to find tickets about a subject. " +
      "Not for one known ticket number (that is Look up a ticket).",
    definition: {
      inputs: [
        inp("query", "What to look for", "string", { required: true, description: "The words the person used" }),
        inp("open_only", "Open only", "boolean", { required: false, default: true, description: "False when they ask about closed ones too" }),
      ],
      steps: [
        tool("find", "Search incidents", "search_incidents", { query: "{{input.query}}", open_only: "{{input.open_only}}", limit: 15 }),
        ifEmpty("none", "Nothing found", "{{steps.find.result.tickets}}", "empty"),
        reply("say", "{{steps.find.result.count}} ticket(s) matching \"{{input.query}}\":\n\n{{json(steps.find.result.tickets)}}"),
        reply("empty", "Nothing matching \"{{input.query}}\". It may not have been reported yet."),
      ],
    },
  },

  {
    id: "sn_open_tickets_summary",
    rev: 1,
    label: "Summarize the open ticket list",
    icon: "📊",
    description:
      "Use when a manager or lead asks how the queue looks, what the backlog is like, or for an overview of open tickets — a grouped summary rather than a list.",
    definition: {
      inputs: [inp("group", "Group", "string", { required: false, description: "Only if they named a group" })],
      steps: [
        tool("queue", "Read the queue", "group_tickets", { group: "{{input.group}}", limit: 50 }),
        ifEmpty("none", "Nothing open", "{{steps.queue.result.tickets}}", "empty"),
        ai(
          "summary",
          "Summarize the backlog",
          "Summarize this list of open tickets for a support manager: how many there are, how they split by state and by assignee, which ones have been sitting longest, and the two or three that most need attention. Use short lines. Only use what is in the material.",
          { tickets: "{{steps.queue.result.tickets}}" },
          { saveAs: "summary", maxChars: 1500 }
        ),
        reply("say", "{{steps.queue.result.count}} open ticket(s).\n\n{{vars.summary}}"),
        reply("empty", "Nothing open in that queue."),
      ],
    },
  },

  {
    id: "sn_backlog_health",
    rev: 1,
    label: "Backlog health check",
    icon: "🩺",
    description:
      "Use when someone asks how healthy the backlog is, whether the team is keeping up, or what is going stale — combines the open queue with the tickets nobody has touched lately.",
    definition: {
      inputs: [
        inp("group", "Group", "string", { required: false, description: "Only if they named a group" }),
        inp("stale_days", "Stale after (days)", "integer", { required: false, default: 5, min: 1, max: 60, description: "Only if they said how long counts as stale" }),
      ],
      steps: [
        tool("queue", "Read the queue", "group_tickets", { group: "{{input.group}}", limit: 50 }),
        tool("stale", "Find untouched tickets", "stale_tickets", { group: "{{input.group}}", days: "{{default(input.stale_days, 5)}}", limit: 50 }, { onError: "continue" }),
        ai(
          "summary",
          "Write the health check",
          "Write a short backlog health check for a support manager from the two lists. Cover: total open, how many have gone untouched and for how long, where the load sits, and two or three concrete things to do next. Keep it under twelve lines and use only what is in the material.",
          { open_tickets: "{{steps.queue.result.tickets}}", untouched: "{{steps.stale.result.tickets}}" },
          { saveAs: "summary", maxChars: 2000 }
        ),
        reply("say", "{{vars.summary}}"),
      ],
    },
  },

  // ==========================================
  // 승인
  // ==========================================
  {
    id: "sn_my_approvals",
    rev: 1,
    label: "Approvals waiting for me",
    icon: "🗳️",
    description: "Use when someone asks what is waiting for their approval, what they need to sign off, or whether anything needs their decision in ServiceNow.",
    definition: {
      inputs: [],
      steps: [
        tool("list", "Look up my approvals", "my_approvals", { limit: 20 }),
        ifEmpty("none", "Nothing waiting", "{{steps.list.result.approvals}}", "empty"),
        reply("say", "{{steps.list.result.count}} approval(s) waiting on you:\n\n{{json(steps.list.result.approvals)}}\n\nTell me which one to approve or reject."),
        reply("empty", "Nothing is waiting for your approval."),
      ],
    },
  },

  {
    id: "sn_decide_approval",
    rev: 1,
    label: "Approve or reject a request",
    icon: "✔️",
    description:
      "Use when someone says to approve or reject something waiting on them and has named which one. Look up their approvals first if they have not said which.",
    definition: {
      inputs: [
        inp("approval_id", "Approval", "string", { required: true, description: "The approvalId from the approvals list — never make one up" }),
        inp("decision", "Decision", "select", {
          required: true,
          description: "What the person said to do",
          options: [
            { value: "approved", label: "Approve" },
            { value: "rejected", label: "Reject" },
          ],
        }),
        inp("comment", "Comment", "text", { required: false, description: "Their reason, if they gave one" }),
      ],
      steps: [
        ask("check", "Record this decision", [
          { label: "Decision", field: "decision", editable: true },
          { label: "Comment", field: "comment", editable: true },
        ], { note: "This is recorded in ServiceNow against the approval and cannot be taken back here.", confirmLabel: "Record it" }),
        tool("decide", "Record the decision", "decide_approval", { approval_id: "{{input.approval_id}}", decision: "{{input.decision}}", comment: "{{input.comment}}" }),
        reply("say", "Recorded — {{steps.decide.result.decided}} for {{steps.decide.result.record}}."),
      ],
    },
  },

  // ==========================================
  // 자산 · CMDB
  // ==========================================
  {
    id: "sn_my_assets",
    rev: 1,
    label: "What equipment do I have",
    icon: "💻",
    description: "Use when someone asks what devices or equipment are assigned to them, for their laptop's serial number or asset tag, or what IT has on record for them.",
    definition: {
      inputs: [],
      steps: [
        tool("assets", "Look up my assets", "my_assets", {}),
        ifEmpty("none", "Nothing on record", "{{steps.assets.result.assets}}", "empty"),
        reply("say", "IT has this on record for you:\n\n{{json(steps.assets.result.assets)}}"),
        reply("empty", "Nothing is recorded against your name. If you have company equipment, ask IT to register it."),
      ],
    },
  },

  {
    id: "sn_asset_warranty",
    rev: 1,
    label: "Warranty and refresh dates for a device",
    icon: "🛡️",
    description:
      "Use when someone asks whether a device is still under warranty, when it is due for replacement, or when it was bought. They can give an asset tag, a serial number or the device name.",
    definition: {
      inputs: [inp("asset", "Device", "string", { required: true, description: "Asset tag, serial number or name as the person said it" })],
      steps: [
        tool("asset", "Look up the device", "asset_details", { asset: "{{input.asset}}" }),
        reply(
          "say",
          "{{steps.asset.result.assets[0].name}} (tag {{steps.asset.result.assets[0].assetTag}})\nStatus: {{steps.asset.result.assets[0].status}}\nWarranty ends: {{default(steps.asset.result.assets[0].warrantyExpires, \"not recorded\")}}\nDue for refresh: {{default(steps.asset.result.assets[0].dueIn, \"not recorded\")}}\nBought: {{default(steps.asset.result.assets[0].purchased, \"not recorded\")}}"
        ),
      ],
    },
  },

  {
    id: "sn_assets_due",
    rev: 1,
    label: "Devices coming out of warranty or due for refresh",
    icon: "📅",
    description:
      "Use when an IT asset manager asks which devices are going out of warranty, which are due for replacement, or what needs budgeting for soon.",
    definition: {
      inputs: [
        inp("what", "Which date", "select", {
          required: false,
          default: "warranty",
          description: "Refresh when they ask about replacement, warranty otherwise",
          options: [
            { value: "warranty", label: "Warranty end" },
            { value: "refresh", label: "Refresh due" },
          ],
        }),
        inp("within_days", "Within (days)", "integer", { required: false, default: 60, min: 1, max: 730, description: "Only if they gave a window" }),
      ],
      steps: [
        tool("due", "Look up the devices", "assets_due", { what: "{{default(input.what, \"warranty\")}}", within_days: "{{default(input.within_days, 60)}}", limit: 50 }),
        ifEmpty("none", "Nothing due", "{{steps.due.result.assets}}", "empty"),
        reply("say", "{{steps.due.result.count}} device(s) due within {{steps.due.result.withinDays}} days:\n\n{{json(steps.due.result.assets)}}"),
        reply("empty", "Nothing is due in that window."),
      ],
    },
  },

  {
    id: "sn_notify_refresh_due",
    rev: 1,
    label: "Tell people their laptop is due for refresh (scheduled)",
    icon: "🔔",
    description: "Runs on a schedule. Finds devices due for refresh soon and messages the person each one belongs to. Not something a person asks for in chat.",
    definition: {
      trigger: { mode: "schedule", every: "week", atHour: 9, atMinute: 0, weekday: 1 },
      inputs: [],
      steps: [
        tool("due", "Find devices due for refresh", "assets_due", { what: "refresh", within_days: 30, limit: 50 }),
        ifEmpty("none", "Nothing due", "{{steps.due.result.ownerEmails}}", "quiet"),
        notify(
          "tell",
          "Message each owner",
          "{{steps.due.result.ownerEmails}}",
          "Your company laptop is coming up for replacement in the next 30 days. IT will be in touch to arrange it — reply here if you need it sooner or have a trip coming up.",
          { title: "Your device is due for refresh", maxRecipients: 50 }
        ),
        reply("say", "Told {{steps.tell.result.sent}} person/people about a device due for refresh.", "Done"),
        reply("quiet", "No devices are due for refresh in the next 30 days.", "Nothing to send"),
      ],
    },
  },

  {
    id: "sn_lookup_ci",
    rev: 1,
    label: "Look up a configuration item",
    icon: "🗄️",
    description:
      "Use when someone asks about a server, service, application or other CMDB item — who supports it, whether it is in service, where it is.",
    definition: {
      inputs: [
        inp("query", "What to look for", "string", { required: true, description: "The name the person used" }),
        inp("ci_class", "CMDB class", "string", { required: false, description: "Only if they said what kind, e.g. cmdb_ci_server" }),
      ],
      steps: [
        tool("ci", "Search the CMDB", "lookup_ci", { query: "{{input.query}}", ci_class: "{{input.ci_class}}", limit: 10 }),
        ifEmpty("none", "Nothing found", "{{steps.ci.result.items}}", "empty"),
        reply("say", "{{steps.ci.result.count}} item(s) matching \"{{input.query}}\":\n\n{{json(steps.ci.result.items)}}"),
        reply("empty", "Nothing in the CMDB matches \"{{input.query}}\"."),
      ],
    },
  },

  {
    id: "sn_update_asset_owner",
    rev: 1,
    label: "Change who a device belongs to",
    icon: "🔁",
    description: "Use when an IT asset manager says a device has moved to someone else and gives the asset tag and the new owner's email.",
    definition: {
      inputs: [
        inp("asset_tag", "Asset tag", "string", { required: true, description: "Asset tag or serial number as given" }),
        inp("owner_email", "New owner", "string", { required: true, description: "The new owner's work email" }),
      ],
      steps: [
        tool("asset", "Read the device", "asset_details", { asset: "{{input.asset_tag}}" }, { onError: "continue" }),
        ask("check", "Reassign this device", [
          { label: "Device", value: "{{default(steps.asset.result.assets[0].name, input.asset_tag)}}" },
          { label: "Currently", value: "{{default(steps.asset.result.assets[0].assignedTo, \"nobody\")}}" },
          { label: "New owner", field: "owner_email", editable: true },
        ], { confirmLabel: "Reassign it" }),
        tool("update", "Change the owner", "update_asset_owner", { asset_tag: "{{input.asset_tag}}", owner_email: "{{input.owner_email}}" }),
        reply("say", "{{steps.update.result.assetTag}} now belongs to {{steps.update.result.owner}}. {{steps.update.result.url}}"),
      ],
    },
  },

  {
    id: "sn_retire_asset",
    rev: 1,
    label: "Retire a device",
    icon: "🗑️",
    description: "Use when an IT asset manager says a device is being disposed of, scrapped or taken out of service for good.",
    definition: {
      inputs: [
        inp("asset_tag", "Asset tag", "string", { required: true, description: "Asset tag or serial number as given" }),
        inp("reason", "Reason", "text", { required: false, description: "Why it is being retired, if they said" }),
      ],
      steps: [
        tool("asset", "Read the device", "asset_details", { asset: "{{input.asset_tag}}" }, { onError: "continue" }),
        ask("check", "Retire this device", [
          { label: "Device", value: "{{default(steps.asset.result.assets[0].name, input.asset_tag)}}" },
          { label: "Assigned to", value: "{{default(steps.asset.result.assets[0].assignedTo, \"nobody\")}}" },
          { label: "Reason", field: "reason", editable: true },
        ], { note: "The asset is marked retired and disposed in ServiceNow.", confirmLabel: "Retire it" }),
        tool("retire", "Retire it", "retire_asset", { asset_tag: "{{input.asset_tag}}", reason: "{{input.reason}}" }),
        reply("say", "{{steps.retire.result.assetTag}} is now marked retired. {{steps.retire.result.url}}"),
      ],
    },
  },

  // ==========================================
  // 변경 · 문제
  // ==========================================
  {
    id: "sn_lookup_change",
    rev: 1,
    label: "Look up a change request",
    icon: "🔧",
    description: "Use when someone names a change number or asks about a specific change — its state, risk, window and who owns it.",
    definition: {
      inputs: [inp("number", "Change number", "string", { required: true, description: "e.g. CHG0030001 — as the person said it" })],
      steps: [
        tool("chg", "Look up the change", "search_changes", { number: "{{input.number}}", limit: 1 }),
        ifEmpty("none", "Not found", "{{steps.chg.result.changes}}", "empty"),
        reply(
          "say",
          "{{steps.chg.result.changes[0].number}} — {{steps.chg.result.changes[0].title}}\nState: {{steps.chg.result.changes[0].state}} · Risk: {{steps.chg.result.changes[0].risk}} · Type: {{steps.chg.result.changes[0].type}}\nWindow: {{default(steps.chg.result.changes[0].plannedStart, \"not set\")}} → {{default(steps.chg.result.changes[0].plannedEnd, \"not set\")}}\nOwner: {{default(steps.chg.result.changes[0].assignedTo, \"nobody\")}} ({{default(steps.chg.result.changes[0].assignmentGroup, \"no group\")}})\n\n{{steps.chg.result.changes[0].url}}"
        ),
        reply("empty", "No change request with that number."),
      ],
    },
  },

  {
    id: "sn_scheduled_changes",
    rev: 1,
    label: "What changes are coming up",
    icon: "🗓️",
    description:
      "Use when someone asks what is being changed this week, what maintenance is planned, or whether anything is scheduled that might affect them.",
    definition: {
      inputs: [inp("window_days", "Next how many days", "integer", { required: false, default: 7, min: 1, max: 90, description: "Only if they gave a window" })],
      steps: [
        tool("chg", "Look up scheduled changes", "search_changes", { window_days: "{{default(input.window_days, 7)}}", limit: 30 }),
        ifEmpty("none", "Nothing scheduled", "{{steps.chg.result.changes}}", "empty"),
        reply("say", "{{steps.chg.result.count}} change(s) scheduled in the next {{default(input.window_days, 7)}} days:\n\n{{json(steps.chg.result.changes)}}"),
        reply("empty", "Nothing is scheduled in that window."),
      ],
    },
  },

  {
    id: "sn_schedule_change",
    rev: 1,
    label: "Set a change window",
    icon: "⏱️",
    description: "Use when a change manager gives a change number and the window it should run in, and asks to put those dates on it.",
    definition: {
      inputs: [
        inp("number", "Change number", "string", { required: true, description: "e.g. CHG0030001" }),
        inp("start", "Planned start", "string", { required: true, description: "As the person said it, e.g. 2026-03-01 22:00" }),
        inp("end", "Planned end", "string", { required: true, description: "As the person said it" }),
        inp("note", "Work note", "text", { required: false }),
      ],
      steps: [
        tool("chg", "Read the change", "search_changes", { number: "{{input.number}}", limit: 1 }),
        ask("check", "Set this change window", [
          { label: "Change", value: "{{steps.chg.result.changes[0].number}} — {{steps.chg.result.changes[0].title}}" },
          { label: "Start", field: "start", editable: true },
          { label: "End", field: "end", editable: true },
        ], { note: "Check this against any freeze or blackout period before approving.", confirmLabel: "Set the window" }),
        tool("set", "Set the window", "schedule_change", { number: "{{input.number}}", start: "{{input.start}}", end: "{{input.end}}", note: "{{input.note}}" }),
        reply("say", "{{steps.set.result.number}} is scheduled {{steps.set.result.start}} → {{steps.set.result.end}}. {{steps.set.result.url}}"),
      ],
    },
  },

  {
    id: "sn_change_from_incident",
    rev: 1,
    label: "Raise a change from an incident",
    icon: "🛠️",
    description:
      "Use when an agent says an incident needs a change to fix it properly and wants the change raised. Not for raising a change on its own without an incident.",
    definition: {
      inputs: [
        inp("incident_number", "Incident", "string", { required: true, description: "e.g. INC0012345" }),
        inp("what_changes", "What will be changed", "text", { required: true, description: "In the agent's own words — do not invent it" }),
        inp("type", "Change type", "select", {
          required: false,
          default: "normal",
          description: "Emergency only when they say it is urgent",
          options: [
            { value: "standard", label: "Standard" },
            { value: "normal", label: "Normal" },
            { value: "emergency", label: "Emergency" },
          ],
        }),
      ],
      steps: [
        tool("inc", "Read the incident", "get_ticket", { number: "{{input.incident_number}}" }),
        ask("check", "Raise a change from this incident", [
          { label: "Incident", value: "{{steps.inc.result.number}} — {{steps.inc.result.title}}" },
          { label: "What will be changed", field: "what_changes", editable: true },
          { label: "Type", field: "type", editable: true },
        ], { note: "A change request is created and a note is left on the incident.", confirmLabel: "Raise the change" }),
        tool("chg", "Raise the change", "create_change_from_incident", {
          incident_number: "{{input.incident_number}}",
          description: "{{input.what_changes}}",
          type: "{{default(input.type, \"normal\")}}",
        }),
        reply("say", "Raised {{steps.chg.result.number}} from {{steps.chg.result.from}}. {{steps.chg.result.url}}"),
      ],
    },
  },

  {
    id: "sn_problem_from_incident",
    rev: 1,
    label: "Raise a problem from an incident",
    icon: "🧩",
    description:
      "Use when an agent says an incident keeps coming back or has an underlying cause that needs investigating, and wants a problem record raised for it.",
    definition: {
      inputs: [
        inp("incident_number", "Incident", "string", { required: true, description: "e.g. INC0012345" }),
        inp("suspicion", "What is suspected", "text", { required: true, description: "In the agent's own words" }),
      ],
      steps: [
        tool("inc", "Read the incident", "get_ticket", { number: "{{input.incident_number}}" }),
        ask("check", "Raise a problem from this incident", [
          { label: "Incident", value: "{{steps.inc.result.number}} — {{steps.inc.result.title}}" },
          { label: "Suspected cause", field: "suspicion", editable: true },
        ], { note: "A problem record is created and the incident is linked to it.", confirmLabel: "Raise the problem" }),
        tool("prb", "Raise the problem", "create_problem_from_incident", { incident_number: "{{input.incident_number}}", description: "{{input.suspicion}}" }),
        reply("say", "Raised {{steps.prb.result.number}} from {{steps.prb.result.from}}. {{steps.prb.result.url}}"),
      ],
    },
  },

  {
    id: "sn_summarize_problem",
    rev: 1,
    label: "Summarize a problem record",
    icon: "📋",
    description: "Use when someone asks where a problem record stands, what is known about the cause, or how many incidents it is behind.",
    definition: {
      inputs: [inp("number", "Problem number", "string", { required: true, description: "e.g. PRB0040001" })],
      steps: [
        tool("prb", "Read the problem", "get_problem", { number: "{{input.number}}" }),
        ai(
          "summary",
          "Write the summary",
          "Summarize this problem record in at most eight short lines: what it is, what is known about the cause, what the fix is or would be, how many incidents hang off it, and what it is waiting on. Only use what is in the material.",
          { problem: "{{steps.prb.result}}" },
          { saveAs: "summary", maxChars: 1500 }
        ),
        reply("say", "{{steps.prb.result.number}} — {{steps.prb.result.title}}\n\n{{vars.summary}}\n\n{{steps.prb.result.url}}"),
      ],
    },
  },

  // ==========================================
  // 알림 (스케줄)
  // ==========================================
  {
    id: "sn_nudge_stale_tickets",
    rev: 1,
    label: "Nudge assignees about stale tickets (scheduled)",
    icon: "👋",
    description: "Runs on a schedule. Finds open tickets nobody has touched for days and messages the agents they are assigned to. Not something a person asks for in chat.",
    definition: {
      trigger: { mode: "schedule", every: "weekday", atHour: 10, atMinute: 0 },
      inputs: [],
      steps: [
        tool("stale", "Find untouched tickets", "stale_tickets", { days: 3, mine: false, limit: 100 }),
        ifEmpty("none", "Nothing stale", "{{steps.stale.result.assigneeEmails}}", "quiet"),
        notify(
          "tell",
          "Message the assignees",
          "{{steps.stale.result.assigneeEmails}}",
          "Some of the tickets assigned to you haven't been updated in {{steps.stale.result.days}} days. A short comment on where things stand keeps the requester in the loop — or reassign them if they are not yours to carry.",
          { title: "Tickets waiting on an update", maxRecipients: 50 }
        ),
        reply("say", "Nudged {{steps.tell.result.sent}} assignee(s) about {{steps.stale.result.count}} stale ticket(s).", "Done"),
        reply("quiet", "No stale tickets today.", "Nothing to send"),
      ],
    },
  },
];
