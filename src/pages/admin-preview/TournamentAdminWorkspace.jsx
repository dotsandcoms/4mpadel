import { lazy, Suspense, useState } from 'react';
import TournamentWorkspace from './tournament/TournamentWorkspace.jsx';
import EventEditingDialog from './EventEditingDialog.jsx';
import CreateEventDialog from './CreateEventDialog.jsx';

const QuickPlayerDrawer = lazy(() => import('./QuickPlayerDrawer'));

// Calendar owns event setup; Tournament Manager owns its deployed tm_* workflow.
export default function TournamentAdminWorkspace({ client, session, scopeId, refreshRevision, playerAccess, canBuildEvents, hostEvent, impersonatedEvent, returnHref, verifiedEventList, renderEventMessages, renderEventHelp }) {
  const [playerId, setPlayerId] = useState(null);
  const [editor, setEditor] = useState(null);
  const [revision, setRevision] = useState(0);
  const close = result => {
    setEditor(null);
    if (result?.refresh) setRevision(value => value + 1);
  };
  return <>
    <TournamentWorkspace onPlayer={playerAccess ? setPlayerId : undefined} client={client} session={session} scopeId={scopeId} refreshRevision={`${refreshRevision}:${revision}`}
      canBuildEvents={canBuildEvents} canAwardRankingPoints={canBuildEvents || Boolean(impersonatedEvent)} hostEvent={hostEvent} impersonatedEvent={impersonatedEvent} returnHref={returnHref}
      verifiedEventList={verifiedEventList} renderEventMessages={renderEventMessages} renderEventHelp={renderEventHelp}
      onCreateEvent={canBuildEvents ? () => setEditor({ mode: 'create' }) : undefined}
      onEditEvent={canBuildEvents ? (event, options) => setEditor({ mode: 'edit', event, ...options }) : undefined}/>
    {playerId && playerAccess && <Suspense fallback={<p role="status">Opening player profile…</p>}>
      <QuickPlayerDrawer key={playerId} playerId={playerId} client={client} session={session}
        scopeId={scopeId} {...playerAccess} onClose={() => setPlayerId(null)}/>
    </Suspense>}
    {canBuildEvents && editor?.mode === 'create' && <CreateEventDialog client={client} session={session} scopeId={scopeId} onClose={close}/>}
    {canBuildEvents && editor?.mode === 'edit' && <EventEditingDialog client={client} session={session} scopeId={scopeId} event={editor.event} initialSection={editor.section} initialDivisionId={editor.divisionId} onClose={close}/>}
  </>;
}
