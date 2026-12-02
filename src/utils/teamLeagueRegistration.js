const id = value => /^[1-9]\d*$/.test(String(value ?? '')) ? String(value) : null;
const uuid = value => typeof value === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value);
const requestStatuses = ['none', 'pending', 'approved', 'declined', 'withdrawn', 'rostered'];

function rpc(client, name, args, signal) {
    signal?.throwIfAborted();
    const query = client.rpc(name, args);
    return signal && typeof query.abortSignal === 'function' ? query.abortSignal(signal) : query;
}

export async function readTeamLeagueRegistration(client, eventId, signal) {
    const event = id(eventId);
    if (!event) return null;
    const { data, error } = await rpc(client, 'get_public_native_team_league_registration', { p_event: event }, signal);
    signal?.throwIfAborted();
    if (error?.code === 'PGRST202' || error?.code === '42883') return null;
    if (error) throw error;
    if (data === null) return null;
    if (id(data?.eventId) !== event || typeof data.open !== 'boolean' || !Array.isArray(data.teams)
        || (data.format !== undefined && (data.format !== 'club' || data.open || data.teams.length !== 0))
        || (data.open && !data.teams.length)
        || data.teams.some(team => !uuid(team?.id) || typeof team.name !== 'string' || !team.name.trim())
        || new Set(data.teams.map(team => team.id)).size !== data.teams.length) {
        throw new Error('Could not verify league registration for this event.');
    }
    if (data.format === 'club') return { eventId: event, open: false, teams: [], format: 'club' };
    return { eventId: event, open: data.open, teams: data.teams.map(({ id: teamId, name }) => ({ id: teamId, name })) };
}

async function verifyActor(client, actorId, signal) {
    signal?.throwIfAborted();
    const { data, error } = await client.auth.getUser();
    signal?.throwIfAborted();
    if (error || !actorId || data?.user?.id !== actorId) throw new Error('Sign in again to continue.');
}

function playerRequest(data, eventId) {
    if (data === null) return null;
    const { status, teamId, revision } = data ?? {};
    if (id(data?.eventId) !== eventId || !requestStatuses.includes(status)
        || !Number.isSafeInteger(revision) || revision < 0
        || (status === 'none' ? revision !== 0 : status !== 'rostered' && revision === 0)
        || !(status === 'none' ? teamId === null : uuid(teamId))) {
        throw new Error('Could not verify your team registration.');
    }
    return { status, teamId, revision };
}

export async function readMyTeamLeagueRegistration(client, registration, actorId, signal) {
    await verifyActor(client, actorId, signal);
    const event = registration.eventId;
    const { data, error } = await rpc(client, 'get_my_native_team_league_registration', { p_event: event }, signal);
    await verifyActor(client, actorId, signal);
    if (error) throw error;
    return playerRequest(data, event);
}

export async function saveTeamLeagueRegistration(client, registration, current, actorId, action, teamId, signal) {
    const withdrawing = action === 'withdraw';
    const requestable = ['none', 'declined', 'withdrawn'].includes(current?.status);
    if (withdrawing ? current?.status !== 'pending' : action !== 'request' || !requestable || !registration.open
        || !registration.teams.some(team => team.id === teamId)) throw new Error('Review your current team registration and try again.');
    await verifyActor(client, actorId, signal);
    const { data, error } = await rpc(client, 'save_my_native_team_league_registration', {
        p_event: registration.eventId, p_team: withdrawing ? null : teamId, p_expected_revision: current.revision, p_action: action,
    }, signal);
    await verifyActor(client, actorId, signal);
    if (error?.code === '40001') throw new Error('Your request changed. Reload your request and try again.');
    if (error) throw new Error('The request could not be saved. Reload your request and try again.');
    const saved = playerRequest(data, registration.eventId);
    if (saved?.status !== (withdrawing ? 'withdrawn' : 'pending') || saved.revision !== current.revision + 1
        || saved.teamId !== (withdrawing ? current.teamId : teamId)) throw new Error('Reload your request to check whether it was saved.');
    return saved;
}
