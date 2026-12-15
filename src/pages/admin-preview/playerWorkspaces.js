import { startTransition, useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { SUPER_ADMIN_EMAILS } from '../../hooks/useAdminPermissions';
import { verifyPlayerAccountAccess, verifySelectedPlayer } from './playerAccountActions.js';
import { canOpenPlayerPage, reviewPages } from './access.js';
import { workspaceDirectory } from './hostedReviewAccess.js';
import { readAll } from './playersData.js';

const normal = value => String(value || '').trim().toLowerCase();
const orgFields = 'id,name,status,created_by';

// A navigation filter for a verified platform operator. No sign-in or player session is created.
export async function readPlayerWorkspaces(client, player, context, signal) {
  const check = () => {
    if (signal.aborted || !context.isCurrent()) throw new Error('The selected player changed.');
  };
  const selected = await verifySelectedPlayer(client, player, context);
  const email = normal(selected.email);
  if (!email) throw new Error('This player has no email linked to Admin.');
  const literal = email.replace(/[\\%_]/g, '\\$&');
  const membership = (kind, fields) => readAll(() => client.from(kind + '_members')
    .select('role,user_email,' + kind + 's(' + fields + ')')
    .ilike('user_email', literal).order(kind + '_id'), signal);
  const [grants, orgRows, clubRows, federationRows, identities] = await Promise.all([
    readAll(() => client.from('admin_sidebar_permissions').select('email,role,allowed_tabs,module_permissions')
      .ilike('email', literal).order('email'), signal),
    membership('organisation', orgFields),
    membership('club', 'id,name,status'),
    membership('federation', 'id,name'),
    readAll(() => client.from('players').select('id,email').ilike('email', literal).order('id'), signal),
  ]);
  check();
  const matches = identities.filter(row => normal(row.email) === email);
  const exact = grants.filter(row => normal(row.email) === email);
  if (matches.length !== 1 || String(matches[0].id) !== String(selected.id) || exact.length > 1) {
    throw new Error('This email does not identify a single player and access record.');
  }
  const grant = exact[0];
  const directory = await workspaceDirectory(client, {
    user: { email }, superAdmin: grant?.role === 'super_admin' || SUPER_ADMIN_EMAILS.includes(email),
    permissionRow: grant && { ...grant, email }, orgRows, clubRows, federationRows,
    ownPlayer: selected, tournamentAssignments: [], signal, check, organisationFields: orgFields,
  });
  await verifyPlayerAccountAccess(client, context);
  check();
  // Account security is personal to the operator. Super-admin status alone provides no player session.
  const pages = reviewPages.filter(page => canOpenPlayerPage(directory, page));
  if (!pages.length) throw new Error('This player has no organisation, club, federation or Admin workspaces assigned.');
  const first = pages.includes('events') ? 'events' : pages[0];
  return { directory, first };
}

export function usePlayerWorkspace(client, userId, operator) {
  const location = useLocation();
  const navigate = useNavigate();
  const [view, setView] = useState(null);
  const [revision, setRevision] = useState(0);
  const verified = operator?.role === 'super_admin' && userId && userId === view?.userId;
  const returning = verified && location.state?.playerTesting && location.pathname === view.pathname
    && location.search === view.search;
  const current = verified && !returning ? view : null;
  const open = (player, menu) => {
    if (!userId || operator?.role !== 'super_admin' || !location.state?.playerTesting) return;
    setRevision(0);
    setView({ userId, player: { id:player.id, name:player.name, email:player.email, image_url:player.image_url },
      menu, pathname:location.pathname, search:location.search });
    navigate('/admin/' + menu.first, { state:{ openingPlayerWorkspace:true } });
  };
  const leave = (resume = false) => {
    if (!view) return;
    // Restore the operator's menu together with their original page.
    startTransition(() => {
      if (!resume) setView(null);
      navigate({ pathname:view.pathname, search:view.search }, {
        replace:true, state:resume ? { playerTesting:true } : { managePlayer:true },
      });
    });
  };
  useEffect(() => {
    if (!verified || returning || view.expired) return;
    const controller = new AbortController();
    const { signal } = controller;
    const context = { userId, scopeId:'all', isCurrent:() => !signal.aborted };
    const refresh = async () => {
      try {
        const menu = await readPlayerWorkspaces(client, view.player, context, signal);
        if (JSON.stringify(menu) === JSON.stringify(view.menu)) return;
      } catch { /* Close stale workspaces on a failed access check. */ }
      if (!signal.aborted) setView(previous => previous === view ? { ...view, expired:true } : previous);
    };
    // Entry was just checked by Open Admin. Recheck on navigation or return to this tab.
    if (revision || !location.state?.openingPlayerWorkspace) refresh();
    window.addEventListener('focus', refresh);
    return () => { controller.abort(); window.removeEventListener('focus', refresh); };
  }, [client, userId, verified, view, returning, revision, location.pathname, location.state?.openingPlayerWorkspace]);
  return { current, resume: returning ? view.player : null, open, leave, recheck: () => setRevision(value => value + 1) };
}
