import test from 'node:test';
import assert from 'node:assert/strict';
import { tournamentResultEmail } from '../supabase/functions/deliver-tournament-results/template.ts';
import { deliverResults } from '../supabase/functions/deliver-tournament-results/delivery.ts';

const sender = 'notifications.example.org';
const details = {
    name: 'Alex Smith', email: 'alex@example.org',
    summary: {
        event: 'Test & Doubles', venue: 'Court <North>', slug: 'test-doubles', date: '2026-12-18', matches: 6,
        divisions: [{ name: 'Men’s Advanced', ranked: true, rows: [
            { place: 1, name: 'First & Second', won: 3, played: 3 },
            { place: 2, name: 'Alex & Chris' }, { place: 3, name: 'Pair 3' }, { place: 4, name: 'Pair 4' },
        ] }],
    },
};

test('results use the shared email template, actual event, escaped standings and a public Results link', () => {
    const message = tournamentResultEmail(details, sender);
    assert.deepEqual(message.to, [details.email]);
    assert.equal(message.subject, 'Thank you for playing | Test & Doubles results');
    for (const expected of ['<!-- 4M email content -->', 'Hi Alex,', 'Test &amp; Doubles', '18 December',
        'Court &lt;North&gt;', 'six great matches', 'First &amp; Second', 'won all three', '4th place', 'Pair 4',
        'https://4mpadel.co.za/native-draws/test-doubles?tab=results', 'subject to review']) {
        assert.ok(message.html.includes(expected), expected);
    }
    assert.doesNotMatch(message.html, /MUCHO|Epicenter|<North>|alex@example/);
    assert.throws(() => tournamentResultEmail(details, 'onboarding@resend.dev'));
});

test('different venues, winners, groups, rotations and knockout finals do not reuse sample facts', () => {
    const copy = structuredClone(details);
    Object.assign(copy.summary, { event: 'December Open', date: '2026-12-22', venue: null, matches: 9, divisions: [
        { name: 'Open', rows: [{ place: 1, name: 'Pair A' }, { place: 2, name: 'Pair B' }] },
        { name: 'Social', rows: [{ place: 1, group: 'Group A', name: 'Other pair' }] },
        { name: 'Rotation', rotation: { players: [{ id: 'a', name: 'Andy' }, { id: 'b', name: 'Bryn' }],
            fixtures: [{ one: ['a'], two: ['b'], score: [10, 14] }] } },
    ] });
    const { html } = tournamentResultEmail(copy, sender);
    assert.match(html, /Open champions, <strong>Pair A/);
    assert.match(html, /Rotation champion, <strong>Bryn/);
    assert.match(html, /Group A · 1st place/);
    assert.match(html, /22 December/);
    assert.doesNotMatch(html, /Social champions|Court|SAPA|won all|six great matches|First &amp; Second/);
});

test('delivery revalidates a single recipient and retries with an identical provider key', async () => {
    const calls = [], attempts = [];
    let held = false;
    const client = { rpc(method, { p_action, p_data }) {
        assert.equal(method, 'tournament_result_email_jobs');
        calls.push(p_action);
        if (p_action === 'claim') return { data: [{ id: 'job-1', lease: 'lease', details }] };
        assert.equal(p_data.lease, 'lease');
        if (p_action === 'prepare') return { data: !held };
        return { data: true };
    } };
    const send = async (url, init) => {
        assert.equal(url, 'https://api.resend.com/emails');
        const payload = JSON.parse(init.body);
        assert.deepEqual(payload.to, [details.email]);
        assert.ok(!payload.cc && !payload.bcc);
        attempts.push([init.headers['Idempotency-Key'], init.body]);
        return Response.json({ id: 'accepted' }, { status: attempts.length === 1 ? 429 : 200 });
    };
    assert.equal((await deliverResults(client, 'fixture', sender, send)).pending, 1);
    assert.equal((await deliverResults(client, 'fixture', sender, send)).accepted, 1);
    held = true;
    assert.equal((await deliverResults(client, 'fixture', sender, send)).held, 1);
    assert.deepEqual(calls, ['claim', 'prepare', 'retry', 'claim', 'prepare', 'sent', 'claim', 'prepare']);
    assert.equal(attempts.length, 2);
    assert.equal(attempts[0][0], 'tournament-finish/job-1');
    assert.deepEqual(attempts[0], attempts[1]);
});
