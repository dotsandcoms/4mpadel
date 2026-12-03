import { operateClubLeagueFee, readClubLeagueFee, type ClubFeeAction, type ClubFeeClient,
  type ClubFeePlatform, type ClubLeagueFee } from './club-league-fee';

type Snapshot = { fee?: ClubLeagueFee | null; error?: string };
type ReactHooks = Pick<typeof import('react'), 'useEffect' | 'useRef' | 'useState'>;

// Each application supplies its own React instance across the shared source boundary.
export function useClubLeagueFee({ useEffect, useRef, useState }: ReactHooks,
  client: ClubFeeClient, eventId: string, actorId: string, refreshKey?: number) {
  const [snapshot, setSnapshot] = useState<Snapshot>({});
  const [busy, setBusy] = useState<ClubFeeAction | null>(null);
  const [attempt, setAttempt] = useState(0);
  const reading = useRef<AbortController | null>(null);
  const operation = useRef<AbortController | null>(null);

  useEffect(() => {
    if (operation.current) return;
    const controller = new AbortController();
    reading.current = controller;
    void readClubLeagueFee(client, eventId, actorId, controller.signal)
      .then(fee => { if (!controller.signal.aborted) setSnapshot({ fee }); })
      .catch(error => { if (!controller.signal.aborted) setSnapshot({ error: error.message }); });
    return () => controller.abort();
  }, [client, eventId, actorId, refreshKey, attempt]);
  useEffect(() => () => operation.current?.abort(), []);

  function refresh() {
    if (operation.current) return;
    setSnapshot({});
    setAttempt(value => value + 1);
  }

  async function submit(action: ClubFeeAction, platform: ClubFeePlatform, openCheckout?: (url: string) => void | Promise<void>) {
    if (!snapshot.fee || snapshot.error || operation.current) return;
    reading.current?.abort();
    const controller = new AbortController();
    operation.current = controller;
    setBusy(action);
    try {
      const result = await operateClubLeagueFee(client, snapshot.fee, actorId, action, platform, controller.signal);
      if (controller.signal.aborted) return;
      if (result.status === 'checkout') await openCheckout?.(result.authorizationUrl);
      if (controller.signal.aborted) return;
      const fee = await readClubLeagueFee(client, eventId, actorId, controller.signal);
      if (!controller.signal.aborted) {
        const previous = snapshot.fee;
        if (!fee || fee.id !== previous.id || fee.requestId !== previous.requestId || fee.round !== previous.round
          || fee.payerId !== previous.payerId || fee.amountCents !== previous.amountCents) {
          throw new Error('The entry fee changed. Reload to check its current status.');
        }
        if (!fee.cancelled && (fee.status === 'due' || (result.status === 'paid' && fee.status !== 'paid' && fee.status !== 'review')
          || (result.status === 'needs_review' && fee.status !== 'review'))) {
          throw new Error('The payment status is being reconciled. Reload before trying again.');
        }
        setSnapshot({ fee });
      }
    } catch (error) {
      if (!controller.signal.aborted) setSnapshot(current => ({
        ...current, error: error instanceof Error ? error.message : 'Your fee could not be checked.',
      }));
    } finally {
      operation.current = null;
      if (!controller.signal.aborted) setBusy(null);
    }
  }
  return { ...snapshot, busy, refresh, submit };
}
