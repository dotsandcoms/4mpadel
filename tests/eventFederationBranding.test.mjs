import assert from 'node:assert/strict';
import test from 'node:test';
import { fetchEventFederationBranding, fetchPublishedFederationBranding } from '../mobile/src/lib/federation-branding.ts';

function federationClient(result) {
    const filters = [];
    const query = {
        eq(column, value) {
            filters.push([column, value]);
            return query;
        },
        async maybeSingle() { return result; },
    };
    const client = {
        from(table) {
            assert.equal(table, 'federations');
            return { select: () => query };
        },
    };
    return { client, filters };
}

const sapa = { name: 'South African Padel Association', short_name: 'SAPA', slug: 'sapa', logo_url: 'https://example.com/sapa-new.png' };

test('event branding uses the published linked federation logo and profile slug', async () => {
    const { client, filters } = federationClient({ data: sapa });
    const branding = await fetchEventFederationBranding(client, { federation_id: 'linked-id', federation_sanction_status: 'approved', sapa_status: 'Major' });
    assert.deepEqual(filters, [['status', 'published'], ['id', 'linked-id']]);
    assert.deepEqual(branding, { name: sapa.name, shortName: 'SAPA', slug: sapa.slug, logoUrl: sapa.logo_url });
});

test('legacy SAPA events and standalone SAPA branding look up the published SAPA profile', async () => {
    const { client, filters } = federationClient({ data: sapa });
    assert.equal((await fetchEventFederationBranding(client, { sapa_status: ' S Gold ' })).logoUrl, sapa.logo_url);
    assert.equal((await fetchPublishedFederationBranding(client)).logoUrl, sapa.logo_url);
    assert.deepEqual(filters, [['status', 'published'], ['slug', 'sapa'], ['status', 'published'], ['slug', 'sapa']]);
});

test('weekly, unrelated and unapproved events do not request federation branding', async () => {
    const { client, filters } = federationClient({ data: sapa });
    for (const event of [
        { is_weekly: true, federation_id: 'linked-id' },
        { sapa_status: 'Not sanctioned' },
        { sapa_status: 'FIP' },
        { federation_id: 'linked-id', federation_sanction_status: 'pending', sapa_status: 'Bronze' },
        { federation_id: 'linked-id', federation_sanction_status: 'rejected', sapa_status: 'Gold' },
    ]) {
        assert.equal(await fetchEventFederationBranding(client, event), null);
    }
    assert.deepEqual(filters, []);
});

test('missing, removed or unavailable logos leave the branding empty', async () => {
    for (const result of [{ data: null }, { data: { ...sapa, logo_url: ' ' } }, { error: new Error('Offline') }]) {
        const { client } = federationClient(result);
        assert.equal(await fetchPublishedFederationBranding(client), null);
    }
});
