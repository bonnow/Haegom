// =====================================================================
// Haegom helper — Scripted REST resource:  GET /ping
//
// The connection test calls this so an administrator can see at a glance
// whether the helper is installed and what it is able to do.
// Paste this as the script of a Scripted REST resource. ES5 only.
// =====================================================================
(function process(request, response) {
    var canWriteJournal = false;
    try {
        var probe = new GlideRecord('sys_journal_field');
        canWriteJournal = probe.isValid() && probe.canCreate();
    } catch (err) {
        canWriteJournal = false;
    }

    // Reading as each person needs GlideImpersonate + GlideRecordSecure and the /query resource.
    var canQueryAsUser = false;
    try {
        canQueryAsUser = typeof GlideImpersonate !== 'undefined' &&
                         typeof GlideRecordSecure !== 'undefined' &&
                         (gs.hasRole('impersonator') || gs.hasRole('admin'));
    } catch (err2) {
        canQueryAsUser = false;
    }

    response.setStatus(200);
    response.setBody({
        ok: true,
        helper: 'haegom',
        version: '1.1.0',
        account: gs.getUserName(),
        can_write_journal: canWriteJournal,
        can_impersonate: gs.hasRole('admin'),
        can_query_as_user: canQueryAsUser
    });
})(request, response);
