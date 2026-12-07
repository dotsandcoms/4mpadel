import { useMemo, useState, type ReactNode } from 'react';
import { ScrollView, Pressable, StyleSheet, View } from 'react-native';
import { SelectField } from '@/components/select-field';
import { NativeCaptainFixtures } from './native-captain-lineups';
import { EventIcon, EventText as Text } from './website-ui';
import { lightBrand as b } from '@/theme/tokens';
import { drawMatchWhen } from '@/lib/tournament-draw';
import { buildTeamLeagueStandingsByPool, getTeamLeagueFixtureResult, type LeagueFixture, type LeagueRules, type LeagueSeason, type LeagueTeam } from '@/lib/native-team-league-standings';
import type { TeamLeagueSection } from '@/lib/native-team-league';

function LeagueTeams({ teams }: { teams: LeagueTeam[] }) {
  return <View style={styles.stack}>
    <Text accessibilityRole="header" style={styles.title}>League teams</Text>
    {teams.map(team => <View key={team.id} style={styles.card}>
      <Text accessibilityRole="header" style={styles.teamName}>{team.name}</Text>
      {team.players.map(player => <Text key={player.id} style={styles.detail}>{player.name}</Text>)}
    </View>)}
  </View>;
}

const signed = (value: number) => value > 0 ? `+${value}` : String(value);

function LeagueStandings({ season, poolId }: { season: LeagueSeason; poolId: string | null }) {
  const tables = useMemo(() => buildTeamLeagueStandingsByPool(season), [season]);
  const standings = tables.find(table => table.poolId === poolId)?.rows ?? [];
  return <View style={styles.stack}>
    <Text accessibilityRole="header" style={styles.title}>{season.state === 'completed' ? 'Final standings' : 'League standings'}</Text>
    {standings.map(row => <View key={row.teamId} style={styles.card}>
      <View style={styles.row}>
        <View style={styles.grow}>
          <Text style={styles.teamName}>{row.tied ? `Tied ${row.position}` : `#${row.position}`} · {row.teamName}</Text>
          <Text style={styles.detail}>Played {row.played} · Won {row.wins} · Drawn {row.draws} · Lost {row.losses}</Text>
        </View>
        <Text style={styles.points}>{row.points} pts</Text>
      </View>
      <Text style={styles.detail}>Game difference {signed(row.gameDifference)} · Set difference {signed(row.setDifference)}</Text>
    </View>)}
  </View>;
}

function FixtureCard({ fixture, home, away, rules, highlighted = false, lineup }: {
  fixture: LeagueFixture; home: LeagueTeam; away: LeagueTeam; rules: LeagueRules; highlighted?: boolean; lineup: ReactNode;
}) {
  const [expanded, setExpanded] = useState(highlighted);
  const result = getTeamLeagueFixtureResult(fixture, rules);
  const schedule = [drawMatchWhen(fixture.startsAt), fixture.court].filter(Boolean).join(' · ');
  const label = `${home.name} vs ${away.name}`;
  const heading = <View style={styles.grow}>
    <Text style={styles.teamName}>{label}</Text>
    <Text style={styles.detail}>{schedule || 'Time to be confirmed'}</Text>
  </View>;

  if (!result) return <View style={[styles.card, highlighted && styles.highlighted]}>{heading}{lineup}</View>;

  const pair = (team: LeagueTeam, ids: string[]) => ids.map(id => team.players.find(player => player.id === id)?.name ?? 'Player').join(' / ');
  return <View style={[styles.card, highlighted && styles.highlighted]}>
    <Pressable accessibilityRole="button" accessibilityState={{ expanded }}
      accessibilityLabel={`${label}, ${result.homeGames} to ${result.awayGames}, set scores`}
      onPress={() => setExpanded(value => !value)} style={[styles.row, styles.control]}>
      {heading}
      <Text style={styles.points}>{result.homeGames}–{result.awayGames}</Text>
      <View style={expanded && styles.flipped}><EventIcon name="chevron.down" color={b.muted} size={16} /></View>
    </Pressable>
    {expanded && fixture.games.map((game, index) => <View key={index} style={styles.game}>
      <Text accessibilityRole="header" style={styles.strongDetail}>Doubles game {index + 1}</Text>
      <Text style={styles.detail}>{pair(home, game.homePlayerIds)} vs {pair(away, game.awayPlayerIds)}</Text>
      <Text accessibilityLabel={game.sets.map(([a, z], set) => `Set ${set + 1}, ${a} to ${z}`).join(', ')} style={styles.sets}>
        {game.sets.map(([a, z]) => `${a}–${z}`).join(' · ')}
      </Text>
    </View>)}
    {lineup}
  </View>;
}

function LeagueFixtures({ season, poolId, matchId, onRefreshPublic }: {
  season: LeagueSeason; poolId: string | null; matchId?: string; onRefreshPublic?: () => Promise<void>;
}) {
  const [selected, setSelected] = useState<number | null>(null);
  const rounds = useMemo(() => {
    const grouped = new Map<number, LeagueFixture[]>();
    for (const fixture of season.fixtures) {
      if ((fixture.poolId ?? null) !== poolId) continue;
      const fixtures = grouped.get(fixture.round) ?? [];
      if (!fixtures.length) grouped.set(fixture.round, fixtures);
      fixtures.push(fixture);
    }
    return new Map([...grouped].sort(([a], [z]) => a - z));
  }, [season.fixtures, poolId]);
  const teams = useMemo(() => new Map(season.teams.map(team => [team.id, team])), [season.teams]);
  const focused = season.fixtures.find(fixture => fixture.id === matchId && (fixture.poolId ?? null) === poolId)?.round;
  const active = selected != null && rounds.has(selected) ? selected
    : focused ?? [...rounds].find(([, fixtures]) => fixtures.some(fixture => !getTeamLeagueFixtureResult(fixture, season.rules)))?.[0]
      ?? [...rounds.keys()].at(-1);
  const refreshFixtures = onRefreshPublic && (() => {
    if (active != null) setSelected(active);
    return onRefreshPublic();
  });
  return <NativeCaptainFixtures key={active} season={season} onRefreshPublic={refreshFixtures}>{(lineupFor, notice) => <View style={styles.stack}>
    <Text accessibilityRole="header" style={styles.title}>League fixtures</Text>
    {notice}
    {rounds.size > 1 && <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.rounds}>
      {[...rounds.keys()].map(round => <Pressable key={round} accessibilityRole="button" accessibilityState={{ selected: round === active }}
        onPress={() => setSelected(round)} style={[styles.round, round === active && styles.selectedRound]}>
        <Text style={[styles.strongDetail, round === active && styles.selectedText]}>Round {round}</Text>
      </Pressable>)}
    </ScrollView>}
    {active == null ? <Text style={styles.detail}>No fixtures published yet.</Text> : rounds.get(active)?.map(fixture => {
      const home = teams.get(fixture.homeTeamId), away = teams.get(fixture.awayTeamId);
      return home && away ? <FixtureCard key={fixture.id} {...{ fixture, home, away }} rules={season.rules} highlighted={fixture.id === matchId} lineup={lineupFor(fixture)} /> : null;
    })}
  </View>}</NativeCaptainFixtures>;
}

type LeagueProps = { season: LeagueSeason; section: TeamLeagueSection; matchId?: string; onRefreshPublic?: () => Promise<void> };

function LeagueByPool({ season, section, matchId, onRefreshPublic }: LeagueProps) {
  const [selectedPoolId, selectPool] = useState<string | null>(null);
  const pools = season.pools ?? [];
  const linkedPoolId = season.fixtures.find(fixture => fixture.id === matchId)?.poolId;
  const poolId = pools.find(pool => pool.id === selectedPoolId)?.id ?? linkedPoolId ?? pools[0]?.id ?? null;
  return <View style={styles.stack}>
    {pools.length > 1 && <SelectField label="Pool" value={poolId ?? ''} presentation="dialog" searchable={pools.length > 6}
      options={pools.map(pool => ({ label: pool.name, value: pool.id }))} onChange={selectPool} />}
    {section === 'Teams' ? <LeagueTeams teams={season.teams.filter(team => (team.poolId ?? null) === poolId)} />
      : section === 'Standings' ? <LeagueStandings season={season} poolId={poolId} />
        : <LeagueFixtures key={poolId} season={season} poolId={poolId} matchId={matchId} onRefreshPublic={onRefreshPublic} />}
  </View>;
}

export function NativeTeamLeague(props: LeagueProps) {
  return <LeagueByPool key={`${props.season.eventId}:${props.matchId ?? ''}`} {...props} />;
}

const styles = StyleSheet.create({
  stack: { gap: 12 },
  title: { fontSize: 18, fontWeight: '700', color: b.premium },
  teamName: { fontSize: 15, fontWeight: '700', color: b.premium },
  detail: { fontSize: 13, lineHeight: 19, color: b.muted },
  strongDetail: { fontSize: 13, fontWeight: '600', color: b.premium },
  card: { padding: 14, gap: 8, borderRadius: 14, backgroundColor: b.elevated, borderColor: b.edge, borderWidth: 1 },
  highlighted: { borderColor: b.accent },
  grow: { flex: 1, gap: 4 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  control: { minHeight: 44 },
  flipped: { transform: [{ rotate: '180deg' }] },
  points: { fontSize: 15, fontWeight: '700', color: b.premium, fontVariant: ['tabular-nums'] },
  sets: { fontSize: 15, color: b.premium, fontWeight: '600', fontVariant: ['tabular-nums'] },
  game: { borderTopWidth: 1, borderColor: b.edge, paddingTop: 10, gap: 4 },
  rounds: { flexDirection: 'row', gap: 8, paddingBottom: 2 },
  round: { minHeight: 44, borderRadius: 18, borderWidth: 1, borderColor: b.edge, paddingHorizontal: 12, justifyContent: 'center', backgroundColor: b.elevated },
  selectedRound: { backgroundColor: b.premium, borderColor: b.premium },
  selectedText: { color: b.elevated },
});
