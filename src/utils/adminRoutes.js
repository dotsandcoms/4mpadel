export const LEGACY_ADMIN_PATH = '/legacy-admin';

export function legacyAdminTab(tab, params = {}) {
  return LEGACY_ADMIN_PATH + '?' + new URLSearchParams({ tab, ...params });
}

// Only translate old root links. The new event workspace uses its own tab parameter.
export function adminTabDestination({ pathname, search, hash }) {
  if (pathname !== '/admin' && pathname !== '/admin/') return null;
  const params = new URLSearchParams(search);
  const tab = params.get('tab');
  if (tab === null) return null;
  params.delete('tab');

  let page;
  switch (tab) {
    case 'event-mgmt':
    case 'tournament-mgmt':
      if (params.get('section') === 'help') page = 'help';
      else if (params.get('section') === 'messages') page = 'messaging';
      else page = params.get('event') ? 'event' : 'events';
      params.delete('section');
      break;
    case 'organisations':
      page = params.has('reviewEvent') ? 'calendar' : 'organisations';
      if (params.get('view') === 'host') params.delete('view');
      break;
    case 'clubs':
      page = 'clubs';
      if (params.get('view') === 'mine') params.delete('view');
      break;
    case 'licenses':
      page = 'licenses';
      if (params.has('player') && !params.has('license_player')) params.set('license_player', params.get('player'));
      params.delete('player');
      break;
    case 'dashboard': page = 'home'; break;
    case 'finance': page = 'reports'; break;
    case 'admin-mgmt': page = 'team-access'; break;
    case 'email-broadcast': page = 'email'; break;
    case 'federations': case 'players': case 'coaches': case 'calendar':
    case 'gallery': case 'blog': case 'settings': case 'security':
      page = tab;
      break;
    default: page = ''; // Let Admin choose the first permitted workspace.
  }
  return { pathname: page ? '/admin/' + page : '/admin', search: params.toString(), hash };
}
