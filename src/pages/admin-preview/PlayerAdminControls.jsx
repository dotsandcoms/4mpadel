import { Building2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { readPlayerWorkspaces } from './playerWorkspaces.js';

export function PlayerWorkspaceBanner({ workspace, onLeave }) {
  return <aside className="pp-workspace-banner" aria-label="Acting on behalf of a player">
    <div><small>Admin · Acting on behalf of</small><strong>{workspace.player.name || 'Player #' + workspace.player.id}</strong></div>
    <button type="button" onClick={() => onLeave(true)}>Player view</button>
    <button type="button" onClick={() => onLeave()}>Exit impersonation</button>
  </aside>;
}

export function OpenPlayerAdmin({ player, userId, scopeId, client, onOpen }) {
  const [state, setState] = useState(null);
  useEffect(() => {
    if (!state?.loading) return;
    const controller = new AbortController();
    const { signal } = controller;
    const context = { userId, scopeId, isCurrent:() => !signal.aborted };
    readPlayerWorkspaces(client, player, context, signal)
      .then(menu => { if (!signal.aborted) onOpen(player, menu); })
      .catch(error => {
        if (!signal.aborted) setState({ error: error instanceof Error ? error.message : 'Could not verify this player’s workspaces. Try again.' });
      });
    return () => controller.abort();
  }, [player, userId, scopeId, client, state, onOpen]);
  return <><button type="button" className="ap-secondary pp-open-admin" disabled={state?.loading}
    onClick={() => setState({ loading:true })}><Building2 size={16} aria-hidden="true" />{state?.loading ? 'Checking workspaces…' : 'Open Admin'}</button>
    {state?.error && <p role="alert">{state.error}</p>}</>;
}
