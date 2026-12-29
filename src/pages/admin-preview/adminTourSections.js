// Only these labelled tab bars opt into navigation. Button text, badges,
// input values and record contents never become instructions.
function tabs(bar, descriptions) {
  return Object.entries(descriptions).map(([id, description]) => {
    const [title, text] = Array.isArray(description) ? description : [id, description];
    return [`[aria-label="${bar}"] > [data-tour-tab="${id}"]`, title, text, { bar }];
  });
}

const messages = {
  'Message channels': [
    ...tabs('Messaging workspace', {
      'Event messages': 'Choose an event to manage announcements and discussions for its participants.',
      'Player messages': 'Find a private conversation or start one with selected players. Check the recipients before replying.',
    }),
    ['.ap-comms-event-picker', 'Choose the event', 'Select the event first. Its conversation history, audience and moderation tools load together.'],
    ...tabs('Event channel', {
      Announcements: 'Read previous organiser updates here. Check the pinned notice before posting a replacement.',
      Discussions: 'Read the conversation in order. A reply here goes into the event discussion.',
      'Player messages': 'Open the player conversations for this event. Check the names in the thread before you reply.',
    }),
  ],
  'Write and moderate': [
    ['[aria-label="Compose event message"] fieldset', 'Set the audience', 'Choose the whole event or narrow the audience with the available filters. Check the resulting group before writing.'],
    ['[aria-label="Compose event message"] textarea', 'Write the message', 'Include the division, time and place for a schedule change. Check whether this is a reply or a new announcement.'],
    ['[aria-label="Compose event message"] .ap-primary', 'Review the message', 'Check the audience and message in the review. Use the final send or publish button only when you are ready to deliver it.'],
    ['[aria-label="Push delivery"]', 'Check delivery', 'Check delivery for the existing announcement before sending another copy. A post can be visible even when a phone alert fails.'],
    ['[aria-label="Event moderation"] .ap-comms-actions', 'Moderate discussion', 'Pause the discussion if needed. Open Event reports to review flagged messages or Discussion access to check entrants.'],
    ['[aria-label="Player conversations"] .ap-comms-row-button', 'Open a conversation', 'Choose a conversation to read its history. Check the members before sending a private message.'],
    ['[aria-label="Recipients"]', 'Select recipients', 'Find the intended player and check each person you add. Remove anyone who should not receive the message.'],
    ['[aria-label="Player messages"] textarea', 'Send a private message', 'Check the selected conversation and draft together. Send shares the message with the people in that thread.'],
  ],
};

const help = {
  'Request queue': [
    ...tabs('Help request views', {
      'All requests': 'Look here for earlier conversations, including resolved requests. Use search to find a particular ticket.',
      'Open requests': 'See requests that still need a response. Opening this queue clears the search and team filters.',
    }),
    ['.ap-comms-filter input', 'Find a request', 'Enter a name, email or ticket number. Clear the search if you cannot find the request.'],
    ['.ap-comms-filter label:nth-child(2)', 'Request status', 'Filter by status to find outstanding work or a previously resolved issue.'],
    ['.ap-comms-filter label:nth-child(3)', 'Responsible team', 'Choose Organisers or 4M support to see who is handling the issue.'],
    ['.ap-comms-table .ap-comms-row-button', 'Open a ticket', 'Select the ticket to read the full thread and see its event, requester and assigned team.'],
  ],
  'Help conversation': [
    ['[aria-label="Request details"] h3', 'Request details', 'Check the event, topic and requester before responding.'],
    ['[aria-label="Help conversation"] h2', 'Request history', 'Read earlier replies so the player does not have to repeat the issue. Load older messages if needed.'],
    ['[aria-label="Help conversation"] textarea', 'Reply to the player', 'Write the next action and who will take it. Send reply adds it to this ticket.'],
    ['[aria-label="Help conversation"] .ap-comms-actions:last-child', 'Resolve or reopen', 'Resolve the request when the issue is handled. Reopen a resolved request before sending a follow-up.'],
  ],
};

const tournaments = {
  'Tournament selection': [
    ['.tm-body > .tm-actions > button.primary', 'Create a tournament', 'Start the event setup. Confirm the host and playing dates before adding divisions.'],
    ['.tm-body > .tm-actions > a', 'Ranking points review', 'Open the ranking queue to check finished competitions and upcoming points setup.'],
    ['[aria-label="Search tournaments"]', 'Find a tournament', 'Enter part of the tournament or venue name. Only tournaments available to this account appear.'],
    ['.tm-event-card', 'Open the tournament', 'Check the venue and date on the card. Open it, then use the compass for the tournament’s own tabs.'],
    ['[aria-label="Tournament phase"]', 'Tournament phase', 'Use the current stage to see how far play has progressed. A single division can still have work outstanding.'],
    ['.tm-event-heading [aria-label="Refresh"]', 'Refresh tournament', 'Save local edits first. Refresh to see new scores, bookings and changes made by other operators.'],
  ],
  'Ranking points': [
    ...tabs('Ranking points workspaces', {
      'Finished tournaments': 'Check completed events for results awaiting review. Inspect the division and points before handing them over.',
      'Upcoming setup': 'Check points rules and ranking eligibility before play. Open the event to correct missing division settings.',
    }),
    ['[aria-label="Ranking queue pages"]', 'More competitions', 'Use the page controls to work through earlier tournaments without changing their review status.'],
  ],
  'Tournament tabs': tabs('Tournament workspaces', {
    overview: ['Overview', 'Start with the next action and division progress. Check which draws, court bookings or scores are still missing.'],
    details: ['Event details', 'Set playing days, hours and available courts. Save availability before scheduling matches.'],
    players: ['Players', 'Choose a division, find each pair and check eligibility, partners and licence status before seeding.'],
    divisions: ['Divisions', 'Check each division’s format, entry count and seeding rules. Resolve missing players before preparing the draw.'],
    draws: ['Draws', 'Choose a division, review the opening positions and preview the bracket. Publishing makes the draw visible to players.'],
    schedule: ['Schedule', 'Place matches on available courts. Check rest times and conflicts across divisions before publishing the timetable.'],
    results: ['Results', 'Follow live courts and enter scores. Review winners and standings before finalising the competition.'],
    messaging: ['Messaging', 'Send tournament updates or moderate the discussion. Check the channel and entrants before posting.'],
    help: ['Help requests', 'Review tickets for this tournament. Reply in the existing thread and resolve it after helping the player.'],
    finances: ['Finances', 'Check entry payment status here. Use the event income statement to reconcile actual receipts and payouts.'],
    activity: ['Activity log', 'Trace changes to draws, schedules and results. Compare the operator and time with the action you expected.'],
    access: ['Access', 'Review assigned staff. Give each person only the scoring or operating permissions needed for this tournament.'],
  }),
  'Competition setup': [
    ['[aria-label="Tournament next step"]', 'Next step', 'Read the outstanding requirement and follow its shortcut to continue from the right division.'],
    ['.tm-progress-table', 'Division progress', 'Compare divisions on the same schedule. Follow the outstanding stage on a row to work on that division.'],
    ['.tm-court-day', 'Set court hours', 'Tick a playing day, set its start and end time, and enter the number of courts available that day.'],
    ['.tm-court-day ~ .tm-actions', 'Save availability', 'Resolve any warnings and save the hours. Schedule uses the saved availability across all divisions.'],
    ['[aria-label="Select draw division"]', 'Select the division', 'Choose the division before editing. Its roster, format and draw can differ from the next one.'],
    ['[aria-label="Search players"]', 'Check entrants', 'Find a player and check the partner, division and any eligibility warning on that entry.'],
    ['.tm-player-table .tm-table-link', 'Inspect a player', 'Open a name for the linked profile. Confirm the identity before correcting an entry.'],
    ['.tm-draw-setting', 'Configure the draw', 'Check the competition format, groups and seeding against the confirmed entries. Review the effect of any change before saving.'],
    ['[aria-label="Draw setup summary"]', 'Review draw setup', 'Check the selected format and entry count before generating positions. Review byes and seeded pairs before release.'],
    ['[aria-label="Group positions"]', 'Check group positions', 'Review each group for missing or misplaced teams before confirming the opening round.'],
    ['[aria-label="Draw round"]', 'Inspect the bracket', 'Switch rounds to follow the path from the opening matches to the final. Check both sides of the draw.'],
    ['[aria-label="Edit saved opening positions"]', 'Edit opening positions', 'Review the existing draw and proposed pairings together before saving a change.'],
  ],
  'Courts and times': [
    ['.tm-schedule-controls', 'Plan the timetable', 'Check available courts and match lengths. Review unscheduled matches before releasing the timetable.'],
    ['[aria-label="Schedule day"]', 'Choose a day', 'Select a playing date to see bookings for that day. Check the date again before moving a match.'],
    ...tabs('Schedule view', {
      'Day list': 'Scan bookings in time order and open one to inspect its match and court.',
      'Court grid': 'Compare courts side by side. Look for gaps or overlaps at the same time.',
    }),
    ['.tm-calendar-scroll .tm-court-head', 'Read a court column', 'Follow the column down to the desired time. Check existing fixtures before placing another match.'],
    ['.tm-schedule-booking', 'Check a booking', 'Open the booking to review its players, start time and court before confirming a move.'],
    ['.tm-screen-toggle', 'Expand the schedule', 'Use the larger view to compare busy courts. Exit the expanded view to return to the other tabs.'],
  ],
  'Match day': [
    ...tabs('Results view', {
      'Live courts': 'Find a match by court and check the players before starting or updating it.',
      'Results & standings': 'Review completed scores and division standings, then check for outstanding matches before finishing.',
    }),
    ['[aria-label="Filter results by division"]', 'Narrow the results', 'Select one division to check its scores and standings without the other draws.'],
    ['[aria-label="Find match"]', 'Find a match', 'Search the match queue and confirm the round and players before entering a result.'],
    ['[aria-label="Filter matches by draw"]', 'Select a draw', 'Limit the match queue to the draw you are scoring. Check that a plate match is in the right bracket.'],
    ['.tm-live-card', 'Inspect a live court', 'Check both sides, set scores and match status. Open the match controls to review or update play.'],
    ['.tm-finish-divisions', 'Check final standings', 'Resolve outstanding matches and check the winner of each division before confirming completion.'],
    ['[aria-label="Assign a scorer"]', 'Assign a scorer', 'Use the correct account and check existing assignments before granting scoring access.'],
    ['.tm-field-row input[type="email"]', 'Assign staff access', 'Enter the existing account email. Review the selected capabilities before saving the assignment.'],
    ['.tm-activity-actor', 'Identify the operator', 'Read the recorded action and time alongside the operator to trace a change.'],
  ],
  ...messages, ...help,
};

const events = {
  'Event Manager views': [
    ...tabs('Event Manager views', {
      Dashboard: 'Find an event and follow its registrations, playing dates and current stage. The filters below narrow the list.',
      'Financial view': 'Compare collections, estimated fees and organiser balances. Open an event name to see its income statement.',
    }),
    ['[data-tour="players"]', 'Player directory', 'Open Players to find a profile across events. Search by player ID or email to distinguish similar names.', { destination: 'players', payload: { view: 'directory' } }],
    ['[data-tour="licences"]', 'Licences & membership', 'Open the licence register to check annual or temporary coverage for a player.', { destination: 'licenses' }],
    ['.em-workspace .ap-heading-actions .ap-primary', 'Calendar and setup', 'Go to Calendar to create a listing or check its dates, divisions and publishing settings.', { destination: 'calendar' }],
    ['[data-tour="bulk-sync"]', 'Review imported rosters', 'Compare linked RankedIn divisions with their 4M entries. Check additions, changes and removals before confirming a sync.'],
  ],
  'Find events': [
    ['[data-state="Open events"]', 'Open events', 'Show events still being managed. An open event can already be past its playing dates.'],
    ['[data-state="Live"]', 'Live events', 'Limit the list to events in progress. Use this view when checking entries on match day.'],
    ['[data-state="Upcoming"]', 'Upcoming events', 'See what is coming up and check each entry deadline before following up with players.'],
    ['[data-state="Complete"]', 'Completed events', 'Find completed events to check results, unresolved payments or organiser balances.'],
    ['.em-directory .ap-filter-search', 'Find an event', 'Try an event name, organiser, venue or city. Your other filters still apply.'],
    ['.em-bronze-filter', 'Show Bronze events', 'Turn this on to include Bronze tournaments in the list. This only changes the list you see.'],
    ['.em-status-filter', 'Check past events', 'Choose Complete for finished events or All statuses to search across stages.'],
    ['.em-tiers summary', 'Filter by tier', 'Choose one or more event tiers. All tiers clears that selection. Check the Bronze switch if a tournament is missing.'],
    ['.em-columns summary', 'Choose columns', 'Show the fields you need and arrange them for comparison. Changing the layout leaves the event data intact.'],
  ],
  'Event list': [
    ['.em-table thead button', 'Sort the list', 'Select a column heading to sort by that field. Select it again to reverse the order.'],
    ['.em-table [data-field="event"] button', 'Open an event', 'Select the event name or the arrow on the right. Use the compass inside the event to tour its tabs and entry tools.'],
    ['.em-table [data-field="close"]', 'Registration deadline', 'Reg closes in shows how long players have left to register. Check this deadline separately from the playing dates.'],
    ['.em-table [data-field="entries"]', 'Read entry totals', 'Compare total entries with paid and complimentary entries. Open the event to check individual registrations.'],
    ['.em-table [data-field="money"]', 'Collected and billed', 'Compare the amount collected with the amount billed. The line marked o/s shows the outstanding balance. Open the event to check unpaid entries.'],
    ['.em-table [data-field="licence"]', 'Player licences', 'Check coverage by player. Open the roster to find anyone who needs a licence for this event.'],
    ['.em-table [data-field="action"] button', 'Follow the next action', 'Check the event’s review or payment status. Open the suggested action and verify the record before confirming anything.'],
    ['.em-row-actions [title="Remove from Event Manager"]', 'Remove from Event Manager', 'The minus button starts a removal review. Check the event and the consequences before you confirm.'],
    ['.em-guide button', 'Clear filters', 'Remove the current search, tier and status restrictions to find an event outside this selection.'],
    ['[aria-label="Event pages"]', 'Browse more events', 'Use the page controls to move through the matching events with the same filters.'],
  ],
  'Event finances': [
    ['.em-finance-cards', 'Compare financial totals', 'Check billed and collected amounts alongside estimated fees and the remaining organiser balance.'],
    ['.em-finance .em-finance-filter', 'Filter financial records', 'Set an event status, next action or start month to isolate the events you need to reconcile.'],
    ['[aria-label="Financial overview"] tbody .ap-text-button', 'Open the statement', 'Choose the event name for the payout calculation, receipts and individual ledger entries.'],
    ['[data-amount="balance"]', 'Still owed', 'Check the balance after fees and recorded payouts. Amounts paid directly to organisers are excluded.'],
  ],
};

const event = {
  'Event actions': [
    ['.ap-back-button', 'Back to events', 'Return to the event list to choose another tournament. Finish any changes to the current record first.'],
    ['.ap-event-demo-meta', 'Check the event', 'Compare the event stage, paid entries, net income and outstanding amount before following up.'],
    ['[data-tour="event-completion"]', 'Complete or reopen', 'Check final results before marking the event complete. Reopening can put a payout on hold. This control does not transfer funds.'],
    ['[data-tour="event-sync"]', 'Sync entries', 'Review the linked RankedIn competition and division before syncing entries.'],
    ['[data-tour="event-export"]', 'Export event records', 'Choose the report that matches your task. Registration lists include private player information, so share them only with authorised staff.'],
    ['[aria-label="Event options"]', 'Event options', 'Open the three dots for event setup and management. Check which event and dates you are editing before confirming changes.'],
    ['.ap-page-heading .ap-imported-actions', 'Imported event actions', 'Reload records for the latest roster. Check the source event before reviewing any changes to imported entries.'],
  ],
  'Event tabs': tabs('Event record sections', {
    Overview: 'Read the event totals, check each division and follow outstanding work from entry health and recent activity.',
    Players: 'Open teams, solo entries, registrations and payment exceptions. Add a player or team from this section.',
    Draws: 'Check the status of each division. Open the relevant draw, schedule or results tool to continue the competition.',
    Messaging: 'Read event conversations, write updates for entrants and reply to help requests.',
    Finances: 'Trace billed fees through collections, deductions and payouts in the income statement.',
  }),
  'Overview tabs': tabs('Event overview sections', {
    Overview: ['Summary', 'Review event status, divisions, entry health and recent activity.'],
    'Activity log': 'Look up an action and check who made the change and when it happened.',
  }),
  'Event players': [
    ...tabs('Event player sections', {
      Teams: 'Find a pair by player or division. Open either player to compare payments, licences and the actions available for the team.',
      'Solo entries': 'Find players without a recorded partner. Check the division and eligibility before arranging a pairing or move.',
      Registrations: 'View individual entries, including the partner and payment source. Select a row to review the booking.',
      'Needs attention': 'Start with the flagged issue. Check the player’s payment and eligibility before changing a registration.',
    }),
    ['.ap-event-subnav [data-tour="add-entry"]', 'Add a player or team', 'Choose the division and look up each player. Check the partner and fee before saving the registration.'],
  ],
  'Event draws': tabs('Event draw sections', {
    Draws: ['Tournament draws', 'Open the draw for the relevant division.'],
    League: 'Choose a club or team format. The first saved setup determines which league tools this event uses.',
    'Team league': 'Set team rules and pools, manage signups, then plan fixtures and review captain reports.',
    'Club league': 'Select a round to manage pools, player registration, fixtures and standings for that round.',
  }),
  'Event conversations': tabs('Event messaging sections', {
    Messaging: ['Event messages', 'Choose an event channel to read the latest messages or write an update for entrants.'],
    'Help requests': 'Open a ticket for this event, check the requester’s details and reply in the same thread.',
  }),
  'Imported participants': [
    ...tabs('Participant views', {
      'Dashboard cards': 'Compare entry, payment and licence totals before investigating the imported roster.',
      'Participant table': 'Look up individual entrants, check linked profiles and review recorded payments or group membership.',
    }),
    ['.ap-health-grid', 'Check the import', 'Compare the number of entries, paid records and divisions with the source roster.'],
    ['.ap-imported-filter-tools input', 'Find an imported player', 'Search by name, email or division. Use the adjacent filters to isolate missing links, licences, payments or WhatsApp records.'],
    ['.ap-imported-toolbar button:first-child', 'Roster tools', 'Check the current filters before exporting a workbook or clearing your selection.'],
    ['td .ap-imported-actions', 'Review an imported entry', 'Check the linked profile before matching a player. Update group record tracks WhatsApp membership. Review payment checks the recorded fee.'],
  ],
  'Event overview': [
    ['.ap-live-summary .ap-section-heading', 'Operations', 'Compare player entries with unique players. Check how much income has been collected and how much is outstanding.'],
    ['[aria-label="SAPA licence breakdown"]', 'Check coverage', 'Compare full, temporary and missing licences. Verify individual coverage before play.'],
    ['.ap-live-divisions .ap-section-heading', 'Divisions and pools', 'Check the entry count for each division or pool. Follow the heading shortcut to the competition tools.'],
    ['.ap-operational-feed .ap-section-heading', 'Entry health', 'Check paid, outstanding and withdrawn entries. Follow the link to the relevant list to investigate an entry.'],
    ['.ap-activity .ap-section-heading', 'Audit trail', 'Read the latest changes or choose View all to open the full activity log.'],
  ],
  'Players and entries': [
    ['.ap-event-toolbar [aria-label="Activity category"].ap-select-trigger', 'Activity category', 'Choose a type of change to narrow the log. Clear activity filters to see every category again.'],
    ['.ap-event-toolbar input[placeholder^="Search player"]', 'Find an entry', 'Search by player, partner, email or division. Clear the text before switching to another group.'],
    ['button[aria-label="Filter by licence"]', 'Filter by licence', 'Show only entries with the selected coverage to check who needs attention.'],
    ['button[aria-label="Filter by division"]', 'Filter by division', 'Choose one competition to check its players and fees. All divisions restores the full list.'],
    ['.ap-team-division summary', 'Open a division', 'Expand the division to see its teams, points, payments and eligibility. Choose a player name to open the team details.'],
    ['.ap-team-ident', 'Read the seeding', 'Compare the team’s seed and combined points. Open the seed or a player name for the team record.'],
    ['.ap-team-row .ap-event-person', 'Review a pair', 'Check both players and who paid before using a move, replacement or withdrawal option. Check the affected division before confirming.'],
    ['button.ap-registration-demo-row', 'Inspect a registration', 'Open a row to check the player and partner together. Look for the payment source before following up on an unpaid entry.'],
    ['.ap-attention-list input', 'Search this queue', 'Search a name, division or issue. The search stays within this list.'],
    ['.ap-attention-list li button[aria-label^="View details"]', 'Check the issue', 'Open details to review the registration, payment and eligibility together before deciding what to change.'],
    ['.ap-attention-list li button[aria-label^="Move"]', 'Move a solo entry', 'Check that the destination division is correct and review the effect on fees before confirming the move.'],
  ],
  'Draw operations': [
    ['.ap-tab-heading:has(+ .ap-draw-layout) .ap-heading-actions', 'Open competition tools', 'Use the available shortcuts for draw setup, courts and scores. Check the selected division in the tool that opens.'],
    ['.ap-draw-list button', 'Review a division draw', 'Open the division to inspect its current bracket and publication status. Check pairings before publishing.'],
    ['.ap-draw-source h2', 'Competition records', 'Check which system holds the competition. Verify the linked event before syncing external results.'],
  ],
  'Team league stages': tabs('Team league workspaces', {
    'Teams & rules': 'Review pools, team names, captains and competition rules before accepting players.',
    'Player signup': 'Check the signup settings and review incoming players against the correct team.',
    'Fixtures & schedule': 'Check incomplete teams, then review match times and venues before releasing fixtures.',
    'Results & standings': 'Check captain lineups and reported scores against the fixture before confirming a result.',
  }),
  'Club league stages': tabs('Club League stages', {
    'Pools & players': 'Check the selected round and review the players assigned to each pool.',
    Registration: 'Review the booking rules and available places before opening registration for the round.',
    'Fixtures & schedule': 'Check proposed times and court bookings together to catch clashes before publication.',
    'Results & standings': 'Review pending score reports and check the pool standings before completing the round.',
  }),
  'Statement and ledger': [
    ['.ap-income-summary', 'Income totals', 'Check entries, fees and receipts against the event summary. Look below for the calculation behind each amount.'],
    ['[aria-label="Payout calculation"] .is-total', 'Balance due', 'Follow collections through deductions and previous payments to the balance due from 4M.'],
    ['[aria-label="Receipt reconciliation"] .is-subtotal', 'Reconcile receipts', 'Compare sales before refunds with final entry sales. Use the ledger to investigate a difference.'],
    ['.ap-organiser-payments h3', 'Organiser payments', 'Match previous payouts to their dates and amounts before requesting or recording another payment.'],
    ['[aria-label="Search payment ledger"]', 'Find a receipt', 'Search the ledger and compare the method, reference and amount with the original transaction.'],
    ['[aria-label="Payment ledger"] tbody button', 'Investigate a ledger item', 'Review the linked transaction and recipient. Check the underlying registration before confirming any correction.'],
  ],
  'Event history': [
    ['.ap-tab-heading button[aria-controls][aria-expanded]', 'Filter activity', 'Show the search and category controls to isolate a particular type of change.'],
    ['button.ap-activity-row', 'Read an activity record', 'Open a row to check its time, category and recorded details.'],
  ],
  ...messages, ...help,
};

const directory = [
  ['.of-search', 'Search the register', 'Enter part of the name or contact email. Check the contact details to distinguish similar records.'],
  ['.of-workspace .ap-filter-bar label:nth-child(2)', 'Filter by status', 'Limit the register to one status or return to All statuses before starting another search.'],
  ['.of-table tbody button', 'Open a profile', 'Choose View profile for contacts, linked records and available decisions. A count flags outstanding reviews.'],
  ['.of-federation-queue header button', 'Check the federation', 'Open the profile and confirm the federation before deciding on a sanction or amendment.'],
];
const reportExport = ['.fo-heading .fo-report-actions', 'Report actions', 'Check the active filters before preparing a report. Keep exported financial records with authorised staff.'];

export const pageGuide = {
  home: {
    'Daily overview': [
      ['.ap-page-heading .ap-heading-actions button', 'Open Event Manager', 'Go to the event list to find a tournament and manage its entries.'],
      ['[aria-label="Dashboard shortcuts"]', 'Quick links', 'Jump to a frequently used workspace. The number beside a shortcut indicates pending work.'],
      ['[aria-label="Operations summary"]', 'Today’s numbers', 'Compare activity in your current workspace. Check the selected organisation before investigating an unexpected total.'],
      ['#dashboard-attention-title', 'What needs attention', 'Expand this section for outstanding work. Open an item to follow up on the affected record.'],
      ['#dashboard-events-title', 'Upcoming events', 'Expand the list and select an event for its record. View all opens the wider schedule or event list.'],
    ],
    'Network and trends': [
      ['#dashboard-network-title', 'Network totals', 'Expand the network and open a directory to review its records and pending approvals.'],
      ['[aria-label="Chart"]', 'Registration chart', 'Compare the heights of the bars to spot changes in registrations over time.'],
      ['[aria-label="Table"]', 'Exact figures', 'Switch to Table to read the numbers for each period.'],
    ],
  },
  rehearsal: {
    'Private rehearsal': [
      ['.ap-rehearsal-status h1', 'Practice workspace', 'Only assigned rehearsal events appear here. Draws, bookings and scores are practised on a private copy.'],
      ['.ap-rehearsal-events button', 'Start a rehearsal', 'Open the event to practise. This browser keeps your copy until you choose to replace it.'],
    ],
  },
  events, event, tournaments,
  registrations: {
    'Choose entries': [
      ['.rg-event label:first-child', 'Choose the event', 'Start with the event name and date. The list and all of its filters apply to that event.'],
      ['.rg-imported a', 'Open imported participants', 'This roster comes from RankedIn. Follow the link to check participants and recorded payments in Event Manager.'],
      ['.rg-controls .ap-filter-search', 'Find an entry', 'Search for the player, partner, email or registration ID. Clear the search to return to the event list of entries.'],
      ['.rg-fields:not(.rg-event) label:nth-child(1)', 'Payment filter', 'Choose the recorded payment state to narrow the entries. Check withdrawn records separately.'],
      ['.rg-fields:not(.rg-event) label:nth-child(2)', 'Licence filter', 'Check which players have the required coverage for this event.'],
      ['.rg-fields:not(.rg-event) label:nth-child(3)', 'Division filter', 'Choose a division to review its roster or export just those entries.'],
      ['.rg-fields:not(.rg-event) label:nth-child(4)', 'Sort registrations', 'Order entries by division, player name or most recent submission. Selecting a column heading also changes the order.'],
    ],
    'Registration states': tabs('Registration state filter', {
      'All entries': 'Clear the quick status restriction while keeping the other filters. Use Clear filters to reset the whole selection.',
      'Needs review': 'Open the review queue. Check each flagged entry and its eligibility before deciding what needs to change.',
      'Payment issues': 'Find payments needing follow-up. Compare the recorded method, amount and reference before contacting the player.',
      Paid: 'Check the paid entries against the event roster. Open a player to verify how the fee was covered.',
    }),
    'Registration actions': [
      ['.ap-person-cell', 'Open registration details', 'Select a name or the row arrow. Check the player, partner, payment, licence and WhatsApp group record in the drawer.'],
      ['[aria-label="Select all registrations on this page"]', 'Select a batch', 'Select this page or tick individual rows. Check the selected count before using Export selected.'],
      ['.ap-bulk-bar', 'Selected entries', 'Export the selected records or clear the selection. Event messages opens the event channel, so check the audience there.'],
      ['.ap-page-heading .ap-heading-actions .ap-secondary', 'Export view', 'Check the filters, then export the matching entries. Use the selection bar for a smaller batch.'],
      ['.ap-page-heading .ap-heading-actions a', 'Add a registration', 'Open the event entry form. Check for an existing registration before adding a player or team.'],
      ['[aria-label="Registration pages"]', 'More registrations', 'Move between pages of matching entries without changing your filters.'],
    ],
  },
  payment: {
    'Payment review': [
      ['.ap-payment-summary h2', 'Recorded payment', 'Compare the amount, reference, date and method with the registration.'],
      ['.ap-payment-story h2', 'Payment options', 'Check whether an online retry link is available. Verify that payment is outstanding before sharing a link.'],
      ['.ap-page-heading a.ap-primary', 'Manage entry', 'Open this registration in the event to check the team and available payment actions.'],
      ['.ap-back-button', 'Back to registration', 'Return to the original entry to review the player and partner together.'],
    ],
  },
  calendar: {
    'Calendar views': [
      ...tabs('Calendar views', {
        Dashboard: 'Review upcoming dates and how events are featured on the website. Open a total to inspect its matching events.',
        'Month view': 'Compare playing dates and spot clashes. Multi-day events appear on each scheduled day.',
        'All events': 'Search the entire calendar, including unscheduled listings. Open an event for registration, division and publishing details.',
        'Event approvals': 'Review events waiting for approval. Check the organiser and event details before recording a decision.',
      }),
    ],
    'Create and export': [
      ['.pp-heading .cw-actions button:first-child', 'Export Excel', 'Set your filters first. The workbook includes all matching calendar events.'],
      ['[data-tour="league"]', 'Create a league', 'Start league setup. Confirm the host and season dates before defining how the competition will run.'],
      ['[data-tour="quick"]', 'Create a quick event', 'Use the shorter setup for a single date. Check the start time, capacity and fee before saving.'],
      ['[data-tour="full"]', 'Create an event', 'Enter event details, registration dates, divisions and fees. Review publishing and visibility before saving.'],
    ],
    'Search and dates': [
      ['.cw-workspace .pp-stat-grid button', 'Filter from a total', 'Choose an event total to open the matching listings. Check active filters before comparing counts.'],
      ['.cw-agenda-row', 'Open an upcoming event', 'Select an event to review the listing. Use the compass in the record to walk through its tabs.'],
      ['[aria-label="Search calendar"]', 'Find a listing', 'Enter the event, venue or organiser. Combine the search with timing and tier filters.'],
      ['.cw-list-heading label', 'Sort the calendar', 'Switch between newest date, oldest date and event name. Check the active column if the order looks unexpected.'],
      ['.cw-table .pp-person', 'Review an event', 'Open the event name to check registration dates, divisions, publishing and the original source.'],
      ['[aria-label="Jump to month"]', 'Go to a month', 'Choose a month directly, or use the arrows to move one month at a time.'],
      ['.cw-month-event', 'Open a calendar entry', 'Select the title to inspect the event, or the day to see all events on that date.'],
    ],
    'Review approvals': [
      ['.cw-workspace .pp-heading [data-tour="calendar-back"]', 'Back to Calendar', 'Return to the calendar once you have finished reviewing the queue.'],
      ['[aria-label="Events waiting for approval"] h2', 'Approval queue', 'Check how many events need review. Refresh approvals to see decisions made by other team members.'],
      ['[aria-label="Events waiting for approval"] tbody button', 'Review a submission', 'Open a pending event and compare the details with the organiser’s submission before making a decision.'],
      ['[aria-label="Event approval review"] h2', 'Review changes', 'Check the proposed listing, event dates and any issues before confirming the outcome.'],
      ['[aria-label="Event approval review"] .ap-text-button', 'Check divisions', 'Open the submitted event in a separate tab to check the details and division setup before returning to the review.'],
      ['[aria-label="Event approval review"] .of-notice button', 'Review a decision', 'Check the proposed action and any feedback for the organiser before confirming the decision.'],
    ],
    'RankedIn tools': [
      ['.cw-rankedin-actions button:nth-child(1)', 'Migration review', 'Check readiness and outstanding requirements before moving competition records into 4M.'],
      ['.cw-rankedin-actions button:nth-child(2)', 'Player history review', 'Review archived matches and player links before accepting a history match.'],
      ['.cw-rankedin-actions button:nth-child(3)', 'Import events', 'Check the source dates and proposed records before adding events from RankedIn.'],
      ['.cw-rankedin-actions button:nth-child(4)', 'Refresh past results', 'Review the affected past events before refreshing imported draws and results.'],
    ],
  },
  messaging: messages, help,
  federations: {
    'Federation views': tabs('Federations views', {
      All: ['All federations', 'Browse profiles, contacts and links to organisations. Use the status filter to narrow the register.'],
      'Pending decisions': 'Review event sanctions and amendments by federation. Opening this queue clears the search and status filters.',
    }),
    'Federation records': [
      ...directory,
      ['.ap-heading-actions .ap-primary', 'Create a federation', 'Check the register for duplicates, then enter the federation’s identity and contacts. Review the draft before saving.'],
      ['.ap-heading-actions button:nth-last-child(2)', 'Ranking editions', 'Choose a ranking edition to compare the standings and coverage before publishing an update.'],
      ['.ap-heading-actions button:last-child', 'Reload records', 'Refresh after another reviewer makes a decision to see the latest status and outstanding requests.'],
    ],
  },
  organisations: {
    'Organisation views': tabs('Organisations views', {
      All: ['All organisations', 'Browse the full register of hosts available in this workspace. Check the contact and status before opening a profile.'],
      'Pending decisions': 'See hosts awaiting a decision. Open the profile and check the requested changes before approving or rejecting them.',
    }),
    'Host records': [
      ...directory,
      ['.ap-heading-actions .ap-primary', 'Create an organisation', 'Check for an existing host first. Enter the name and contact details, then review the record before saving.'],
      ['.ap-heading-actions button:nth-last-child(2)', 'Organisation activity', 'Open the history to trace changes to the organisation and see who made them.'],
      ['.ap-heading-actions button:last-child', 'Reload records', 'Refresh to see new submissions or a decision made by another administrator.'],
    ],
  },
  clubs: {
    'Club views': tabs('Club views', {
      Clubs: 'Find a venue and check its verification, location and recorded status.',
      Applications: 'Review clubs waiting for approval. Check the contact and location against existing clubs before deciding.',
      'Pending claims': 'Check who is asking to manage an existing club. Compare the claimant with the club contact before granting access.',
      'Club groups': 'Group related venues, review their links and manage the team responsible for them.',
      'Google Sync': 'Compare a club with suggested Google listings. Verify the name and address before accepting a match.',
    }),
    'Club directory': [
      ['.fo-heading .ap-primary', 'Create a club', 'Search first to avoid a duplicate. Check the club name, address and contact before creating the new listing.'],
      ['[aria-label="Search clubs"]', 'Find a venue', 'Enter the club name, location or ID. Use the status, province and verification filters to narrow the list.'],
      ['.fo-ledger-filters .ap-secondary', 'Reset filters', 'Clear the directory search, filters and sort order if a venue is missing.'],
      ['[aria-label="Club directory"] .fo-type-link', 'Open club details', 'Select the club name to review its profile, venue information, contacts and available management controls.'],
    ],
    'Claims and groups': [
      ['[aria-label="Search pending claims"]', 'Check a claim', 'Find the claimant or club, view the linked record and review the request before taking a decision.'],
      ['[aria-label="Search club groups"]', 'Find a group', 'Search by group or venue and expand a result to check which clubs belong to it.'],
      ['.clubs-group-body .fo-report-actions', 'Manage venue links', 'Check current membership before linking or unlinking a venue. Review the effect on its group before saving.'],
      ['[aria-label="Google Sync"] .fo-status-filter', 'Filter matches', 'Choose a match status to focus on venues that need verification.'],
      ['[aria-label="Google Sync"] tbody button', 'Review the listing', 'Compare the listing with the club’s address and contact before confirming a link.'],
    ],
  },
  players: {
    'Player views': [
      ...tabs('Players module sections', {
        Dashboard: 'Compare licence coverage, regions and playing levels. Select a category to see the matching players.',
        'Player directory': 'Look up a player and open the profile for event entries, team details and the available account actions.',
      }),
      ['.pp-workspace-tabs a', 'Licences & membership', 'Open the register to review licence sales, individual coverage and purchase dates.', { destination: 'licenses' }],
    ],
    'Player breakdown': [
      ['[data-licence=""]', 'All players', 'Return to the directory without a licence restriction. This also clears the other player filters.'],
      ['[data-licence="full"]', 'Full licences', 'Open the list of players with full cover. Check the season in the player record.'],
      ['[data-licence="temporary"]', 'Temporary licences', 'Check event-specific cover. Confirm the licence is linked to the event the player entered.'],
      ['[data-licence="unpaid"]', 'Unpaid or no licence', 'Open this list to investigate missing coverage. Verify the player’s record before requesting payment.'],
      ['.pp-dashboard-grid .pp-bar-row', 'Explore a category', 'Select a bar to see the players behind that count in the directory.'],
    ],
    'Directory actions': [
      ['.pp-search', 'Look up a player', 'Search by name, email, phone, club or player ID. An ID is useful when several people have the same name.'],
      ['.pp-filters label:nth-child(2)', 'Narrow the directory', 'Combine licence, visibility, region and playing level to focus on a group. Clear filters to broaden the search.'],
      ['[aria-label="Player list"] .pp-person', 'Open a player profile', 'Select the player’s name. Use the compass in the profile for its tabs, including linked events and account actions.'],
      ['.pp-actions .ap-secondary', 'Export players', 'Check the search and filters before exporting. Keep the file private because it contains player information.'],
      ['.pp-actions .ap-primary', 'Add a player', 'Check the email against existing profiles first. Enter the new player’s details and review the account before saving.'],
      ['[aria-label="Player pages"]', 'Browse results', 'Move through the filtered directory in groups of 50 players.'],
    ],
  },
  coaches: {
    'Application queues': tabs('Application status totals', {
      'All applications': 'See applications across all statuses. Search by name or email to check for earlier submissions.',
      Pending: 'Prioritise applications awaiting review. Check the coaching information before recording a decision.',
      Approved: 'Look up approved coaches to check their contact details and coaching locations.',
      Rejected: 'Check previous decisions before reviewing a new application from the same coach.',
    }),
    'Coach review': [
      ['.co-filters input', 'Find a coach', 'Search by name or email. Use the adjacent status and gender filters to narrow the results.'],
      ['.co-person', 'Review an application', 'Open the coach record to check locations, contact information and experience before deciding.'],
      ['.co-pagination', 'Browse applications', 'Check how many results match, then move through the queue with Previous and Next.'],
    ],
  },
  payments: {
    'Payment views': tabs('Payment views', {
      'Recorded payments': 'Start with the 4M payment record. Open a reference to inspect the payer, linked event and refund history.',
      'Paystack gateway': 'Look up the corresponding gateway transaction. Compare the reference, amount and status before reconciling anything.',
      'Gateway settings': 'Pause or resume loading Paystack data in this workspace. This setting controls the view.',
    }),
    'Recorded payments': [
      ['[aria-label="Search recorded payments"]', 'Find a payment', 'Use a reference or payment ID for an exact record. You can also search by player, event or payment type.'],
      ['.fo-ledger-filters:has([aria-label="Search recorded payments"]) .fo-status-filter', 'Status and environment', 'Filter by status and check the environment. Keep live payments separate from test records.'],
      ['.fo-ledger-filters + .fo-ledger-filters', 'Payment dates', 'Set the start and end dates to isolate a period. Reset both dates to check the full history.'],
      ['[aria-label="Recorded Paystack payments"] .fo-type-link', 'Inspect a transaction', 'Open its reference and compare the receipt with the event entry. Review the refund history before any further action.'],
      reportExport,
    ],
    'Gateway checks': [
      ['[aria-label="Payment views"] + section > label', 'Load Paystack', 'Use the checkbox to enable or pause the gateway view. You can still inspect recorded payments separately.'],
      ['[aria-label="Search gateway transactions"]', 'Find a gateway transaction', 'Use the original transaction reference and compare it with the 4M record.'],
      ['[aria-label="Search payer name"]', 'Find the payer', 'Search the payer separately. A partner or another person may have paid for the registration.'],
      ['[aria-label="Common date ranges"]', 'Choose a date range', 'Select a preset to search recent payments or enter the dates of the transaction you are checking.'],
      ['[aria-label="Paystack gateway transactions"] tbody .fo-type-link', 'Compare payment records', 'Check the gateway response and linked checkout before deciding whether reconciliation is needed.'],
      ['[aria-label="Review checkout reconciliation"] h2', 'Review reconciliation', 'Verify every selected transaction against the checkout before confirming changes to the recorded payments.'],
    ],
  },
  licenses: {
    'Licence views': tabs('Licence management', {
      Overview: 'Compare sales by year and month. Open a group to see the records behind the totals.',
      Register: 'Find individual players, check current coverage and review their licence history.',
      'SAPA reconciliation': 'Match Full licence sales by month with transfers already made to SAPA.',
      'Temporary sales history': 'Compare paid event licences over time. A player counts once per event, even across multiple divisions.',
      'Sales and prices': 'Check the dates and prices for new Full licences, renewals and temporary event cover before changing any settings.',
    }),
    'Licence records': [
      ['.lw-months .lw-metric', 'Change the chart', 'Switch the measure and check the year before comparing monthly sales.'],
      ['[aria-label="Current licence breakdown"] button', 'Filter from a total', 'Choose a current licence group to filter the register, including renewed Full licences.'],
      ['.lw-filters', 'Narrow the results', 'Check the year and type before reading the totals. In the register, the season can differ from the purchase year.'],
      ['.lw-register-table .lw-player', 'Open a player', 'Choose the name to check the player’s details. Use the licence link for the dates and type of cover.'],
      ['.lw-editor > h2', 'Find an unlicensed player', 'Search here when the player has no licence in the register. Confirm their identity before adding coverage.'],
      ['#licence-payment-history-heading', 'Licence payments', 'Compare the purchase record with the season or event being covered. Check the change history before making a correction.'],
      ['.lw-editor input[type="number"]', 'Verify the price', 'Check the amount in rand and the applicable licence type. Review dates and changes before saving.'],
    ],
    'SAPA transfers': [
      ['#sapa-sales-title', 'Purchases by month', 'Compare monthly sales with payments already allocated. Check the remaining balance before recording a transfer.'],
      ['#sapa-record-title', 'Record a SAPA payment', 'Enter a transfer already made. Match the amount and bank reference and allocate it to the correct purchase months.'],
      ['#sapa-payments-title', 'Verify the transfer', 'Check the list of recorded payments and allocations before recording another transfer.'],
    ],
  },
  payouts: {
    'Payout views': tabs('Payout views', {
      'Recorded payouts': 'Check payments already recorded against an organiser and event. Open the reference for supporting details.',
      'Payout requests': 'Review and approve requests from organisers. Approved requests move to Pending payouts.',
      'Pending payouts': 'Review the approved request and its banking destination. After paying, enter the amount you transferred.',
      'Settled payouts': 'Check the amount paid and the settlement date for each completed request.',
    }),
    'Recorded payouts': [
      ['[aria-label="Search recorded payouts"]', 'Find a payout', 'Search by event, organiser, note or reference. Check the payment date range if the record is missing.'],
      ['.fo-ledger-filters + .fo-ledger-filters', 'Filter payment dates', 'Both dates are included. Remove the date filters to see undated payouts.'],
      ['[aria-label="Recorded organiser payouts"] .fo-type-link', 'Open payout details', 'Check the amount, date and note against the organiser’s statement before following up.'],
      ['.fo-heading:has(+ .fo-ledger-filters) .fo-report-actions', 'Export payout records', 'Check the active filters. The Excel report includes matching records across pages.'],
    ],
    'Request a payout': [
      ['.po-picker', 'Choose an organisation', 'Check which organisation will receive payment before selecting an event or reviewing the account.'],
      ['.po-banking h3', 'Verify banking details', 'Check the saved destination with the organiser. Keep account details private and review any replacement carefully.'],
      ['.po-settlement .lw-field', 'Choose an event', 'Select the event to load its settlement and the amount available to request.'],
      ['.po-totals', 'Read the balance', 'Check the remaining amount before entering a new request.'],
      ['.po-settlement input[type="number"]', 'Enter an amount', 'Check the maximum available, the amount requested and the destination before confirming.'],
      ['.po-history h2', 'Check earlier requests', 'Check the request status before retrying a payment.'],
    ],
  },
  reports: {
    'Report tabs': tabs('Finance report views', {
      'Receipts and refunds': 'Set a period and compare successful payments with recorded refunds. Open the breakdown to explain a total.',
      'Finance dashboard': 'Review collection totals and compare individual events or months for the available organisations.',
      'Event settlements': 'Review the amount owed for each event after fees and recorded payments to organisers.',
      'User ledger': 'Find a user, then inspect their payment references and individual transactions across events.',
      Collections: 'Compare event collections with monthly totals. Filter events to isolate the difference you are investigating.',
      'Summary report': 'Switch between events and players to review the same activity from two perspectives.',
      'Paystack subaccounts': 'Review linked organisations and tournament routing. Verify the intended recipient before saving a change.',
    }),
    'Receipts and refunds': [
      ['.fo-period-panel .fo-toolbar', 'Set the reporting period', 'Choose a range and select Apply period. Check the dates shown above the totals before comparing them.'],
      ['[aria-label="Finance totals"]', 'Review totals', 'Compare receipts, refunds and the remaining amount. Check the period used for any comparison.'],
      ['[aria-label="Finance report actions"]', 'Report actions', 'Open the combined ledger or group the same payments by player or event.'],
      ['[aria-label="Search payment types"]', 'Find a payment type', 'Narrow the breakdown to the type you want to reconcile.'],
      ['[aria-label="Payment type totals"] .fo-type-link', 'Inspect a subtotal', 'Open a payment type for the underlying records and compare the individual receipts with the subtotal.'],
    ],
    'Event and user reports': [
      ...tabs('Summary report view', {
        events: ['Events', 'Group the summary by event to compare collections and payments across tournaments.'],
        players: ['Players', 'Switch to the player breakdown to investigate the entries behind a total.'],
      }),
      ['[aria-label="Collection totals"]', 'Read collections', 'Compare the totals with the event and monthly tables. Check which period and workspace are included.'],
      ['[aria-label="Filter collection events"]', 'Find an event', 'Narrow the event table and open a matching record to review its figures.'],
      ['[aria-label="Monthly collection figures"] thead', 'Compare months', 'Compare the same columns across months to see when collections changed.'],
      ['.fl-toolbar', 'Find a user', 'Search the ledger for the person and set the dates before inspecting the payment references.'],
      ['.fl-person', 'Inspect user payments', 'Confirm the account before reviewing its linked transactions, payment methods and amounts.'],
      ['.fl-exports', 'Export ledger data', 'Check the selected account and date range, then choose the export that matches your review.'],
      ['.fo-ledger-filters .fo-search', 'Filter the report', 'Find the event or player and check any date or status filters before reading the results.'],
      ['.fo-ledger-filters ~ .ap-section .fo-type-link', 'Open a report record', 'Check the underlying entries and recorded receipts when a balance needs explaining.'],
      ['[aria-label="Tournament routing"]', 'Review routing', 'Check the linked organisation and intended destination before reviewing any routing change.'],
      reportExport,
    ],
  },
  gallery: {
    'Album library': [
      ['.gw-filters input', 'Find an album', 'Search for the event or album and check the selected collection. Clear filters to include other collections.'],
      ['.gw-heading .ap-primary', 'Create an album', 'Choose the title, event and parent collection. Review visibility and whether this is a local draft before confirming.'],
      ['.gw-album', 'Open an album', 'Choose an album to review its photos. Check the linked event and visibility in the header.'],
      ['.gw-pagination', 'Browse the gallery', 'Use the page controls to move through matching albums or photos.'],
    ],
    'Album photos': [
      ['[data-tour="albums"]', 'Back to albums', 'Return to the album library to open another collection.'],
      ['[data-tour="edit-album"]', 'Edit album', 'Change the title, linked event and cover. Use the compass in the editor to check the individual settings.'],
      ['[data-tour="album-visibility"]', 'Public visibility', 'Check whether this album is currently visible. Review Hide album or Publish album before changing what visitors can see.'],
      ['.gw-heading .ap-danger', 'Remove an album', 'Use Hide album to take it off public display. Removal is a separate action. Read the confirmation carefully.'],
      ['.gw-root > .gw-actions .ap-primary', 'Add photos', 'Check that this is the intended event album, then choose the image files and review them before uploading.'],
      ['.gw-photo-open', 'Inspect a photo', 'Open a photo for details and the available cover or removal options. Check the image before changing the cover.'],
      ['.gw-photos input[type="checkbox"]', 'Select photos', 'Tick individual photos and check the selected count before using Remove selected.'],
    ],
  },
  email: {
    'Email audience': [
      ['.email-broadcast-grid input[type="search"]', 'Search events', 'Find the event by name. Tick each event whose registrations should be included. Duplicate email addresses count once.'],
      ['.email-broadcast-filters', 'Payment and partner filters', 'Filter site registrations by payment or partner. Active filters exclude RankedIn participants because they lack these states.'],
      ['.email-broadcast-stack section:nth-child(2) .email-broadcast-check', 'Add manual recipients', 'Enable a manual list to include other addresses. Check spelling and the unique recipient count.'],
      ['.email-broadcast-count', 'Review recipients', 'Open Review recipients to check the BCC list. Remove individual addresses or restore exclusions before sending.'],
    ],
    'Compose and send': [
      ['.email-broadcast-grid input[placeholder="Your announcement…"]', 'Write a subject', 'Name the event and the action needed. The email template wraps your message as an announcement.'],
      ['.email-broadcast-grid > div section:nth-child(3) textarea', 'Write the email', 'Include dates, times and links. Check the spelling of event names and make the next step clear.'],
      ['.email-broadcast-grid aside textarea', 'Test the email', 'Enter test addresses and review a test first. Test subjects end in (TEST). Check the received links and formatting.'],
      ['.email-broadcast-grid aside .ap-primary', 'Review the broadcast', 'Check the final audience and subject. Review opens a confirmation step. Send email broadcast delivers to the selected recipients.'],
      ['.email-broadcast-review', 'Confirm delivery', 'Check whether this is a test or a broadcast. Return to the draft if the audience or content needs changing.'],
      ['.email-broadcast-grid aside section:last-child h2', 'Discard a draft', 'Reset clears the local message, audience and exclusions after confirmation. Keep the draft if you still need it.'],
    ],
  },
  push: {
    'Push audience': [
      ['.ap-push-columns input[placeholder="Search name or email…"]', 'Add individual players', 'Type at least two characters and select Add beside the correct player. Use the cross to remove a selection.'],
      ['.ap-push-columns > div section:first-child > label:nth-of-type(2)', 'Add event lists', 'Choose one or more events. The audience combines those lists with individual players and removes duplicates.'],
      ['.ap-push-fields', 'Refine the list', 'Payment and partner filters apply to site registrations. Choose All payments and All entries for league rosters and RankedIn lists.'],
      ['.ap-push-columns aside section:nth-child(2) h2', 'Check reach', 'Compare selected players with those who can receive push. Review exclusions and players without an app device.'],
    ],
    'Notification and delivery': [
      ['.ap-push-columns > div section:nth-child(2) input', 'Prepare a notification', 'Write a short title and message that make sense on a lock screen. Keep private information out of the notification.'],
      ['.ap-push-columns > div section:nth-child(2) label:nth-of-type(3)', 'Choose where a tap goes', 'Choose an app destination. For event links, check that the event is published and select the right section.'],
      ['.ap-push-notification', 'Preview and test', 'Read the phone preview and send a test to yourself. Check that tapping it opens the intended screen.'],
      ['.ap-push-columns aside .ap-primary', 'Review before sending', 'Review the final audience and destination. Confirm only when you intend to queue the live broadcast.'],
      ['.ap-push-history-heading', 'Recent broadcasts', 'Review previous sends before sending another notification. Check the status for each batch.'],
      ['.ap-push-history-toggle', 'Inspect delivery', 'Expand a broadcast for delivery details. Check pending and failed deliveries before deciding whether to follow up.'],
    ],
  },
  blog: {
    'Find a post': [
      ['.ap-filter-search', 'Search posts', 'Look for an existing article before starting a new one. Check the status and date on the matching row.'],
      ['.ap-filter-bar label:nth-child(2)', 'Choose a category', 'Limit the list to one category. Choose All categories to include the rest.'],
      ['.pp-table tbody a', 'View a published post', 'Open the public article in a new tab to check its cover, text and links.'],
    ],
    'Manage posts': [
      ['.ap-page-heading .ap-primary', 'New post', 'Enter the title, date, cover and article. Keep the status on Draft while editing. Saving with Published makes the post public.'],
      ['button[aria-label^="Edit "]', 'Edit a post', 'Open the editor and check the current publishing status before saving. Review the date and cover as well as the text.'],
      ['button[aria-label^="Delete "]', 'Delete a post', 'Check the title in the confirmation. Deletion cannot be undone. Cancel if you meant to edit the article.'],
    ],
  },
  'team-access': {
    'Access directory': [
      ['.ax-stats', 'Direct access', 'These totals cover direct permissions. Organisation membership and tournament assignments can also grant access.'],
      ['[aria-label="Search permission records"]', 'Check existing access', 'Find a person by name or email and verify their sign-in address before changing permissions.'],
      ['.ax-toolbar label:nth-child(2)', 'Filter by role', 'Separate super admins from custom roles to review broad access first.'],
      ['.ax-directory-row', 'Review an assignment', 'Open a record to compare its role, direct modules and assigned events. Review the proposed changes before applying them.'],
      ['[aria-label="Refresh permission records"]', 'Refresh permissions', 'Reload the directory after another administrator changes a grant.'],
    ],
    'Grant access': [
      ['.ax-grant-actions .ap-primary', 'Choose an existing user', 'Find the account and confirm its email. Select only the modules and events the person needs.'],
      ['.ax-grant-actions .ap-secondary', 'Enter a sign-in email', 'Use the exact address the person signs in with. Check for an existing record before drafting permissions.'],
    ],
  },
  integrations: {
    'Connected services': [
      ['a[href="/admin/payments"]', 'Paystack', 'Open Payments to compare a gateway reference with the checkout and recorded payment.'],
      ['a[href="/admin/calendar"]', 'RankedIn', 'Open Calendar to check event sources, imports and reviews of linked results.'],
      ['a[href="/admin/email"]', 'Email delivery', 'Open Email broadcast to check recipients, prepare a draft and review a test before sending.'],
      ['a[href="/admin/security"]', 'Authenticator', 'Open Account security to enrol a device and verify sensitive actions.'],
    ],
  },
  settings: {
    'Checkout fees': [
      ['.ap-settings-fields input[maxlength="40"]', 'Fee name', 'Check the label customers will see at checkout. Review the rates below before saving.'],
      ['.ap-settings-fields input[type="number"]', 'Set fee percentages', 'Enter the rate for each payment type. Check each example against the intended charge.'],
      ['[aria-label="Checkout preview"]', 'Preview fees', 'Read the checkout examples after editing a rate. Verify the amount a player would pay before saving.'],
      ['.ap-settings-workspace section:first-child footer button', 'Save fee settings', 'Save only after checking the checkout examples. Social links have their own save button.'],
    ],
    'Website settings': [
      ['.ap-settings-social', 'Social links', 'Check that each address opens the intended public profile. Use Save site links to apply these changes.'],
      ['.ap-settings-workspace section:last-child h2', 'Site configuration', 'Check the displayed site name and administrator email. These details are read-only here.'],
      ['.ap-page-heading button', 'Reload settings', 'Save any edits first. Reload retrieves the current settings from the site.'],
    ],
  },
  'audit-log': {
    'Trace a change': [
      ['.ap-filter-search', 'Search activity', 'Enter a term from the change you are investigating. Combine it with an event or category to reduce the results.'],
      ['.ap-filter-bar label:nth-child(2)', 'Select the event', 'Choose the event whose history you need. Only events available to your account are listed.'],
      ['.ap-filter-bar label:nth-child(3)', 'Choose a category', 'Select a type of activity to focus on related changes. All categories broadens the search.'],
      ['.ap-filter-bar .ap-primary', 'Search the audit log', 'Apply the search and filters together. Check the event, time and person responsible on each result.'],
      ['.pp-table tbody button', 'Open activity', 'Inspect the recorded details for a single action. Close the record to continue through the results.'],
      ['.ap-page-heading button', 'Reload activity', 'Refresh the log to check for actions recorded since your last search.'],
    ],
  },
  security: {
    'Your authenticators': [
      ['#current-authenticators', 'Authenticator controls', 'Check the account and connected devices used to verify sensitive actions.'],
      ['[aria-labelledby="current-authenticators"] .ap-comms-field', 'Name the device', 'Choose a label you will recognise later. Scan the setup QR with your own authenticator app.'],
      ['[aria-label="Authenticator verification"]', 'Verify setup', 'Use the current code from your authenticator app. Keep the code and setup QR private.'],
      ['[aria-labelledby="current-authenticators"] > .ap-comms-actions', 'Add a backup', 'Connect another authenticator so you can still verify actions if your usual device is unavailable.'],
      ['[aria-labelledby="current-authenticators"] li button', 'Remove a device', 'Check the device name and make sure you still have another working method before confirming removal.'],
    ],
    'Account recovery': [
      ['#assisted-recovery', 'Help another administrator', 'Verify the person’s identity directly before starting a recovery. The reset is recorded against both accounts.'],
      ['[aria-labelledby="assisted-recovery"] form input', 'Find their account', 'Look up the exact sign-in email. Check that the account and lost connections match the request.'],
      ['[aria-labelledby="assisted-recovery"] fieldset', 'Review the reset', 'Select only lost connections and record how identity was verified. A confirmed reset signs the person out.'],
    ],
  },
};

export const recordGuide = {
  'Album editor': {
    'Album details': [
      ['.gw-notice', 'Check where changes go', 'Read this message first. It tells you whether the editor will save to the gallery or only change a local draft.'],
      ['[data-tour-field="title"]', 'Name the album', 'Use a recognisable event name. Check the date below so visitors can distinguish different editions.'],
      ['[data-tour-field="slug"]', 'Public address', 'The slug identifies this album in its web address. Generate one from the title or check the existing link before changing it.'],
      ['.gw-wide textarea', 'Album description', 'Add enough information for visitors to identify the event, venue and collection.'],
      ['[data-tour-field="parent_album_id"]', 'Parent collection', 'Choose the album that should contain this one. Leave it unset for a top-level album.'],
      ['[data-tour-field="event_id"]', 'Linked event', 'Check the event name and edition before linking its photos.'],
      ['[data-tour-field="organisation_id"]', 'Linked organisation', 'Select the host responsible for this album. Check any similar organisation names.'],
    ],
    'Credits and visibility': [
      ['[data-tour-field="youtube_playlist_url"]', 'Video playlist', 'Add the link to the relevant event playlist. Check that the videos are available to the intended audience.'],
      ['[data-tour-field="photographer_name"]', 'Photographer credit', 'Enter the photographer’s name and check the Instagram handle below.'],
      ['[data-tour-field="cover_image_url"]', 'Album cover', 'Check that the image loads in the preview and represents this collection.'],
      ['[data-tour-field="is_active"]', 'Public visibility', 'Review whether visitors should be able to see this album before confirming the change.'],
      ['[data-tour-field="is_featured"]', 'Featured album', 'Choose whether to feature the album. Check public visibility separately.'],
      ['.gw-review', 'Check the changes', 'Review the links, cover and visibility. Go back to editing to correct any values before you confirm.'],
      ['footer.gw-actions .ap-primary', 'Review or confirm', 'Check the current button label. Review the draft before confirming the album changes.'],
    ],
  },
  'Photo details': {
    'Photo actions': [
      ['.gw-viewer .ap-primary', 'Use as cover', 'Choose this image to represent the album. Review the cover change before applying it.'],
      ['.gw-viewer .ap-danger', 'Remove photo', 'Check the image and album. Read the removal review before confirming.'],
      ['.gw-viewer a', 'Open the original', 'Open the full image in a separate tab to check its quality before choosing a cover.'],
    ],
  },
  'Create an event': {
    'Choose a builder': [
      ['.ap-create-choices button:first-child', 'Full event', 'Choose Full event for separate divisions, registration rules and federation settings. Use the compass in the editor to explore each step.'],
      ['.ap-create-choices button:last-child', 'Quick event', 'Choose Quick event for a single division. Enter the dates, venue and fee, then check the summary before creating the event.'],
    ],
  },
  Notifications: {
    'Notification centre': [
      ['.ap-inbox-tools strong', 'Unread count', 'The bell counts unread notifications. Work that still needs a decision can stay in the queue after you read the alert.'],
      ['.ap-inbox-tools button', 'Mark all as read', 'Clear the unread flags for these notifications. This leaves the related requests and decisions open.'],
      ['.ap-inbox-row[data-unread="true"] .ap-inbox-copy', 'Open an update', 'Open the related record to see the full details. Opening an unread notification marks it as read.'],
      ['.ap-inbox-meta button', 'Mark one as read', 'Clear just this unread flag without opening the record.'],
      ['[aria-label="Needs attention"] h3', 'Pending work', 'Follow up on items you have already read that still need action.'],
      ['[aria-label="Recent activity"] h3', 'Earlier updates', 'Look here for recent notifications you have read that have no pending action.'],
    ],
  },
  'Roster review': {
    'Compare entries': [
      ['.rr-source', 'Check the source', 'Confirm the RankedIn event number and time of the last comparison. Limited coverage means some players may be missing.'],
      ['[aria-label="Roster totals"]', 'Compare the totals', 'Check the number of people and pairs against 4M. An unverified count still needs checking.'],
      ...tabs('Roster comparison filter', {
        'Needs review': 'Focus on differences in division links and pairings. Expand each affected division before making a change.',
        'All entries': 'Include matching pairs so you can check the entire returned roster against the source.',
      }),
      ['.rr-division summary', 'Expand a division', 'Compare both partners and the linked 4M division. Check a guest’s identity before linking a player account.'],
      ['.rr-footer button:not(.rr-refresh)', 'Recorded guest links', 'Look here for guests who were already reviewed. Check an earlier decision before linking another account.'],
      ['.rr-refresh', 'Compare again', 'Run a fresh comparison after fixing a division or player link. Check for any issues that remain.'],
      ['.rr-footer .ap-primary', 'Check handover', 'Review which entries can move to 4M and which issues still need attention.'],
    ],
  },
  'Event setup': {
    'Full event steps': tabs('Full event steps', {
      Basics: 'Set the event name, organiser, dates and venue. Select a section heading to expand its fields.',
      Registration: 'Set when entries open and close, how players pay and whether they can enter without a partner.',
      Federation: 'Check licence requirements, sanctioning, ranking dates, prizes and policies for this event.',
      Divisions: 'Add each competition, then check its fee, format and entry limit before opening registration.',
      'Media & Branding': 'Choose the event artwork, organiser branding and sponsor logos shown to players.',
      'Review & Publish': 'Resolve blocking issues, check the event preview and choose whether to keep a draft or submit the event.',
    }),
    'Quick event steps': tabs('Quick event steps', {
      'Event details': 'Name the event and choose its organiser, venue, playing dates and registration deadline.',
      'Event setup': 'Set the division, player limit, entry fee and any access restrictions.',
      'Media & prizes': 'Add an event poster and sponsor logo, then enter the prize value if there is one.',
      'Additional info': 'Give players practical instructions and a contact for questions on the day.',
      'Review & create': 'Read the summary first. Return to the relevant step to fix details before creating the event.',
      'Review & save': 'Check the changes against the existing event and review any payment details before saving.',
    }),
    'Event information': [
      ['[data-tour-panel="identity"]', 'Event identity', 'Check the name, format and organiser. These details help players recognise the event in the calendar.'],
      ['input[name="event_name"]', 'Name the event', 'Use a recognisable title for the public calendar. Include the round or season if needed.'],
      ['input[name="organiser_name"]', 'Check the organiser', 'Confirm the host organisation. Check the linked organisation page when choosing between similar names.'],
      ['[data-tour-panel="venue"]', 'Date and venue', 'Check the first and last day of play. Choose the host club and confirm the venue players should travel to.'],
      ['input[name="start_date"]', 'Playing dates', 'Set the first and last days of play, then check the start and end times. Registration has a separate deadline.'],
      ['input[placeholder^="Select one or more venues"]', 'Venues and clubs', 'Search for each playing venue. Check the list of selected clubs and remove any that should not be included.'],
      ['input[name="address"]', 'Venue address', 'Check that the address and city direct players to the correct venue.'],
      ['input[name="courts_count"]', 'Court availability', 'Enter the number of available courts. Check the court type and ball details before confirming playing arrangements.'],
      ['input[name="tournament_director"]', 'Tournament officials', 'Name the person responsible for the competition. Add the referee if one has been assigned.'],
      ['input[name="contact_details"]', 'Contact details', 'Enter a contact person for entrants and verify the phone number and email address.'],
      ['[data-tour-panel="rankedin"]', 'RankedIn link', 'Check the external competition before linking draws and results. A wrong link can show another event’s results.'],
      ['[data-tour-panel="display"]', 'Event description', 'Explain who can enter, what to bring and where to check in. Check dates against the schedule.'],
      ['[data-tour-panel="websiteDisplay"]', 'Website display', 'Review where the event will appear on the website. Check the public listing after you publish.'],
      ['#quick-event-event-name', 'Name the event', 'Use a name that clearly identifies this event in the calendar. Include the round if there are several dates.'],
      ['#quick-event-organiser', 'Choose the organiser', 'Select the correct organisation from the search results. Check who will be responsible for this event.'],
      ['#quick-event-start-date', 'Playing dates', 'Enter the first and last dates of play. Check both times if play starts and finishes on the same day.'],
      ['#quick-event-registration-closes', 'Close registration', 'Set the last date and time players may enter. Leave time to check entries and prepare the draw.'],
      ['#quick-event-club', 'Choose a club', 'Search for the host club. Verify the venue, address and city below before continuing.'],
      ['#quick-event-venue', 'Verify the venue', 'Check the venue name and directions players should use on the day.'],
    ],
    'Registration rules': [
      ['[data-tour-panel="regWindow"]', 'Registration window', 'Set the opening and closing times. Check division deadlines separately where they differ.'],
      ['[name="registration_opens_at"]', 'First available entry', 'Choose when players can begin registering. Confirm the date and local time before opening entries.'],
      ['[name="registration_closes_at"]', 'Entry deadline', 'Set the last time players can register. A division can have its own closing time.'],
      ['[name="early_bird_ends_at"]', 'Early bird deadline', 'Check the cutoff for the discounted fee. Confirm the amount players pay before and after this time.'],
      ['[data-tour-panel="entryPayment"]', 'Entries and payment', 'Review the payment method and late payment rules. Check when a player’s place is secured.'],
      ['label:has(input[name="payment_method"])', 'Payment method', 'Check where entry payments will go. Verify any bank details or payment links before accepting entries.'],
      ['[data-tour-panel="partnerCapacity"]', 'Partners and capacity', 'Choose whether players need a partner to enter. Check how capacity is counted before setting a limit.'],
      ['[name="max_teams_capacity"]', 'Team limit', 'Check how many teams the event can accommodate across the available courts and playing days.'],
      ['[data-tour-panel="playerGifts"]', 'Player gifts', 'Check the items offered to entrants and any options players need to select at registration.'],
      ['#quick-event-max-players', 'Player limit', 'Enter the number of individual players the venue can accommodate. A doubles pair takes two places.'],
      ['#quick-event-division + .ap-select-trigger', 'Division name', 'Choose one or more divisions when creating an event. For SAPA points, choose a category for each division.'],
      ['#quick-event-format + .ap-select-trigger', 'Playing format', 'Choose the format for this division. Check the partner requirement before accepting entries.'],
      ['[data-tour="quick-entry"]', 'Entry option', 'Check whether entrants need a partner or can register on their own.'],
      ['[data-tour="quick-payment"]', 'Payment method', 'Choose how players will pay. Check the price and any payment instructions that appear below.'],
      ['#quick-event-entry-fee', 'Entry fee', 'Enter the fee in rand. Review how payment will be collected before sharing the event.'],
      ['#quick-event-bank-name', 'Bank details', 'Check the account holder, bank, account number and payment reference players should use.'],
      ['#quick-event-external-url', 'Payment link', 'Verify the payment destination before you share the link with players.'],
      ['#quick-event-access-code', 'Private access', 'Check whether entrants need a code. Share it only with the intended players.'],
    ],
    'Competition setup': [
      ['[data-tour-panel="federation"]', 'Sanctioning', 'Check the governing body and level of approval needed. Review the final submission action before sending a request.'],
      ['[data-tour-panel="licenseDefaults"]', 'Licence defaults', 'Choose the default licence requirement, then check each division for any exceptions.'],
      ['[data-tour-panel="integrations"]', 'Event classification', 'Check the event tag and any linked series so results are grouped correctly.'],
      ['[data-tour-panel="operations"]', 'Draw and ranking dates', 'Check when rankings are taken and when draws will be prepared. Allow time after registration closes.'],
      ['[data-tour-panel="points"]', 'Points and prizes', 'Review ranking points and prize money. Check any division breakdown against the total.'],
      ['[data-tour-panel="rules"]', 'Rules and policies', 'Review the competition rules and player policies before publishing or submitting for approval.'],
      ['[data-tour-panel="divTools"]', 'Division tools', 'Use the available shortcuts to set up divisions. Verify the resulting names and fees in the list below.'],
      ['[data-tour-panel="divisions"]', 'Check each division', 'Open a division to check its entry fee, format, licence, closing time and team limit.'],
    ],
    'Player information': [
      ['[data-tour-panel="media"]', 'Event artwork', 'Choose an image that identifies this event. Preview how the main artwork appears on the event card.'],
      ['[data-tour-panel="organiserBrand"]', 'Organiser branding', 'Check the organiser name and logo against the organisation hosting the event.'],
      ['[data-tour-panel="sponsors"]', 'Sponsors', 'Add the approved sponsor logos and review their order.'],
      ['[data-tour-panel="eventAssets"]', 'Extra assets', 'Use the optional media fields for additional event materials. Check that each file is for this edition.'],
      ['[data-tour-media="poster"]', 'Event poster', 'Choose a poster and check that dates and fees on the image match the event.'],
      ['[data-tour-media="sponsor"]', 'Sponsor logo', 'Choose the sponsor artwork and check its preview before continuing.'],
      ['[data-tour="prize"]', 'Prize value', 'Enter the total prize value in rand. Leave this empty if there is no prize.'],
      ['[data-tour="description"]', 'About this event', 'Include arrival time, playing arrangements and anything players need to bring.'],
      ['[data-tour="contact"]', 'Player contact', 'Enter the person players can reach. Verify their phone number and email before sharing.'],
    ],
    'Review and save': [
      ['[title="Save progress and keep editing"]', 'Save draft', 'Save your work and continue editing. Review the final action separately when the event is ready.'],
      ['[data-tour="event-preview"]', 'Preview the card', 'Check how players will see the event name, venue, artwork and dates. Return to the relevant step to correct them.'],
      ['[data-tour="event-publish"]', 'Check the final action', 'Read the button label carefully. It tells you whether you are submitting for review, publishing or updating the event. Resolve blocking issues first.'],
      ['[data-tour="quick-save"]', 'Confirm event details', 'Check the event, division and settings summaries above. Use this button only when you are ready to create or update the event.'],
    ],
  },
  'Club profile': {
    'Club details': [
      ['.clubs-jump', 'Jump to a section', 'Choose a section to move straight to facilities, opening hours, booking links or other club details.'],
      ['.fo-drawer-body > section:first-of-type h3', 'Directory record', 'Check the club ID, location, status and verification before making changes. Similar names can refer to different venues.'],
      ['.clubs-draft button', 'Edit the profile', 'Open the editor for club information, facilities and media. Check the changes before saving.'],
      ['.clubs-copy', 'Club description', 'Read how the club describes itself. Check the location and contact details below against the venue.'],
      ['.clubs-services', 'Available services', 'Compare services with the court details and opening hours before directing players to the club.'],
      ['.fo-report-actions .ap-secondary', 'Merge duplicate records', 'Check both club IDs and which record will remain before confirming a merge.'],
      ['.fo-report-actions .ap-danger-button', 'Delete a club', 'Review which club and linked records would be affected. Check for a duplicate you could merge before removing a record.'],
    ],
  },
  'Organisation or federation': {
    'Manage a profile': [
      ['.of-profile-shortcuts button', 'Profile shortcuts', 'Use the available shortcuts to check events, members or payouts for the selected profile.'],
      ['.of-linked-records summary', 'Linked records', 'Expand this section to check events and relationships. Verify the organisation before changing a link.'],
      ['.of-profile-public', 'Public profile', 'Open the website in a new tab to check what visitors see.'],
      ['.of-profile-fieldset', 'Profile fields', 'Check the name, contact information, branding and publication settings. Expand each relevant section to edit it.'],
      ['.of-profile-review h3', 'Review changes', 'Check the values and media that will be saved. Return to editing if anything needs correcting.'],
      ['.of-profile-footer .ap-primary', 'Next profile action', 'Read the button label to see whether you are opening the editor, reviewing changes or saving them.'],
    ],
  },
  'Recorded payment': {
    'Check a payment': [
      ['.fo-drawer-header h2', 'Payment reference', 'Compare the reference with the receipt. This drawer shows the information recorded in 4M.'],
      ['.fo-drawer-body > dl', 'Payment details', 'Verify the player, event, amount and status. Check whether the payment was made in the live or test environment.'],
      ['.fo-drawer-body > h3', 'Refund history', 'Check the entire history for this payment. Pending and failed requests do not confirm that money was returned.'],
      ['[aria-label="Payment refund history"]', 'Compare refunds', 'Use the column headings to order the refunds. Check each date, amount and status before following up.'],
      ['[aria-label="Refund history pages"]', 'Browse past requests', 'Move between pages to check for earlier refund attempts against the same payment.'],
    ],
  },
  'Recorded payout': {
    'Check a payout': [
      ['.fo-drawer-body > .fo-note', 'Recorded payout', 'Use this read-only record to investigate a payout. Confirm the actual transfer separately with the bank.'],
      ['.fo-drawer-body > dl', 'Match the transfer', 'Check the event and organiser, then compare the payment date and amount with the transfer record.'],
      ['.fo-drawer-body > section:first-of-type h3', 'Recorded note', 'Check the note for a payment reference or an explanation of an adjustment.'],
      ['.fo-drawer-body > section:last-of-type h3', 'Record quality', 'Investigate any missing or inconsistent information before relying on the recorded payout.'],
    ],
  },
  'Payment ledger': {
    'Trace a transaction': [
      ['.fo-drawer-header h2', 'Check the scope', 'Confirm the period and payment group before comparing the net total with a statement.'],
      ['.fo-drawer-body > .fo-note', 'Read the ledger', 'Receipts and refunds appear separately. A refund can relate to a payment from an earlier period.'],
      ['[aria-label="Search ledger details"]', 'Find a transaction', 'Search by player, event, reference, payment type or method. Clear the search to restore the full list.'],
      ['.fo-ledger-filters .fo-status-filter', 'Payment status', 'Narrow the matching entries by status. Check the updated count and net total below.'],
      ['.fo-drawer-body .fo-heading button', 'Export results', 'The workbook includes matches across pages and can include player names. Check the scope before sharing it.'],
      ['.fo-drawer-body table tbody tr', 'Read an entry', 'Check the date and reference for each receipt or refund. Open the relevant payment to investigate further.'],
    ],
  },
  'Player profile': {
    'Profile tabs': tabs('Player record sections', {
      Profile: 'Confirm the player ID and contact details before checking the home club, ranking and visibility.',
      'Events & teams': 'Expand an event to check the division, partner and payment recorded for each member.',
      Licences: 'Check the season and any temporary event cover. Open the register for the full licence record.',
      Payments: 'Review transactions linked to this profile. Shared payments show the full transaction, even when two people entered.',
      Manage: 'Check the account email and select the appropriate action. Review the effect on the player before confirming.',
    }),
    'Profile details': [
      ['.pp-drawer-body .pp-facts', 'Confirm identity', 'Compare the contact details and player ID. Use the ID to distinguish people with the same name.'],
      ['.pp-team summary', 'Check the pair', 'Expand this registration for the players and fees. Use a linked partner name to inspect their profile.'],
      ['.pp-coverage-link', 'Open licence history', 'Use the register to compare coverage dates and purchase history before making a correction.'],
      ['.pp-payment-record', 'Check a payment', 'Match the amount and reference to the original receipt. Check refunds in the event income statement.'],
      ['.pp-manage-grid', 'Account actions', 'Choose the action for this account. Check the recipient before sending access instructions. Deleting a player requires particular care.'],
      ['[data-tour-action="Edit profile"]', 'Edit profile', 'Update this player’s details. Check the player ID and changes before saving.'],
      ['[data-tour-action="Send login invite"]', 'Send login invite', 'Check the account email before sending sign-in instructions. Use the password reset option for an existing login.'],
      ['[data-tour-action="Reset password"]', 'Reset password', 'Verify the player and set a new password for their existing login. Share it privately with the player.'],
      ['[data-tour-action="Impersonate"]', 'Impersonate', 'Open the workspace for acting on this player’s behalf. Check the player ID first. Actions here can change real records.'],
      ['[data-tour-action="Preview player account"]', 'Preview the account', 'View the player’s profile, registrations and recorded licences in read-only mode while signed in as yourself.'],
      ['[data-tour-action="Delete player"]', 'Delete a profile', 'Check the ID and linked records before reviewing deletion. Read the consequences carefully before confirming.'],
    ],
  },
  'Player account': {
    'Acting for a player': [
      ['[aria-label="Player overview"] .pp-test-identity', 'Check the player', 'Check the ID, name and club before acting for a player. Exit impersonation when you finish.'],
      ['.pp-test-actions .ap-primary', 'Register for an event', 'Choose the event and division for this player. Check the partner and payment details before submitting the entry.'],
      ['.pp-test-actions button.ap-secondary', 'Update this profile', 'Review the player’s contact and profile details. Saved edits affect the selected player.'],
      ['.pp-test-actions a', 'Manage licences', 'Open the licence register in a new tab for this player. Check the season and existing coverage.'],
    ],
    'Account tabs': tabs('Player account', {
      'My Events': 'Check registrations from the player’s perspective, including each division and partner.',
      'My Matches': 'Review the fixtures and results shown to this player.',
      'My Rankings': 'Compare recorded points with the ranking shown to the player.',
      Payments: 'Review the payment history associated with this account.',
      'My Profile': 'Check the player’s profile information and visibility before making any changes.',
    }),
  },
  'Calendar event': {
    'Event information': [
      ['.cw-record-statuses', 'Check visibility', 'Event tier, timing and website visibility are separate. Verify all three before sharing the listing.'],
      ...tabs('Calendar event sections', {
        Overview: 'Check the venue, playing times, organiser contacts and description against the published listing.',
        Registration: 'Check opening and closing dates in South African time, including early pricing and deadlines.',
        Divisions: 'Expand each division to compare its fee, capacity and eligibility rules.',
        Publishing: 'Check website visibility, featured placement and any live links before sharing the event.',
        Source: 'Find the calendar ID, original source and linked organiser. Check the RankedIn link before an import or refresh.',
      }),
    ],
    'Event tools': [
      ['.cw-division summary', 'Expand details', 'Open the summary to see the underlying settings and check the recorded values.'],
      ['.cw-record-action-row', 'Continue to operations', 'Use the available shortcuts to manage entries or competition setup for this event.'],
    ],
  },
  'Imported event': {
    'Imported settings': tabs('Imported event settings', {
      'Event details': 'Check the imported name, tier, playing dates and venue before adjusting the calendar listing.',
      Organiser: 'Match the linked organisation to the correct host and verify public contact details.',
      Publishing: 'Check website visibility, featured positions and media links before updating the listing.',
      Finance: 'Review the entry fee, whether payments are allowed and whether this event belongs in Event Manager.',
    }),
    'Calendar changes': [
      ['footer .ap-primary', 'Review changes', 'Compare the proposed fields with their original values. Confirm calendar changes only after checking the differences.'],
    ],
  },
  'Access and permissions': {
    'Permission draft': [
      ['.ax-person', 'Check the account', 'Confirm the exact email before changing access. Check existing assignments as well as the direct role.'],
      ['.ax-fieldset .ax-label', 'Choose a role', 'Super admins have broad access. For limited duties choose a custom role and check only the required modules.'],
      ['.ax-module-grid label', 'Choose modules', 'Tick the pages used by this person. Review event and finance restrictions separately.'],
      ['.ax-event-picker', 'Assign events', 'Search for an event, check its ID and review the assigned list before adding more events.'],
      ['.ax-fieldset > section:nth-of-type(4) h3', 'Finance permissions', 'Check each finance section separately. Limit access to the reports and actions needed for this role.'],
      ['.ax-summary h3', 'Check the draft', 'Compare the proposed access with the intended duties. Review draft lists the changes before you apply them.'],
      ['.ax-footer .ap-primary', 'Review before applying', 'Check the additions and removals. Return to the draft to correct mistakes before confirming.'],
    ],
  },
  'Coach application': {
    'Review the coach': [
      ['.co-profile-summary .ap-status', 'Current status', 'Check whether this is a pending application or an existing decision before making a change.'],
      ['.co-profile-content h3', 'Contact and location', 'Compare the contact details and listed clubs with the application.'],
      ['.co-about h3', 'Coaching experience', 'Read the biography and check any supporting profile links before deciding.'],
      ['[aria-label="Application decision"]', 'Record a decision', 'Select the outcome, then check the person and decision again before confirming.'],
      ['[aria-label="Remove coach application"]', 'Remove an application', 'Deletion removes the application. Use the decision section if you only intend to change its approval status.'],
    ],
  },
  'Registration details': {
    'Review an entry': [
      ['.ap-drawer-status', 'Compare statuses', 'Payment and licence are separate checks. Review both for this entry.'],
      ['.ap-drawer-body .ap-details-list', 'Event and partner', 'Confirm the event, division, entry status and partner before changing the registration.'],
      ['.ap-linked-record', 'Check the linked player', 'Open the player’s directory profile to verify their identity and related entries.'],
      ['.ap-drawer-body section:nth-of-type(2) h3', 'Check the receipt', 'Compare the recorded method and reference with the original receipt and any refunds.'],
      ['.ap-drawer-body section:last-child h3', 'WhatsApp group', 'Check whether group membership has been recorded. Updating this record does not add the player to WhatsApp.'],
      ['.ap-drawer-actions .ap-primary', 'Resolve payment', 'Open the payment review to check the reference and whether an online retry is available.'],
      ['.ap-drawer-actions a', 'Manage this entry', 'Open the registration in Event Manager to inspect the team and available changes.'],
    ],
  },
  'Event actions': {
    'Entry setup': [
      ['[aria-label="Entry type"]', 'Choose an entry type', 'Choose a solo entry for one player or a team to register a pair. Check the division before continuing.'],
      ['[aria-label="First player"]', 'Find the player', 'Search for the existing account and confirm the email before selecting the player.'],
      ['[aria-label="Second player"]', 'Check the partner', 'Select a different account for the partner. Verify that both people belong in this division.'],
      ['[aria-label="Entry payment status"]', 'Check payment status', 'Read the payment requirement before saving. A pending entry still needs payment.'],
    ],
    'Team details': [
      ['.ap-team-modal-head', 'Check the team', 'Confirm the division and both player names before changing a pairing.'],
      ['.ap-team-member .ap-player-modal-title', 'Review each player', 'Compare each member’s eligibility, licence and payment status. The two players may have paid separately.'],
      ['[data-tour="event-paid"]', 'Record a payment', 'Select the player who paid. Check the payment method and amount against the receipt before recording it.'],
      ['[data-tour="event-comp"]', 'Complimentary entry', 'Use this only when the player is entitled to a waived fee. Check the player’s name and the reason before confirming.'],
      ['[data-tour="event-change"]', 'Correct an entry payment', 'Check the current payment method or complimentary status and confirm which player’s record needs correction.'],
      ['[data-tour="event-move-player"]', 'Move this player', 'Review the effect on the remaining partner before moving just this player to another division.'],
      ['[data-tour="event-match"]', 'Match the profile name', 'Verify the linked player before aligning the registration name with their profile.'],
      ['.ap-team-totals', 'Team totals', 'Check combined ranking points and the entry fee before moving or splitting a team.'],
      ['[data-tour="event-merge"]', 'Merge entries', 'Find two existing entries to pair. Confirm their names, division and payment records before merging.'],
      ['[data-tour="event-split"]', 'Split a pair', 'Check that both players need separate entries. Review what will happen to the pair before confirming.'],
      ['[data-tour="event-replace"]', 'Replace a player', 'Confirm which team member is leaving. Check the incoming player’s account and eligibility before saving.'],
      ['[data-tour="event-pair"]', 'Invite a partner', 'Look up the intended partner in the directory. Verify the account before sending an invitation.'],
      ['[data-tour="event-invite"]', 'Partner invitation', 'Review the existing invitation and its status before inviting another player.'],
      ['[data-tour="event-move"]', 'Move an entry', 'Check whether the move includes one player or the whole pair. Review the destination division and fee difference.'],
      ['[data-tour="event-remove"]', 'Remove an entry', 'Check which entries would be withdrawn. Review payment and refund details before confirming removal.'],
    ],
    'Options and reports': [
      ['[data-tour="event-entry-list"]', 'Registration list', 'Download the list of players, partners, divisions, payments and licences. Share player details only with authorised staff.'],
      ['[data-tour="event-income"]', 'Income statement', 'Choose the full or organiser report. Check which financial details the recipient needs before sharing the workbook.'],
      ['[data-tour="event-edit"]', 'Edit event details', 'Change event setup, playing dates, registration and divisions. Use the compass in the editor to tour each step.'],
      ['[data-tour="event-public"]', 'Public listing', 'Open the event page in a new tab. Check what players see before sharing the link.'],
      ['[data-tour="event-cancel-league"]', 'League cancellation', 'Check affected entries and payments. If cancellation was already recorded, review any refund follow-up here.'],
      ['[data-tour="event-cancel-division"]', 'Cancel one division', 'Check which division will close and which entries are eligible for refunds. Other divisions can continue.'],
      ['[data-tour="event-cancel-event"]', 'Cancel the event', 'Review every division before confirming. Cancelling withdraws all entries and requests eligible refunds.'],
      ['[data-tour="event-messages"]', 'Event messages', 'Read announcements and discussions for this event. Check who will receive your update before sending.'],
      ['[data-tour="event-help"]', 'Help requests', 'Read support requests for this event. Check the requester and full conversation before replying.'],
      ['[data-tour="event-practice"]', 'Private rehearsal', 'Practise draws, court scheduling and scoring on a private copy. Check that you are in the rehearsal before entering test results.'],
      ['.ap-action-review > .ap-primary', 'Manage the draw', 'Confirm the division and existing draw status before opening the competition workspace.'],
    ],
  },
  'Blog editor': {
    'Edit a post': [
      ['.ap-settings-fields input', 'Article details', 'Check the title, author and category. Use a unique address so readers can find this post.'],
      ['input[type="date"]', 'Publish date', 'Check the date that will appear on the article.'],
      ['select', 'Choose visibility', 'Keep Draft selected for an unfinished post. Choose Published only when the article is ready to go live.'],
      ['input[type="file"]', 'Cover image', 'Select a cover or drop an image here. Verify the chosen file before saving.'],
      ['textarea', 'Article content', 'Review the article, links and cover together. Save post applies the selected publishing status.'],
    ],
  },
};
