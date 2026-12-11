import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { transform } from 'esbuild';
import { emailStyles, escapeEmailHtml, renderEmail } from '../supabase/functions/_shared/email-layout.ts';
import { hostDirectoryPartnerInviteScope, sendHostDirectoryPartnerInvite } from '../supabase/functions/send-email/host-directory-partner-invite.mjs';

const source = (await readFile(new URL('../supabase/functions/send-email/index.ts', import.meta.url), 'utf8'))
    .replace(/^import .*;\n/gm, '');
const edge = (await transform(source, { loader: 'ts', format: 'cjs' })).code;
const eventId = '9007199254740997';
const organisationId = '50000000-0000-4000-8000-000000000001';
const actorId = '50000000-0000-4000-8000-000000000002';
const sessionId = '50000000-0000-4000-8000-000000000003';
const claimId = '50000000-0000-4000-8000-000000000004';
const noticeId = '50000000-0000-4000-8000-000000000005';
const paymentToken = '50000000-0000-4000-8000-000000000006';
const receipt = { eventId, organisationId, reviewToken: 'a'.repeat(64) };
const input = { action: 'host_directory_partner_invite', ...receipt };
const expectedScope = {
    p_event: eventId, p_organisation: organisationId, p_review_token: receipt.reviewToken, p_actor: actorId, p_session: sessionId,
};
const live = 'https://uzglrpbixubfijvjbtgz.supabase.co';
const staging = 'https://cefmzkwabdqqoagxhekc.supabase.co';
const jwt = (overrides = {}) => `Bearer fixture.${Buffer.from(JSON.stringify({
    sub: actorId, role: 'authenticated', session_id: sessionId, ...overrides,
})).toString('base64url')}.signature`;

function fixture({ project = live, deploymentId, isTest = false, free = false, mismatch = false, forbidden = false,
    ambiguous = false, loseReceipt = false, sandbox = false } = {}) {
    let handler;
    let state = 'ready';
    const sends = [], rpcCalls = [], envReads = [];
    const env = { SUPABASE_URL: project, DENO_DEPLOYMENT_ID: deploymentId, SUPABASE_ANON_KEY: 'fixture-user',
        SUPABASE_SERVICE_ROLE_KEY: 'fixture-worker', RESEND_API_KEY: 'fixture-resend',
        RESEND_VERIFIED_SENDER: sandbox ? 'onboarding@resend.dev' : undefined };
    const auth = { getUser: async () => ({ data: { user: { id: actorId } } }) };
    const service = {
        async rpc(name, args) {
            rpcCalls.push(name);
            if (name === 'claim_host_directory_invite_email') {
                assert.deepEqual(args, expectedScope);
                if (forbidden) return { error: { code: '42501' } };
                if (state !== 'ready') return { data: { ...receipt, state } };
                state = 'pending';
                return { data: { ...receipt, eventId: mismatch ? '100' : eventId, state: 'claimed', claimId, notice: {
                    id: noticeId, to: 'directory-recipient@example.invalid', isTest, playerName: '<Recipient>',
                    partnerName: 'Existing & Partner', eventName: 'Synthetic Open', division: 'Division A',
                    amountCents: free ? 0 : 62500, paymentToken,
                } } };
            }
            assert.equal(name, 'finish_host_directory_invite_email');
            assert.deepEqual(args, {
                p_id: noticeId, p_claim: claimId, p_actor: actorId, p_session: sessionId, p_state: args.p_state,
                ...(args.p_state === 'sent' ? { p_provider_id: 'resend-accepted' } : {}),
            });
            if (loseReceipt) return { error: { code: '08000' } };
            state = args.p_state;
            return { data: true };
        },
    };
    const send = async (url, options) => {
        assert.equal(url, 'https://api.resend.com/emails');
        assert.equal(options.method, 'POST');
        assert.equal(options.headers.Authorization, 'Bearer fixture-resend');
        sends.push({ body: JSON.parse(options.body), key: options.headers['Idempotency-Key'] });
        if (ambiguous) throw new Error('Synthetic lost provider response');
        return Response.json({ id: 'resend-accepted' });
    };
    // The callback is installed by the real index and only the factory/provider
    // are replaced. Other mail paths are deliberately unused in this fixture.
    const run = new Function('exports', 'serve', 'createClient', 'Deno', 'hostDirectoryPartnerInviteScope',
        'sendHostDirectoryPartnerInvite', 'emailStyles', 'escapeEmailHtml', 'renderEmail', edge);
    run({}, callback => { handler = callback; }, (_url, key) => {
        assert.ok(['fixture-user', 'fixture-worker'].includes(key));
        return key === 'fixture-worker' ? service : { auth };
    }, { env: { get(key) { envReads.push(key); return env[key]; } } },
    hostDirectoryPartnerInviteScope, args => sendHostDirectoryPartnerInvite({ ...args, send }),
    emailStyles, escapeEmailHtml, renderEmail);
    return {
        sends, rpcCalls, envReads,
        async invoke(body = input, authorization = jwt()) {
            const headers = authorization ? { Authorization: authorization } : {};
            const response = await handler(new Request('https://edge.fixture.invalid', { method: 'POST', headers, body: JSON.stringify(body) }));
            assert.equal(response.headers.get('Cache-Control'), 'no-store');
            return { status: response.status, data: await response.json() };
        },
    };
}

test('the actual Edge route sends once to the saved directory recipient with the correct payment link', async () => {
    const context = fixture();
    const response = { status: 200, data: { ...receipt, state: 'sent' } };
    assert.deepEqual(await context.invoke(), response);
    assert.deepEqual(await context.invoke(), response);
    assert.equal(context.sends.length, 1);
    const [send] = context.sends;
    assert.equal(send.key, `organiser-partner-invite/${noticeId}`);
    assert.deepEqual(send.body.to, ['directory-recipient@example.invalid']);
    assert.match(send.body.html, /&lt;Recipient&gt;.*Existing &amp; Partner/);
    assert.match(send.body.html, /class="email-title".*Your partner invitation<\/h1>/);
    assert.match(send.body.html, new RegExp(`https://4mpadel\\.co\\.za/calendar/${eventId}\\?pay_token=${paymentToken}`));
    assert.doesNotMatch(JSON.stringify(response), /directory-recipient|pay_token|resend-accepted/);
});

test('contact overrides, stale scope and non-user callers cannot send', async () => {
    const context = fixture();
    assert.equal((await context.invoke({ ...input, to: 'unrelated@example.invalid' })).status, 400);
    assert.equal((await context.invoke(input, jwt({ sub: organisationId }))).status, 400);
    assert.equal((await context.invoke(input, 'Bearer fixture-worker')).status, 401);
    assert.equal((await context.invoke(input, null)).status, 401);
    assert.deepEqual(context.rpcCalls, []);
    assert.equal(context.sends.length, 0);
    const stale = fixture({ mismatch: true });
    assert.equal((await stale.invoke()).status, 503);
    assert.equal(stale.sends.length, 0);
    assert.equal((await fixture({ forbidden: true }).invoke()).status, 403);
});

test('a complimentary entry opens the same invitation without requesting payment', async () => {
    const context = fixture({ free: true });
    assert.equal((await context.invoke()).data.state, 'sent');
    assert.match(context.sends[0].body.html, /Open invitation/);
    assert.match(context.sends[0].body.html, /complete your registration/);
    assert.doesNotMatch(context.sends[0].body.html, /entry fee|Review and pay/);
});

test('the Staging project, its custom gateway and exact test invitations never call Resend', async () => {
    for (const options of [{ project: staging }, { project: 'https://gateway.fixture.invalid', deploymentId: 'cefmzkwabdqqoagxhekc_fixture' },
        { isTest: true }]) {
        const context = fixture(options);
        assert.equal((await context.invoke()).data.state, 'simulated');
        assert.equal((await context.invoke()).data.state, 'simulated');
        assert.deepEqual(context.sends, []);
        if (!options.isTest) assert.ok(!context.envReads.includes('RESEND_API_KEY'));
    }
    for (const options of [{ project: 'https://clone.fixture.invalid' }, { sandbox: true }]) {
        const context = fixture(options);
        assert.equal((await context.invoke()).data.state, 'pending');
        assert.deepEqual(context.sends, []);
        assert.ok(!context.envReads.includes('RESEND_API_KEY'));
    }
});

test('uncertain delivery or confirmation leaves one provider attempt and an honest saved state', async () => {
    const ambiguous = fixture({ ambiguous: true });
    assert.equal((await ambiguous.invoke()).data.state, 'needs_review');
    assert.equal((await ambiguous.invoke()).data.state, 'needs_review');
    assert.equal(ambiguous.sends.length, 1);
    const lostReceipt = fixture({ loseReceipt: true });
    assert.equal((await lostReceipt.invoke()).status, 503);
    assert.equal((await lostReceipt.invoke()).data.state, 'pending');
    assert.equal(lostReceipt.sends.length, 1);
});
