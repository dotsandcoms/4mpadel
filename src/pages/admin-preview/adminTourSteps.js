import { pageGuide, recordGuide } from './adminTourSections.js';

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

function sectionsFor(groups, find, icon, prefix = '') {
  const local = [];
  for (const [group, entries] of Object.entries(groups)) {
    for (const [target, title, text, options] of entries) {
      const selector = prefix + target;
      const node = find(selector);
      if (!node) continue;
      const { bar, destination, payload } = options || {};
      const disabled = bar && node.matches(':disabled, [aria-disabled="true"]');
      const active = bar && node.matches('[aria-current="step"], [aria-current="page"], [aria-pressed="true"], [aria-selected="true"]');
      local.push({ group, selector, title, text, icon, bar, active, disabled, destination, payload });
    }
  }
  return local;
}

export function buildRecordTour(name, find) {
  const local = sectionsFor(recordGuide[name], find);
  return { label: name, local, steps: local };
}

export function buildTour({ workspaces, page, scopeCount, superAdmin, rehearsal, find }) {
  const steps = [];
  const add = (group, selector, title, text, icon, destination) => {
    if (find(selector)) steps.push({ group, selector, title, text, icon, destination });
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
  let local = [];
  let label, intro;
  const toolCount = steps.length;
  for (const group of workspaces) {
    for (const item of group.items) {
      const current = (item.activePages || [item.page]).includes(page);
      const text = rehearsal && item.page === 'events'
        ? 'Use the private rehearsal to practise the draw workflow with your assigned test event.'
        : workspaceGuide[item.page];
      add(group.label, '[data-tour-page="' + item.page + '"]', item.label, text, item.icon, item.page);
      if (current) {
        intro = text;
        label = page === 'event' ? 'Event details' : page === 'payment' ? 'Registration payment' : item.label;
        const hostDraw = page === 'event' && find('#admin-preview-content .ap-tournament');
        const view = rehearsal ? 'rehearsal' : hostDraw ? 'tournaments' : page;
        local = sectionsFor(pageGuide[view] || {}, find, item.icon, '#admin-preview-content ');
        // A restricted, empty or loading view may only have a page heading.
        if (!local.length && find('#admin-preview-content h1')) {
          local.push({ group: 'Overview', selector: '#admin-preview-content h1', title: label, text, icon: item.icon });
        }
      }
    }
  }
  if (superAdmin) add('Your account', '.ap-sidebar-account a', 'Legacy Admin', 'Use this shortcut to open Legacy Admin for RankedIn tools. Both versions work with the same live records.');
  add('Your account', '.ap-logout', 'Log out', 'End your Admin session on this browser when you’re finished, especially on a shared computer.');
  add('Your account', '.ap-tour-launch', 'Replay the tour', 'Open Admin tour whenever you need it. Choose a section from the list or take a closer look at the controls on your current page.');
  steps.splice(toolCount, 0, ...local);
  return { steps, local, label, intro };
}
