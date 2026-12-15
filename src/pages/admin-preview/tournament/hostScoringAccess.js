const emailPattern = /^[^\s@\p{Cc}]+@[^\s@\p{Cc}]+$/u;
const tokenPattern = /^[a-f0-9]{64}$/;
const normalizeEmail = value => typeof value === 'string' ? value.trim().toLowerCase() : '';
const isEmail = value => typeof value === 'string' && value.length <= 254 && emailPattern.test(value) && value === normalizeEmail(value);
const staleReview = 'Scorer access changed. Review the account again.';
const invalidReceipt = 'The scoring staff response could not be verified. Refresh before trying again.';

export function createHostScoringAccess(supabase, { hostEvent, scopeId, verifyActor, isCurrent }) {
    const organisationId = hostEvent.organisationId;
    const eventId = String(hostEvent.id);

    async function request(action, payload) {
        if (!organisationId || scopeId !== `org:${organisationId}`) throw new Error('Open the tournament in its organisation workspace.');
        await verifyActor();
        const { data, error } = await supabase.rpc('tm_host_scoring_access', {
            p_event: eventId, p_organisation: organisationId, p_action: action, p_payload: payload,
        });
        if (!isCurrent()) throw new Error('The tournament workspace changed. Reopen scoring staff.');
        if (error) {
            if (['PGRST202', '42883'].includes(error.code)) throw new Error('Scoring staff is unavailable on this connection.');
            if (error.code === '55000') throw new Error('New scorer assignments are unavailable until reviewed scoring is enabled.');
            if (error.code === '40001') throw new Error(staleReview);
            if (error.code === '42501') throw new Error('You need organiser access for this tournament.');
            throw new Error(action === 'list' ? 'Scoring staff could not be loaded. Try again.'
                : 'This account is unavailable for the requested change. Check the account email or refresh the list.');
        }
        if (data?.eventId !== eventId || data.organisationId !== organisationId) throw new Error(invalidReceipt);
        return data;
    }

    return {
        async list() {
            const { scorers } = await request('list', {});
            if (!Array.isArray(scorers) || scorers.some(row => !isEmail(row?.email) || typeof row.grantedAt !== 'string'
                || !Number.isFinite(Date.parse(row.grantedAt))) || new Set(scorers.map(row => row.email)).size !== scorers.length) {
                throw new Error(invalidReceipt);
            }
            return scorers.map(({ email }) => ({ email }));
        },
        async review(action, account) {
            const email = normalizeEmail(account);
            if (!['grant', 'revoke'].includes(action) || !isEmail(email)) throw new Error('Enter a valid 4M account email.');
            const result = await request(`review_${action}`, { email });
            if (result.email !== email || result.action !== action || typeof result.reviewToken !== 'string'
                || !tokenPattern.test(result.reviewToken)) throw new Error(invalidReceipt);
            return { email, action, reviewToken: result.reviewToken };
        },
        async confirm(review) {
            const { email, action, reviewToken } = review || {};
            if (!['grant', 'revoke'].includes(action) || !isEmail(email) || typeof reviewToken !== 'string'
                || !tokenPattern.test(reviewToken)) throw new Error(staleReview);
            const result = await request(action, { email, reviewToken });
            if (result.email !== email || result.status !== (action === 'grant' ? 'granted' : 'revoked')) throw new Error(invalidReceipt);
        },
    };
}
