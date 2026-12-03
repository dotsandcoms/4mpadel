import { supabase } from '@/lib/supabase';
import { readArchivedPlayerRankingResults } from './player-ranking-results-archive';
import { resolveSapaMainRanking, sapaPlayerGender, type SapaPlayer } from './sapa-main-ranking';
import { isSapaRankingDate, nativeCircuitRankingCategory, nativeCircuitRankingCategoryFromStoredRanking,
 NATIVE_CIRCUIT_RANKINGS, readNativeCircuitRankingEdition, readNativeCircuitRankingPlayer, readNativeSapaMainRankingEdition,
 readNativeSapaMainRankingPlayer, readSapaMainRankingEdition, readSapaMainRankingPlayer, SapaMainRankingRpcUnavailable,
 SAPA_MAIN_RANKING_LIMIT, SAPA_MAIN_RANKINGS, sapaMainRankingCategory, type NativeCircuitRankingCategory,
 type NativeCircuitRankingPlayer } from './sapa-main-ranking-edition';
import type { NativeRankingCategory } from './native-player-ranking-results';
export const organisations = [{id:15809,label:'SAPA'},{id:16317,label:'Broll Pro Tour'},{id:16482,label:'SA Grand Tour'}];
export const categoriesFor = (org:number) => org === 16482 ? [35,40,45,50,55].map((age,i)=>({id:`mo${age}`,label:`Men Over ${age}`,type:3,age:i+2})) : [{id:'men',label:'Men',type:3,age:82},{id:'ladies',label:'Women',type:4,age:83}];
export type RankingPlayer = { rankedinId?:string; localPlayerId?:string; id:string; participantId:string; name:string; rank:number; points:number; change:number; changeKnown?:boolean; edition?:string; profile?:PlayerProfile };
type RankingBoard = { rows: RankingPlayer[]; edition: string | null; source: '4m' | 'verified' | 'rankedin';
 category?: NativeRankingCategory; revision?: number };
export type ResultRanking = {org?:string;ranking_id?:number;ranking_participant_id?:number|string;ranking_type?:number;age_group_id?:number;age_group?:string;match_type?:string;details?:PointResult[]};
type PlayerProfile = {id:string;name:string;rankedin_id?:string|null;image_url?:string;home_club?:string;nationality?:string;rankings?:ResultRanking[]};
export type PointResult = {date:string;name:string;class:string;place:string;event_type:string;points:number;eventId?:string};
async function rankedin(path:string, acceptsCache: (payload: any) => boolean = () => true) {
 const url=`https://api.rankedin.com/v1/${path}`;
 const {data:cache}=await supabase.from('rankedin_cache').select('payload,updated_at').eq('url',url).maybeSingle();
 if(cache?.payload && acceptsCache(cache.payload) && (!Array.isArray(cache.payload.Payload) || cache.payload.Payload.length > 0) && Date.now()-Date.parse(cache.updated_at)<6*3600000) return cache.payload;
 const controller=new AbortController(); const timer=setTimeout(()=>controller.abort(),15000);
 try {const response=await fetch(url,{signal:controller.signal}); if(!response.ok)throw new Error(`Rankings service returned ${response.status}`); return await response.json();}
 catch(error){if(cache?.payload)return cache.payload;throw error;} finally{clearTimeout(timer);}
}
export function normalizeRankings(payload:any[]):RankingPlayer[]{return payload.filter(x=>x.Name).map(x=>({rankedinId:x.RankedinId == null ? undefined : String(x.RankedinId),id:String(x.Participant?.Id||x.RankedinId||x.Name),participantId:String(x.Participant?.Id||x.ParticipantPoints?.RankingParticipantId||''),name:x.Name,rank:Number(x.Standing),points:Number(x.ParticipantPoints?.Points||0),change:Number(x.StandingDiff||0),changeKnown:x.StandingDiff!=null&&String(x.StandingDiff).trim()!==''&&Number.isFinite(Number(x.StandingDiff))}));}
async function fetchExistingRankingBoard(org: number, category: ReturnType<typeof categoriesFor>[number], signal?: AbortSignal): Promise<RankingBoard> {
 const main = sapaMainRankingCategory(org, category.type, category.age);
 if (main) {
  try {
   const saved = await readSapaMainRankingEdition(supabase, main, SAPA_MAIN_RANKING_LIMIT, signal);
   const rows = saved?.rows.map((row): RankingPlayer => ({
    rankedinId: row.providerId, id: row.participantId, participantId: row.participantId,
    name: row.name, rank: row.rank, points: row.points, change: row.change ?? 0,
    changeKnown: row.change !== null, edition: saved.edition,
   })) ?? [];
   return { rows, edition: saved?.edition ?? null, source: 'verified' };
  } catch (error) {
   if (signal?.aborted || !(error instanceof SapaMainRankingRpcUnavailable)) throw error;
  }
 }
 const data=await rankedin(`Ranking/GetRankingsAsync?rankingId=${org}&rankingType=${category.type}&ageGroup=${category.age}&weekFromNow=0&language=en&skip=0&take=1000`);
 if(!Array.isArray(data?.Payload))throw new Error('Rankings are temporarily unavailable. Please try again.');
 return { rows: normalizeRankings(data.Payload), edition: null, source: 'rankedin' };
}

export async function fetchRankingBoard(org: number, category: ReturnType<typeof categoriesFor>[number], signal?: AbortSignal): Promise<RankingBoard> {
 const main = sapaMainRankingCategory(org, category.type, category.age);
 const circuit = nativeCircuitRankingCategory(org, category.type, category.age);
 const saved = main ? await readNativeSapaMainRankingEdition(supabase, main, SAPA_MAIN_RANKING_LIMIT, signal)
  : circuit ? await readNativeCircuitRankingEdition(supabase, circuit, SAPA_MAIN_RANKING_LIMIT, signal) : null;
 if (saved) {
  return {
   source: '4m',
   edition: saved.edition,
   category: saved.category,
   ...(saved.revision === undefined ? {} : { revision: saved.revision }),
   rows: saved.rows.map(row => ({
    localPlayerId: row.playerId, id: `4m:${row.playerId}`, participantId: '', name: row.name,
    rank: row.rank, points: row.points, change: row.change ?? 0, changeKnown: row.change !== null, edition: saved.edition,
   })),
  };
 }
 return fetchExistingRankingBoard(org, category, signal);
}

export async function fetchRankings(org: number, category: ReturnType<typeof categoriesFor>[number], signal?: AbortSignal) {
 return (await fetchRankingBoard(org, category, signal)).rows;
}

export async function fetchNativeSapaPlayerRankings(player: SapaPlayer & { id: string | number }, signal?: AbortSignal) {
 if (typeof player.id === 'number' && !Number.isSafeInteger(player.id)) throw new Error('Choose an exact 4M player ID.');
 const published = await readNativeSapaMainRankingPlayer(supabase, String(player.id), signal);
 const covered = (['women', 'men'] as const).filter(category => published[category] !== null);
 const rankedCategories = covered.filter(category => published[category]?.row);
 const category = rankedCategories.length === 1 ? rankedCategories[0] : sapaPlayerGender(player) ?? resolveSapaMainRanking(player)?.gender;
 const entry = category ? published[category] : null;
 return { standing: entry && category ? { ...entry, category } : null, covered };
}

export async function fetchNativeSapaPlayerStanding(player: SapaPlayer & { id: string | number }, signal?: AbortSignal) {
 return (await fetchNativeSapaPlayerRankings(player, signal)).standing;
}

export function fetchNativeCircuitPlayerStandings(playerId: string, signal?: AbortSignal) {
 return readNativeCircuitRankingPlayer(supabase, playerId, signal);
}

export function projectCircuitPlayerRankings<Ranking>(rankings: Ranking[], published: NativeCircuitRankingPlayer | undefined) {
 const standings = (Object.keys(NATIVE_CIRCUIT_RANKINGS) as NativeCircuitRankingCategory[]).flatMap(category => {
  const entry = published?.[category];
  if (!entry) return [];
  return [{ category, ...NATIVE_CIRCUIT_RANKINGS[category], ...entry }];
 });
 const legacy: Ranking[] = [];
 const archived: Ranking[] = [];
 const archivedCategories = new Set<NativeCircuitRankingCategory>();
 rankings.forEach(ranking => {
  const category = nativeCircuitRankingCategoryFromStoredRanking(ranking);
  if (!category || published?.[category] === null) legacy.push(ranking);
  else if (published) {
   archived.push(ranking);
   archivedCategories.add(category);
  }
 });
 return { legacy, archived, standings: standings.filter(entry => entry.row || archivedCategories.has(entry.category)) };
}
export async function fetchRankingProfiles(){
 const profiles:PlayerProfile[]=[];
 for(let start=0;;start+=1000){const {data,error}=await supabase.from('players_public').select('id::text,name,rankedin_id,image_url,home_club,nationality,rankings').range(start,start+999);if(error)throw error;profiles.push(...data);if(data.length<1000)break;}
 return profiles;
}

/** A photo or follow action must belong to the exact published player. */
export function attachRankingProfiles(players: RankingPlayer[], profiles: PlayerProfile[]): RankingPlayer[] {
 const local = new Map<string, PlayerProfile>(), linked = new Map<string, PlayerProfile[]>(), names = new Map<string, PlayerProfile[]>();
 for (const profile of profiles) {
  local.set(String(profile.id), profile);
  const id = profile.rankedin_id?.trim().toUpperCase();
  if (id) linked.set(id, [...(linked.get(id) || []), profile]);
  const name = profile.name.trim().toLocaleLowerCase();
  names.set(name, [...(names.get(name) || []), profile]);
 }
 return players.map(player => {
  if (player.localPlayerId) return { ...player, profile: local.get(player.localPlayerId) };
  const id = player.rankedinId?.trim().toUpperCase();
  const matches = id ? linked.get(id) : player.edition ? undefined : names.get(player.name.trim().toLocaleLowerCase());
  return { ...player, profile: matches?.length === 1 ? matches[0] : undefined };
 });
}
// Result lists can change before the next six-hour leaderboard sync. Share only
// concurrent requests; each new visit/refresh asks the provider for current data.
const pointRequests = new Map<string, Promise<any>>();
function livePointPage(path: string) {
 const existing = pointRequests.get(path);
 if (existing) return existing;
 const controller = new AbortController();
 const timer = setTimeout(() => controller.abort(), 15000);
 const request = fetch(`https://api.rankedin.com/v1/${path}`, { signal: controller.signal }).then(async response => {
  if (!response.ok) throw new Error(`Points service returned ${response.status}`);
  return response.json();
 }).finally(() => { clearTimeout(timer); pointRequests.delete(path); });
 pointRequests.set(path, request);
 return request;
}

export async function fetchPointSnapshot(id:string,age:number,all:boolean){
 if (!/^[1-9]\d*$/.test(id) || !Number.isInteger(age) || age <= 0) throw new Error('Points are not linked to this ranking.');
 const results:PointResult[]=[];
 let points: number | undefined;
 let rank: number | undefined;
 for (let skip=0;;skip+=100) {
  const data=await livePointPage(`ranking/getparticipantpointsdetailsasync?id=${id}&agegroup=${age}&weekfromnow=0&showAll=${all?'true':'false'}&language=en&skip=${skip}&take=100`);
  if (skip === 0) {
   const participant = data?.ParticipantWithPoints;
   if (participant?.Participant?.Id != null && String(participant.Participant.Id) !== id) throw new Error('Points belong to a different ranking participant.');
   if (participant?.ParticipantPoints?.AgeGroup != null && Number(participant.ParticipantPoints.AgeGroup) !== age) throw new Error('Points belong to a different age group.');
   const totals = participant?.ParticipantPoints;
   if (totals?.Points != null && Number.isFinite(Number(totals.Points))) points = Number(totals.Points);
   if (totals?.Standing != null && Number(totals.Standing) > 0) rank = Number(totals.Standing);
  }
  const page=data?.ParticipantWithPoints?.EventPoints?.Payload;
  if (!Array.isArray(page)) throw new Error('Points breakdown is temporarily unavailable.');
  results.push(...page.map((ep:any) => ({
   date:ep.EventPoint?.Date||'', name:ep.EventName||ep.EventPoint?.EventName?.split('|')[0]?.trim()||'',
   class:ep.EventPoint?.EventName?.split('| Class:')[1]?.trim()||'', place:String(ep.EventPoint?.Standing||''),
   event_type:ep.EventPoint?.EventType===3?'Team league':'Tournament', points:Number(ep.EventPoint?.Points||0),
   eventId: String(ep.EventUrl || '').match(/\/tournament\/(\d+)(?:\/|$)/)?.[1],
  })));
  if (page.length<100) break;
 }
 return { results, points, rank };
}

export async function fetchPoints(id:string,age:number,all:boolean):Promise<PointResult[]>{
 return (await fetchPointSnapshot(id, age, all)).results;
}

type ResultScope = Omit<ResultRanking, 'details'>;

const rankingOrganisationByName: Record<string, number> = {
 'sapa': 15809, 'sapa ranking': 15809, 'broll pro tour': 16317, 'sa grand tour': 16482,
};

function resultOrganisation(ranking: ResultScope) {
 const value = ranking.ranking_id != null ? Number(ranking.ranking_id)
  : rankingOrganisationByName[ranking.org?.trim().toLowerCase() ?? ''];
 return Number.isSafeInteger(value) && value > 0 ? value : null;
}

function savedResultRankingType(ranking: ResultScope, organisation: number, age: number) {
 if (ranking.ranking_type == null && organisation === 15809) {
  if (age === SAPA_MAIN_RANKINGS.men.ageGroup) return SAPA_MAIN_RANKINGS.men.rankingType;
  if (age === SAPA_MAIN_RANKINGS.women.ageGroup) return SAPA_MAIN_RANKINGS.women.rankingType;
 }
 const type = Number(ranking.ranking_type);
 return Number.isSafeInteger(type) && type > 0 ? type : null;
}

/** Daily repairs in older sync versions omit participant IDs. Recover only by
 * the exact public RankedIn identity within the same organisation and category. */
export async function resolveResultIdentity(ranking: ResultScope, rankedinId?: string) {
 const participant = String(ranking.ranking_participant_id ?? '');
 const age = Number(ranking.age_group_id);
 if (/^[1-9]\d*$/.test(participant) && Number.isInteger(age) && age > 0) return { participant, age };
 if (!rankedinId || !Number.isInteger(age) || age <= 0) throw new Error('Full results are not linked to this ranking yet.');
 const org = resultOrganisation(ranking);
 if (!org) throw new Error('Full results are not linked to this ranking yet.');
 const type = savedResultRankingType(ranking, org, age) ?? (/women|ladies/i.test(ranking.age_group || '') ? 4 : 3);
 const { rows } = await fetchExistingRankingBoard(org, { id: 'results', label: 'Results', type, age });
 const rowsForPlayer = rows.filter(player => player.rankedinId?.trim().toUpperCase() === rankedinId.trim().toUpperCase());
 const [row] = rowsForPlayer;
 if (rowsForPlayer.length !== 1 || !/^[1-9]\d*$/.test(row.participantId)) throw new Error('Full results are not linked to this ranking yet.');
 return { participant: row.participantId, age };
}

const archiveRequests = new Map<string, ReturnType<typeof readArchivedPlayerRankingResults>>();

export async function resolveRankingResultSource(ranking: ResultScope, rankedinId?: string, playerId?: string | number | null) {
 const { participant, age } = await resolveResultIdentity(ranking, rankedinId);
 return { participant, age, archive: await readRankingArchive(ranking, participant, age, rankedinId, playerId) };
}

async function readRankingArchive(ranking: ResultScope, participant: string, age: number, rankedinId?: string, playerId?: string | number | null) {
 const providerId = rankedinId?.trim().toUpperCase();
 const organisation = resultOrganisation(ranking);
 const rankingType = organisation && savedResultRankingType(ranking, organisation, age);
 const localId = playerId == null ? null : String(playerId);
 if (localId !== null && !/^[1-9]\d{0,18}$/.test(localId)) throw new Error('Invalid linked player for ranking results.');
 if (!providerId || !/^R\d{9}$/.test(providerId) || !organisation || !rankingType
  || (!localId && !sapaMainRankingCategory(organisation, rankingType, age))) {
  return null;
 }
 const scope = { providerId, participantId: participant, organisationId: String(organisation), ageGroup: age, rankingType, playerId: localId };
 const key = JSON.stringify(scope);
 let pending = archiveRequests.get(key);
 if (!pending) {
  pending = readArchivedPlayerRankingResults(supabase, scope).finally(() => archiveRequests.delete(key));
  archiveRequests.set(key, pending);
 }
 return pending;
}

export type TrophyWin = { name: string; date: string; results: (PointResult & { rankingLabel?: string })[] };
export type TrophyGroup = { tier: string; count: number; events: TrophyWin[] };

export async function fetchTournamentWins(player: RankingPlayer, selectedRanking?: ResultRanking, archivedRankings: ResultRanking[] = []): Promise<TrophyGroup[]> {
 const wins = new Map<string, TrophyWin>();
 const profileRankings = player.profile?.rankings ?? [];
 const active = profileRankings.length ? profileRankings : selectedRanking ? [selectedRanking] : [];
 const activeHistories = active.map(async ranking => {
  // Legacy club rankings without provider identities retain their saved results.
  if (!ranking.ranking_participant_id && !(player.rankedinId && ranking.age_group_id)) return ranking.details || [];
  const { participant, age, archive } = await resolveRankingResultSource(ranking, player.rankedinId, player.profile?.id);
  if (archive) return archive.allResults;
  return profileRankings.length ? fetchPoints(participant, age, true) : [];
 });
 const archivedHistories = archivedRankings.map(async ranking => {
  const participant = String(ranking.ranking_participant_id ?? '');
  const age = Number(ranking.age_group_id);
  const saved = ranking.details || [];
  if (!/^[1-9]\d*$/.test(participant) || !Number.isInteger(age) || age < 1) return saved;
  const archive = await readRankingArchive(ranking, participant, age, player.rankedinId, player.profile?.id).catch(() => null);
  return archive?.allResults ?? saved;
 });
 const histories = await Promise.all([...activeHistories, ...archivedHistories]);
 for (const [index, ranking] of [...active, ...archivedRankings].entries()) {
  for (const result of histories[index]) {
   if (String(result.place) !== '1' || result.event_type?.trim().toLowerCase() === 'team league') continue;
   const key = result.eventId ? `event:${result.eventId}` : `${result.date}-${result.name.trim().toLowerCase()}`;
   let win = wins.get(key);
   if (!win) {
    win = { name: result.name, date: result.date, results: [] };
    wins.set(key, win);
   }
   // The same event is repeated in several ranking categories; show each
   // distinct winning division once without inflating the trophy count.
   if (!win.results.some(r => r.class === result.class && Number(r.points) === Number(result.points))) win.results.push({ ...result, rankingLabel: [ranking.org, ranking.age_group].filter(Boolean).join(' · ') });
  }
 }
 if (!wins.size) return [];
 const { data, error } = await supabase.from('calendar').select('event_name,sapa_status,rankedin_id');
 if (error) throw error;
 const groups = new Map<string, TrophyWin[]>();
 for (const win of wins.values()) {
  const tierOf = (value: string) => ['Major','Super Gold','Gold','Silver','Bronze'].find(t => value.toUpperCase().includes(t.toUpperCase()));
  const eventId = win.results.find(result => result.eventId)?.eventId;
  const sameId = eventId ? data?.filter(event => String(event.rankedin_id) === eventId) : [];
  const matching = sameId?.length ? sameId : data?.filter(event => event.event_name?.trim().toLowerCase() === win.name.trim().toLowerCase());
  // Imported duplicates can carry a default "None" tier. Keep the published
  // SAPA classification instead of whichever duplicate the database returns first.
  const tier = matching?.map(event => tierOf(String(event.sapa_status || ''))).find(Boolean) || tierOf(win.name) || 'Other';
  groups.set(tier, [...(groups.get(tier) || []), win]);
 }
 return Array.from(groups, ([tier, events]) => ({ tier, count: events.length, events }));
}

type HomeSapaPlayer = SapaPlayer & {
 rankedin_id: string | null; rank_label: string | null; points?: number | null;
 sapa_main_label?: string | null;
};

function homeEditionDate(value: unknown): string | null {
 if (typeof value !== 'string' || !Number.isFinite(Date.parse(value))) return null;
 const date = value.slice(0, 10);
 return isSapaRankingDate(date) ? date : null;
}

/** Match movement to the exact saved edition and player on the Home card. */
export async function fetchHomeRankingChange(player: HomeSapaPlayer): Promise<number | null> {
 const providerId = player.rankedin_id?.trim().toUpperCase();
 const main = resolveSapaMainRanking(player);
 if (!providerId || !/^R[0-9]+$/.test(providerId) || !main) return null;
 const { rank, points, row } = main;
 if (rank == null || rank !== Number(player.rank_label) || points == null || points !== player.points
  || (player.sapa_main_label && player.sapa_main_label !== main.label)) return null;
 const participantId = String(row.ranking_participant_id ?? '');
 const category = sapaMainRankingCategory(String(row.ranking_id ?? ''), String(row.ranking_type ?? ''), String(row.age_group_id ?? ''));
 const edition = homeEditionDate(row.ranking_date);
 if (!category || category !== main.gender || !edition || !/^[1-9]\d{0,18}$/.test(participantId)) return null;

 try {
  const saved = await readSapaMainRankingPlayer(supabase, category, edition, providerId, participantId);
  return saved && saved.rank === rank && Math.round(saved.points) === Math.round(points) ? saved.change : null;
 } catch (error) {
  if (!(error instanceof SapaMainRankingRpcUnavailable)) return null;
 }

 // Older backends can still resolve the same dated player from the legacy source.
 const { rankingType, ageGroup } = SAPA_MAIN_RANKINGS[category];
 const exact = (payload: any) => {
  if (!Array.isArray(payload?.Payload)) return null;
  const matches = payload.Payload.filter((candidate: any) =>
   typeof candidate?.RankedinId === 'string' && candidate.RankedinId.trim().toUpperCase() === providerId);
  if (matches.length !== 1) return null;
  const [candidate] = matches;
  const totals = candidate.ParticipantPoints;
  const ids = [candidate.Participant?.Id, totals?.RankingParticipantId].filter(id => id != null);
  const rawPoints = totals?.Points;
  return ids.length > 0 && ids.every(id => String(id) === participantId)
   && homeEditionDate(totals?.RankingDate) === edition && Number(candidate.Standing) === rank
   && rawPoints != null && String(rawPoints).trim() !== '' && Math.round(Number(rawPoints)) === Math.round(points) ? candidate : null;
 };
 try {
  const payload = await rankedin(`Ranking/GetRankingsAsync?rankingId=15809&rankingType=${rankingType}&ageGroup=${ageGroup}&weekFromNow=0&language=en&skip=0&take=1000`,
   value => exact(value) != null);
  const change = exact(payload)?.StandingDiff;
  return change != null && String(change).trim() !== '' && Number.isSafeInteger(Number(change)) ? Number(change) : null;
 } catch {
  return null;
 }
}
