import { helpTicketFromSearch } from '../../utils/helpLinks';
import { useHelpUnread } from './useHelpUnread';
import React, { useState } from 'react';
import EventMessaging from './EventMessaging';
import EventMessagingPreview from './EventMessagingPreview';
import EventFinance from './EventFinance';
import HelpRequestsAdmin from './HelpRequestsAdmin';
import PrivateDrawRehearsal, { PrivateRehearsalEvents } from './PrivateDrawRehearsal';
import { canSeePrivateRehearsal } from '../../utils/privateDrawRehearsal';

const EventManagement = ({ allowedEvents, permissions, userEmail, impersonatedEmail }) => {
    const [section, setSection] = useState(() => new URLSearchParams(window.location.search).get('section') === 'help' ? 'help' : 'entries');
    const help = useHelpUnread(!impersonatedEmail);
    const [rehearsalEventId, setRehearsalEventId] = useState(null);
    const canRehearse = canSeePrivateRehearsal(userEmail, permissions);
    if (rehearsalEventId && canRehearse) return <PrivateDrawRehearsal eventId={rehearsalEventId} onClose={() => setRehearsalEventId(null)} />;
    if (permissions?.rehearsalOnly) return canRehearse && <div className="space-y-5">
        <PrivateRehearsalEvents onStart={setRehearsalEventId} />
    </div>;
    const messaging = impersonatedEmail
        ? <EventMessagingPreview key={impersonatedEmail} email={impersonatedEmail} />
        : <EventMessaging />;
    const sections = [['entries', 'Entries & finances'], ['messages', 'Event messages'], ['help', 'Help requests']];
    if (canRehearse) sections.push(['rehearsal', 'Private rehearsal']);

    return <div className="space-y-6">
        <nav aria-label="Event management sections" className="flex flex-wrap gap-3">
            {sections.map(([key, label]) =>
                <button type="button" key={key} aria-pressed={section === key} onClick={() => setSection(key)}
                    className={`min-h-11 rounded-xl border px-5 py-3 text-sm font-semibold ${section === key ? 'border-padel-green text-padel-green' : 'border-white/15 text-gray-400'}`}>{label}{key === 'help' && help.unread > 0 ? ` (${help.unread})` : ''}</button>)}
        </nav>
        {section === 'rehearsal' && canRehearse ? <PrivateRehearsalEvents onStart={setRehearsalEventId} /> : section === 'help' ? (impersonatedEmail
            ? <p className="text-sm text-gray-400">Sign in as the organisation to view and respond to its Help Requests.</p>
            : <HelpRequestsAdmin initialTicket={helpTicketFromSearch(window.location.search)} unread={help.unread} revision={help.revision} onChange={help.refresh} />) : section === 'messages' ? messaging : <EventFinance allowedEvents={allowedEvents} isEventManagementModule={true} onStartRehearsal={canRehearse ? setRehearsalEventId : undefined} />}
    </div>;
};

export default EventManagement;
