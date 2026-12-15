// The shell supplies the permitted items, labels and icons. This catalogue
// describes them without maintaining another list of roles or routing rules.
export const workspaceGuide = {
  home: 'Check today’s activity and anything needing attention. Use the shortcuts to follow up on a specific task.',
  events: 'Find an event by name, organiser or venue. Open its row to check entry health, review teams and see the latest activity.',
  tournaments: 'Select your tournament and division. Follow the available steps from draw preparation to court scheduling and results. Check scores before finalising a division.',
  registrations: 'Choose the event, then filter by entry status. Open a registration to check the player, partner and payment record together.',
  calendar: 'Browse dates or find a specific event. Open its details to check the venue, divisions and registration dates before making changes.',
  messaging: 'Choose a conversation or an event channel. Check the audience before sending a reply or an event update.',
  help: 'Find open requests, read the conversation and reply in the same thread. Resolve the request once the issue is handled.',
  federations: 'Look up a federation and check its profile and connections. Use the available review controls to follow up on affiliation requests.',
  organisations: 'Find the organiser responsible for an event. Open its profile to review contact details, linked clubs and available management options.',
  clubs: 'Search by club or venue. Open a record to check its details and links to other clubs in the same group.',
  players: 'Search the player directory by name or email. Open a profile to check event entries, teams and licence coverage. Manage contains the account actions available to you.',
  coaches: 'Filter applications by status. Open a coach’s record to review their details before deciding on an application.',
  payments: 'Look up a payment by reference. Check its status, amount and environment before reviewing any refund options.',
  licenses: 'Check annual and temporary coverage in the register. Use the sales views to compare purchases by month or export the figures.',
  payouts: 'Select an organisation to review its available balance, payout requests and payment history. Check the destination before submitting a request.',
  reports: 'Choose a report to reconcile collections or review settlements. Set the reporting period and filters before exporting figures.',
  gallery: 'Find an album, then open it to review the photos and manage what appears in the gallery.',
  email: 'Filter the audience, compose your email and review the recipient list. Check the subject and message before sending.',
  push: 'Choose who should receive a phone notification. Preview the title and message, then check broadcast history for delivery updates.',
  blog: 'Find a post or start a draft. Review the headline, imagery and content before publishing to the site.',
  'team-access': 'Look up a team member and review their assignments. Choose only the modules and events they need, then check the change before saving.',
  integrations: 'Choose a connected service to open its management page. The links here reflect the services available to you.',
  settings: 'Review checkout fees, social links and site configuration. Preview how a fee change affects checkout before saving.',
  'audit-log': 'Search the activity history to trace a change. Check who made it, when it happened and which record it affected.',
  security: 'Review the authenticators linked to your own account. Connect a device here to verify sensitive actions.',
};

// Include only controls actually rendered in the current workspace. Never
// read text from player records or click through a live form for a tour.
const directory = ['.of-search', 'Find a record', 'Search the directory, then open a matching row to review its profile and linked records.'];
const pageGuide = {
  home: [
    ['[aria-label="Operations summary"]', 'Today’s numbers', 'Use the summary to check activity within the current workspace.'],
    ['[aria-label="Dashboard shortcuts"]', 'Quick links', 'Jump straight to an operation using the shortcuts available to your account.'],
    ['.ap-attention .ap-section-heading', 'What needs attention', 'Start here to see outstanding items and follow up with the right team.'],
  ],
  events: [
    ['.em-stats [data-state="Upcoming"]', 'Filter by stage', 'Choose Upcoming to see what’s next. Select another total to switch to open, in-progress or completed events.'],
    ['.em-directory .ap-filter-search', 'Find an event', 'Try an event name, organiser, venue or city. If the event is missing, check the other filters.'],
    ['.em-bronze-filter', 'Show Bronze events', 'Turn this on to include Bronze tournaments in the list. This only changes the list you see.'],
    ['.em-status-filter', 'Check past events', 'Choose Completed to review a finished event, or All statuses to search across stages.'],
    ['.em-table tbody tr:first-child td:first-child button', 'Open an event', 'Select the event name. On the overview, check Entry health for outstanding registrations and the Audit trail for recent changes.'],
    ['[data-tour="bulk-sync"]', 'Review imported rosters', 'Compare linked RankedIn divisions with their 4M entries. Check additions, changes and removals before confirming a sync.'],
  ],
  event: [
    ['.ap-event-demo-actions', 'Event actions', 'Use Export for a copy of the event data. Open the three-dot menu for the options available for this event.'],
    ['[aria-label="Event options"]', 'Event options', 'Check the actions you can take here, including which details you can edit for this event.'],
    ['.ap-record-tabs', 'Run the event', 'Review teams and solo entries, use Needs attention to follow up, or open Draws to check competition progress.'],
    ['.ap-live-summary .ap-section-heading', 'Operations', 'Start with the event stage. Check entry and booking totals against the amounts collected and outstanding.'],
    ['.ap-operational-feed .ap-section-heading', 'Registration health', 'Check paid, outstanding and withdrawn entries. Open the ledger to investigate an individual entry.'],
    ['.ap-activity .ap-section-heading', 'Audit trail', 'Use View all for the full activity log when you need to trace a change.'],
    ['.ap-event-toolbar', 'Find an entry', 'Narrow the list before opening a player or team to check their details.'],
  ],
  tournaments: [
    ['[aria-label="Search tournaments"]', 'Find a tournament', 'Choose an assigned tournament to see its available operations.'],
    ['[aria-label="Ranking points workspaces"]', 'Ranking points', 'Review the competition and its points setup before processing final results.'],
    ['[aria-label="Tournament phase"]', 'Tournament progress', 'Check how far the event has progressed and what still needs to be completed.'],
    ['[aria-label="Tournament workspaces"]', 'Match operations', 'Move between draw setup, the schedule and results using the tools assigned to you.'],
    ['[aria-label="Tournament next step"]', 'Next step', 'Check the suggested next action and any outstanding requirements before advancing.'],
  ],
  registrations: [
    ['.ap-filter-search', 'Find an entry', 'Search within the selected event. Open a result for the registration and partner details.'],
    ['[aria-label="Registration state filter"]', 'Follow up by status', 'Choose a state to work through a smaller group, then clear the filter to return to all entries.'],
  ],
  calendar: [
    ['.pp-heading .cw-actions', 'Event setup and export', 'Choose Quick event for one date or a full event for multiple divisions. Export Excel uses your current filters. Controls labelled Preview leave live records unchanged.'],
    ['.cw-rankedin-actions', 'RankedIn tools', 'Migration review checks event readiness. Player history review checks archived matches. Import adds events, while Refresh updates past draws and results.'],
    ['[aria-label="Calendar views"]', 'Calendar views', 'Switch views to compare the schedule or scan individual event records.'],
    ['[aria-label="Jump to month"]', 'Go to a month', 'Jump directly to a month, or use the arrows to move one month at a time.'],
    ['[aria-label="Search calendar"]', 'Find a listing', 'Narrow down the calendar, then open a listing to review the event and its setup.'],
  ],
  messaging: [
    ['.ap-comms-tab-bar', 'Choose a channel', 'Switch between available channels. Check the event and recipients before writing a message.'],
    ['[aria-label="Event selection"] h2', 'Find a conversation', 'Choose an event to see its channels and past messages.'],
    ['[aria-label="Compose event message"] h2', 'Event messages', 'Review your audience, message and delivery settings before posting.'],
    ['[aria-label="Event moderation"] h2', 'Moderation', 'Check the discussion history before responding to a report or resolving it.'],
  ],
  help: [
    ['.ap-comms-filter', 'Find a request', 'Narrow the list to the requests you need, then open a conversation for its full history.'],
    ['[aria-label="Help conversation"] h2', 'Request history', 'Read previous replies and check the event before responding.'],
    ['[aria-label="Request details"] h2', 'Request details', 'Check the request details and follow up with the person who raised the issue.'],
  ],
  federations: [directory],
  organisations: [directory],
  clubs: [
    ['[aria-label="Club views"]', 'Club views', 'Use these views to switch between the club directory and other available club records.'],
    ['[aria-label="Search clubs"]', 'Find a venue', 'Search for a specific club before opening its details.'],
  ],
  players: [
    ['.pp-workspace-tabs', 'Player views', 'Switch from the dashboard to the directory to look up a player or check their membership.'],
    ['[aria-label="Players by licence"]', 'Check licence coverage', 'Compare the number of players with full, temporary and missing licences.'],
    ['.pp-search', 'Look up a player', 'Enter part of a name or email. Use the filters to narrow the results and select a player to open their profile.'],
  ],
  coaches: [
    ['[aria-label="Application status totals"]', 'Application queue', 'Choose a status total to focus on that group of applications.'],
    ['.co-filters', 'Review applications', 'Choose a status to see which applications still need a decision.']],
  payments: [
    ['[aria-label="Payment views"]', 'Payment views', 'Recorded payments shows the 4M ledger. Use the gateway view, when available, to compare it with the provider.'],
    ['.fo-ledger-filters', 'Find a transaction', 'Narrow the list by payment details. Confirm the transaction status before taking action.']],
  licenses: [
    ['.lw-tabs', 'Licence views', 'Use the register for individual coverage and reporting for purchase trends.'],
    ['[aria-label="Current licence breakdown"]', 'Current coverage', 'Check the breakdown of licence types before looking up an individual player.'],
    ['.lw-filters', 'Narrow the results', 'Check the selected filters and year before you read the totals or export results.'],
  ],
  payouts: [
    ['[aria-label="Payout views"]', 'Requests and records', 'Review requests separately from payments already recorded for an organiser.'],
    ['.fo-ledger-filters', 'Review payouts', 'Use the filters to isolate the payout or period you want to reconcile.']],
  reports: [
    ['[aria-label="Finance report views"]', 'Choose a report', 'Start with the summary, then use the available detailed reports to explain individual amounts.'],
    ['[aria-label="Finance totals"]', 'Review totals', 'Compare the figures for the selected reporting period before opening the detailed records.'],
    ['[aria-label="Finance report actions"]', 'Report actions', 'Check which period and filters apply before refreshing or exporting a report.'],
  ],
  gallery: [['.gw-filters', 'Find an album', 'Search for the album you want before adding or reviewing event photos.']],
  email: [['.email-broadcast-filters', 'Define the audience', 'Narrow the recipient list first, then review who will receive the email.']],
  push: [
    ['.ap-push-fields', 'Prepare a notification', 'Keep the title short and the message clear enough to read on a lock screen.'],
    ['.ap-push-history-heading', 'Recent broadcasts', 'Review previous sends and their status before sending another notification.'],
  ],
  blog: [['.ap-filter-search', 'Find a post', 'Search for existing content before starting a new post.']],
  'team-access': [['[aria-label="Search permission records"]', 'Check existing access', 'Find the person’s current record to review the access they already have.']],
  integrations: [['.ap-settings-workspace a', 'Open a service', 'Use the link on a service card to go to the workspace that manages it.']],
  settings: [
    ['.ap-settings-quotes', 'Preview fees', 'Check the checkout examples after editing a fee and before saving your changes.'],
    ['.ap-settings-social', 'Social links', 'Check that each address opens the correct public profile.'],
  ],
  'audit-log': [['.ap-filter-bar', 'Trace activity', 'Use the available filters together to narrow down when a change happened.']],
  security: [['#current-authenticators', 'Authenticator controls', 'Use these controls to manage the devices you use to verify actions.']],
};

export function buildTour({ workspaces, page, scopeCount, superAdmin, rehearsal, find }) {
  const steps = [];
  const add = (group, selector, title, text, icon) => {
    if (find(selector)) steps.push({ group, selector, title, text, icon });
  };
  const tools = 'Workspace tools';
  add(tools, '.ap-mobile-menu', 'Open the menu', 'Tap here to see your sections and switch between workspaces. The menu opens automatically for this tour.');
  add(tools, '.ap-nav-toggle', 'Navigation', 'Use this button to make more room for tables or bring the menu back. The tour will temporarily show the menu.');
  add(tools, '.ap-scope-trigger', 'Working in', scopeCount > 1
    ? 'Check the selected organisation or club before working. Switch here to see the records and actions for a different workspace.'
    : 'This shows whose records you’re working with. Available tools depend on your access and the page you open.');
  add(tools, '.ap-search-button', 'Find a workspace', 'Search for a section or an available record. Press Ctrl K or ⌘ K to open search from the keyboard.');
  add(tools, '[data-tour="refresh"]', 'Reload live data', 'Refresh this view after a teammate makes a change. Save any edits first.');
  add(tools, '[data-tour="bell"]', superAdmin ? 'Notifications' : 'Help shortcut', superAdmin
    ? 'The bell counts unread updates. Open an item or mark it as read. Numbers beside menu items track unresolved work even after you read the alert.'
    : 'Open Help requests here to check the latest conversations and follow up on outstanding issues.');
  add(tools, '.ap-create', 'Create an event', 'Choose Full event to set up divisions and payments, or Quick event for a single date. Review the details before saving.');
  const local = [];
  const toolCount = steps.length;
  for (const group of workspaces) {
    for (const item of group.items) {
      const current = (item.activePages || [item.page]).includes(page);
      const text = rehearsal && item.page === 'events'
        ? 'Use the private rehearsal to practise the draw workflow with your assigned test event.'
        : workspaceGuide[item.page];
      add(group.label, '[data-tour-page="' + item.page + '"]', item.label, text, item.icon);
      if (current && !rehearsal) {
        for (const [selector, title, detail] of pageGuide[page] || []) {
          const target = '#admin-preview-content ' + selector;
          if (find(target)) local.push({ group: 'On this page', selector: target, title, text: detail, icon: item.icon });
        }
      }
    }
  }
  if (superAdmin) add('Your account', '.ap-sidebar-account a', 'Legacy Admin', 'Use this shortcut to open Legacy Admin for RankedIn tools. Both versions work with the same live records.');
  add('Your account', '.ap-logout', 'Log out', 'End your Admin session on this browser when you’re finished, especially on a shared computer.');
  add('Your account', '.ap-tour-launch', 'Replay the tour', 'Open Admin tour whenever you need it. Choose a section from the list or take a closer look at the controls on your current page.');
  steps.splice(toolCount, 0, ...local);
  return { steps, local };
}
