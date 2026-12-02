// =====================================================================
// Haegom helper — Scripted REST resource:  POST /query
//
// Runs a read-only lookup AS THE PERSON WHO ASKED, so ServiceNow's own
// ACLs, knowledge-base user criteria and domain separation decide what
// comes back — not the integration account's roles and not Haegom's code.
//
// Two things together do the work:
//   GlideImpersonate  — the session becomes that person
//   GlideRecordSecure — reads are evaluated against that person's ACLs
// Either one alone is not enough: a plain GlideRecord inside a Scripted
// REST resource still reads past ACLs.
//
// This resource NEVER writes. Writes keep going through the Table API
// with the integration account, where they are already audited.
//
// SECURITY: this can read as any active user, so it must stay behind
// "Requires authentication" + the integration account's role. That is not
// an escalation — the platform still refuses anything that person could
// not read themselves — but it is why every call is logged below.
//
// Paste this as the script of a Scripted REST resource. ES5 only.
// =====================================================================
(function process(request, response) {
    var MAX_LIMIT = 200;
    var MAX_FIELDS = 40;

    function fail(status, code, message) {
        response.setStatus(status);
        response.setBody({ ok: false, error: code, message: message });
    }

    var body = (request.body && request.body.data) || {};
    var onBehalfOf = String(body.on_behalf_of || '').trim();
    var tableName = String(body.table || '').trim();
    var encoded = String(body.query || '');
    var fieldList = String(body.fields || '').split(',');
    var limit = parseInt(body.limit, 10);
    var displayValue = body.display_value === false ? false : true;

    if (!onBehalfOf || !tableName) {
        return fail(400, 'bad_request', 'on_behalf_of and table are both required.');
    }
    if (!/^[a-z0-9_]+$/.test(tableName)) {
        return fail(400, 'bad_table', 'That is not a table name.');
    }
    if (!gs.tableExists(tableName)) {
        return fail(404, 'no_such_table', tableName + ' does not exist on this instance.');
    }
    if (!(limit > 0)) limit = 20;
    if (limit > MAX_LIMIT) limit = MAX_LIMIT;

    var fields = [];
    for (var f = 0; f < fieldList.length && fields.length < MAX_FIELDS; f++) {
        var name = fieldList[f].replace(/^\s+|\s+$/g, '');
        if (name && /^[a-z0-9_.]+$/.test(name)) fields.push(name);
    }

    // ---------- find the person ----------
    var user = new GlideRecord('sys_user');
    if (/^[0-9a-f]{32}$/i.test(onBehalfOf)) {
        if (!user.get(onBehalfOf)) return fail(404, 'user_not_found', 'No such user.');
    } else {
        user.addQuery('user_name', onBehalfOf).addOrCondition('email', onBehalfOf);
        user.addQuery('active', true);
        user.setLimit(1);
        user.query();
        if (!user.next()) return fail(404, 'user_not_found', 'No active user matches ' + onBehalfOf + '.');
    }
    if (!user.active) return fail(403, 'user_inactive', 'That user is not active.');

    var userId = user.getUniqueValue();
    var userName = user.user_name.toString();

    if (typeof GlideImpersonate === 'undefined') {
        return fail(501, 'impersonate_unavailable',
            'This instance does not expose GlideImpersonate, so Haegom cannot read as each person here.');
    }

    // ---------- read as that person ----------
    var impersonate = new GlideImpersonate();
    var original = gs.getUserID();
    var rows = [];
    var truncated = false;

    try {
        impersonate.impersonate(userId);

        // GlideRecordSecure: 이 사람의 ACL 로 평가된다. 못 읽는 행·필드는 애초에 나오지 않는다
        var gr = new GlideRecordSecure(tableName);
        if (!gr.isValid()) return fail(404, 'no_such_table', tableName + ' is not readable.');
        if (encoded) gr.addEncodedQuery(encoded);
        gr.setLimit(limit + 1);
        gr.query();

        while (gr.next()) {
            if (rows.length >= limit) { truncated = true; break; }
            var row = {};
            if (fields.length) {
                for (var i = 0; i < fields.length; i++) {
                    var key = fields[i];
                    // canRead() 가 false 인 필드는 비워 둔다 (필드 수준 ACL)
                    var element = gr.getElement(key);
                    if (element && element.canRead && !element.canRead()) { row[key] = ''; continue; }
                    row[key] = displayValue ? gr.getDisplayValue(key) : gr.getValue(key);
                }
            } else {
                row.sys_id = gr.getUniqueValue();
            }
            if (!row.sys_id) row.sys_id = gr.getUniqueValue();
            rows.push(row);
        }
    } catch (err) {
        gs.error('[Haegom] query as ' + userName + ' on ' + tableName + ' failed: ' + err);
        return fail(500, 'query_failed', 'The lookup could not be completed.');
    } finally {
        try { impersonate.impersonate(original); } catch (e) { /* leave the session as it is */ }
    }

    gs.info('[Haegom] read ' + rows.length + ' row(s) of ' + tableName + ' as ' + userName +
            ' (asked by ' + gs.getUserName() + ')');

    response.setStatus(200);
    response.setBody({
        ok: true,
        table: tableName,
        as: userName,
        count: rows.length,
        truncated: truncated,
        result: rows
    });
})(request, response);
