import { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { SelectField } from '@/components/select-field';
import { clubLeagueFixtureScore, clubLeaguePointsLabel, clubLeaguePool, type ClubLeagueRound, type ClubLeagueFixture } from '@/lib/club-league-publication';
import { EventText as Text } from './website-ui';
import { lightBrand as brand } from '@/theme/tokens';

function Fixtures({ fixtures, entries }: { fixtures: ClubLeagueFixture[]; entries: Map<string, string> }) {
  if (!fixtures.length) return <Text style={styles.detail}>No fixtures were published for this pool.</Text>;
  return <>{fixtures.map(fixture => <View key={fixture.id} style={styles.card}>
    <Text style={styles.name}>{entries.get(fixture.homeId)} vs {entries.get(fixture.awayId)}</Text>
    <Text style={styles.detail}>{[fixture.dateLabel || 'Date not published', fixture.court].filter(Boolean).join(' · ')}</Text>
    <Text style={styles.detail}>{fixture.status === 'played' ? clubLeagueFixtureScore(fixture) || 'Set scores not published' : 'No result published'}</Text>
  </View>)}</>;
}

export function ArchivedClubLeagueRound({ round, tab, poolId }: {
  round: ClubLeagueRound; tab: 'Players' | 'Draws' | 'Results'; poolId?: string;
}) {
  const [choice, setChoice] = useState<{ requested?: string; selected: string } | null>(null);
  const pool = clubLeaguePool(round, choice && choice.requested === poolId ? choice.selected : poolId);
  const entries = new Map(pool.entries.map(entry => [entry.id, entry.name]));
  const results = pool.fixtures.filter(fixture => fixture.status === 'played');
  return <View style={styles.stack}>
    {round.publication.pools.length > 1 && <SelectField label="Club League pool" value={pool.id} searchable
      options={round.publication.pools.map(item => ({ value: item.id, label: item.name }))}
      onChange={selected => setChoice({ requested: poolId, selected })} />}
    <Text accessibilityRole="header" style={styles.heading}>{tab === 'Draws' ? 'Fixtures' : tab}</Text>
    {tab === 'Players' && pool.entries.map(entry => <View key={entry.id} style={styles.card}>
      <Text style={styles.name}>{entry.name}</Text>
      {entry.players.map((player, index) => <Text key={player.providerId ?? index} style={styles.detail}>{player.name}</Text>)}
    </View>)}
    {tab === 'Draws' && <Fixtures fixtures={pool.fixtures} entries={entries} />}
    {tab === 'Results' && <>
      {[...pool.standings].sort((a, b) => a.position - b.position).map(row => {
        const record = [row.wins != null && `Won ${row.wins}`, row.draws != null && `Drawn ${row.draws}`, row.losses != null && `Lost ${row.losses}`].filter(Boolean).join(' · ');
        return <View key={row.entryId} style={styles.card}>
          <Text style={styles.name}>#{row.position} · {entries.get(row.entryId)}</Text>
          {!!record && <Text style={styles.detail}>{record}</Text>}
        </View>;
      })}
      <Text style={styles.detail}>{clubLeaguePointsLabel(round)}</Text>
      {results.length ? <Fixtures fixtures={results} entries={entries} /> : <Text style={styles.detail}>No match results were published for this pool.</Text>}
    </>}
  </View>;
}

const styles = StyleSheet.create({
  stack: { gap: 12 },
  card: { gap: 4, padding: 14, backgroundColor: '#fff', borderColor: brand.edge, borderWidth: 1, borderRadius: 14 },
  heading: { color: brand.premium, fontSize: 18, fontWeight: '700' },
  name: { color: brand.premium, fontSize: 15, fontWeight: '600' },
  detail: { color: brand.muted, fontSize: 13, lineHeight: 19 },
});
