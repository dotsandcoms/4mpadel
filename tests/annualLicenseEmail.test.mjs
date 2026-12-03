import assert from 'node:assert/strict';
import test from 'node:test';
import { deliverAnnualLicenseEmails } from '../supabase/functions/deliver-annual-license-emails/delivery.ts';
import { annualLicenseEmail } from '../supabase/functions/deliver-annual-license-emails/template.ts';

const config = { apiKey: 'test-only', sender: 'notifications.4mpadel.co.za', projectUrl: 'https://example.supabase.co' };
const logoUrl = `${config.projectUrl}/storage/v1/object/public/profile-pics/federations/logos/current-sapa.png`;
const primary = {
    email: 'holder@example.test',
    name: 'Jordan <Mokoena>',
    licenseNumber: '4M-000017',
    season: 2027,
    startsOn: '2026-12-03',
    expiresOn: '2027-12-31',
    paymentConfirmedOn: '2026-12-03',
};

test('uses the approved email layout with canonical licence data and no sample content', () => {
    const email = annualLicenseEmail(primary, config.sender, logoUrl, config.projectUrl);
    assert.deepEqual(email.to, [primary.email]);
    assert.equal(email.subject, 'Your 2027 SAPA annual licence is confirmed');
    assert.match(email.html, /Jordan &lt;Mokoena&gt;/);
    assert.doesNotMatch(email.html, /<Mokoena>|Sample details|SAPA00017|Sent by 4M Padel on behalf/);
    assert.match(email.html, /Valid from<\/p>\s*<p[^>]*>3 December 2026/);
    assert.match(email.html, /Expires on<\/p>\s*<p[^>]*>31 December 2027/);
    assert.match(email.html, /Payment confirmed on 3 December 2026/);
    assert.match(email.html, /licence-logo-cell[^>]*align="right" valign="top"[^>]*>\s*<img[^>]*current-sapa\.png/);
    for (const value of ['4M-000017', 'Court Sport', '25% off', 'Samir Salie Sports Performance', '30% off', 'Little Tuscany Boutique Hotel']) {
        assert.ok(email.text.includes(value), value);
        assert.ok(email.html.includes(value), value);
    }
});

test('keeps sensitive licence details out of invalid addresses and untrusted image URLs', () => {
    const render = (detail, logo = logoUrl) => annualLicenseEmail(detail, config.sender, logo, config.projectUrl);
    assert.throws(() => render({ ...primary, email: 'holder@example.test,other@example.test' }), /Invalid annual licence details/);
    assert.throws(() => render({ ...primary, expiresOn: '2028-12-31' }), /Invalid annual licence details/);
    assert.throws(() => render({ ...primary, startsOn: '2027-02-29' }), /Invalid licence email date/);
    assert.doesNotMatch(render(primary, 'https://tracker.example.test/logo.png').html, /tracker\.example\.test/);
});

test('sends a distinct message to each holder and records acceptance by licence ID', async () => {
    const jobs = [
        { licenseId: 'primary-id', leaseId: 'primary-lease', details: primary, logoUrl, payload: null },
        { licenseId: 'partner-id', leaseId: 'partner-lease', details: {
            ...primary, email: 'partner@example.test', name: 'Partner Player', licenseNumber: '4M-000018',
        }, logoUrl, payload: null },
    ];
    const requests = [];
    const recorded = [];
    const client = {
        async rpc(name, { p_action: action, p_data: data }) {
            assert.equal(name, 'annual_license_email_jobs');
            if (action === 'claim') return { data: jobs };
            if (action === 'prepare') return { data: data.payload };
            assert.equal(action, 'sent');
            recorded.push(data);
            return { data: { saved: true } };
        },
    };
    const send = async (url, request) => {
        assert.equal(url, 'https://api.resend.com/emails');
        requests.push({ key: request.headers['Idempotency-Key'], payload: JSON.parse(request.body) });
        return Response.json({ id: request.headers['Idempotency-Key'] });
    };

    assert.deepEqual(await deliverAnnualLicenseEmails(client, config, send), { accepted: 2, pending: 0, held: 0 });
    assert.deepEqual(requests.map(delivery => [delivery.key, delivery.payload.to]), [
        ['annual-license/primary-id', [primary.email]],
        ['annual-license/partner-id', ['partner@example.test']],
    ]);
    assert.match(requests[0].payload.text, /4M-000017/);
    assert.doesNotMatch(requests[0].payload.text, /4M-000018/);
    assert.match(requests[1].payload.text, /4M-000018/);
    assert.deepEqual(recorded.map(entry => entry.leaseId).sort(), ['partner-lease', 'primary-lease']);
});

test('retries an uncertain provider response with the same recipient, body and idempotency key', async () => {
    let payload = null;
    const requests = [];
    const client = {
        async rpc(_name, { p_action: action, p_data: data }) {
            if (action === 'claim') return { data: [{ licenseId: 'one', leaseId: 'lease', details: primary, logoUrl, payload }] };
            if (action === 'prepare') return { data: payload ??= data.payload };
            assert.equal(action, requests.length === 1 ? 'retry' : 'sent');
            return { data: { saved: true } };
        },
    };
    const send = async (_url, request) => {
        requests.push([request.headers['Idempotency-Key'], request.body]);
        if (requests.length === 1) throw new Error('Connection lost after upload');
        return Response.json({ id: 'provider-id' });
    };
    assert.equal((await deliverAnnualLicenseEmails(client, config, send)).pending, 1);
    assert.equal((await deliverAnnualLicenseEmails(client, { ...config, sender: 'mail.4mpadel.co.za' }, send)).accepted, 1);
    assert.deepEqual(requests[0], requests[1]);
});

test('a stale lease, alternate recipient or sandbox sender cannot reach the provider', async () => {
    const job = { licenseId: 'one', leaseId: 'lease', details: primary, logoUrl, payload: null };
    const claimed = { async rpc() { throw new Error('No jobs should be claimed'); } };
    const send = async () => assert.fail('No email should be submitted');
    await assert.rejects(() => deliverAnnualLicenseEmails(claimed, { ...config, sender: 'onboarding@resend.dev' }, send), /verified sender/);
    for (const response of [null, { to: ['other@example.test'] }, { to: [primary.email], bcc: ['other@example.test'] }]) {
        const client = {
            async rpc(_name, { p_action: action }) {
                if (action === 'claim') return { data: [job] };
                if (action === 'prepare') return { data: response };
                assert.equal(action, 'retry');
                return { data: { saved: true } };
            },
        };
        const result = await deliverAnnualLicenseEmails(client, config, send);
        assert.equal(result.accepted, 0);
        assert.equal(response === null ? result.held : result.pending, 1);
    }
});
