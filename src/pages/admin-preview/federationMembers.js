import { memberSearchFilter, normaliseMemberEmail } from './clubMemberAdd.js';
import { verifyEntityAccess } from './organisationFederationData.js';
import { readAll } from './playersData.js';

export const federationRoles = ['owner', 'admin', 'staff'];
export const exactMemberEmail = value => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim()) && value.trim().length <= 254;
const actions = ['add_member', 'change_role', 'remove_member'];

async function verifyMemberAccess(client, federationId, context) {
    const access = await verifyEntityAccess(client, 'federations', context);
    if (!federationId || (!access.superAdmin && !access.members?.some(member =>
        member.federation_id === federationId && member.role === 'owner'))) {
        throw new Error('Current platform or federation owner access is required.');
    }
    return access;
}

export async function loadFederationMembers(client, federationId, context) {
    await verifyMemberAccess(client, federationId, context);
    const members = await readAll(() => client.from('federation_members')
        .select('id,federation_id,player_id:player_id::text,user_email,role,players!player_id(name)')
        .eq('federation_id', federationId).order('created_at').order('id'), context.signal);
    if (members.some(member => member.federation_id !== federationId)) {
        throw new Error('Federation membership scope could not be confirmed.');
    }
    return members;
}

export async function searchFederationPlayers(client, federationId, query, members, context) {
    if (query.trim().length < 2) return [];
    const access = await verifyMemberAccess(client, federationId, context);
    if (!access.superAdmin && !exactMemberEmail(query)) return [];
    const request = access.superAdmin ? client.from('players').select('id:id::text,name,email')
        .or(memberSearchFilter(query)).not('email', 'is', null).limit(8)
        : client.rpc('find_admin_federation_member_player', { p_federation_id: federationId, p_email: query.trim() });
    const { data, error } = await (context.signal && request.abortSignal ? request.abortSignal(context.signal) : request);
    context.signal?.throwIfAborted();
    if (error) {
        if (['PGRST202', '42883'].includes(error.code)) throw new Error('Federation member changes are unavailable on this server.');
        throw new Error('Player search failed.');
    }
    if (!access.superAdmin && data != null && (data.federationId !== federationId || !data.player?.id
        || normaliseMemberEmail(data.player.email) !== normaliseMemberEmail(query))) {
        throw new Error('The player search result could not be confirmed.');
    }
    const rows = access.superAdmin ? data || [] : data ? [data.player] : [];
    const existingEmails = new Set(members.map(member => normaliseMemberEmail(member.user_email)));
    const existingIds = new Set(members.map(member => String(member.player_id)));
    return rows.filter(player => normaliseMemberEmail(player.email) && !existingEmails.has(normaliseMemberEmail(player.email))
        && !existingIds.has(String(player.id)));
}

export function reviewFederationMember(federationId, action, { member, player, role }) {
    if (!actions.includes(action) || !federationId || (action !== 'remove_member' && !federationRoles.includes(role))) {
        throw new Error('Choose a federation member action and valid role.');
    }
    if (action === 'add_member') {
        if (!player?.id || !normaliseMemberEmail(player.email)) throw new Error('Choose an existing player with an email address.');
        return { federationId, action, label: player.name || player.email, role, expected: { playerId: String(player.id), email: player.email } };
    }
    if (!member?.id || member.federation_id !== federationId || !federationRoles.includes(member.role)
        || (action === 'change_role' && role === member.role)) {
        throw new Error('Review the current federation member and choose a different role.');
    }
    return { federationId, action, label: member.players?.name || member.user_email, role: role ?? null,
        expected: { memberId: member.id, playerId: member.player_id == null ? null : String(member.player_id),
            email: member.user_email, role: member.role } };
}

export async function submitFederationMember(client, review, context) {
    await verifyMemberAccess(client, review.federationId, context);
    if (context.isCurrent?.() === false) throw new Error('The workspace changed. Reopen this action.');
    context.onAttempt?.();
    const { data, error } = await client.rpc('admin_federation_member_action', {
        p_federation_id: review.federationId, p_action: review.action, p_expected: review.expected, p_role: review.role,
    });
    if (error) {
        if (['PGRST202', '42883'].includes(error.code)) throw new Error('Federation member changes are unavailable on this server.');
        throw new Error(error.message || 'The federation member action could not be confirmed.');
    }
    if (data?.action !== review.action || data.federationId !== review.federationId || !data.memberId
        || (review.expected.memberId && data.memberId !== review.expected.memberId)
        || data.playerId !== review.expected.playerId || data.email !== review.expected.email
        || data.role !== (review.role ?? review.expected.role)) {
        throw new Error('The saved federation membership could not be confirmed.');
    }
    return data;
}
