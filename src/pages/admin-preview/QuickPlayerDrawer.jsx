import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Dialog, PlayerDrawer } from './PlayersWorkspace';
import PlayerProfileEditDialog from './PlayerProfileEditDialog';
import { loadPlayerProfile, playerAccess } from './playersData';

export default function QuickPlayerDrawer({ playerId, initialTab, client, session, scopeId, permissions,
  canManageLicences, season, registerLocation, onClose, onSaved }) {
  const navigate = useNavigate();
  const [profile, setProfile] = useState(null);
  const [editing, setEditing] = useState(false);
  const { canEditProfile, canManageAccounts } = playerAccess(permissions, scopeId);
  const userId = session?.user?.id;
  useEffect(() => {
    if (!userId || !playerId) return;
    const controller = new AbortController();
    const publish = result => {
      if (!controller.signal.aborted) setProfile({ ...result, playerId, userId, scopeId, client });
    };
    loadPlayerProfile(client, playerId, controller.signal).then(publish)
      .catch(() => publish({ error: 'This profile could not be loaded in your workspace.' }));
    return () => controller.abort();
  }, [client, playerId, scopeId, userId]);
  const current = profile?.playerId === playerId && profile?.userId === userId &&
    profile?.scopeId === scopeId && profile?.client === client ? profile : null;
  if (!current?.player) return <Dialog title="Player profile" drawer onClose={onClose}>
    <div className="pp-drawer-body">{current?.error ? <p role="alert">{current.error}</p> : <p role="status">Loading profile…</p>}</div>
  </Dialog>;
  return <div className="pp-workspace pp-quick">
    <PlayerDrawer key={playerId} quick player={current.player} initialTab={initialTab} client={client}
      userId={userId} scopeId={scopeId} canManageLicences={canManageLicences} season={season}
      registerLocation={registerLocation} canEditProfile={canEditProfile} onClose={onClose}
      onAction={() => setEditing(true)} onPlayer={id => navigate('/admin-preview/players?view=directory&player=' + encodeURIComponent(id))}/>
    {editing && canEditProfile && <PlayerProfileEditDialog client={client} player={current.player}
      userId={userId} scopeId={scopeId} canManageLicences={canManageLicences}
      canManageIdentity={canManageAccounts} canAssignPlayerTeams={canManageAccounts}
      playerTeamsAvailable={current.playerTeamsAvailable} onClose={() => setEditing(false)}
      onSaved={saved => {
        setEditing(false);
        setProfile({ ...current, player: { ...current.player, ...saved } });
        onSaved?.();
      }}/>}
  </div>;
}
