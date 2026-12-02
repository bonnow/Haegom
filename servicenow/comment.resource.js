// =====================================================================
// Haegom helper — Scripted REST resource:  POST /comment
//
// Adds a journal entry (Additional comments / Work notes) to a ticket and
// attributes it to the EMPLOYEE who asked, not to the integration account.
//
// ServiceNow stamps sys_created_by from the authenticated session, so the
// only way to attribute a comment to someone else is to write the journal
// entry from a server-side script with autoSysFields(false). That is what
// this resource does — which is why the integration account itself never
// needs the admin role.
//
// SECURITY: the caller may only attribute a comment to a person who is
// already the caller / requested_for / opened_by of that very ticket.
// A compromised Haegom server therefore cannot post as an arbitrary user.
//
// Paste this as the script of a Scripted REST resource. ES5 only.
// =====================================================================
(function process(request, response) {
    var MAX_COMMENT = 4000;

    // Set to true only if the integration account has the admin role AND you
    // prefer full fidelity (assignment notifications fire as they normally would).
    // Leave false for the least-privilege setup.
    var ALLOW_IMPERSONATE = false;

    var TABLE_BY_PREFIX = {
        INC: 'incident',
        RITM: 'sc_req_item',
        REQ: 'sc_request',
        SCTASK: 'sc_task',
        CHG: 'change_request',
        PRB: 'problem'
    };

    // Fields that mark a person as "this ticket is theirs"
    var OWNER_FIELDS = ['caller_id', 'requested_for', 'opened_by', 'request.requested_for'];

    function fail(status, code, message) {
        response.setStatus(status);
        response.setBody({ ok: false, error: code, message: message });
    }

    var body = (request.body && request.body.data) || {};
    var number = String(body.number || '').trim().toUpperCase();
    var text = String(body.comment || '');
    var onBehalfOf = String(body.on_behalf_of || '').trim();
    var field = body.type === 'work_notes' ? 'work_notes' : 'comments';

    // ---------- validate the request ----------
    if (!number || !text || !onBehalfOf) {
        return fail(400, 'bad_request', 'number, comment and on_behalf_of are all required.');
    }
    if (text.length > MAX_COMMENT) text = text.substring(0, MAX_COMMENT);

    var prefix = number.replace(/[0-9]+$/, '');
    var tableName = TABLE_BY_PREFIX[prefix];
    if (!tableName) {
        return fail(400, 'bad_number', number + ' is not a ticket number this helper handles.');
    }

    // ---------- find the ticket ----------
    var ticket = new GlideRecord(tableName);
    ticket.addQuery('number', number);
    ticket.setLimit(1);
    ticket.query();
    if (!ticket.next()) {
        return fail(404, 'ticket_not_found', 'Ticket ' + number + ' was not found.');
    }

    // ---------- find the person ----------
    var user = new GlideRecord('sys_user');
    var byId = /^[0-9a-f]{32}$/i.test(onBehalfOf);
    if (byId) {
        if (!user.get(onBehalfOf)) return fail(404, 'user_not_found', 'No such user.');
    } else {
        user.addQuery('user_name', onBehalfOf).addOrCondition('email', onBehalfOf);
        user.addQuery('active', true);
        user.setLimit(1);
        user.query();
        if (!user.next()) return fail(404, 'user_not_found', 'No active user matches ' + onBehalfOf + '.');
    }
    if (!user.active) {
        return fail(403, 'user_inactive', 'That user is not active.');
    }
    var userId = user.getUniqueValue();
    var userName = user.user_name.toString();

    // ---------- authorise: it has to be their own ticket ----------
    var owns = false;
    for (var i = 0; i < OWNER_FIELDS.length && !owns; i++) {
        var value = ticket.getValue(OWNER_FIELDS[i]);
        if (value && value === userId) owns = true;
    }
    if (!owns) {
        gs.warn('[Haegom] refused to comment on ' + number + ' as ' + userName +
                ' — they are not the caller, requester or opener of that ticket. Asked by ' + gs.getUserName());
        return fail(403, 'not_their_ticket',
            'A comment can only be attributed to the caller, requester or opener of that ticket.');
    }

    // ---------- write the journal entry ----------
    var mode = 'journal';
    var wrote = false;
    var journalId = '';

    if (ALLOW_IMPERSONATE && typeof GlideImpersonate !== 'undefined') {
        // Full fidelity: the platform writes the journal entry exactly as the person would have.
        var impersonate = new GlideImpersonate();
        var original = gs.getUserID();
        try {
            impersonate.impersonate(userId);
            var asUser = new GlideRecord(tableName);
            if (asUser.get(ticket.getUniqueValue())) {
                asUser.setValue(field, text);
                asUser.update();
                wrote = true;
                mode = 'impersonate';
            }
        } catch (err) {
            gs.warn('[Haegom] impersonation failed, falling back to a direct journal write: ' + err);
        } finally {
            try { impersonate.impersonate(original); } catch (e) { /* leave the session as it is */ }
        }
    }

    if (!wrote) {
        var journal = new GlideRecord('sys_journal_field');
        journal.initialize();
        journal.setValue('name', tableName);
        journal.setValue('element', field);
        journal.setValue('element_id', ticket.getUniqueValue());
        journal.setValue('value', text);
        journal.autoSysFields(false); // keep the platform from stamping the integration account
        journal.setValue('sys_created_by', userName);
        journal.setValue('sys_updated_by', userName);
        var stamp = new GlideDateTime().getValue();
        journal.setValue('sys_created_on', stamp);
        journal.setValue('sys_updated_on', stamp);
        journalId = journal.insert();
        if (!journalId) {
            return fail(500, 'write_failed', 'The journal entry could not be written.');
        }

        // A direct journal write does not touch the parent record, so nudge it —
        // otherwise the ticket's "Updated" stays stale and list views miss the activity.
        try {
            var touch = new GlideRecord(tableName);
            if (touch.get(ticket.getUniqueValue())) {
                touch.setWorkflow(false); // no notification storm from an otherwise empty update
                touch.update();
            }
        } catch (touchErr) {
            gs.warn('[Haegom] could not refresh the parent record of ' + number + ': ' + touchErr);
        }
    }

    // ---------- report back whether the attribution actually stuck ----------
    // Instances vary; the connector uses this to decide whether it still needs
    // to append "— <name> (via Haegom)" to the text.
    var check = new GlideRecord('sys_journal_field');
    check.addQuery('element_id', ticket.getUniqueValue());
    check.addQuery('element', field);
    check.orderByDesc('sys_created_on');
    check.setLimit(1);
    check.query();

    var attributedTo = check.next() ? check.sys_created_by.toString() : '';
    var worked = attributedTo === userName;

    // If the instance would not let the author stick, take the entry back out again.
    // Otherwise Haegom's fallback would add a second copy of the same comment.
    var commentWritten = true;
    if (!worked && mode === 'journal' && journalId) {
        var undo = new GlideRecord('sys_journal_field');
        if (undo.get(journalId)) {
            undo.deleteRecord();
            commentWritten = false;
        }
        gs.warn('[Haegom] the comment on ' + number + ' would have been stored as "' + attributedTo +
                '" instead of "' + userName + '", so it was rolled back — check the instance configuration.');
    } else if (!worked) {
        gs.warn('[Haegom] the comment on ' + number + ' was stored as "' + attributedTo +
                '" instead of "' + userName + '".');
    } else {
        gs.info('[Haegom] comment on ' + number + ' attributed to ' + userName +
                ' (mode: ' + mode + ', asked by ' + gs.getUserName() + ')');
    }

    response.setStatus(200);
    response.setBody({
        ok: true,
        number: number,
        table: tableName,
        field: field,
        mode: mode,
        attributed_to: attributedTo,
        attribution_worked: worked,
        // false means nothing was left on the ticket, so it is safe to write the comment the ordinary way
        comment_written: commentWritten
    });
})(request, response);
