const id = /^[1-9]\d{0,18}$/;
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const review = /^[0-9a-f]{64}$/;
const email = /^[^\s@<>(),]+@[^\s@<>(),]+\.[^\s@<>(),]+$/;
const count = value => Number.isSafeInteger(value) && value >= 0 && value <= 2;
const text = value => typeof value === 'string' && value.trim().length > 0;
const escape = value => value.replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;' }[char]));

export function hostDivisionMoveNoticeScope(input, actorId) {
  const { eventId, organisationId, reviewToken } = input ?? {};
  if (typeof eventId !== 'string' || !id.test(eventId) || (eventId.length === 19 && eventId > '9223372036854775807')
      || typeof organisationId !== 'string' || !uuid.test(organisationId)
      || typeof reviewToken !== 'string' || !review.test(reviewToken)
      || typeof actorId !== 'string' || !uuid.test(actorId)) return null;
  return { p_event: eventId, p_organisation: organisationId, p_review_token: reviewToken, p_actor: actorId };
}

function receipt(data, scope) {
  if (data?.eventId !== scope.p_event || data.organisationId !== scope.p_organisation || !count(data.accepted) || !count(data.pending)
      || data.accepted + data.pending < 1 || data.accepted + data.pending > 2
      || !Array.isArray(data.notices) || data.notices.length > data.pending
      || data.notices.some(row => !row || typeof row.id !== 'string' || !uuid.test(row.id) || typeof row.to !== 'string' || (row.to.length > 254 || !email.test(row.to))
        || !text(row.eventName) || !text(row.playerName) || !text(row.fromDivision) || !text(row.toDivision)
        || !['higher', 'lower', 'same'].includes(row.feeChange) || typeof row.paymentPending !== 'boolean')
      || new Set(data.notices.map(row => row.id)).size !== data.notices.length) return null;
  return data;
}

function payload(eventId, notice, from) {
  const fee = {
    higher: 'The new division has a higher fee. Check your entry for its current balance.',
    lower: 'The new division has a lower fee. Contact your organiser about any difference.',
    same: 'The division move kept the same entry fee.',
  }[notice.feeChange];
  const pending = notice.paymentPending ? ' Your entry has a payment to review.' : '';
  return {
    from, to: [notice.to],
    subject: `Division updated for ${notice.eventName.replace(/\s+/g, ' ').trim()}`,
    html: `<h2>Division updated</h2><p>Hi ${escape(notice.playerName)}, your entry for ${escape(notice.eventName)} has moved from <strong>${escape(notice.fromDivision)}</strong> to <strong>${escape(notice.toDivision)}</strong>.</p>`
      + `<p>${fee}${pending}</p><p><a href="https://4mpadel.co.za/calendar/${eventId}">View your event</a></p><p>4M Padel</p>`,
  };
}

export async function sendReviewedHostDivisionMoveNotices({ scope, service, from, apiKey, deliveryDisabled = false, send = fetch }) {
  async function read() {
    const { data, error } = await service.rpc('get_host_division_move_notices', scope);
    if (error) return { status: error.code === '42501' ? 403 : error.code === '40001' ? 409 : 503 };
    if (data === null) return { status: 404 };
    const verified = receipt(data, scope);
    return verified ? { status: 200, receipt: verified } : { status: 503 };
  }

  const ready = await read();
  if (ready.status !== 200) return { status: ready.status, body: null };
  if (deliveryDisabled) {
    const { eventId, organisationId, accepted, pending } = ready.receipt;
    return { status: 200, body: { eventId, organisationId, accepted, pending, deliveryDisabled: true } };
  }
  if (ready.receipt.notices.length && (!apiKey || !from)) return { status: 503, body: null };
  await Promise.allSettled(ready.receipt.notices.map(async notice => {
    const response = await send('https://api.resend.com/emails', {
      method: 'POST', signal: AbortSignal.timeout(12000),
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json', 'Idempotency-Key': `host-division-move/${notice.id}` },
      body: JSON.stringify(payload(scope.p_event, notice, from)),
    });
    if (!response.ok) return;
    const result = await response.json();
    if (typeof result?.id === 'string' && /^[a-z0-9-]{1,128}$/.test(result.id)) {
      await service.rpc('record_host_division_move_email', { p_notice: notice.id, p_provider_id: result.id });
    }
  }));
  const final = ready.receipt.notices.length ? await read() : ready;
  if (final.status !== 200) return { status: final.status, body: null };
  const { eventId, organisationId, accepted, pending } = final.receipt;
  return { status: 200, body: { eventId, organisationId, accepted, pending } };
}
