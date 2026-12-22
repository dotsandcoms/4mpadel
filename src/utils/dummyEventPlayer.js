import { DUMMY_EVENT_PLAYER_DOMAIN } from '../../supabase/functions/_shared/dummyEventPlayer.js';

export { isDummyEventPlayerEmail } from '../../supabase/functions/_shared/dummyEventPlayer.js';

export function createDummyEventPlayer(name) {
    const fullName = name.trim();
    if (!fullName) throw new Error('Enter the dummy player’s name');
    return { name: fullName, email: `${crypto.randomUUID()}@${DUMMY_EVENT_PLAYER_DOMAIN}` };
}
