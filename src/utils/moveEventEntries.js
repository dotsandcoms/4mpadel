import { registrationMatchesDivision, resolveRegistrationDivision } from './registrationDivision.js';

const normEmail = value => String(value || '').trim().toLowerCase();
const fmtR = n => 'R ' + Number(n || 0).toLocaleString('en-ZA');

const snapshot = row => ({
  id: row.id, email: normEmail(row.email), partner_email: normEmail(row.partner_email),
  division: row.division, division_id: row.division_id ?? null,
  status: row.status ?? null, payment_status: row.payment_status ?? null,
});

export async function moveEventEntries({ client, event, registrations, divisions, playersToMove, stayingPlayer, targetDiv, expectedFees, sendEmail }) {
  const moveTarget = playersToMove[0];
  const knownDivisions = [...divisions, ...(targetDiv && !divisions.some(div => String(div.id) === String(targetDiv.id)) ? [targetDiv] : [])];
  const movingIds = playersToMove.map(row => row.id);
  if (!targetDiv || targetDiv.is_active === false || !movingIds.length || playersToMove.some(row =>
    row.status === 'withdrawn' || registrationMatchesDivision(row, targetDiv, knownDivisions))) {
    throw new Error('Choose an active, different division for active registrations.');
  }
  for (const entry of playersToMove) {
    if (registrations.some(row => !movingIds.includes(row.id) && row.status !== 'withdrawn'
      && registrationMatchesDivision(row, targetDiv, knownDivisions)
      && [normEmail(row.email), normEmail(row.partner_email)].includes(normEmail(entry.email)))) {
      throw new Error('A moving player already has an active entry in the target division.');
    }
  }

  const oldFee = Number(resolveRegistrationDivision(moveTarget, knownDivisions)?.entry_fee || 0);
  const newFee = Number(targetDiv.entry_fee || 0);
  const sourceDivision = moveTarget.division;
  if (expectedFees && (oldFee !== expectedFees.source || newFee !== expectedFees.target)) {
    throw new Error('The entry fees changed. Close and refresh before moving.');
  }
  const { data: result, error: moveError } = await client.rpc('admin_reviewed_move_registration_division', {
    p_event_id: event.id, p_target_division_id: targetDiv.id, p_source_fee: oldFee, p_target_fee: newFee,
    p_entries: playersToMove.map(snapshot),
    ...(stayingPlayer && { p_staying_entry: snapshot(stayingPlayer) }),
  });
  if (moveError?.code === 'PGRST202' || moveError?.code === '42883') {
    throw new Error('Division moves are unavailable on this connection.');
  }
  if (moveError) throw moveError;
  const saved = result?.entries;
  if (!Array.isArray(saved) || saved.length !== playersToMove.length || saved.some((row, index) =>
    row?.id !== playersToMove[index].id || !(row.payment_status === null || typeof row.payment_status === 'string'))) {
    throw new Error('The move confirmation could not be verified. Close and refresh the event before retrying.');
  }

  for (const [index, reg] of playersToMove.entries()) {
    const paid = saved[index].payment_status === 'paid';
    const owesMore = reg.payment_status === 'paid' && !paid;
    const partner = playersToMove.find(row => row.id !== reg.id);
    try {
      const { error } = await client.rpc('reassign_tournament_participant_division', {
        p_event_id: event.id, p_email: reg.email || '', p_full_name: reg.full_name || '',
        p_from_class: sourceDivision, p_to_class: targetDiv.name, p_is_paid: paid,
      });
      if (error) console.warn('Participant division sync failed:', error.message);
    } catch {
      console.warn('Participant division sync was unavailable after the move.');
    }

    let feeNote = 'There was no change to your entry fee.';
    if (owesMore || !paid && newFee > oldFee) feeNote = 'Review your updated entry balance before paying.';
    else if (newFee < oldFee) feeNote = 'Your new division has a lower entry fee. Contact your organiser if you have a question about the difference.';
    else if (newFee > oldFee) feeNote = 'Your existing payment covers the new entry fee.';

    try {
      await sendEmail(reg.email, 'division_changed', {
        eventId: event.id, playerName: reg.full_name, eventName: event.event_name, fromDivision: sourceDivision,
        toDivision: targetDiv.name, division: targetDiv.name, partnerName: partner?.full_name || 'TBD', paid,
        amount: fmtR(newFee), paymentReviewRequired: !paid, feeNote,
      });
    } catch (error) {
      console.error('Move email failed:', error);
    }
  }

  const teamLabel = playersToMove.length > 1 ? `team (${playersToMove.map(row => row.full_name).join(' & ')})` : moveTarget.full_name;
  const anyOwesMore = playersToMove.some((row, index) => row.payment_status === 'paid' && saved[index].payment_status !== 'paid');
  return { teamLabel, anyOwesMore };
}
