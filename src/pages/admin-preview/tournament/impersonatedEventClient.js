// The host view limits navigation. The authenticated platform account still
// authorises tournament RPCs and is recorded as the actor by the server.
export function createImpersonatedEventClient(client, { id, organisationId, checkAccess }, scopeId, isCurrent) {
    const scopeError = 'Open this tournament in the authorised organisation workspace.';
    const check = signal => {
        if (signal?.aborted) throw new DOMException('Cancelled', 'AbortError');
        if (!isCurrent() || !id || !organisationId || scopeId !== `org:${organisationId}`) throw new Error(scopeError);
    };
    const calendar = (...columns) => client.from('calendar').select(...columns)
        .eq('id', id).eq('organisation_id', organisationId);
    const isIdentityCheck = method => ['account_is_active', 'is_super_admin'].includes(method);

    async function request(method, args, signal) {
        check(signal);
        const identityCheck = isIdentityCheck(method);
        if (!identityCheck) {
            const eventIds = [args.p_event, args.p_event_id].filter(value => value != null);
            const organisation = args.p_organisation ?? args.p_organisation_id;
            if (!eventIds.length || eventIds.some(value => String(value) !== String(id))
                || (organisation != null && String(organisation) !== String(organisationId))
                || method === 'tm_set_access') throw new Error(scopeError);
            await checkAccess(signal);
            check(signal);
        }

        if (method !== 'tm_snapshot' && !identityCheck) {
            const eventQuery = calendar('id,is_manual,cancelled_at,event_status');
            const { data: event, error } = await (signal ? eventQuery.abortSignal(signal) : eventQuery).maybeSingle();
            check(signal);
            if (error || String(event?.id) !== String(id) || event.is_manual !== true
                || event.cancelled_at || event.event_status === 'cancelled') throw new Error(scopeError);
        }

        const rpc = client.rpc(method, args);
        const result = await (signal && typeof rpc.abortSignal === 'function' ? rpc.abortSignal(signal) : rpc);
        check(signal);
        const event = result.data?.event;
        if (method === 'tm_snapshot' && !result.error && !result.data?.error
            && (String(event?.id) !== String(id) || String(event.organisation_id) !== String(organisationId)
                || event.is_manual !== true || event.cancelled_at || event.event_status === 'cancelled')) throw new Error(scopeError);
        return result;
    }

    return {
        auth: client.auth,
        from(table) {
            check();
            if (table !== 'calendar') throw new Error(scopeError);
            return { select: calendar };
        },
        rpc(method, args = {}) {
            return {
                then: (resolve, reject) => request(method, args).then(resolve, reject),
                abortSignal: signal => request(method, args, signal),
            };
        },
    };
}
