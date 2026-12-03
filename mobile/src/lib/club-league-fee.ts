import type { SupabaseClient } from '@supabase/supabase-js';

export type ClubFeeClient = Pick<SupabaseClient, 'auth' | 'rpc' | 'functions'>;
export type ClubFeeAction = 'start' | 'verify';
export type ClubFeePlatform = 'native' | 'web';
const states = ['due', 'pending', 'paid', 'void', 'review'] as const;
type FeeState = typeof states[number];
const refundLabels = {
  awaiting_payment: 'Payment awaiting confirmation', queued: 'Refund queued',
  processing: 'Refund processing', refunded: 'Entry fee refunded', needs_review: 'Refund needs review',
};
type RefundStatus = keyof typeof refundLabels;

export type ClubLeagueFee = {
  eventId: string; id: string; requestId: string; round: number; payerId: string;
  amountCents: number; status: FeeState; canPay: boolean; reference?: string;
  cancelled?: true; refundStatus?: RefundStatus;
};

type CheckoutResult =
  | { status: 'checkout'; authorizationUrl: string }
  | { status: 'pending' | 'paid' | 'needs_review' };

const eventKey = (value: unknown): value is string => typeof value === 'string' && /^[1-9]\d{0,18}$/.test(value)
  && (value.length < 19 || value <= '9223372036854775807');
const uuid = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value);
const reference = (value: unknown): value is string => typeof value === 'string' && value.startsWith('CLUB-') && uuid(value.slice(5));
const positive = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const refundState = (value: unknown): value is RefundStatus => typeof value === 'string' && Object.hasOwn(refundLabels, value);

const money = new Intl.NumberFormat('en-ZA', { style: 'currency', currency: 'ZAR' });
export const formatClubLeagueFee = (amountCents: number) => money.format(amountCents / 100);
export function clubLeagueFeeLabel(fee: ClubLeagueFee) {
  if (fee.cancelled) {
    if (fee.status === 'void') return 'Entry fee cancelled';
    if (fee.refundStatus) return refundLabels[fee.refundStatus];
  }
  if (fee.status === 'paid') return 'Entry fee paid';
  if (fee.status === 'void') return 'Entry fee waived';
  if (fee.status === 'review') return 'Payment under review';
  if (fee.status === 'pending') return 'Payment awaiting confirmation';
  return 'Entry fee due';
}

export function canCheckClubLeagueFee(fee?: ClubLeagueFee | null) {
  return fee?.status === 'pending' && reference(fee.reference)
    && (!fee.cancelled || !fee.refundStatus || fee.refundStatus === 'awaiting_payment');
}

async function checkActor(client: ClubFeeClient, actorId: string, signal?: AbortSignal) {
  if (signal?.aborted) throw new Error('Reopen your entry to check its fee.');
  const { data, error } = await client.auth.getSession();
  if (signal?.aborted || error || !actorId || data?.session?.user?.id !== actorId) {
    throw new Error('Your account changed. Reopen your entry to check its fee.');
  }
}

export async function readClubLeagueFee(client: ClubFeeClient, eventId: string, actorId: string,
  signal?: AbortSignal): Promise<ClubLeagueFee | null> {
  if (!eventKey(eventId)) throw new Error('Choose a Club League event.');
  await checkActor(client, actorId, signal);
  const request = client.rpc('get_my_native_club_league_fee', { p_event: eventId });
  const { data, error } = await (signal && typeof request.abortSignal === 'function' ? request.abortSignal(signal) : request);
  await checkActor(client, actorId, signal);
  if (error?.code === 'PGRST202' || error?.code === '42883') return null;
  if (error) throw new Error('Your Club League fee could not be loaded.');
  if (data === null) return null;
  if (!record(data) || data.eventId !== eventId || !uuid(data.id) || !uuid(data.requestId) || !eventKey(data.payerId)
    || !positive(data.round) || !positive(data.amountCents) || !states.includes(data.status as FeeState)
    || typeof data.canPay !== 'boolean' || (data.reference != null && !reference(data.reference))
    || (data.cancelled !== undefined && data.cancelled !== true)
    || (data.refundStatus !== undefined && (data.cancelled !== true || !refundState(data.refundStatus)))
    || (data.canPay && (data.cancelled === true || (data.status !== 'due' && data.status !== 'pending')))) {
    throw new Error('Your Club League fee could not be verified.');
  }
  return { eventId, id: data.id, requestId: data.requestId, round: data.round, payerId: data.payerId,
    amountCents: data.amountCents, status: data.status as FeeState, canPay: data.canPay,
    ...(reference(data.reference) && { reference: data.reference }),
    ...(data.cancelled === true && { cancelled: true }),
    ...(refundState(data.refundStatus) && { refundStatus: data.refundStatus }) };
}

function checkedCheckoutUrl(value: unknown): string {
  if (typeof value === 'string') {
    const url = new URL(value);
    if (url.origin === 'https://checkout.paystack.com' && !url.username && !url.password && url.pathname.length > 1) {
      return url.href;
    }
  }
  throw new Error('The saved checkout could not be verified. Check your payment status.');
}

export async function operateClubLeagueFee(client: ClubFeeClient, fee: ClubLeagueFee, actorId: string, action: ClubFeeAction,
  platform: ClubFeePlatform, signal?: AbortSignal): Promise<CheckoutResult> {
  if (!uuid(fee.id) || !eventKey(fee.eventId) || (action === 'start' ? !fee.canPay || fee.cancelled
    : action !== 'verify' || !canCheckClubLeagueFee(fee))) {
    throw new Error('Reload your entry to check its current payment status.');
  }
  await checkActor(client, actorId, signal);
  const { data, error } = await client.functions.invoke('club-league-checkout', { body: { action, feeId: fee.id, platform }, signal });
  await checkActor(client, actorId, signal);
  if (error || !record(data) || data.eventId !== fee.eventId || data.feeId !== fee.id
    || (data.reference !== undefined && (!reference(data.reference) || (fee.reference && data.reference !== fee.reference)))) {
    throw new Error('The payment status could not be verified. Reload your entry before trying again.');
  }
  if (data.status === 'checkout' && action === 'start' && reference(data.reference)) {
    return { status: 'checkout', authorizationUrl: checkedCheckoutUrl(data.authorizationUrl) };
  }
  if (data.status === 'pending' || data.status === 'paid' || data.status === 'needs_review') return { status: data.status };
  throw new Error('The payment response could not be verified. Reload your entry.');
}
