import { getMatchDetail, getScore, matchTeams } from '../_shared/pro-live-score.mjs';
import { credentialsAvailable, sendAppleStart, type StartAttributes } from '../_shared/pro-live-score-push.ts';

type Database = { rpc(name: string, args: Record<string, unknown>): PromiseLike<{ data: unknown; error: unknown }> };
type Candidate = { pin: string; installation: string; startToken: string; inputPushToken: boolean; stopKey: string };

const label = (value: unknown, limit = 64) => typeof value === 'string' ? value.trim().slice(0, limit) : '';
const flag = (value: unknown) => typeof value === 'string' && /^[A-Z]{2}$/.test(value)
  ? String.fromCodePoint(...Array.from(value, letter => 0x1F1E6 + letter.charCodeAt(0) - 65)) : undefined;
const photo = (value: unknown) => typeof value === 'string' && value.startsWith('https://') && value.length <= 1024 ? value : undefined;
const mainRounds: Record<number, string> = { 1: 'Final', 2: 'Semi-finals', 4: 'Quarter-finals' };

export async function refreshAutoScorePins(
  client: Database, providerFetch: typeof fetch, token: string | undefined, loadLiveMatches: () => Promise<number[]>,
) {
  if (!token || !credentialsAvailable('ios')) return;
  async function command(p_action: string, p_data: Record<string, unknown> = {}) {
    const result = await client.rpc('pro_live_score_auto_admin', { p_action, p_data });
    if (result.error) throw new Error('Automatic live scores are unavailable');
    return result.data;
  }
  if (!await command('needed')) return;
  const matches = await loadLiveMatches();

  const startMatch = async (match: number) => {
    const detail = await getMatchDetail(providerFetch, token, match);
    if (!detail || !['men', 'women'].includes(detail.category)) return;
    const teams = matchTeams(detail);
    if (!teams) return;
    const roster = [detail.players.team_1, detail.players.team_2].map(team => team.slice(0, 2).filter(
      (player: { id?: number; name?: string }) => Number.isSafeInteger(player?.id) && Number(player.id) > 0 && label(player.name),
    ) as { id: number; name: string; short_name?: string; nationality?: string; photo_url?: string }[]);
    if (roster.some(team => !team.length)) return;
    const ids = roster.flat().map(player => player.id);
    const matchIdentity = { match, category: detail.category, players: ids };
    if (!await command('needed', matchIdentity)) return;

    const score = await getScore(providerFetch, token, match);
    if (!score || score.status !== 'live' || (!score.games && !score.sets.length && !score.points)) return;

    const portraits = await client.rpc('cached_padel_players', { p_ids: ids }).then(result => result.data, () => null);
    const byId = new Map<number, { photo_url?: string; nationality?: string }>();
    if (Array.isArray(portraits)) {
      for (const row of portraits) if (ids.includes(row?.id) && row.self === `/api/players/${row.id}`) byId.set(row.id, row);
    }
    const players = roster.map(team => team.map(player => {
      const name = label(player.name, 42);
      const cached = byId.get(player.id);
      return {
        name,
        label: label(player.short_name, 28) || name.split(/\s+/).at(-1)!,
        flag: flag(player.nationality) ?? flag(cached?.nationality),
        photoUrl: photo(player.photo_url) ?? photo(cached?.photo_url),
      };
    }));
    const round = detail.draw === 'qualy' ? 'Qualifying'
      : detail.draw === 'group' ? 'Group stage'
      : mainRounds[Number(detail.round)] ?? label(detail.round_name);
    const matchInfo = {
      eventName: label(detail.tournament?.name, 100),
      title: [round, label(detail.court, 48)].filter(Boolean).join(' · '),
      seeds: [label(detail.seeds?.team_1, 8) || null, label(detail.seeds?.team_2, 8) || null],
    };
    const devices = await command('reserve', { ...matchIdentity, teams }) as Candidate[];
    for (let index = 0; index < devices.length; index += 8) {
      const results = await Promise.allSettled(devices.slice(index, index + 8).map(async device => {
        const identity = { ...matchIdentity, pin: device.pin, startToken: device.startToken };
        const failed = (retryable: boolean, invalid = false) => command('failed', { ...identity, invalid, retryable });
        if (Date.now() >= score.freshUntil * 1000 || !await command('current', identity)) {
          await failed(true);
          return;
        }
        const attributes: StartAttributes = {
          pin: device.pin, match, players, matchInfo,
          remote: { installation: device.installation, stopKey: device.stopKey },
        };
        // An APNs timeout can still mean that delivery happened. Only retry an explicit rejection.
        const outcome = await sendAppleStart(device.startToken, score, teams, attributes, device.inputPushToken).catch(() => null);
        if (outcome === 'invalid') await failed(true, true);
        if (outcome === 'retry') await failed(true);
      }));
      if (results.some(result => result.status === 'rejected')) console.warn('Some automatic Pro Padel scores could not start');
    }
  };

  for (let index = 0; index < matches.length; index += 3) {
    const results = await Promise.allSettled(matches.slice(index, index + 3).map(startMatch));
    if (results.some(result => result.status === 'rejected')) console.warn('A followed Pro Padel match could not refresh');
  }
}
