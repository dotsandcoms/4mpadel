import { trackEvent } from './analytics';
import { supabase } from './supabase';
import type { DirectoryPlayer } from './players';
import type { RankingPlayer } from './rankings';
import type { ProPlayer } from './pro-padel';
export type HubPlayer = { key: string; source: '4m' | 'pro'; id: string; rankedinId?: string; name: string; photo: string | null; nationality?: string | null; gender: 'men' | 'women' | 'unknown'; rank: number | null; rankChange?: number | null; fipRank?: number | null; fipPlayerId?: number; fipProfileUrl?: string; fipName?: string; fipUnverified?: boolean; points: number | null; subtitle: string; pro?: ProPlayer };
export type OfficialFipProfile = { name: string; url: string; rank: number | null; premierBestRank: number | null };
export type PlayerFipLink = { local_player_id: number; fip_player_id: number | null; fip_profile_url?: string | null; fip_player_name: string; fip_category: 'men' | 'women'; fip_rank: number | null; fip_points?: number | null; fip_nationality?: string | null; fip_photo_url?: string | null; fip_hand?: string | null; fip_side?: string | null; status: 'pending' | 'verified' };

export async function fetchPlayerFipLinks(): Promise<PlayerFipLink[]> {
  const links: PlayerFipLink[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await supabase.from('player_fip_links')
      .select('local_player_id,fip_player_id,fip_profile_url,fip_player_name,fip_category,fip_rank,fip_points,fip_nationality,fip_photo_url,fip_hand,fip_side,status')
      .order('local_player_id').range(from, from + 999);
    if (error) throw error;
    links.push(...(data || []) as PlayerFipLink[]);
    if (!data || data.length < 1000) return links;
  }
}

/** Keep the editable 4M identity as the primary card and suppress its FIP duplicate. */
export function mergeLinkedPlayers(locals: HubPlayer[], pros: HubPlayer[], links: PlayerFipLink[]) {
  const byLocal = new Map(links.map(link => [String(link.local_player_id), link]));
  const byPro = new Map(pros.map(p => [Number(p.id), p]));
  const merged = locals.map(p => {
    const link = byLocal.get(p.id);
    if (!link) return p;
    const fip = link.fip_player_id == null ? undefined : byPro.get(link.fip_player_id);
    return { ...p, fipPlayerId: link.fip_player_id ?? undefined, fipProfileUrl: link.fip_profile_url ?? undefined, fipName: link.fip_player_name, fipRank: fip?.rank ?? link.fip_rank,
      fipUnverified: link.status !== 'verified',
      gender: p.gender === 'unknown' ? link.fip_category : p.gender };
  });
  const linkedIds = new Set(merged.filter(p => !p.fipUnverified).map(p => p.fipPlayerId).filter((id): id is number => id != null));
  return { locals: merged, pros: pros.filter(p => !linkedIds.has(Number(p.id))) };
}

export function playerRankLabel(p: HubPlayer): string {
  const first = p.source === '4m' ? p.rank ? `SAPA #${p.rank}` : '4M' : p.rank ? `FIP #${p.rank}` : 'FIP';
  return p.source === '4m' && (p.fipPlayerId || p.fipProfileUrl) ? `${first} · ${p.fipRank ? `FIP #${p.fipRank}` : 'FIP rank not listed'}` : first;
}
export function localHubPlayer(p: DirectoryPlayer): HubPlayer {
  const category = (p.gender || p.category || '').toLowerCase();
  const gender = /women|ladies|female/.test(category) ? 'women' : /men|male/.test(category) ? 'men' : 'unknown';
  const rank = Number(String(p.rank_label || '').replace(/^#/, ''));
  return { key: `4m:${p.id}`, source: '4m', id: p.id, rankedinId: p.rankedin_id ? String(p.rankedin_id) : undefined, name: p.name, photo: p.image_url, nationality: p.nationality, gender, rank: rank > 0 && Number.isFinite(rank) ? rank : null, points: p.points, subtitle: p.home_club || p.category || '4M player' };
}
export function playerCountryLabel(value: string | null | undefined): string {
  const code = value?.trim().toUpperCase();
  if (!code) return 'FIP player';
  if (!/^[A-Z]{2}$/.test(code)) return value!.trim();
  return `${playerCountryFlag(code)} ${code}`;
}
export function playerCountryFlag(value: string | null | undefined): string {
  const code = value?.trim().toUpperCase();
  return code && /^[A-Z]{2}$/.test(code) ? String.fromCodePoint(...[...code].map(letter => 0x1F1E6 + letter.charCodeAt(0) - 65)) : '';
}
export function localPlayerCountryFlag(value: string | null | undefined): string {
  const name = value?.trim().toLowerCase() || '';
  const aliases: Record<string, string> = { 'south africa': 'ZA', 'south african': 'ZA', 'south-african': 'ZA', rsa: 'ZA', 'r.s.a': 'ZA', zar: 'ZA', sa: 'ZA', '🇿🇦': 'ZA', 'afrique du sud': 'ZA', british: 'GB', english: 'GB', uk: 'GB', 'united kingdom': 'GB', argentina: 'AR', argentinian: 'AR', australia: 'AU', australian: 'AU', austria: 'AT', belarus: 'BY', belgium: 'BE', belgian: 'BE', benin: 'BJ', bolivian: 'BO', botswana: 'BW', motswana: 'BW', brazil: 'BR', china: 'CN', czech: 'CZ', dutch: 'NL', netherlands: 'NL', eritrea: 'ER', eritrean: 'ER', french: 'FR', german: 'DE', greek: 'GR', indian: 'IN', irish: 'IE', italian: 'IT', italy: 'IT', japan: 'JP', lebanese: 'LB', lebanon: 'LB', lesotho: 'LS', luxembourg: 'LU', malawian: 'MW', mozambican: 'MZ', namibia: 'NA', namibian: 'NA', nigerian: 'NG', poland: 'PL', portugal: 'PT', russian: 'RU', slovakia: 'SK', spain: 'ES', spanish: 'ES', sweden: 'SE', swiss: 'CH', switzerland: 'CH', usa: 'US', 'united states of america': 'US', zambian: 'ZM', zimbabwe: 'ZW', zimbabwean: 'ZW' };
  return playerCountryFlag(aliases[name] || (/^[a-z]{2}$/.test(name) ? name : null));
}
export function proHubPlayer(p: ProPlayer): HubPlayer {
  return { key: `pro:${p.id}`, source: 'pro', id: String(p.id), name: p.name, photo: p.photoUrl, gender: p.category, rank: p.rank != null && p.rank > 0 ? p.rank : null, points: p.points, subtitle: playerCountryLabel(p.nationality), pro: p };
}
export const normalizeName = (v: string) => v.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
export function filterHubPlayers(rows: HubPlayer[], query: string, source: string, gender: string) {
  const q = normalizeName(query);
  return rows.filter(p => (source === 'all' || p.source === source || source === 'pro' && p.source === '4m' && !!(p.fipPlayerId || p.fipProfileUrl)) && (gender === 'all' || p.gender === gender) && (normalizeName(p.name).includes(q) || !!p.fipName && normalizeName(p.fipName).includes(q)));
}
export function topLocalPlayers(rows: HubPlayer[], gender: 'men' | 'women') {
  return rows.filter(p => p.source === '4m' && p.gender === gender && p.rank !== null).sort((a, b) => a.rank! - b.rank! || a.name.localeCompare(b.name)).slice(0, 20);
}

/** Shuffle Discovery's entire eligible pool before limiting its rail. A stable
 * seed prevents follow actions and identical refresh responses moving the cards. */
export function discoveryPlayers(rows: HubPlayer[], source: '4m' | 'pro', gender: string, seed: number, limit = 20): HubPlayer[] {
  const eligible = [...new Map(rows.filter(player => player.source === source && (gender === 'all' || player.gender === gender)
    && (source !== '4m' || player.rank != null && Number.isFinite(player.rank) && player.rank > 0)).map(player => [player.key, player])).values()]
    .sort((a, b) => a.key.localeCompare(b.key));
  let random = seed >>> 0;
  for (const letter of `${source}:${gender}`) random = Math.imul(random ^ letter.charCodeAt(0), 16777619) >>> 0;
  const next = () => {
    random = (random + 0x6D2B79F5) >>> 0;
    let value = Math.imul(random ^ random >>> 15, 1 | random);
    value ^= value + Math.imul(value ^ value >>> 7, 61 | value);
    return ((value ^ value >>> 14) >>> 0) / 4294967296;
  };
  for (let index = eligible.length - 1; index > 0; index--) {
    const other = Math.floor(next() * (index + 1));
    [eligible[index], eligible[other]] = [eligible[other], eligible[index]];
  }
  return eligible.slice(0, Math.max(0, limit));
}
async function invokePlayerSearch(body: Record<string, unknown>, signal?: AbortSignal) {
  const { data, error } = await supabase.functions.invoke('player-search', { body, signal });
  if (error || data?.error) {
    let message = data?.error;
    if (!message && error?.context instanceof Response) { try { message = (await error.context.json()).error; } catch {} }
    throw new Error(message || 'FIP search could not be loaded. Please retry.');
  }
  return data;
}
export async function searchProPlayers(query: string, category = 'all', page = 1, id?: number, signal?: AbortSignal): Promise<{ players: ProPlayer[]; officialProfiles: OfficialFipProfile[]; hasMore: boolean; total: number | null }> {
  const data = await invokePlayerSearch({ query, category, page, id }, signal);
  if (!Array.isArray(data?.players)) throw new Error('Invalid player search response.');
  return { ...data, officialProfiles: Array.isArray(data.officialProfiles) ? data.officialProfiles : [] };
}
export async function lookupOfficialFipProfile(url: string): Promise<OfficialFipProfile> {
  const data = await invokePlayerSearch({ fipUrl: url });
  if (typeof data?.officialProfile?.name !== 'string' || typeof data.officialProfile.url !== 'string') throw new Error('Invalid official FIP profile response.');
  return data.officialProfile;
}
export async function fetchLocalFollows(userId: string): Promise<string[]> {
  const { data, error } = await supabase.from('local_player_follows').select('player_id').eq('user_id', userId).order('created_at', { ascending: false });
  if (error) throw error;
  return (data || []).map(p => String(p.player_id));
}
export async function fetchLocalFollowerCount(playerId: string): Promise<number> {
  if (!/^[1-9]\d*$/.test(playerId)) throw new Error('Invalid player ID.');
  const { data, error } = await supabase.rpc('get_player_follower_count', { p_player_id: playerId });
  if (error) throw error;
  const count = typeof data === 'number' || typeof data === 'string' && data.trim() ? Number(data) : NaN;
  if (!Number.isSafeInteger(count) || count < 0) throw new Error('Follower count is unavailable.');
  return count;
}
export async function setLocalFollow(userId: string, playerId: string, follow: boolean) {
  const q = follow ? supabase.from('local_player_follows').insert({ user_id: userId, player_id: playerId }).select('player_id') : supabase.from('local_player_follows').delete().eq('user_id', userId).eq('player_id', playerId).select('player_id');
  const { data, error } = await q;
  if (error && !(follow && error.code === '23505')) throw error;
  if (follow && !error && !data?.length) throw new Error('Follow was not saved.');
  if (!error) void trackEvent('player_follow', { content_type: 'local_player', enabled: follow });
}

/** Featured positions must come from the same national table, never age-group profile labels. */
export function rankedLocalPlayers(players: DirectoryPlayer[], men: RankingPlayer[], women: RankingPlayer[]): HubPlayer[] {
  const rankings = [...men.map(row => ({ ...row, gender: 'men' as const })), ...women.map(row => ({ ...row, gender: 'women' as const }))];
  const byLocalId = new Map<string, typeof rankings>(), byProviderId = new Map<string, typeof rankings>();
  const legacyByName = new Map<string, typeof rankings>();
  const countById = new Map<string, number>(), countByName = new Map<string, number>();
  for (const row of rankings) {
    if (row.localPlayerId) byLocalId.set(row.localPlayerId, [...(byLocalId.get(row.localPlayerId) ?? []), row]);
    const id = row.rankedinId?.trim().toUpperCase();
    if (id) byProviderId.set(id, [...(byProviderId.get(id) ?? []), row]);
    if (!row.edition) {
      const name = normalizeName(row.name);
      legacyByName.set(name, [...(legacyByName.get(name) ?? []), row]);
    }
  }
  for (const player of players) {
    const id = player.rankedin_id?.trim().toUpperCase();
    const name = normalizeName(player.name);
    if (id) countById.set(id, (countById.get(id) ?? 0) + 1);
    countByName.set(name, (countByName.get(name) ?? 0) + 1);
  }
  return players.map(p => {
    const local = localHubPlayer(p);
    const id = p.rankedin_id?.trim().toUpperCase();
    const name = normalizeName(p.name);
    // A provider can list the same player in both tables. Resolve within the local player's category.
    const native = byLocalId.get(String(p.id));
    const legacy = id ? (countById.get(id) === 1 ? byProviderId.get(id) : undefined)
      : (countByName.get(name) === 1 ? legacyByName.get(name) : undefined);
    const matching = (native ?? legacy)?.filter(row => local.gender === 'unknown' || row.gender === local.gender);
    const match = matching?.length === 1 ? matching[0] : undefined;
    return { ...local, rank: match?.rank || null, rankChange: match && match.changeKnown !== false && Number.isFinite(match.change) ? match.change : null, points: match?.points ?? null, ...(match ? { gender: match.gender } : {}) };
  });
}

/** A source filter without followed players should still offer players to discover. */
export function homePlayerSelection(personal: boolean, followed: HubPlayer[], suggestions: HubPlayer[]) {
  const showingFollowed = personal && followed.length > 0;
  return { showingFollowed, players: showingFollowed ? followed : suggestions };
}

/** Unknown values and unchanged standings are not ranking updates. */
export function hasRankingUpdate(player: { rankChange?: number | null; pointsChange?: number | null }) {
  return Number.isFinite(player.rankChange) && player.rankChange !== 0;
}

export function localRankingUpdates(players: HubPlayer[], gender: 'men' | 'women' | null, following: ((player: HubPlayer) => boolean) | null) {
  // SAPA supplies rank movement, but no verified previous points total.
  return players.filter((p): p is HubPlayer & { rank: number; rankChange: number } => p.source === '4m' && p.rank != null && p.rank > 0 &&
    (!gender || p.gender === gender) && (!following || following(p)) &&
    p.rankChange != null && Number.isFinite(p.rankChange) && p.rankChange !== 0)
    .sort((a, b) => Math.abs(b.rankChange) - Math.abs(a.rankChange) || a.rank - b.rank || a.name.localeCompare(b.name))
    .slice(0, 4);
}
