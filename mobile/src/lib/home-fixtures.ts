import { supabase } from './supabase';
import { fetchHomeDrawFixtures, type HomeDrawFixture } from './home-draw-fixtures';
import { joinedOne } from './query-result';
import { southAfricanEventDay } from './event-publication';

export type HomeFixture = {
  id: string; eventId: string; eventName: string; startsAt: string | null; court?: string;
  draw?: HomeDrawFixture;
  teamOne: string[]; teamTwo: string[]; playerTeam: 1 | 2;
  status: 'scheduled' | 'live';
};

type FixtureEvent = { event_name: string | null };
type FixtureDraw = { event_id: number; calendar: FixtureEvent | FixtureEvent[] | null };
type Pair = { player_one_name: string | null; player_two_name: string | null };
const names = (team: Pair | null) => [team?.player_one_name, team?.player_two_name].filter((name): name is string => !!name);

export async function fetchHomeFixtures(playerId?: number | null): Promise<HomeFixture[]> {
  const fixtures = await fetchHomeDrawFixtures(supabase);
  if (fixtures) return fixtures.map(draw => ({
    id: draw.matchId, eventId: draw.eventId, eventName: draw.eventName, draw, startsAt: draw.startsAt,
    status: 'scheduled', court: draw.court || undefined,
    teamOne: ['You', draw.partner], teamTwo: draw.opponents ? [draw.opponents] : [], playerTeam: 1,
  }));
  // Older backends have only the published fixed-team tables.
  if (!playerId) return [];
  const now = new Date();
  const today = southAfricanEventDay(now.getTime());
  const membership = await supabase.from('draw_entries')
    .select('id,draws!inner(calendar!inner(id))')
    .or(`player_one_id.eq.${playerId},player_two_id.eq.${playerId}`)
    .in('draws.status', ['published', 'in_progress'])
    .eq('draws.calendar.is_visible', true)
    .or('registration_access.eq.public,registration_access.is.null', { referencedTable: 'draws.calendar' })
    .or(`end_date.gte.${today},and(end_date.is.null,start_date.gte.${today})`, { referencedTable: 'draws.calendar' })
    .order('id').limit(100);
  if (membership.error) throw membership.error;
  const ownEntries = new Set(membership.data?.map(entry => entry.id));
  if (!ownEntries.size) return [];
  const ids = [...ownEntries].join(',');
  const matches = await supabase.from('draw_matches')
    .select(`id,scheduled_start,court_name,entry_one_id,
      draws!inner(event_id,calendar!inner(event_name),tournament_divisions!inner(cancelled_at)),
      one:draw_entries!draw_matches_entry_one_id_fkey(player_one_name,player_two_name),
      two:draw_entries!draw_matches_entry_two_id_fkey(player_one_name,player_two_name)`)
    .or(`entry_one_id.in.(${ids}),entry_two_id.in.(${ids})`)
    .in('status', ['scheduled', 'pending'])
    .in('draws.status', ['published', 'in_progress'])
    .eq('draws.calendar.is_visible', true)
    .or('registration_access.eq.public,registration_access.is.null', { referencedTable: 'draws.calendar' })
    .or('event_status.is.null,event_status.not.in.(cancelled,canceled)', { referencedTable: 'draws.calendar' })
    .is('draws.tournament_divisions.cancelled_at', null)
    .gte('scheduled_start', now.toISOString())
    .order('scheduled_start').order('id').limit(12);
  if (matches.error) throw matches.error;
  return (matches.data ?? []).flatMap(match => {
    const draw = joinedOne<FixtureDraw>(match.draws);
    const event = joinedOne<FixtureEvent>(draw?.calendar);
    if (!draw?.event_id || !event || !match.scheduled_start) return [];
    return [{
      id: match.id, eventId: String(draw.event_id), eventName: event.event_name || 'Tournament',
      startsAt: match.scheduled_start, status: 'scheduled',
      court: match.court_name || undefined,
      teamOne: names(joinedOne(match.one)), teamTwo: names(joinedOne(match.two)),
      playerTeam: ownEntries.has(match.entry_one_id) ? 1 : 2,
    }];
  });
}
