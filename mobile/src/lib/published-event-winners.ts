import type { SupabaseClient } from '@supabase/supabase-js';
import { rankedinEventId, readRankedinDrawArchive } from './event-draws';
import { loadNativeWinnerRows } from './native-event-winners';

type WinnerEvent = Parameters<typeof rankedinEventId>[0] & {
  event_status?: string | null;
  is_league?: boolean | null;
  is_visible?: boolean | null;
  registration_access?: string | null;
  sanction_status?: string | null;
};
type Evidence = { source: 'native' | 'archive'; winners: unknown[] };

/** A released draw or verified archive owns the result, even before there are winners. */
export async function readPublishedEventWinnerEvidence<T extends WinnerEvent>(
  client: Pick<SupabaseClient, 'from'> & Partial<Pick<SupabaseClient, 'rpc'>>,
  events: T[],
  strict = false,
) {
  const eligible = events.filter(event => Number.isSafeInteger(event.id) && event.id > 0
    && event.is_visible !== false && !['draft', 'pending', 'private', 'withdrawn', 'cancelled', 'canceled'].includes(event.event_status?.toLowerCase() || '')
    && (!event.registration_access || event.registration_access === 'public')
    && (!event.sanction_status || event.sanction_status === 'approved'));
  const evidence = new Map<number, Evidence>();
  const nativeIds = eligible.filter(event => event.is_manual).map(event => event.id);
  let nativeReadError: unknown;
  try {
    for (const [id, winners] of await loadNativeWinnerRows(client, nativeIds)) {
      evidence.set(id, { source: 'native', winners });
    }
  } catch (error) {
    nativeReadError = error;
    // A failed first-party read does not justify showing older provider results.
    for (const id of nativeIds) evidence.set(id, { source: 'native', winners: [] });
  }

  const unresolved = await Promise.all(eligible.map(async event => {
    if (evidence.has(event.id)) return false;
    const providerId = rankedinEventId(event);
    if (!event.is_league && providerId) {
      const archive = await readRankedinDrawArchive(client, event.id, providerId, 'summary');
      if (archive?.payload && 'hasResults' in archive.payload && Number.isFinite(Date.parse(archive.updatedAt))) {
        const { hasResults, winners } = archive.payload;
        evidence.set(event.id, { source: 'archive', winners: hasResults ? winners : [] });
        return false;
      }
    }
    // A native-only tournament has no prior provider results to recover.
    return !event.is_manual || event.is_league === true || providerId !== null;
  }));
  if (strict && nativeReadError && ![...evidence.values()].some(result => result.winners.length)) throw nativeReadError;
  return { evidence, legacyEvents: eligible.filter((_, index) => unresolved[index]) };
}
