import type { RankedPlayer } from './event-teams';

type Row = Record<string, any>;
export type DrawPerson = { name: string; id: string | null; photo: string | null; country: string | null };
export type DrawTeam = { players: DrawPerson[]; seed: string | null; placeholder: string | null };
export type DrawMatch = { id: string; round: number; order: number; winnerToMatchId?: string | null; one: DrawTeam; two: DrawTeam; start: string | null; court: string | null;
  status: string; completed: boolean; scores: number[][]; summary: boolean; winner: 1 | 2 | null };
export type DrawRound = { id: string; name: string; matches: DrawMatch[] };
export type DrawStanding = { id: string; position: number | null; needsReview?: boolean; team: DrawTeam; played: number; won: number; lost: number; points: number };
export type DrawSection = { id: string; name: string; kind: 'knockout' | 'group'; rounds: DrawRound[]; standings: DrawStanding[] };
export type DrawChoice = { id: string; classId: string; name: string; divisionName?: string; publishedAt?: string | null; stage: number; strength: number };

/** Results run from the final backwards. Draw/bracket source order is untouched. */
export function orderedResultRounds(rounds: DrawRound[]): DrawRound[] {
  const finalPriority = (name: string) => /(?:3rd|third|place|playoff)/i.test(name) ? 1 : /\bfinals?\b/i.test(name) ? 0 : 2;
  return [...rounds].sort((a, b) => (b.matches[0]?.round ?? 0) - (a.matches[0]?.round ?? 0) || finalPriority(a.name) - finalPriority(b.name));
}

const rows = (value: unknown): Row[] => Array.isArray(value) ? value.filter(row => row && typeof row === 'object') : [];
const key = (value: string) => value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase().replace(/\s+/g, ' ');
const country = (value: unknown) => typeof value === 'string' && /^[a-z]{2}$/i.test(value.trim()) ? value.trim().toUpperCase() : null;
function photo(value: unknown) { try { const url = new URL(String(value || '')); return url.protocol === 'https:' ? url.href : null; } catch { return null; } }
const rankedinKey = (value: unknown) => typeof value === 'string' || typeof value === 'number' ? String(value).trim().toLowerCase() : '';
function person(value: Row, directory: RankedPlayer[], profileIdOnly: boolean): DrawPerson | null {
  const name = String(value.Name || value.name || '').trim();
  if (!name || (!profileIdOnly && /^(pending|bye|tbd)$/i.test(name))) return null;
  const rankedinId = rankedinKey(value.RankedinId) || rankedinKey(typeof value.PlayerUrl === 'string'
    ? value.PlayerUrl.match(/\/player\/([^/?#]+)/i)?.[1] : null);
  const matches = directory.filter(profile => {
    if (value.profileId) return String(profile.id) === String(value.profileId);
    if (profileIdOnly) return false;
    if (rankedinId) return rankedinKey(profile.rankedin_id) === rankedinId;
    return key(profile.name) === key(name);
  });
  const profile = matches.length === 1 ? matches[0] : null;
  return { name, id: profile?.id ? String(profile.id) : null, photo: photo(profile?.image_url), country: country(value.CountryShort) || (typeof profile?.nationality === 'string' ? profile.nationality.trim() || null : null) };
}
function team(value: Row | null | undefined, directory: RankedPlayer[], profileIdOnly = false): DrawTeam {
  const people = rows(value?.Players || [value?.FirstPlayer, value?.SecondPlayer]);
  const players = people.map(p => person(p, directory, profileIdOnly || p.isDummy === true)).filter((p): p is DrawPerson => !!p);
  const isBye = people.some(p => /^bye$/i.test(p.Name || ''));
  return { players, seed: value?.Seed ? String(value.Seed) : null, placeholder: players.length ? null : isBye ? 'Bye' : 'To be confirmed' };
}
export function publishedDrawChoices(payload: unknown): DrawChoice[] {
  return rows(payload).filter(c => c.IsPublished || c.ShowDraws).flatMap(c => rows(c.TournamentDraws).map(d => ({
    id: `${c.Id}:${d.Id}`, classId: String(c.Id), name: `${c.Name}${c.TournamentDraws.length > 1 ? ` · ${d.Name}` : ''}`, divisionName: c.Name,
    stage: Number(d.Stage || 0), strength: Number(d.Strength || 0),
  })));
}
function score(value: Row | undefined): { scores: number[][]; summary: boolean } {
  const sets = rows(value?.DetailedScoring).filter(s => s.FirstParticipantScore != null && s.SecondParticipantScore != null)
    .map(s => [Number(s.FirstParticipantScore), Number(s.SecondParticipantScore)]).filter(s => s.every(Number.isFinite));
  if (sets.length) return { scores: sets, summary: false };
  if (value?.FirstParticipantScore != null && value?.SecondParticipantScore != null) {
    const total = [Number(value.FirstParticipantScore), Number(value.SecondParticipantScore)];
    if (total.every(Number.isFinite)) return { scores: [total], summary: true };
  }
  return { scores: [], summary: false };
}
function rankedinMatch(cell: Row, directory: RankedPlayer[], first?: Row, second?: Row): DrawMatch {
  const result = cell.MatchViewModel || cell.MatchResults || {};
  const firstParticipant = first || cell.ChallengerParticipant, secondParticipant = second || cell.ChallengedParticipant;
  const winnerId = cell.WinnerParticipantId ?? result.WinnerParticipantId;
  const isWinner = (participant: Row | undefined) => !!winnerId && String(winnerId) !== '0' && [participant?.EventParticipantId, participant?.Id]
    .some(id => id != null && String(id) === String(winnerId));
  const participantWinner = isWinner(firstParticipant) ? 1 : isWinner(secondParticipant) ? 2 : null;
  const winnerFlag = typeof result.IsFirstParticipantWinner === 'boolean' ? result.IsFirstParticipantWinner : result.Score?.IsFirstParticipantWinner;
  const scoreWinner = typeof winnerFlag === 'boolean' ? winnerFlag ? 1 : 2 : null;
  const winner = participantWinner ?? scoreWinner;
  const scoring = score(result.Score);
  // Scores follow the underlying challenge order, which can be reversed from the bracket.
  // The winner's participant ID anchors both the highlight and score columns to the displayed teams.
  if (participantWinner !== null && scoreWinner !== null && participantWinner !== scoreWinner) {
    scoring.scores = scoring.scores.map(([one, two]) => [two, one]);
  }
  const cancelled = !!result.HasCancellation;
  const played = !!result.IsPlayed;
  const one = team(firstParticipant, directory), two = team(secondParticipant, directory);
  const awarded = !played && winner !== null;
  const bye = one.placeholder === 'Bye' || two.placeholder === 'Bye';
  const completed = played || awarded;
  const showSchedule = cell.ShouldShowSchedule !== false && cell.ShowDate !== false;
  const start = showSchedule && cell.Date && !String(cell.Date).startsWith('0001') ? String(cell.Date) : null;
  return { id: String(cell.MatchId), round: Number(cell.Round || 1), order: Number(cell.MatchOrder || 0),
    one, two,
    start, court: showSchedule ? cell.CourtName || cell.Court || null : null,
    status: awarded ? bye ? 'Bye' : 'Walkover' : cancelled ? 'Cancelled' : played ? 'Final score' : 'Upcoming match', completed,
    ...scoring, winner };
}
function placementName(first: number, last: number) {
  return first === 3 && last === 4 ? '3rd place playoff' : `Places ${first}–${last}`;
}
function groupedRounds(matches: DrawMatch[], playoff: string | false = false): DrawRound[] {
  const numbers = [...new Set(matches.map(m => m.round))].sort((a, b) => a - b);
  return numbers.map((n, i) => {
    const remaining = numbers.length - i;
    return { id: String(n), name: remaining === 1 ? playoff || 'Final' : remaining === 2 ? 'Semifinals' : remaining === 3 ? 'Quarterfinals' : `Round of ${2 ** remaining}`,
      matches: matches.filter(m => m.round === n).sort((a, b) => a.order - b.order) };
  });
}
// A published group can have fixtures before the first standings update.
// Never infer a rank from the seed or show zeroes over completed results.
function openingTable(teams: { id: string; team: DrawTeam }[], matches: DrawMatch[]): DrawStanding[] {
  if (matches.some(match => match.completed && match.status !== 'Bye')) return [];
  return teams.filter(({ team }) => team.players.length).map(entry => ({
    ...entry, position: null, played: 0, won: 0, lost: 0, points: 0,
  }));
}

/** Parses a published class/stage snapshot, including placement draws and repeated bracket cells. */
export function rankedinDrawSections(payload: unknown, directory: RankedPlayer[] = []): DrawSection[] {
  return rows(payload).flatMap<DrawSection>((b, index) => {
    if (b.BaseType === 'Elimination' && b.Elimination) {
      const draw = b.Elimination;
      const cells = rows(draw.DrawCells?.length ? draw.DrawCells : rows(draw.DrawData).flat());
      const unique = new Map<string, DrawMatch>();
      for (const raw of cells) {
        const cell = raw.MatchCell || raw;
        // Class/stage visibility is checked before loading this snapshot. RankedIn
        // can leave every cell's IsPublished false even in a public, played draw.
        if (cell.MatchId) unique.set(String(cell.MatchId), rankedinMatch(cell, directory));
      }
      const placement = Number(draw.PlacesStartPos || 1) > 1;
      const name = placement ? placementName(Number(draw.PlacesStartPos), Number(draw.PlacesEndPos)) : draw.IsQualification ? 'Qualifying draw' : 'Main draw';
      return unique.size ? [{ id: `knockout:${index}`, name, kind: 'knockout' as const, rounds: groupedRounds([...unique.values()], placement ? name : false), standings: [] }] : [];
    }
    if (b.BaseType !== 'RoundRobin' || !b.RoundRobin) return [];
    const pool = b.RoundRobin, grid = Array.isArray(pool.Pool) ? pool.Pool : [];
    const unique = new Map<string, DrawMatch>();
    grid.forEach((row: Row[], i: number) => row.forEach((cell, j) => {
      if (cell?.MatchCell?.MatchId) {
        const id = String(cell.MatchCell.MatchId);
        if (!unique.has(id)) unique.set(id, rankedinMatch(cell.MatchCell, directory, grid[i]?.[0]?.ParticipantCell, grid[0]?.[j]?.ParticipantCell));
      }
    }));
    const matches = [...unique.values()];
    const standings = rows(pool.Standings).map((s, i) => ({ id: String(s.ParticipantId || i), position: Number(s.Standing) || null,
      team: team({ FirstPlayer: s.DoublesPlayer1Model || { Name: s.ParticipantName }, SecondPlayer: s.DoublesPlayer2Model }, directory),
      played: Number(s.Played || 0), won: Number(s.Wins || 0), lost: Number(s.Losses || 0), points: Number(s.MatchPoints || 0),
    })).sort((a, b) => (a.position ?? Infinity) - (b.position ?? Infinity));
    return [{ id: `group:${index}`, name: pool.Name || `Group ${index + 1}`, kind: 'group' as const,
      rounds: matches.length ? [{ id: 'group', name: 'Group matches', matches }] : [],
      standings: standings.length ? standings : openingTable(grid.slice(1).map((row: Row[], i: number) => ({
        id: String(i), team: team(row[0]?.ParticipantCell, directory),
      })), matches) }];
  });
}

export function nativeDrawSections(matches: Row[], entries: Row[], sets: Row[], groups: Row[], standings: Row[], directory: RankedPlayer[] = [], rotation?: Row | null): DrawSection[] {
  const players = new Map(rows(rotation?.players).map(p => [p.id, { Name: p.name, isDummy: p.is_dummy === true }]));
  const fixtures = new Map(rows(rotation?.fixtures).map(f => [f.id, f]));
  const rotationTeam = (ids: unknown) => team({ Players: Array.isArray(ids) ? ids.map(id => players.get(id)) : [] }, directory);
  const byEntry = new Map(entries.map(e => [e.id, e]));
  const entryTeam = (id: unknown) => {
    const e = byEntry.get(id);
    return team(e ? { Seed: e.seed_number, FirstPlayer: { Name: e.player_one_name || e.team_name, profileId: e.player_one_id }, SecondPlayer: { Name: e.player_two_name, profileId: e.player_two_id } } : null, directory, true);
  };
  const normalized = (m: Row): DrawMatch => {
    const fixture = m.americano_fixture_key && fixtures.get(m.americano_fixture_key);
    const points = fixture?.score;
    const scored = Array.isArray(points) && points.length === 2 && points.every(Number.isFinite);
    // A generated bye is persisted as a walkover with one occupied slot.
    // An unresolved future round may also have just one team, but no award.
    const bye = !fixture && (m.status === 'bye' || m.status === 'walkover' ||
      (m.status === 'completed' && m.result_type === 'walkover')) &&
      Boolean(m.entry_one_id) !== Boolean(m.entry_two_id);
    const side = (id: unknown) => bye && !id ? team({ FirstPlayer: { Name: 'Bye' } }, directory) : entryTeam(id);
    const winner = m.winner_entry_id ?? (bye ? m.entry_one_id || m.entry_two_id : null);
    return { id: m.id, round: m.round_number, order: m.bracket_position,
      winnerToMatchId: m.winner_to_match_id,
      one: fixture ? rotationTeam(fixture.one) : side(m.entry_one_id),
      two: fixture ? rotationTeam(fixture.two) : side(m.entry_two_id),
      start: m.scheduled_start, court: m.court_name,
      completed: scored || ['completed', 'walkover', 'retired', 'bye'].includes(m.status), status: bye ? 'Bye' : ({ completed: 'Final score', walkover: 'Walkover', retired: 'Retired', bye: 'Bye', in_progress: 'Live', cancelled: 'Cancelled' } as Record<string, string>)[m.status] || 'Upcoming match',
      scores: scored ? [points] : sets.filter(s => s.match_id === m.id).sort((a, b) => a.set_number - b.set_number).map(s => [s.entry_one_games, s.entry_two_games]), summary: false,
      winner: scored ? (points[0] === points[1] ? null : points[0] > points[1] ? 1 : 2)
        : winner && winner === m.entry_one_id ? 1 : winner && winner === m.entry_two_id ? 2 : null,
    };
  };
  const sections: DrawSection[] = [];
  for (const g of groups) {
    const groupMatches = matches.filter(m => m.group_id === g.id).map(normalized);
    const published = standings.filter(s => s.group_id === g.id)
      .sort((a, b) => (a.position ?? Infinity) - (b.position ?? Infinity))
      .map(s => ({ id: s.entry_id, position: s.position, needsReview: s.requires_manual_resolution,
        team: entryTeam(s.entry_id), played: s.played, won: s.won, lost: s.lost, points: s.standings_points }));
    sections.push({ id: g.id, name: g.name, kind: 'group',
      rounds: groupMatches.length ? [{ id: 'group', name: 'Group matches', matches: groupMatches }] : [],
      standings: published.length ? published : openingTable(entries.filter(e => e.group_id === g.id)
        .sort((a, b) => (a.seed_number ?? Infinity) - (b.seed_number ?? Infinity))
        .map(e => ({ id: e.id, team: entryTeam(e.id) })), groupMatches) });
  }
  // Use the same sections as a published elimination draw. Placement matches
  // can share a round number with the final, but never feed the main bracket.
  const main: Row[] = [];
  const placements = new Map<string, Row[]>();
  for (const m of matches) {
    if (m.group_id) continue;
    if (m.stage !== 'placement') { main.push(m); continue; }
    const range = /^(?:places_)?(\d+)_(\d+)(?:_r\d+)?$/.exec(m.round_code ?? '');
    const name = range ? placementName(Number(range[1]), Number(range[2]))
      : m.round_label?.split(' · ')[0] || 'Placement draw';
    const branch = placements.get(name) ?? [];
    branch.push(m);
    placements.set(name, branch);
  }
  if (main.length) {
    const byMatch = new Map(main.map(m => [m.id, m]));
    const rounds = groupedRounds(main.map(normalized)).map(round => ({
      ...round, name: byMatch.get(round.matches[0].id)?.round_label || round.name,
    }));
    sections.push({ id: 'knockout', name: rotation ? 'Tournament draw' : 'Main draw', kind: 'knockout', rounds, standings: [] });
  }
  for (const [name, branch] of placements) {
    sections.push({ id: 'placement:' + name, name, kind: 'knockout',
      rounds: groupedRounds(branch.map(normalized), name), standings: [] });
  }
  return sections;
}

/** RankedIn South African tournament times have no offset; never reinterpret them in the phone's zone. */
export function drawMatchWhen(value: string | null): string | null {
  if (!value) return null;
  const raw = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(value) ? value : `${value}+02:00`;
  const date = new Date(raw);
  return Number.isNaN(date.getTime()) ? null : new Intl.DateTimeFormat('en-ZA', { timeZone: 'Africa/Johannesburg', weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false }).format(date) + ' SAST';
}
