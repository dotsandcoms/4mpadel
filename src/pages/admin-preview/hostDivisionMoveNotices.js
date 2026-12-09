const count = value => Number.isSafeInteger(value) && value >= 0 && value <= 2;

export async function sendHostDivisionMoveNotices({ client, eventId, organisationId, reviewToken, signal }) {
  const { data, error } = await client.functions.invoke('send-email', {
    body: { action: 'host_division_move_notices', eventId, organisationId, reviewToken }, signal,
  });
  if (error || data?.eventId !== eventId || data.organisationId !== organisationId || !count(data.accepted) || !count(data.pending)
      || data.accepted + data.pending < 1 || data.accepted + data.pending > 2) {
    throw new Error('Division-change email status is unavailable.');
  }
  return { accepted: data.accepted, pending: data.pending, ...(data.deliveryDisabled === true && { deliveryDisabled: true }) };
}
