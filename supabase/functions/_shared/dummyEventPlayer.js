export const DUMMY_EVENT_PLAYER_DOMAIN = 'dummy.4mpadel.invalid';

export function isDummyEventPlayerEmail(email) {
    return typeof email === 'string' && email.trim().toLowerCase().endsWith(`@${DUMMY_EVENT_PLAYER_DOMAIN}`);
}
