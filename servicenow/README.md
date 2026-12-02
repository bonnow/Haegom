# Haegom helper for ServiceNow

A small Scripted REST API you install into the customer's ServiceNow instance so that Haegom
can act **as the employee** instead of as the integration account:

- **reads** run with that person's own ACLs, knowledge-base user criteria and domain separation
  (`/query` — see `docs/permissions.md`)
- **comments** are attributed to that person rather than to the integration account (`/comment`)

Without it, a comment shows up as *User Integration* and Haegom appends
`— Kim (via Haegom)` to the text. With it, the activity stream shows Kim.

Haegom works either way: if the helper is not configured, or stops answering, the connector
silently falls back to the suffix. Nothing breaks.

## Why an instance-side script is needed

`sys_created_by` is an audit field — ServiceNow stamps it from the authenticated session and
the Table API will not let you set it. The only supported way around it is a server-side
script calling `autoSysFields(false)`, and doing that through the Table API would mean giving
the integration account the **admin** role.

Putting that one operation inside a Scripted REST resource keeps the admin-level work on the
instance side, so the integration account still only needs its normal ITIL-level roles.
This is the same shape as the update sets other assistant vendors ship.

## What gets installed

| Resource | Method / path | What it does |
|---|---|---|
| Ping | `GET /ping` | Reports that the helper is installed and what it can do. Used by the connection test. |
| Comment | `POST /comment` | Adds a comment or work note to a ticket, attributed to the employee. |
| Query | `POST /query` | Read-only lookup run **as the employee**, so ServiceNow decides what they may see. |

Three script files sit next to this README: `ping.resource.js`, `comment.resource.js` and `query.resource.js`.

## Reading as the employee (`/query`)

Without this, Haegom reads everything with the integration account and filters the rows in its own
code — so the integration account's roles become the ceiling and a knowledge base locked with user
criteria would still show through. With it, the platform answers the question
*"what may this person see?"* itself.

`GlideImpersonate` makes the session that person; `GlideRecordSecure` evaluates every read against
their ACLs. Both are needed — a plain `GlideRecord` inside a Scripted REST resource reads past ACLs.

The resource **never writes**. Writes keep going through the Table API with the integration account,
where they are already audited.

**Roles.** The integration account needs `impersonator` for this (or `admin`, which we do not
recommend). That is a powerful role, so every call is written to the instance log with who asked and
who it read as. It is not an escalation — ServiceNow still refuses anything the person could not read
themselves — but treat it as a privileged component.

If you would rather not grant `impersonator`, leave the connection on **Integration account** in
Haegom and be aware that source permissions are not enforced (Haegom says so on that screen).

## Install (about 10 minutes)

1. Sign in to ServiceNow as an administrator.
2. **System Web Services > Scripted REST APIs > New**
   - **Name**: `Haegom Agent`
   - **API ID**: `haegom`
   - Save. The form now shows the **Base API path**, something like
     `/api/<your-namespace>/haegom` — **copy it**, Haegom needs it.
3. On the **Resources** related list, click **New**:
   - **Name**: `ping`, **HTTP method**: `GET`, **Relative path**: `/ping`
   - Paste the contents of `ping.resource.js` into **Script**. Save.
4. **New** again:
   - **Name**: `comment`, **HTTP method**: `POST`, **Relative path**: `/comment`
   - Paste the contents of `comment.resource.js` into **Script**. Save.
5. **New** again (only if you want reads to respect each person's permissions):
   - **Name**: `query`, **HTTP method**: `POST`, **Relative path**: `/query`
   - Paste the contents of `query.resource.js` into **Script**. Save.
   - Give the integration account the **impersonator** role.
   - In Haegom: **Integrations > your ServiceNow connection > Whose permissions** → *On behalf of the
     person*. **Test connection** should no longer warn about `/query`.

> **Upgrading from an earlier install?** Re-paste `ping.resource.js` as well. The first version
> (v1.0.0) does not report whether reading as each person is possible, so Haegom cannot tell you what
> is missing. Test connection says `helper installed (v1.0.0)` when you are on the old one.

> **If Test connection says `Requested URI does not represent any resource`**, the `/query` resource
> is not there — ServiceNow answers a missing Scripted REST resource with **400**, not 404. Add it
> as above. Until then, with *On behalf of the person* selected, **every read fails**: queues, ticket
> details, group membership. Switch back to *Integration account* if you need it working right now.
6. On each resource, under **Security**, leave *Requires authentication* ticked.
   Set **Required roles** to the role your integration account already has (for example
   `itil`), so no other account can call it.
7. In Haegom: **Admin > Integrations > your ServiceNow connection**, paste the base API path
   into **Haegom helper API path**, then **Test connection**. It should say
   `helper installed`.

## Security

The comment resource refuses to attribute a comment to just anyone. The person named in
`on_behalf_of` must already be the **caller**, **requested_for** or **opened_by** of that
exact ticket, and must be active. Anything else returns `403 not_their_ticket` and is logged.

So even if the Haegom server were compromised, it could not post as an arbitrary employee —
only as the person whose ticket it already is.

Every call is logged to the system log with a `[Haegom]` prefix: which ticket, which employee,
and which account asked.

## What to know before you turn it on

- **Notifications.** By default the helper writes the journal entry directly, which means
  ServiceNow's "Comments added" notification does **not** fire for the assignee. If your
  process depends on that email, see *Full fidelity* below.
- **The ticket's Updated time** is refreshed by the helper so list views and SLAs still see
  the activity.
- **Nothing else changes.** The helper only writes journal entries; it cannot change state,
  assignment or any other field.

### Full fidelity (optional)

If you would rather have ServiceNow write the comment exactly as the employee would have —
notifications and all — open `comment.resource.js` and set:

```js
var ALLOW_IMPERSONATE = true;
```

This requires the integration account to hold the **admin** role, and each comment leaves an
impersonation record in the audit log. Most customers should leave it `false`; the helper
falls back to the direct write automatically if impersonation is not permitted.

## Verifying it works

The comment resource re-reads what it just wrote and tells you the truth about it:

```json
{ "ok": true, "attributed_to": "bon", "attribution_worked": true, "mode": "journal" }
```

If `attribution_worked` is `false`, the instance rejected the override. Haegom notices this and
goes back to appending the name to the comment text — you will see the ticket comment carry
`— Kim (via Haegom)` again. Check the system log for the `[Haegom]` warning, which names the
account the comment was stored under.

## Uninstalling

Delete the `Haegom Agent` Scripted REST API and clear the helper path in the Haegom connection.
Comments go back to the suffix form. No data is left behind.
