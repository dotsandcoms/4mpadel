import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { build } from 'esbuild';
import puppeteer from 'puppeteer';

const fixtureUrl = 'http://localhost:9321/';
const ownerEmail = 'new.owner@example.test';
const similarProfile = { id: 4814, name: 'Similar address', email: 'new.owner@example.test.example.invalid' };
const ownerProfile = { id: 4815, name: 'Fictional Organiser', email: ownerEmail };

const component = `
import { createRoot } from 'react-dom/client';
import OrganisationRecordDialog from './src/pages/admin-preview/OrganisationRecordDialog.jsx';
import { sendOrganisationOwnerInvitation } from './src/pages/admin-preview/organisationRecords.js';
import { stagingProject } from './src/utils/adminRehearsalTarget.js';

const user = { id: 'fictional-platform-admin', email: 'fixture-admin@example.test' };
const scopeId = 'all';
const client = {
  supabaseUrl: window.stage ? 'https://' + stagingProject + '.supabase.co' : 'https://fixture.invalid',
  auth: {
    getUser: async () => ({ data: { user } }),
    signInWithOtp: async options => {
      window.calls.push({ operation: 'login-link', options });
      return { data: {} };
    },
  },
  rpc: async (name, parameters) => {
    if (name === 'account_is_active') return { data: true };
    if (name === 'is_super_admin') return { data: window.platformAdmin };
    if (name !== 'admin_organisation_records') throw new Error('Unexpected RPC: ' + name);
    window.calls.push({ operation: name, parameters });
    const matchingProfile = window.profiles.find(profile =>
      profile.id === parameters.p_data.player_id && profile.email === parameters.p_data.email);
    if (!window.platformAdmin || !window.emailVerified || !matchingProfile) {
      return { error: { message: 'The proposed owner needs a verified 4M account.' } };
    }
    return { data: { id: parameters.p_organisation_id, action: 'create' } };
  },
  from(table) {
    let selection;
    let pattern;
    let start = 0;
    let end = 499;
    const query = {
      select: columns => { selection = columns; return query; },
      ilike: (column, value) => { pattern = { column, value }; return query; },
      order: () => query,
      range: (offset, highest) => { start = offset; end = highest; return query; },
      abortSignal: () => query,
      then: resolve => {
        const searchingForPlayer = table === 'players' && selection === 'id,name,email';
        if (searchingForPlayer) window.profileSearches.push(pattern);
        const rows = searchingForPlayer ? window.profiles.slice(start, end + 1) : [];
        return Promise.resolve({ data: rows }).then(resolve);
      },
    };
    return query;
  },
  functions: {
    invoke: async (name, options) => {
      window.calls.push({ operation: name, body: options.body });
      return { data: {} };
    },
  },
};
window.attemptStageInvitation = () => sendOrganisationOwnerInvitation(client, {
  action: 'invite_owner', email: 'new.owner@example.test',
}, { userId: user.id, scopeId });
createRoot(document.getElementById('root')).render(<OrganisationRecordDialog
  client={client} session={{ user }} scopeId={scopeId} mode="create" />);
`;

const button = async (page, label) => {
  await page.waitForFunction(text => [...document.querySelectorAll('dialog button')].some(item =>
    item.textContent.trim() === text && !item.disabled), { polling: 50 }, label);
  await page.evaluate(text => {
    [...document.querySelectorAll('dialog button')].find(item => item.textContent.trim() === text && !item.disabled).click();
  }, label);
};
const waitForText = (page, text) => page.waitForFunction(value => document.querySelector('dialog[open]')?.textContent.includes(value), { polling: 50 }, text);
const calls = page => page.evaluate(() => window.calls);

test('organisation onboarding reviews a new owner email before assigning verified ownership', async t => {
  const { outputFiles } = await build({
    stdin: {
      contents: component,
      sourcefile: 'organisation-owner-onboarding-fixture.jsx',
      loader: 'jsx',
      resolveDir: fileURLToPath(new URL('../', import.meta.url)),
    },
    jsx: 'automatic',
    bundle: true,
    write: false,
    platform: 'browser',
    loader: { '.css': 'empty' },
    define: { 'import.meta.env': '{}' },
  });
  const browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox'] });
  t.after(() => browser.close());

  async function withDialog(scenario, verify) {
    const page = await browser.newPage();
    try {
      page.setDefaultTimeout(5000);
      await page.setRequestInterception(true);
      page.on('request', request => {
        if (request.isNavigationRequest() && request.url() === fixtureUrl) {
          return request.respond({ contentType: 'text/html', body: '<div id="root"></div>' });
        }
        return request.abort();
      });
      await page.goto(fixtureUrl);
      await page.evaluate(({ scenario, similarProfile }) => {
        window.stage = scenario === 'stage';
        window.platformAdmin = true;
        window.emailVerified = false;
        window.profiles = [similarProfile];
        window.calls = [];
        window.profileSearches = [];
      }, { scenario, similarProfile });
      await page.addScriptTag({ content: outputFiles[0].text });
      await page.waitForSelector('dialog[open]');
      await verify(page);
    } catch (issue) {
      const details = await page.evaluate(() => ({ text: document.querySelector('dialog')?.innerText, calls: window.calls, profileSearches: window.profileSearches }));
      throw new Error(issue.message + '\n' + JSON.stringify(details), { cause: issue });
    } finally {
      await page.close();
    }
  }

  async function reviewNewEmail(page, address = 'NEW.OWNER@EXAMPLE.TEST') {
    await button(page, 'Invite a new owner by email');
    await page.type('input[type="email"]', address);
    await button(page, 'Review owner login invitation');
  }

  await t.test('invites by email, checks for the exact profile and reviews creation separately', () => withDialog('new-owner', async page => {
    await page.type('input[name="name"]', 'Fictional Padel Club');
    await page.type('input[name="slug"]', 'fictional-padel-club');
    await reviewNewEmail(page);
    await waitForText(page, ownerEmail);
    assert.deepEqual(await calls(page), []);

    await button(page, 'Send owner login invitation');
    await waitForText(page, 'Login link requested for');
    assert.deepEqual(await calls(page), [{
      operation: 'login-link',
      options: {
        email: ownerEmail,
        options: { shouldCreateUser: true, emailRedirectTo: 'https://4mpadel.co.za/profile?new_invite=true' },
      },
    }]);

    await button(page, 'Check for owner profile');
    await waitForText(page, 'The owner’s profile is still pending.');
    assert.equal(await page.$eval('input[name="name"]', item => item.value), 'Fictional Padel Club');
    assert.equal(await page.$eval('input[name="slug"]', item => item.value), 'fictional-padel-club');
    assert.equal(await page.evaluate(() => [...document.querySelectorAll('button')].some(item =>
      item.textContent.includes('Similar address'))), false);
    assert.equal((await calls(page)).length, 1);

    await page.evaluate(owner => {
      window.profiles.push(owner);
      window.emailVerified = true;
    }, ownerProfile);
    await button(page, 'Check again');
    await button(page, 'Select Fictional Organiser (' + ownerEmail + ')');
    await button(page, 'Review organisation creation');
    assert.equal((await calls(page)).length, 1);

    await button(page, 'Confirm create organisation');
    await waitForText(page, 'Organisation action confirmed.');
    const actions = await calls(page);
    assert.deepEqual(actions.map(action => action.operation), ['login-link', 'admin_organisation_records', 'send-email']);
    assert.match(actions[1].parameters.p_organisation_id, /^[0-9a-f-]{36}$/);
    assert.deepEqual(actions[1].parameters.p_expected, {});
    assert.equal(actions[1].parameters.p_action, 'create');
    assert.deepEqual(actions[1].parameters.p_data, {
      name: 'Fictional Padel Club',
      slug: 'fictional-padel-club',
      player_id: ownerProfile.id,
      email: ownerEmail,
    });
    assert.deepEqual(actions[2].body, {
      to: ownerEmail,
      template: 'org_approved',
      variables: { orgName: 'Fictional Padel Club' },
    });
    const searchPatterns = await page.evaluate(() => window.profileSearches.map(search => search.value));
    assert(searchPatterns.length >= 2);
    assert.deepEqual([...new Set(searchPatterns)], ['%new.owner@example.test%']);
  }));

  await t.test('rejects invalid addresses and checks current platform authority again before sending', () => withDialog('permission', async page => {
    await reviewNewEmail(page, 'invalid-address');
    await waitForText(page, 'Enter one valid email address');
    assert.deepEqual(await calls(page), []);
    await page.$eval('input[type="email"]', item => item.select());
    await page.type('input[type="email"]', ownerEmail);
    await button(page, 'Review owner login invitation');
    await waitForText(page, ownerEmail);
    await page.evaluate(() => { window.platformAdmin = false; });
    await button(page, 'Send owner login invitation');
    await waitForText(page, 'A current module or membership permission is required');
    assert.deepEqual(await calls(page), []);
  }));

  await t.test('does not expose or send owner email invitations from a Staging client', () => withDialog('stage', async page => {
    await waitForText(page, 'Email invitations are unavailable in Staging.');
    assert.equal(await page.evaluate(() => [...document.querySelectorAll('button')].some(item =>
      item.textContent.includes('Invite a new owner by email'))), false);
    const issue = await page.evaluate(async () => {
      try {
        await window.attemptStageInvitation();
      } catch (error) {
        return error.message;
      }
    });
    assert.match(issue, /unavailable in Staging/);
    assert.deepEqual(await calls(page), []);
  }));
});
