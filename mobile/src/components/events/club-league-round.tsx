import { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { SelectField } from '@/components/select-field';
import { clubLeagueFixtureBooking, clubLeagueFixtureScore, clubLeaguePointsLabel, clubLeagueSelection, type ClubLeagueLink, type PublicClubLeague, type ClubLeagueFixture } from '@/lib/club-league-publication';
import { EventText as Text } from './website-ui';
import { lightBrand as brand } from '@/theme/tokens';

function Fixtures({ fixtures, entries, matchId }: { fixtures: ClubLeagueFixture[]; entries: Map<string, string>; matchId?: string | null }) {
  if (!fixtures.length) return <Text style={styles.detail}>No fixtures were published for this pool.</Text>;
  return <>{fixtures.map(fixture => <View key={fixture.id} style={[styles.card, fixture.id === matchId && styles.selected]}>
    <Text style={styles.name}>{entries.get(fixture.homeId)} vs {entries.get(fixture.awayId)}</Text>
    <Text style={styles.detail}>{clubLeagueFixtureBooking(fixture)}</Text>
    <Text style={styles.detail}>{fixture.status === 'played' ? clubLeagueFixtureScore(fixture) || 'Set scores not published' : 'No result published'}</Text>
  </View>)}</>;
}

export function ClubLeagueRoundView({ round, tab, poolId, roundId, matchId }: {
  round: PublicClubLeague; tab: 'Players' | 'Draws' | 'Results'; poolId?: string; roundId?: string; matchId?: string;
}) {
  const request = JSON.stringify([roundId, poolId, matchId]);
  const [choice, setChoice] = useState<{ request: string; round?: string; pool?: string } | null>(null);
  const link: ClubLeagueLink = choice?.request === request ? choice : { round: roundId, pool: poolId, match: matchId };
  const { pool, roundNumber, pools } = clubLeagueSelection(round, link);
  const firstParty = round.source === 'native';
  const highlighted = link.match;
  const entries = new Map(pool.entries.map(entry => [entry.id, entry.name]));
  const results = pool.fixtures.filter(fixture => fixture.status === 'played');
  return <View style={styles.stack}>
    {firstParty && (round.rounds.length > 1
      ? <SelectField label="Club League round" value={String(roundNumber)}
        options={round.rounds.map(item => ({ value: String(item.number), label: `Round ${item.number}` }))}
        onChange={round => setChoice({ request, round })} />
      : <Text style={styles.detail}>Round {roundNumber}</Text>)}
    {pools.length > 1 ? <SelectField label="Club League pool" value={pool.id} searchable
      options={pools.map(item => ({ value: item.id, label: item.name }))}
      onChange={pool => setChoice({ request, pool, round: roundNumber == null ? undefined : String(roundNumber) })} />
      : firstParty && <Text style={styles.detail}>{pool.name}</Text>}
    <Text accessibilityRole="header" style={styles.heading}>{tab === 'Draws' ? 'Fixtures' : tab}</Text>
    {tab === 'Players' && pool.entries.map(entry => <View key={entry.id} style={styles.card}>
      <Text style={styles.name}>{entry.name}</Text>
      {entry.players.map((player, index) => <Text key={player.id ?? player.providerId ?? index} style={styles.detail}>{player.name}</Text>)}
    </View>)}
    {tab === 'Draws' && <Fixtures fixtures={pool.fixtures} entries={entries} matchId={highlighted} />}
    {tab === 'Results' && <>
      {[...pool.standings].sort((a, b) => a.position - b.position).map(row => {
        const record = [row.played != null && `Played ${row.played}`, row.wins != null && `Won ${row.wins}`, row.draws != null && `Drawn ${row.draws}`, row.losses != null && `Lost ${row.losses}`].filter(Boolean).join(' · ');
        return <View key={row.entryId} style={styles.card}>
          <Text style={styles.name}>#{row.position} · {entries.get(row.entryId)}</Text>
          {!!record && <Text style={styles.detail}>{record}</Text>}
          {firstParty && <Text style={styles.detail}>Sets {row.setsFor}–{row.setsAgainst} · Games {row.gamesFor}–{row.gamesAgainst}</Text>}
        </View>;
      })}
      {!firstParty && <Text style={styles.detail}>{clubLeaguePointsLabel(round)}</Text>}
      {results.length ? <Fixtures fixtures={results} entries={entries} matchId={highlighted} /> : <Text style={styles.detail}>No match results were published for this pool.</Text>}
    </>}
  </View>;
}

const styles = StyleSheet.create({
  stack: { gap: 12 },
  card: { gap: 4, padding: 14, backgroundColor: '#fff', borderColor: brand.edge, borderWidth: 1, borderRadius: 14 },
  selected: { borderColor: brand.accent, borderWidth: 2 },
  heading: { color: brand.premium, fontSize: 18, fontWeight: '700' },
  name: { color: brand.premium, fontSize: 15, fontWeight: '600' },
  detail: { color: brand.muted, fontSize: 13, lineHeight: 19 },
});
