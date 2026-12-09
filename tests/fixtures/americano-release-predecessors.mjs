import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const root = new URL('../../', import.meta.url);

export function readFunction(file, schema, name) {
  const sql = readFileSync(new URL(file, root), 'utf8');
  const pattern = new RegExp(String.raw`create\s+(?:or\s+replace\s+)?function\s+${schema}\.${name}\s*\([^$]+?\bas\s*(\$[\w]*\$).*?\1\s*;`, 'is');
  const definition = sql.match(pattern)?.[0];
  assert(definition, `Missing reviewed predecessor in ${file}: ${schema}.${name}`);
  return definition;
}

const predecessors = {
  'supabase/migrations/20260916110000_tournament_schedule.sql': ['tm_match_players'],
  'supabase/migrations/20261012083248_event_manager_draw_workflow_dependencies.sql': ['save_americano_draw'],
  'mobile/supabase/migrations/20260925120000_tournament_notifications.sql': [
    'notification_match_recipients', 'notification_match_state', 'notify_draw_published',
  ],
  'mobile/supabase/migrations/20261007140000_following_americano_results.sql': ['record_following_native_result'],
  'mobile/supabase/migrations/20261007150000_following_tournament_updates.sql': ['following_tournament_changed'],
  'mobile/supabase/migrations/20261008065214_following_important_tournament_updates.sql': ['notify_followed_draw_published'],
};
export function americanoPredecessors({ includeMatchPlayers = true } = {}) {
  return Object.entries(predecessors).flatMap(([file, names]) => names
    .filter(name => includeMatchPlayers || name !== 'tm_match_players')
    .map(name => readFunction(file, 'public', name))).join('\n');
}
