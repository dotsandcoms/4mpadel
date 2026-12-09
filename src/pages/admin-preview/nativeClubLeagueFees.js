import { verifyNativeLeagueActor } from './nativeTeamLeague.js';

export const clubFeeStatus = {
  due: 'Due', pending: 'Checkout pending', paid: 'Paid', void: 'Waived', review: 'Needs review',
};
const currency = new Intl.NumberFormat('en-ZA', { style: 'currency', currency: 'ZAR' });
const uuid = value => typeof value === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value);
const playerId = value => typeof value === 'string' && /^[1-9][0-9]*$/.test(value);
const positiveInteger = value => Number.isSafeInteger(value) && value > 0;
const validCents = value => positiveInteger(value) && value <= 2147483647;
const name = value => typeof value === 'string' && Boolean(value.trim());

export const clubFeeMoney = cents => currency.format(cents / 100);
export const canWaiveClubFee = fee => fee.canVoid ?? (fee.status === 'due' && fee.paymentReference == null);

export function parseClubFeeAmount(value) {
  const parts = /^(\d+)(?:[.,](\d{1,2}))?$/.exec(String(value).trim());
  const cents = parts ? Number(parts[1]) * 100 + Number((parts[2] || '').padEnd(2, '0')) : 0;
  if (!validCents(cents)) throw new Error('Enter a positive rand amount with up to two decimal places.');
  return cents;
}

function verifyFee(fee, eventId) {
  if (fee?.eventId !== eventId || !uuid(fee.id) || !uuid(fee.requestId) || !positiveInteger(fee.round)
      || !playerId(fee.payerId) || !name(fee.payerName) || !name(fee.entryName) || !validCents(fee.amountCents)
      || !Object.hasOwn(clubFeeStatus, fee.status)
      || (fee.canVoid !== undefined && (typeof fee.canVoid !== 'boolean' || (fee.canVoid && !['due', 'pending'].includes(fee.status))))
      || (fee.paymentReference != null && (typeof fee.paymentReference !== 'string'
        || !/^[A-Z0-9][A-Z0-9-]{0,127}$/i.test(fee.paymentReference)))) {
    throw new Error('The Club League fee receipt could not be verified.');
  }
  return fee;
}

function checkWriteError(error) {
  if (error?.code === '40001') throw new Error('The Club League entry or fee changed. Review the latest saved details.');
  if (error) throw new Error(error.message || 'The Club League fee change could not be confirmed.');
}

export async function loadClubFees(context) {
  const check = await verifyNativeLeagueActor(context);
  const { client, event, signal } = context;
  const eventId = String(event.id);
  let request = client.rpc('get_native_club_league_fees', { p_event: event.id });
  if (signal) request = request.abortSignal(signal);
  const { data, error } = await request;
  check();
  if (['PGRST202', '42883', '42501'].includes(error?.code)) return null;
  if (error) throw new Error(error.message || 'Club League fees could not be loaded.');
  if (data?.eventId !== eventId || !Array.isArray(data.fees)) throw new Error('Club League fee history could not be verified.');
  const fees = data.fees.map(fee => verifyFee({ ...fee, eventId: fee?.eventId ?? data.eventId }, eventId));
  if (new Set(fees.map(fee => fee.id)).size !== fees.length) throw new Error('Club League fee history contains duplicate receipts.');
  return fees;
}

export async function issueClubFee(context, { request, payerId, round, amountCents }, onAttempt) {
  const check = await verifyNativeLeagueActor(context);
  const { client, event } = context;
  if (!uuid(request?.id) || request.status !== 'approved' || !positiveInteger(request.revision)
      || !request.players.some(player => player.id === payerId) || !positiveInteger(round) || !validCents(amountCents)) {
    throw new Error('Choose the approved entry, payer and fee from the current round.');
  }
  onAttempt();
  const { data, error } = await client.rpc('issue_native_club_league_fee', {
    p_event: event.id, p_request: request.id, p_expected_revision: request.revision, p_payer: payerId, p_amount_cents: amountCents,
  });
  check();
  checkWriteError(error);
  const fee = verifyFee(data, String(event.id));
  if (fee.requestId !== request.id || fee.round !== round || fee.payerId !== payerId || fee.amountCents !== amountCents
      || fee.status !== 'due' || fee.paymentReference != null) throw new Error('The issued fee differs from the reviewed fee.');
  return fee;
}

export async function voidClubFee(context, fee, onAttempt) {
  const check = await verifyNativeLeagueActor(context);
  const { client, event } = context;
  verifyFee(fee, String(event.id));
  if (!canWaiveClubFee(fee)) throw new Error('Choose an unpaid fee before checkout starts.');
  onAttempt();
  const { data, error } = await client.rpc('void_native_club_league_fee', { p_event: event.id, p_fee: fee.id });
  check();
  checkWriteError(error);
  const receipt = verifyFee(data, String(event.id));
  if (receipt.status !== 'void' || receipt.paymentReference != null
      || !['id', 'requestId', 'round', 'amountCents', 'payerId'].every(key => receipt[key] === fee[key])) {
    throw new Error('The waived fee differs from the reviewed fee.');
  }
  return receipt;
}
