import { readTournamentAssignments } from '../../utils/tournamentAccess.js';
import { REHEARSAL_TESTER_EMAIL } from '../../utils/privateDrawRehearsal.js';
import { isRetryableAuthError } from './reviewAuthErrors.js';
import { canOpenReviewPage, reviewPages } from './access.js';
import { isClubDirectoryStatus, canManageClubRole } from './clubsData.js';
import { readAll } from './playersData.js';

const publicClubStatuses = ['published', '4m_approved', '4m_premium'];

function matchUser(actual, expected) {
  return Boolean(actual?.id && actual.email && actual.id === expected?.id && actual.email === expected.email);
}

function read(result) {
  if (isRetryableAuthError(result.error)) throw result.error;
  if (result.error && isRetryableAuthError(result)) throw Object.assign(new Error('The access check could not reach 4M.'), { status: result.status });
  if (result.error) throw new Error('Could not verify your Admin permissions. Try signing in again.');
  return result.data;
}

function ownMemberships(rows, key, email, include = () => true) {
  const unique = new Map();
  for (const row of rows || []) {
    const record = row[key];
    if (row.user_email?.toLowerCase() === email.toLowerCase() && record?.id && include(record)) {
      unique.set(record.id, { ...record, member_role: row.role });
    }
  }
  return [...unique.values()].sort((left, right) => String(left.name).localeCompare(String(right.name)));
}

async function organisationClubs(client, organisationIds, excludedIds, signal) {
  if (!organisationIds.length) return [];
  const rows = await readAll(() => client.from('club_organisations')
    .select('organisation_id, club_id, clubs(id,name,status)')
    .in('organisation_id', organisationIds).order('id'), signal);
  const clubs = new Map();
  for (const { organisation_id, club_id, clubs: club } of rows) {
    if (!organisationIds.includes(organisation_id) || !club_id || club?.id !== club_id
      || !isClubDirectoryStatus(club.status) || excludedIds.has(club_id)) continue;
    clubs.set(club_id, { ...club, directory_authority: 'organisation' });
  }
  return [...clubs.values()];
}

// Resolve directory records for the workspace picker. Authentication stays with the caller.
export async function workspaceDirectory(client, {
  user, superAdmin, permissionRow, orgRows, clubRows, federationRows, ownPlayer,
  tournamentAssignments, signal, check, organisationFields = '*',
}) {
  const orgs = ownMemberships(orgRows, 'organisations', user.email, record => record.status === 'approved');
  const managedOrgIds = orgs.filter(org => canManageClubRole(org.member_role)).map(org => org.id);
  const directClubs = ownMemberships(clubRows, 'clubs', user.email);
  const clubs = directClubs.filter(club => publicClubStatuses.includes(club.status));
  const additionalDirectClubs = directClubs
    .filter(club => !publicClubStatuses.includes(club.status) && isClubDirectoryStatus(club.status) && canManageClubRole(club.member_role))
    .map(club => ({ ...club, directory_authority: 'direct' }));
  const federations = ownMemberships(federationRows, 'federations', user.email);
  if (ownPlayer?.id && ownPlayer.email?.toLowerCase() === user.email.toLowerCase()) {
    const created = read(await client.from('organisations').select(organisationFields).eq('created_by', ownPlayer.id).eq('status', 'approved').order('name'));
    const membershipIds = new Set(orgs.map(org => org.id));
    for (const org of created || []) {
      if (org.id && String(org.created_by) === String(ownPlayer.id) && !membershipIds.has(org.id)) {
        orgs.push({ ...org, member_role: 'owner', legacy_owner: true });
      }
    }
  }
  check();
  const direct = permissionRow?.email === user.email && permissionRow.role === 'custom' ? permissionRow : null;
  const allowedTabs = Array.isArray(direct?.allowed_tabs) ? direct.allowed_tabs : [];
  const canDiscoverLinkedClubs = superAdmin || clubs.length > 0 || additionalDirectClubs.length > 0 || allowedTabs.includes('clubs');
  const knownClubIds = new Set([...clubs.filter(club => superAdmin || canManageClubRole(club.member_role)), ...additionalDirectClubs].map(club => club.id));
  const linkedClubs = canDiscoverLinkedClubs
    ? await organisationClubs(client, managedOrgIds, knownClubIds, signal).catch(() => [])
    : [];
  check();
  return {
    role: superAdmin ? 'super_admin' : direct ? 'custom' : orgs.length ? 'org_owner' : clubs.length || additionalDirectClubs.length ? 'club_admin' : federations.length ? 'federation_admin' : 'custom',
    allowed_tabs: allowedTabs,
    module_permissions: direct?.module_permissions || {},
    orgs, org: orgs[0], orgRole: orgs[0]?.member_role,
    clubs, clubRole: clubs[0]?.member_role, hasDirectClubMembership: directClubs.length > 0,
    clubDirectoryClubs: [...additionalDirectClubs, ...linkedClubs],
    tournamentAssignments, federations, federation: federations[0], federationRole: federations[0]?.member_role,
  };
}

function isMessagingEvent(row) {
  return /^[1-9]\d*$/.test(String(row?.id)) && Number.isSafeInteger(Number(row.id));
}

// Row-level security still applies. A public directory record is never a membership.
export async function verifyHostedReviewAccess(client, expectedUser, signal, { discoverMessagingAccess = false } = {}) {
  const check = () => {
    if (signal?.aborted) throw new DOMException('Cancelled', 'AbortError');
  };
  check();
  const { data: first, error: firstError } = await client.auth.getUser();
  check();
  if (isRetryableAuthError(firstError)) throw firstError;
  const user = first?.user;
  if (firstError || !matchUser(user, expectedUser)) throw new Error('Your signed-in account changed or expired. Sign in again.');
  const active = read(await client.rpc('account_is_active'));
  check();
  if (active !== true) throw new Error('An active 4M account is required for this review.');
  const superAdmin = read(await client.rpc('is_super_admin', { user_email: user.email })) === true;
  check();

  let permissions;
  if (!superAdmin && user.email.toLowerCase() === REHEARSAL_TESTER_EMAIL) {
    const canRehearse = read(await client.rpc('can_start_private_draw_rehearsal'));
    if (canRehearse === true) permissions = { role: 'private_rehearsal', allowed_tabs: ['event-mgmt'], module_permissions: {} };
  }
  if (!permissions) {
    const literal = user.email.replace(/[\\%_]/g, '\\$&');
    const [permissionRow, orgRows, clubRows, federationRows, ownPlayer, tournamentAssignments] = await Promise.all([
      superAdmin ? Promise.resolve(null) : client.from('admin_sidebar_permissions').select('email, role, allowed_tabs, module_permissions').eq('email', user.email).maybeSingle().then(read),
      client.from('organisation_members').select('role, user_email, organisations(*)').ilike('user_email', literal).then(read),
      client.from('club_members').select('role, user_email, clubs(*)').ilike('user_email', literal).then(read),
      client.from('federation_members').select('role, user_email, federations(*)').ilike('user_email', literal).then(read),
      client.from('players').select('id, email').ilike('email', literal).maybeSingle().then(read),
      superAdmin ? [] : readTournamentAssignments(client, user.email).catch(() => null),
    ]);
    check();
    permissions = await workspaceDirectory(client, {
      user, superAdmin, permissionRow, orgRows, clubRows, federationRows, ownPlayer,
      tournamentAssignments, signal, check,
    });
    const hasWorkspace = reviewPages.some(page => page !== 'security' && canOpenReviewPage(permissions, page));
    if (discoverMessagingAccess && !canOpenReviewPage(permissions, 'messaging')) {
      // The staff directory is filtered by the same exact assignment rule as sending.
      const openEvents = await Promise.resolve(client.rpc('messaging_event_directory', { p_query: '' })).catch(() => null);
      check();
      let canManageMessages = !openEvents?.error && Array.isArray(openEvents?.data) && openEvents.data.some(isMessagingEvent);
      if (!canManageMessages) {
        // The shared list also includes entered events and retained read-only manager records.
        const events = await Promise.resolve(client.rpc('messaging_api', { p_action: 'events', p_data: {} })).catch(() => null);
        check();
        canManageMessages = !events?.error && Array.isArray(events?.data)
          && events.data.some(event => event?.manager === true && isMessagingEvent(event));
      }
      if (canManageMessages) {
        permissions.messagingEventAccess = true;
        permissions.messagingOnly = !hasWorkspace;
      }
    }
    if (!hasWorkspace && !permissions.messagingEventAccess) {
      const error = new Error('There are no Admin workspaces assigned to this account.');
      error.code = 'NO_ADMIN_WORKSPACES';
      throw error;
    }
  }

  check();
  const { data: final, error: finalError } = await client.auth.getUser();
  check();
  if (isRetryableAuthError(finalError)) throw finalError;
  if (finalError || !matchUser(final?.user, user)) throw new Error('Your signed-in account changed during verification. Sign in again.');
  return { user: { id: user.id, email: user.email }, permissions };
}
