import test from 'node:test';
import assert from 'node:assert/strict';
import { loadFeaturedEventDrawLink, loadPublicNativeDrawStatus, publicNativeDrawPath, resolvePublicDrawRoute } from '../src/utils/publicDrawRoute.js';
import { fetchArchivePage, pilotTargets } from '../scripts/lib/rankedin-history-worker.mjs';
import { teamLeagueFixture } from './fixtures/teamLeagueSeason.mjs';

const linkedEvent = { id: 123, slug: 'fixture-cup', is_manual: true, rankedin_id: '75314' };
const nativeDraw = { id: 'fixture-draw', event_id: 123, status: 'completed' };
const kitKat = { id: 365, slug: 'kit-kat-elite-padel-league', is_manual: false, is_league: true, is_visible: true,
    rankedin_id: '940', rankedin_url: 'https://www.rankedin.com/en/teamleague/940/kit-kat-elite-padel-league' };
const kitKatRpc = ['get_public_team_league_season', { p_league: 940, p_pool: 12616 }];

function fixture({ events = [linkedEvent], draws = [nativeDraw], drawError } = {}) {
    const calls = [];
    const client = { from(table) {
        let rows = table === 'calendar' ? events : draws;
        const query = {
            select() { return this; },
            eq(column, value) {
                calls.push([table, column, value]);
                rows = rows.filter(row => String(row[column]) === String(value));
                return this;
            },
            in(column, values) { rows = rows.filter(row => values.includes(row[column])); return this; },
            ilike(column, value) {
                rows = rows.filter(row => row[column]?.includes(value.replaceAll('%', '')));
                return this;
            },
            or(value) {
                const links = value.split(',').map(term => term.slice('rankedin_url.ilike.%'.length));
                rows = rows.filter(row => links.some(link => {
                    const url = row.rankedin_url?.toLowerCase();
                    return link.endsWith('%') ? url?.includes(link.slice(0, -1)) : url?.endsWith(link);
                }));
                return this;
            },
            async maybeSingle() {
                return rows.length > 1 ? { error: { code: 'PGRST116' } } : { data: rows[0] };
            },
            then(accept) { accept({ data: rows, error: drawError }); },
        };
        return query;
    } };
    return { client, calls };
}

test('linked 4M events prefer their own published draw on slug and legacy provider-ID links', async () => {
    const { client, calls } = fixture();
    for (const reference of [linkedEvent.slug, linkedEvent.rankedin_id]) {
        assert.deepEqual(await resolvePublicDrawRoute(client, reference, false), { source: 'native', event: linkedEvent });
    }
    assert.deepEqual(calls, [
        ['calendar', 'slug', linkedEvent.slug], ['draws', 'event_id', linkedEvent.id],
        ['calendar', 'rankedin_id', linkedEvent.rankedin_id], ['draws', 'event_id', linkedEvent.id],
    ]);
});

test('linked 4M events keep their historical RankedIn draw while the native draft is private', async () => {
    const { client } = fixture({ draws: [{ ...nativeDraw, status: 'draft' }, { ...nativeDraw, event_id: 999 }] });
    assert.deepEqual(await resolvePublicDrawRoute(client, linkedEvent.slug, false), {
        source: 'rankedin', event: linkedEvent, rankedinId: linkedEvent.rankedin_id,
    });
});

test('imported calendars and unlinked provider IDs keep their RankedIn route', async () => {
    const historical = { ...linkedEvent, is_manual: false };
    const { client, calls } = fixture({ events: [historical] });
    assert.deepEqual(await resolvePublicDrawRoute(client, historical.slug, false), {
        source: 'rankedin', event: historical, rankedinId: historical.rankedin_id,
    });
    assert.deepEqual(await resolvePublicDrawRoute(client, '75001', false), {
        source: 'rankedin', event: null, rankedinId: '75001',
    });
    assert.equal(calls.some(([table]) => table === 'draws'), false);
});

test('numeric explicit native and preview links use 4M IDs and never choose the old provider', async () => {
    const eventWithUuid = { ...linkedEvent, id: '8739dbb8-80ea-46fd-87bd-0717804a10fd', slug: null };
    const { client, calls } = fixture({ events: [linkedEvent, eventWithUuid], draws: [] });
    assert.deepEqual(await resolvePublicDrawRoute(client, '123', true), { source: 'native', event: linkedEvent });
    assert.equal(await resolvePublicDrawRoute(client, linkedEvent.rankedin_id, true), null);
    assert.deepEqual(await resolvePublicDrawRoute(client, eventWithUuid.id, true), { source: 'native', event: eventWithUuid });
    assert.equal(publicNativeDrawPath(eventWithUuid), `/native-draws/${eventWithUuid.id}`);
    assert.deepEqual(calls, [['calendar', 'id', '123'], ['calendar', 'id', linkedEvent.rankedin_id], ['calendar', 'id', eventWithUuid.id]]);
});

test('event teasers distinguish native publication from completed results and ignore private or unrelated draws', async () => {
    const unrelated = { ...nativeDraw, event_id: 999 };
    const { client } = fixture({ draws: [unrelated, { ...nativeDraw, status: 'in_progress' }] });
    assert.deepEqual(await loadPublicNativeDrawStatus(client, linkedEvent), { hasResults: false });
    assert.equal(await loadPublicNativeDrawStatus(client, { ...linkedEvent, is_manual: false }), null);
    const privateOnly = fixture({ draws: [unrelated, { ...nativeDraw, status: 'draft' }] });
    assert.equal(await loadPublicNativeDrawStatus(privateOnly.client, linkedEvent), null);
    assert.deepEqual(await loadPublicNativeDrawStatus(fixture().client, linkedEvent), { hasResults: true });
});

test('a result bookmark respects current visibility and approved preview remains separately scoped', async () => {
    for (const changes of [{ is_visible: false }, { registration_access: 'code' }, { event_status: 'canceled' },
        { event_status: 'DRAFT' }, { event_status: 'withdrawn' }, { cancelled_at: '2026-12-02' }, { sanction_status: 'pending' }]) {
        const event = { ...linkedEvent, ...changes };
        const { client, calls } = fixture({ events: [event] });
        assert.equal(await resolvePublicDrawRoute(client, '123', true), null);
        assert.equal(await resolvePublicDrawRoute(client, event.slug, false), null);
        assert.equal(await resolvePublicDrawRoute(client, event.rankedin_id, false), null);
        assert.equal(await loadPublicNativeDrawStatus(client, event), null);
        assert.equal(calls.some(([table]) => table === 'draws'), false);
        assert.deepEqual(await resolvePublicDrawRoute(client, '123', true, true), { source: 'native', event });
    }
});

test('legacy URL-only references require the complete matching provider ID', async () => {
    const historical = { ...linkedEvent, rankedin_id: null, rankedin_url: 'https://www.rankedin.com/en/tournament/75314/archive' };
    const { client } = fixture({ events: [historical] });
    assert.deepEqual(await resolvePublicDrawRoute(client, '75314', false), { source: 'native', event: historical });
    assert.deepEqual(await resolvePublicDrawRoute(client, '7531', false), { source: 'rankedin', event: null, rankedinId: '7531' });
});

test('detached tournament slugs and exact old provider aliases open 4M even before publication', async () => {
    const moved = { ...linkedEvent, is_visible: null, rankedin_id: null, rankedin_url: null };
    const { client, calls } = fixture({ events: [moved], draws: [{ ...nativeDraw, status: 'draft' }] });
    const aliases = [];
    client.rpc = async (name, args) => {
        aliases.push([name, args]);
        return { data: { status: 'moved', eventId: String(moved.id), slug: moved.slug }, error: null };
    };
    assert.deepEqual(await resolvePublicDrawRoute(client, moved.slug, false), { source: 'native', event: moved });
    assert.deepEqual(await resolvePublicDrawRoute(client, String(moved.id), true), { source: 'native', event: moved });
    assert.deepEqual(aliases, []);
    assert.deepEqual(await resolvePublicDrawRoute(client, linkedEvent.rankedin_id, false), { source: 'native', event: moved });
    assert.deepEqual(aliases, [['get_public_event_competition_handover', { p_provider_id: linkedEvent.rankedin_id }]]);
    assert.deepEqual(calls, [['calendar', 'slug', moved.slug], ['calendar', 'id', String(moved.id)],
        ['calendar', 'rankedin_id', linkedEvent.rankedin_id], ['calendar', 'id', String(moved.id)]]);
});

test('an unavailable or changed handover alias does not restore the former provider path', async () => {
    const moved = { ...linkedEvent, is_visible: true, rankedin_id: null, rankedin_url: null };
    const reference = linkedEvent.rankedin_id;
    const { client } = fixture({ events: [] });
    client.rpc = async () => ({ data: { status: 'unavailable' } });
    assert.equal(await resolvePublicDrawRoute(client, reference, false), null);
    for (const changes of [{ is_visible: false }, { registration_access: 'code' }, { event_status: 'cancelled' },
        { event_status: 'Canceled' }, { event_status: 'archived' }, { cancelled_at: '2026-12-02' }, { sanction_status: 'pending' }, { rankedin_id: '75315' }]) {
        const { client: raced } = fixture({ events: [{ ...moved, ...changes }] });
        raced.rpc = async () => ({ data: { status: 'moved', eventId: String(moved.id), slug: moved.slug } });
        assert.equal(await resolvePublicDrawRoute(raced, reference, false), null);
    }
    client.rpc = async () => ({ data: { status: 'moved', eventId: '9223372036854775808', slug: null } });
    await assert.rejects(resolvePublicDrawRoute(client, reference, false), /Could not verify the moved tournament/);
    client.rpc = async () => ({ error: { code: '503', message: 'Offline' } });
    await assert.rejects(resolvePublicDrawRoute(client, reference, false), { message: 'Offline' });
    client.rpc = async () => ({ error: { code: '42883', message: 'function internal_dependency(text) does not exist' } });
    await assert.rejects(resolvePublicDrawRoute(client, reference, false), { message: 'function internal_dependency(text) does not exist' });
});

test('only an unclaimed alias or missing alias RPC continues to standalone historical draws', async () => {
    const missingRoutine = { code: '42883', message: 'function public.get_public_event_competition_handover(text) does not exist' };
    for (const result of [{ data: null }, { error: { code: 'PGRST202' } }, { error: missingRoutine }]) {
        const { client } = fixture({ events: [] });
        client.rpc = async () => result;
        assert.deepEqual(await resolvePublicDrawRoute(client, '75001', false), { source: 'rankedin', event: null, rankedinId: '75001' });
    }
    const { client } = fixture();
    client.rpc = async () => assert.fail('An active calendar link wins before alias lookup');
    assert.deepEqual(await resolvePublicDrawRoute(client, linkedEvent.rankedin_id, false), { source: 'native', event: linkedEvent });
});

test('a failed lookup of 4M publication reports the error before choosing RankedIn', async () => {
    const error = new Error('Could not fetch published draws');
    const { client } = fixture({ drawError: error });
    await assert.rejects(resolvePublicDrawRoute(client, linkedEvent.slug, false), error);
});

test('featured Calendar draws and results go to the published 4M event without reading RankedIn', async () => {
    const unavailable = () => { throw new Error('RankedIn must not be read'); };
    const { client, calls } = fixture({ draws: [{ ...nativeDraw, status: 'published' }] });
    assert.deepEqual(await loadFeaturedEventDrawLink(client, linkedEvent, unavailable), {
        label: 'Draws', href: '/native-draws/fixture-cup?tab=draws',
    });
    assert.deepEqual(calls, [['draws', 'event_id', linkedEvent.id]]);
    assert.deepEqual(await loadFeaturedEventDrawLink(fixture().client, linkedEvent, unavailable), {
        label: 'Results', href: '/native-draws/fixture-cup?tab=results',
    });
});

test('featured Calendar retains published historical actions when the 4M draft is private', async () => {
    const { client } = fixture({ draws: [{ ...nativeDraw, status: 'draft' }, { ...nativeDraw, event_id: 999 }] });
    const queries = [];
    const published = id => { queries.push(id); return [{ IsPublished: true, HasResults: true }]; };
    assert.deepEqual(await loadFeaturedEventDrawLink(client, linkedEvent, published), {
        label: 'Results', href: '/results/fixture-cup',
    });
    assert.deepEqual(queries, [linkedEvent.rankedin_id]);
    assert.equal(await loadFeaturedEventDrawLink(client, linkedEvent,
        () => [{ IsPublished: false, ShowDraws: true, TournamentDraws: [{}] }]), null);
});

test('featured Calendar links to the exact archived results without calling RankedIn', async () => {
    const { client } = fixture({ draws: [{ ...nativeDraw, status: 'draft' }] });
    client.rpc = async (name, args) => {
        assert.equal(name, 'get_rankedin_event_publication');
        assert.deepEqual(args, { p_event: linkedEvent.id, p_rankedin_id: linkedEvent.rankedin_id, p_section: 'summary' });
        return { data: { source: 'archive', section: 'summary', providerId: linkedEvent.rankedin_id, eventId: linkedEvent.id,
            payload: { classes: [{ IsPublished: true, TournamentDraws: [{}] }], winners: [], hasResults: true } } };
    };
    assert.deepEqual(await loadFeaturedEventDrawLink(client, linkedEvent, () => assert.fail('RankedIn called for an archived event')), {
        label: 'Results', href: '/results/fixture-cup',
    });
});

test('featured Calendar skips hidden, protected, unapproved, and cancelled events before any read', async () => {
    const { client, calls } = fixture();
    for (const fields of [{ is_visible: false }, { registration_access: 'code' }, { sanction_status: 'pending' },
        { event_status: 'cancelled' }, { event_status: 'Canceled' }, { event_status: 'draft' }, { cancelled_at: '2026-12-04' }]) {
        assert.equal(await loadFeaturedEventDrawLink(client, { ...linkedEvent, ...fields }, () => assert.fail('unexpected RankedIn read')), null);
    }
    assert.equal(calls.length, 0);
});

test('featured actions use the correct underlying ID when a slug is numeric', async () => {
    const numericSlug = { ...linkedEvent, slug: '777' };
    const { client } = fixture();
    assert.deepEqual(await loadFeaturedEventDrawLink(client, numericSlug, () => assert.fail('Unexpected provider read')), {
        label: 'Results', href: '/native-draws/123?tab=results',
    });
    assert.deepEqual(await loadFeaturedEventDrawLink(client, { ...numericSlug, is_manual: false }, id => {
        assert.equal(id, linkedEvent.rankedin_id);
        return [{ IsPublished: true, TournamentDraws: [{}] }];
    }), { label: 'Draws', href: `/draws/${linkedEvent.rankedin_id}` });
});


test('typed Club League routes use the event archive and never proxy a tournament with the same ID', async () => {
    const { calendarEvent, receipt } = (await import('../mobile/scripts/fixtures/club-league-round.cjs')).default;
    const calls = [];
    const client = {
        rpc: async (name, args) => { calls.push([name, args]); return { data: receipt }; },
        from(table) {
            assert.equal(table, 'calendar');
            return { select() { return this; }, eq() { return this; }, async maybeSingle() { return {data: calendarEvent}; } };
        },
    };
    const unexpectedTournamentRead = () => assert.fail('Club League tested as a tournament');
    assert.deepEqual(await loadFeaturedEventDrawLink(client, calendarEvent, unexpectedTournamentRead),
        { label: 'Results', href: '/calendar/fixture-club-league?tab=results' });
    assert.deepEqual(calls, [['get_public_club_league_round', { p_event: '614', p_league: '8821' }]]);
    assert.deepEqual(await resolvePublicDrawRoute(client, 'fixture-club-league', false), { source: 'clubleague', event: calendarEvent });
    assert.equal(await loadFeaturedEventDrawLink(client, { ...calendarEvent, rankedin_id: '8822' }, unexpectedTournamentRead), null);
    assert.equal(calls.length, 1);
});

test('verified KitKat standings use the same 4M archive from featured cards and old bookmarks', async () => {
    const [task] = pilotTargets('team-league-publication:940:12616');
    const result = await fetchArchivePage(task, teamLeagueFixture().source);
    for (const event of [kitKat, { ...kitKat, rankedin_id: null, rankedin_url: '/en/teamleague/940?pool=12616' }]) {
        const { client } = fixture({ events: [event] });
        const calls = [];
        client.rpc = async (...args) => {
            calls.push(args);
            return { data: { source: 'archive', ...result.records[0].data.publication } };
        };
        assert.deepEqual(await loadFeaturedEventDrawLink(client, event, () => assert.fail('Team League read as a tournament')), {
            label: 'Standings', href: '/tournaments/kit-kat-league?tab=standings',
        });
        for (const reference of [event.slug, '940']) {
            assert.deepEqual(await resolvePublicDrawRoute(client, reference, false), { source: 'kitkat', event });
        }
        assert.deepEqual(calls, [kitKatRpc, kitKatRpc, kitKatRpc]);
    }
});

test('unverified or conflicting KitKat bookmarks never query a tournament as a league', async () => {
    const providerRead = () => assert.fail('Team League read as a tournament');
    const { client } = fixture({ events: [kitKat] });
    client.rpc = async (...args) => {
        assert.deepEqual(args, kitKatRpc);
        return { data: null };
    };
    assert.equal(await loadFeaturedEventDrawLink(client, kitKat, providerRead), null);
    assert.equal(await resolvePublicDrawRoute(client, kitKat.slug, false), null);
    assert.equal(await resolvePublicDrawRoute(client, '940', false), null);

    for (const event of [{ ...kitKat, is_visible: false }, { ...kitKat, rankedin_id: '941' },
        { ...kitKat, rankedin_url: `${kitKat.rankedin_url}?pool=12617` }]) {
        const foreign = fixture({ events: [event] }).client;
        foreign.rpc = async () => assert.fail('Unexpected archive read');
        assert.equal(await loadFeaturedEventDrawLink(foreign, event, providerRead), null);
        assert.equal(await resolvePublicDrawRoute(foreign, event.slug, false), null);
    }

    const urlOnlyTournament = { ...kitKat, id: 366, is_league: false, rankedin_id: null, rankedin_url: '/en/tournament/940/example' };
    const directTournament = { ...urlOnlyTournament, rankedin_id: '940' };
    for (const events of [[kitKat, urlOnlyTournament], [kitKat, directTournament], [kitKat, { ...kitKat, id: 367, rankedin_id: null }]]) {
        const ambiguous = fixture({ events }).client;
        ambiguous.rpc = async () => assert.fail('Ambiguous numeric bookmark read an archive');
        assert.equal(await resolvePublicDrawRoute(ambiguous, '940', false), null);
    }

    const tournament = fixture({ events: [directTournament] }).client;
    tournament.rpc = async () => assert.fail('Tournament tested as KitKat');
    assert.deepEqual(await resolvePublicDrawRoute(tournament, '940', false), {
        source: 'rankedin', event: directTournament, rankedinId: '940',
    });
});
