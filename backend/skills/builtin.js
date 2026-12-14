// ==========================================
// The built-in skill pack
//   Installed and updated when the server starts. source = 'builtin', so an administrator
//   cannot edit one directly — "Duplicate to edit" makes a copy with source = 'forked'
//   (a product upgrade never overwrites the company's own copy).
//   Raise rev to ship an update; only the built-in side is refreshed on the next start.
//
//   Connections are referenced by TYPE ("type:servicenow") because the connection ID
//   differs from one installation to the next.
// ==========================================

const servicenowPack = require("./builtinServiceNow");
const jiraPack = require("./builtinJira");
const officePack = require("./builtinOffice");

const SKILLS = [
  // ---------- 일반 업무 (메일 · 일정) — 어느 사무실에나 있는 일 ----------
  ...officePack,

  // ---------- ServiceNow ----------
  {
    id: "request_hardware",
    rev: 2,
    label: "Request IT equipment",
    icon: "🖥️",
    description:
      "Use this when someone asks to GET something new — a monitor, keyboard, laptop, dock, software, an account or access. " +
      "Do not use it when something they already have is broken (that is Report an IT problem).",
    definition: {
      inputs: [
        { key: "item", label: "Item", type: "string", required: true, fillBy: "ai", description: "What they are asking for, e.g. 27-inch monitor" },
        { key: "quantity", label: "Quantity", type: "integer", required: false, fillBy: "ai", default: 1, min: 1, max: 10 },
        { key: "reason", label: "Reason", type: "text", required: true, fillBy: "ai", description: "What it is for — in the person's own words, do not invent one" },
      ],
      steps: [
        {
          id: "find_item",
          type: "tool",
          label: "Find the item in the catalog",
          integration: "type:servicenow",
          action: "search_catalog",
          arguments: { query: "{{input.item}}", limit: 5 },
          onError: "stop",
        },
        {
          id: "check_found",
          type: "branch",
          label: "If nothing matched",
          when: [{ left: "{{steps.find_item.result.items}}", op: "empty", goto: "no_item" }],
        },
        {
          id: "ask_user",
          type: "confirm",
          label: "Ask the person to confirm",
          title: "Submit this catalog request",
          note: "Approving submits exactly what is shown here to ServiceNow.",
          confirmLabel: "Request it",
          onDecline: "ask",
          show: [
            { label: "Item", value: "{{steps.find_item.result.items[0].name}}" },
            { label: "Quantity", field: "quantity", editable: true },
            { label: "Reason", field: "reason", editable: true },
          ],
        },
        {
          id: "submit",
          type: "tool",
          label: "Submit the catalog request",
          integration: "type:servicenow",
          action: "submit_catalog_request",
          arguments: {
            item_id: "{{steps.find_item.result.items[0].sysId}}",
            quantity: "{{default(input.quantity, 1)}}",
            comments: "{{input.reason}}",
          },
          onError: "stop",
        },
        {
          id: "done",
          type: "reply",
          label: "Tell the person",
          message: "Requested {{default(input.quantity, 1)}} × {{steps.find_item.result.items[0].name}}. The request number is {{steps.submit.result.number}}.",
        },
        {
          id: "no_item",
          type: "reply",
          label: "Nothing in the catalog",
          message:
            "I couldn't find \"{{input.item}}\" in the service catalog, so I have not raised anything. Try a different name for it, or contact the IT service desk.",
        },
      ],
    },
  },

  {
    id: "report_it_issue",
    rev: 2,
    label: "Report an IT problem",
    icon: "🚨",
    description:
      "Use this when something that used to work is broken, failing or unreachable, and raise an incident for it. " +
      "Do not use it to ask for new equipment, accounts or access.",
    definition: {
      inputs: [
        { key: "summary", label: "What is wrong", type: "string", required: true, fillBy: "ai", description: "The symptom in the person's own words — do not invent one" },
        { key: "details", label: "Details", type: "text", required: false, fillBy: "ai", description: "Since when, any error message, what they already tried" },
        {
          key: "urgency",
          label: "Urgency",
          type: "select",
          required: false,
          fillBy: "ai",
          default: "3",
          description: "Only raise this when the person says it is urgent or that they cannot work at all",
          options: [
            { value: "1", label: "1 — High (work stopped)" },
            { value: "2", label: "2 — Medium" },
            { value: "3", label: "3 — Low" },
          ],
        },
      ],
      steps: [
        {
          id: "ask_user",
          type: "confirm",
          label: "Ask the person to confirm",
          title: "Raise this incident",
          confirmLabel: "Report it",
          onDecline: "ask",
          show: [
            { label: "Problem", field: "summary", editable: true },
            { label: "Details", field: "details", editable: true },
            { label: "Urgency", field: "urgency", editable: true },
          ],
        },
        {
          id: "create",
          type: "tool",
          label: "Create the incident",
          integration: "type:servicenow",
          action: "create_incident",
          arguments: {
            short_description: "{{input.summary}}",
            description: "{{default(input.details, input.summary)}}",
            urgency: "{{default(input.urgency, \"3\")}}",
          },
          onError: "stop",
        },
        {
          id: "done",
          type: "reply",
          label: "Tell the person",
          message: "Raised as {{steps.create.result.number}}. You can follow it with that ticket number.",
        },
      ],
    },
  },

  {
    id: "my_tickets",
    rev: 2,
    label: "My tickets",
    icon: "📋",
    description: "Show the state of the ServiceNow tickets — incidents and requests — the person raised themselves.",
    definition: {
      inputs: [
        {
          key: "status",
          label: "Which ones",
          type: "select",
          required: false,
          fillBy: "ai",
          default: "open",
          options: [
            { value: "open", label: "Still open" },
            { value: "closed", label: "Closed" },
            { value: "all", label: "All" },
          ],
        },
      ],
      steps: [
        {
          id: "lookup",
          type: "tool",
          label: "Look up their tickets",
          integration: "type:servicenow",
          action: "my_tickets",
          arguments: { status: "{{default(input.status, \"open\")}}", limit: 10 },
        },
        {
          id: "none",
          type: "branch",
          label: "If there are none",
          when: [{ left: "{{steps.lookup.result.tickets}}", op: "empty", goto: "empty_reply" }],
        },
        {
          id: "done",
          type: "reply",
          label: "Show the list",
          message: "Found {{count(steps.lookup.result.tickets)}} ticket(s). Lay this out for the person as number, title and state:\n\n{{json(steps.lookup.result.tickets)}}",
        },
        { id: "empty_reply", type: "reply", label: "Nothing found", message: "You have no tickets matching that." },
      ],
    },
  },

  {
    id: "search_knowledge",
    rev: 2,
    label: "Search company knowledge",
    icon: "📚",
    description: "Find company policies, manuals and how-to guides in the knowledge base and answer with the source. Try this first for any question about how something is done here.",
    definition: {
      inputs: [{ key: "query", label: "Search words", type: "string", required: true, fillBy: "ai", description: "What the person wants to know" }],
      steps: [
        {
          id: "search",
          type: "tool",
          label: "Search the knowledge base",
          integration: "type:servicenow",
          action: "search_knowledge",
          arguments: { query: "{{input.query}}", limit: 5 },
        },
        {
          id: "none",
          type: "branch",
          label: "If nothing matched",
          when: [{ left: "{{steps.search.result.articles}}", op: "empty", goto: "empty_reply" }],
        },
        {
          id: "done",
          type: "reply",
          label: "Answer",
          message:
            "Answer the person's question from the articles below and finish with the title and link of the ones you used. Do not add anything that is not in them.\n\n{{json(steps.search.result.articles)}}",
        },
        {
          id: "empty_reply",
          type: "reply",
          label: "Nothing found",
          message: "Nothing in the company knowledge base matches that. Give general guidance instead, and say clearly that the company's own rule should be checked.",
        },
      ],
    },
  },

  {
    id: "comment_on_ticket",
    rev: 2,
    label: "Add to a ticket",
    icon: "💬",
    description: "Add extra information or a nudge as a comment on one of the person's own tickets.",
    definition: {
      inputs: [
        { key: "number", label: "Ticket number", type: "string", required: true, fillBy: "ai", description: "e.g. INC0012345, RITM0010001" },
        { key: "comment", label: "Comment", type: "text", required: true, fillBy: "ai", description: "What the person wants to add" },
      ],
      steps: [
        {
          id: "ask_user",
          type: "confirm",
          label: "Ask the person to confirm",
          title: "Add this comment to {{upper(input.number)}}",
          confirmLabel: "Add the comment",
          show: [
            { label: "Ticket", field: "number", editable: false },
            { label: "Comment", field: "comment", editable: true },
          ],
        },
        {
          id: "comment",
          type: "tool",
          label: "Add the comment",
          integration: "type:servicenow",
          action: "add_comment",
          arguments: { number: "{{input.number}}", comment: "{{input.comment}}" },
        },
        { id: "done", type: "reply", label: "Tell the person", message: "Added your comment to {{upper(input.number)}}." },
      ],
    },
  },

  // ---------- Jira ----------
  {
    id: "report_bug",
    rev: 2,
    label: "Report a bug",
    icon: "🐞",
    description: "Raise a Jira issue for a bug in an internal system or service. Problems with IT equipment or accounts go to Report an IT problem instead.",
    definition: {
      inputs: [
        { key: "project", label: "Project key", type: "string", required: false, fillBy: "ai", description: "e.g. OPS — leave empty if you don't know it" },
        { key: "summary", label: "Title", type: "string", required: true, fillBy: "ai" },
        { key: "steps_to_reproduce", label: "How to reproduce it", type: "text", required: true, fillBy: "ai", description: "What they did and what happened instead" },
      ],
      steps: [
        {
          id: "ask_user",
          type: "confirm",
          label: "Ask the person to confirm",
          title: "Raise this bug in Jira",
          confirmLabel: "Raise it",
          show: [
            { label: "Project", field: "project", editable: true },
            { label: "Title", field: "summary", editable: true },
            { label: "How to reproduce", field: "steps_to_reproduce", editable: true },
          ],
        },
        {
          id: "create",
          type: "tool",
          label: "Create the issue",
          integration: "type:jira",
          action: "create_issue",
          arguments: {
            project: "{{default(input.project, \"\")}}",
            summary: "{{input.summary}}",
            description: "{{input.steps_to_reproduce}}",
            issueType: "Bug",
          },
        },
        { id: "done", type: "reply", label: "Tell the person", message: "Raised as {{steps.create.result.key}}." },
      ],
    },
  },

  {
    id: "my_issues",
    rev: 2,
    label: "My Jira issues",
    icon: "🗂️",
    description: "Show the Jira issues assigned to the person and their state.",
    definition: {
      inputs: [],
      steps: [
        { id: "lookup", type: "tool", label: "Look up their issues", integration: "type:jira", action: "my_issues", arguments: { limit: 20 } },
        {
          id: "done",
          type: "reply",
          label: "Show the list",
          message: "Lay the issues below out for the person as key, title and state:\n\n{{json(steps.lookup.result)}}",
        },
      ],
    },
  },

  // 마켓플레이스에 맞춘 추가 팩 (파일이 길어지지 않게 따로 뒀다)
  ...servicenowPack,
  ...jiraPack,
];

/** How many built-in skills each connector type has — used to show systems that aren't connected yet */
function countsByType() {
  const counts = {};
  for (const skill of SKILLS) {
    const types = new Set();
    for (const step of skill.definition.steps) {
      if (step.type === "tool" && /^(type|kind):/.test(String(step.integration))) types.add(String(step.integration).slice(5));
    }
    for (const type of types) counts[type] = (counts[type] || 0) + 1;
  }
  return counts;
}

module.exports = { SKILLS, countsByType };
