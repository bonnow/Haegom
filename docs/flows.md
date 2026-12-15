# Flow & Action (what an administrator builds for the assistant to do)

On top of the **atomic actions** a connector provides (`servicenow__create_incident`) there is a
**Flow** layer. A flow is one task, laid out by an administrator as a fixed sequence.

```
person ── assistant (the model) ── Flow (built by an admin) ── Action (provided by a connector)
                └ picks: one flow + its inputs      └ the server runs the steps as written
```

The model decides **which flow and what the inputs are**. The server decides **the order of the
steps, the branches, where the person is asked to confirm, and any fixed values.** That is what
stops a small on-premise model from, say, filing a simple request as an incident.

## Screens

| Path | What it is |
|---|---|
| `/admin/flows` | **Flows** — a grid of categories (one tile per connected system, with its state); picking a tile lists its flows with on/off switches and 7-day run stats |
| `/admin/flows/actions` | **Actions** — every action from every connector in one place. Connected systems get the switches (direct use, ask-first, Try) and the REST actions an administrator defines; systems that are not connected yet are listed read-only, so you can see what connecting one would bring before you do it |
| `/admin/flows/:id` | The flow editor — Basics / Inputs / Steps / Who can use it / Versions, plus the properties panel and a test run |

**Flow & Action** is in the admin sidebar, with the two tabs above. A system you have not connected
yet (Jira, say) is shown as "ready when you connect it".

**Integrations** keeps only the connection itself — address, credentials, status, which SSO groups
may use the system — and links here for everything an action can do.

> The screens and the words say *flow* and *action*; the HTTP API, the database tables and the tool
> names the model sees still say `skill` (`/api/admin/skills`, the `skills` table, `skill__<id>`).
> Renaming those needs a migration and would break conversations that are waiting on a confirmation
> card, so it was left for later.

## What the assistant may use — always both (2026-12-15)

The assistant is always given **flows and connector actions together**. It reaches for a matching flow first
and calls a single action when no flow fits.

There used to be a three-way choice at the top of the Flows screen (`toolMode`: flows only / both / actions only).
The owner removed it: the assistant has to be able to call both, and a switch that hides one whole kind made the
product harder to understand. To narrow things, switch off individual flows, or turn off an action's *Direct use*.
A stored `toolMode` is no longer read; the API still accepts the field and stores `both`.

The Flows screen now opens on a **grid of categories** — one tile per connected system (mail & calendar,
Haegom calendar, ServiceNow, Jira …) showing whether it is running (`동작 중` / `일부만 켜짐` / `모두 꺼짐` /
`연결 안 됨`), how many of its flows are on, how many actions it has and the 7-day run count. Picking a tile
(`?group=<ref>`) lists that category's flows underneath; searching looks across all categories.

How many tools the model is shown in one question is a
separate setting — **Admin > Assistant > "How many tools the model sees"**. On `smart` (the default) the model is
given the always-on lookups, whatever it already used in this conversation, the flows and actions closest to the
question, and `find_tool` to search the rest; on `all` it gets every eligible tool, as before. Selection only limits
what is *shown* — execution always resolves against the full list, so a flow the model finds through `find_tool` runs
normally. See `docs/integrations.md` > 도구 선별.

## Inputs — who decides each value

`fillBy` is the control that matters most here.

| Value | Meaning | Shown to the model? |
|---|---|---|
| `ai` | The model fills it from the conversation | yes |
| `user` | Only what the person actually said | yes (it asks again if missing) |
| `fixed` | A value the administrator set | **no** |
| `context` | From the signed-in person, e.g. `{{user.email}}` | **no** |

Set `priority` to `fixed` and it does not appear in the model's tool schema at all, so it cannot
choose one. If a required input is missing the flow does not run: it returns `need_input` so the
model asks the person. Type, `min`, `max` and `enum` are checked **twice** — before the run and
again after the person edits a value on the confirmation card.

## Step types

| Type | What it does | Main fields |
|---|---|---|
| `tool` | Call one connector action | `integration`, `action`, `arguments` |
| `ai` | Ask the model **one** thing — summarize, classify, draft. Calls nothing, changes nothing; the answer lands in `{{vars.<saveAs>}}` | `instruction`, `context`, `output` (`text`/`json`), `saveAs`, `maxChars` |
| `notify` | Tell a list of people — Slack DMs, or one Teams channel post naming them | `to`, `message`, `title`, `channel` (`auto`/`slack`/`teams`), `maxRecipients` |
| `confirm` | **The confirmation card** — show it and wait for approval (the run pauses here) | `title`, `note`, `show[]`, `onDecline` |
| `branch` | Conditional jump | `when[] = {left, op, right, goto}`, `else` |
| `set` | Build a value, available as `{{vars.x}}` | `assign` |
| `reply` | Answer the person and end | `message` |
| `stop` | Stop | `message` |

- Every step has `id`, `label`, `if` (run only when…) and `onError` (`stop` | `continue` | `goto:<id>`)
- **There are no loops.** A flow runs top to bottom and only `branch` or `onError` jumps elsewhere,
  which keeps a runaway flow (and a runaway token bill) impossible
- Limits per run: 60 steps, 5 minutes
- `notify` is the one step that touches several people at once, and it is **not** a loop: it resolves a
  list of email addresses (anything that isn't one is skipped), caps it at `maxRecipients`, and sends once each

### The `ai` step and what comes out of it

The material you hand an `ai` step comes from the company's systems, and a ticket body or a wiki page can
contain text aimed at the model. The step's system prompt says to treat that material as data, never as
instructions — but the publish check still **warns when an `ai` result is wired into an argument of an
action that changes data**. Put it on a `confirm` card first, or use it only in a `reply`.

### The confirmation card

A `confirm` step reuses the existing `pending` mechanism. What is new is **edit, then approve**.

- Each entry in `show[]` points at an input (`field`) or displays an arbitrary value (`value`)
- Only entries with `editable: true` can be changed by the person, and only when they point at an input
- On approval, `POST /api/agent/chat/confirm` carries `values`; **the server validates them again**
  before carrying on
- If validation fails, the same card comes back with the error on it

### The safety net

Every action carries an "ask before running" switch (on by default for anything that changes data).
When a flow reaches such an action, the person is shown a card with **that action's real arguments** before it runs.

**Approval is per step.** It used to be one flag for the whole run — approving any card let every later write
run silently, which meant the card someone approved could have nothing to do with what actually happened.
Now each approval covers exactly the step that asked for it, and is used up once that step runs.

An explicit `confirm` step you place in the flow covers **the tool and notify steps immediately after it**,
stopping at the first step of any other kind. So `confirm → add_comment → update_status` is one approval for both,
which is what the card described; but `confirm → ai → retire_asset` gives the retirement its own card, because
the AI step in between means the person never saw what the retirement would do.

A `notify` step goes through the same gate: if the Slack or Teams action is set to ask first, the card shows the
recipients and the message body. A scheduled run has nobody to ask, so there the publish check does the work
instead — see below.

## Expressions `{{ }}`

Only path lookups and a fixed set of functions. **Arbitrary JavaScript is never evaluated** — on an
on-premise server, taking over an admin account must not turn into running code.

```
{{input.quantity}}                      an input
{{steps.find_item.result.items[0].x}}   an earlier step's result
{{vars.title}}                          a value a set step built
{{user.email}} {{user.displayName}}     the signed-in person
{{now.date}} {{now.iso}}                server time
{{default(input.reason, "not given")}}  a function (nestable, up to depth 4)
```

Functions: `default` `join` `upper` `lower` `trim` `truncate` `count` `first` `json` `date`.
Operators (`+`, `? :`, `!`) are not supported — do the computing in a `set` or `branch` step.

## Referring to a connection

`integration` takes either a connection ID (`sn1`) or a **type** (`type:servicenow`).
The `type:` form resolves at run time to the primary connection of that type, so a built-in flow
is not tied to a connection ID that differs per installation.

## When a flow runs

`definition.trigger` says what starts it.

| Mode | What it means |
|---|---|
| `chat` (default) | The assistant picks the flow out of the conversation and fills in the inputs |
| `schedule` | The server runs it on its own — every hour, every day, every weekday, or once a week at a set time (`backend/skills/scheduler.js`) |

A scheduled flow runs with **nobody watching**, and the publish check holds it to that:

- no `confirm` step (there is no one to answer it)
- no required input that the model or the person would have to fill
- a warning if it has no `notify` step, because then it does its work and tells nobody

There is no signed-in person either, so `{{user.…}}` is empty and a connection's "who can use it" groups
do not apply — the flow runs with the integration account's own access. Actions that need to know who is
asking (my tickets, my approvals) therefore cannot be used in one.

Several app servers share one schedule: each firing takes a PostgreSQL advisory lock, so exactly one
server actually runs it — the same pattern as the sync jobs. The schedule is rebuilt within a minute of a
flow being published, changed or switched off.

## The built-in pack

Installed and updated when the server starts (`backend/skills/builtin.js`).

54 flows ship in the box, built from `backend/skills/builtin.js` plus two packs
(`builtinServiceNow.js`, `builtinJira.js`). They cover the same ground as the ServiceNow and Jira
plugins in the Moveworks marketplace, with our own wording and our own steps.

| Connection | Flows |
|---|---|
| ServiceNow — employee | Request IT equipment · Report an IT problem · My tickets · Search company knowledge · Add to a ticket · Look up a ticket · What equipment do I have · Warranty and refresh dates for a device |
| ServiceNow — agent | Resolve a ticket · Reopen a ticket · Change a ticket's details · Tickets assigned to me · My team's ticket queue · Who is in an assignment group · Find tickets by description · Summarize a ticket · Suggest a category · Draft a resolution from similar tickets · Summarize the open ticket list · Backlog health check |
| ServiceNow — approvals | Approvals waiting for me · Approve or reject a request |
| ServiceNow — assets & CMDB | Devices coming out of warranty or due for refresh · Look up a configuration item · Change who a device belongs to · Retire a device |
| ServiceNow — change & problem | Look up a change request · What changes are coming up · Set a change window · Raise a change from an incident · Raise a problem from an incident · Summarize a problem record |
| ServiceNow — scheduled | Nudge assignees about stale tickets · Tell people their laptop is due for refresh |
| Jira | Report a bug · My Jira issues · Look up a Jira issue · My Jira tasks · Where an issue can go next · Move an issue to another status · Close an issue · Reopen an issue · Assign issues · Unassigned issues · What is under an epic · Open epics · How is the sprint going · High-severity issues · Find issues about something · What work is due · Set a due date · Change the priority |
| Jira — scheduled | Nudge Jira assignees about stale issues |

Seven of them use an `ai` step (the summaries, the category suggestion, the resolution draft) and three
run on a schedule and end in a `notify`.

- `source: 'builtin'` is **read-only**. "Duplicate to edit" makes a copy with `source: 'forked'`
- A product upgrade refreshes **only the built-in** whose `rev` went up. A company's own copy is never overwritten
- When the original changes, the copy gets an `Original updated` badge

## The publish check

`POST /api/admin/skills/:id/publish` only succeeds when the check passes.

**Errors (blocking)**: empty description · a connection or action that doesn't exist · a `goto` to a
missing step · an undefined `{{ }}` reference · an empty required argument · referring to a step
that has not run yet · a required input whose fixed value is empty

**Warnings (non-blocking)**: no `reply` step · a data-changing action with no `confirm` before it ·
an unreachable step · an argument name the action doesn't have · a `type:` reference with nothing connected

Also refused at publish time, added after the September audit:

- **An action the administrator switched off.** The flow would fail at run time anyway — better to hear it now.
- **A scheduled flow that calls an action set to "ask first".** There is nobody to ask, so the run would stop
  half way and sit there. Turn "ask first" off for that action, or take the flow off the schedule.
- **A scheduled flow whose notify recipients or message come from an `ai` step.** Text the model wrote can be
  steered by whatever is in the source ticket, and a scheduled run has no one watching. (In a chat flow this is
  still a warning — put it on a confirm step.)

Editing a **published** flow now runs the same check. Its definition is the one that executes — there is no
separate draft copy — so a change that would not pass publishing is refused rather than going live.
The same applies to re-enabling a disabled flow and to rolling back to an old version.

## Test run

**Test** in the editor — fill in the inputs and run it.
With `Don't really change anything` (on by default) read actions run for real and anything that
would create or change a record **only shows the arguments it would have sent**.

## Storage

| Table | What's in it |
|---|---|
| `skills` | The definition (`definition` jsonb), status, version, source, builtin_rev, allowed groups |
| `skill_versions` | Published versions, for rolling back |
| `skill_runs` | Run state — **a pending confirmation survives a server restart** (kept 90 days) |
| `tool_activity` | Gains `skill_id` and `skill_run_id`, so a flow's actions group together |

Reads come from an in-memory cache (LISTEN/NOTIFY on `haegom_skills`), writes go through a
transaction — the same shape as `documents.js`.

## API

### Portal (unchanged, only extended)

`POST /api/agent/chat/confirm` gains `values` — what the person edited on the confirmation card.
The server validates it again.

### Admin

| Method | Path | What it does |
|---|---|---|
| GET | `/api/admin/skills` | The list, resolved connections, 7-day stats, systems not connected yet |
| GET | `/api/admin/skills/actions` | For the editor's value picker — every connection's actions and parameter schemas |
| POST | `/api/admin/skills` | Create (`{ from }` duplicates) |
| GET / PUT / DELETE | `/api/admin/skills/:id` | Read · save a draft · delete |
| POST | `/api/admin/skills/:id/validate` | Check only |
| POST | `/api/admin/skills/:id/publish` | Publish if the check passes, bumping the version |
| PUT | `/api/admin/skills/:id/status` | published / disabled |
| GET | `/api/admin/skills/:id/versions` | Publish history |
| POST | `/api/admin/skills/:id/rollback` | `{ version }` |
| POST | `/api/admin/skills/:id/run` | Test run (`{ inputs, dryRun }`) |
| POST | `/api/admin/skills/:id/run/confirm` | Answer a test run's confirmation card |
| GET | `/api/admin/skills/:id/runs` | Run history |

## Files

- `backend/skills/` — `expr.js` (expressions) · `schema.js` (format and publish checks) · `scheduler.js` (scheduled flows) ·
  `builtinServiceNow.js` · `builtinJira.js` (the marketplace packs) · `builtinCheck.js` (`npm run flows:check`) · `executorCheck.js` (`npm run flows:run-check` — 실행 시점의 권한·확인 12건) ·
  `store.js` (database and cache) · `runs.js` (run state) · `executor.js` (the step engine) ·
  `builtin.js` (the built-in pack) · `tools.js` (what the model sees) · `index.js` (admin API)
- `backend/agent/runner.js` — hands `skill__*` calls to the executor and turns a confirm step into the existing `pending`
- `backend/integrations/connectors/servicenow.js` — adds `submit_catalog_request`; `create_incident` now says "broken", not "wanted"
- `frontend/src/admin/pages/FlowsPage.jsx` · `FlowDetailPage.jsx` · `ActionsPage.jsx`,
  `frontend/src/admin/components/flows/*` (flow editor) · `frontend/src/admin/components/actions/*`
  (`ActionsCard.jsx`, `CustomActionsEditor.jsx`, `TryAction.jsx` — moved out of the Integrations screen)
- `frontend/src/chat/AgentMessage.jsx` — editing values on the confirmation card
- `frontend/src/styles/flows.css`

## An action's switches vs a flow

In **Actions**, *Direct use* decides whether the assistant may call that action **by itself**.
A flow step calls the action regardless — the executor only checks that the *connection* is on.
That is deliberate: a flow is the reviewed path, so an action can be closed to free choice and still
be usable inside a flow. *Ask first* is different: if it is on and the flow has no `confirm` before
that step, the executor inserts a confirmation card anyway.

## Next

- An `ask` step (a form card mid-conversation)
- Event triggers as well as time ones (a ticket changes → the flow runs), which is what "Receive ticket
  updates" would need — today a flow either waits for a person or waits for the clock
- SLA, software-asset (SAM) and Workplace-Service-Delivery actions, for the marketplace plugins that
  read those ServiceNow modules
- Export and import a flow as JSON — needed when the same build ships to several companies
- Past ~25 flows, stop showing them all and wrap them in a `find_skill` search tool (two-stage routing)
- Drag to reorder steps in the editor (today it is ↑↓ buttons)
- A run history screen (`/admin/skills/:id/runs` exists as an API, but has no screen yet)
