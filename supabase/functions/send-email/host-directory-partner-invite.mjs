import { hostDivisionMoveNoticeScope } from './host-division-move-notices.mjs';

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const email = /^[^\s@<>(),]+@[^\s@<>(),]+\.[^\s@<>(),]+$/;
const responseStates = new Set(['sent', 'pending', 'simulated', 'needs_review']);
const fields = new Set(['action', 'eventId', 'organisationId', 'reviewToken']);

export function hostDirectoryPartnerInviteScope(input, actorId, verifiedAuthHeader) {
  if (Object.keys(input ?? {}).some(key => !fields.has(key))) return null;
  const scope = hostDivisionMoveNoticeScope(input, actorId);
  if (!scope) return null;
  // The handler verifies this exact bearer with Supabase Auth first. The SQL
  // claim independently binds the signed session to the same active account.
  try {
    const parts = verifiedAuthHeader.match(/^Bearer ([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/i)?.[1].split('.');
    const payload = parts?.[1].replaceAll('-', '+').replaceAll('_', '/');
    if (!payload) return null;
    const claims = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(payload), c => c.charCodeAt(0))));
    if (claims.sub === actorId && claims.role === 'authenticated' && claims.is_anonymous !== true
        && typeof claims.session_id === 'string' && uuid.test(claims.session_id)) {
      return { ...scope, p_session: claims.session_id };
    }
  } catch {
    // Invalid claims cannot authorize a delivery.
  }
  return null;
}

function validNotice(notice) {
  return notice && typeof notice.id === 'string' && uuid.test(notice.id)
    && typeof notice.to === 'string' && notice.to.length <= 254 && email.test(notice.to)
    && typeof notice.isTest === 'boolean'
    && ['playerName', 'partnerName', 'eventName', 'division'].every(key => typeof notice[key] === 'string' && notice[key].trim().length > 0)
    && Number.isSafeInteger(notice.amountCents) && notice.amountCents >= 0
    && typeof notice.paymentToken === 'string' && uuid.test(notice.paymentToken);
}

export async function sendHostDirectoryPartnerInvite({
  scope, service, from, apiKey, deliveryDisabled, render, send = fetch,
}) {
  try {
    const { data, error } = await service.rpc('claim_host_directory_invite_email', scope);
    if (error) return { status: error.code === '42501' ? 403 : error.code === '40001' ? 409 : 503 };
    if (data === null) return { status: 404 };
    if (data?.eventId !== scope.p_event || data.organisationId !== scope.p_organisation
        || data.reviewToken !== scope.p_review_token) return { status: 503 };
    const receipt = { eventId: data.eventId, organisationId: data.organisationId, reviewToken: data.reviewToken };
    if (responseStates.has(data.state) && !data.notice && !data.claimId) {
      return { status: 200, body: { ...receipt, state: data.state } };
    }
    if (data.state !== 'claimed' || typeof data.claimId !== 'string' || !uuid.test(data.claimId) || !validNotice(data.notice)) {
      return { status: 503 };
    }

    const { notice } = data;
    let state;
    let providerId;
    if (deliveryDisabled || notice.isTest) {
      state = 'simulated';
    } else if (!apiKey || !from) {
      state = 'pending';
    } else {
      // Never automatically resend an uncertain request. This key also
      // deduplicates repeat requests at the provider inside its retention window.
      state = 'needs_review';
      try {
        const { subject, html } = render(scope.p_event, notice);
        const response = await send('https://api.resend.com/emails', {
          method: 'POST', signal: AbortSignal.timeout(12000),
          headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json', 'Idempotency-Key': `organiser-partner-invite/${notice.id}` },
          body: JSON.stringify({ from, to: [notice.to], subject, html }),
        });
        if (response.ok) {
          const accepted = await response.json();
          if (typeof accepted?.id === 'string' && /^[a-z0-9-]{1,128}$/i.test(accepted.id)) {
            state = 'sent';
            providerId = accepted.id;
          }
        }
      } catch {
        // Provider and adapter details can contain the private recipient/link.
      }
    }
    const saved = await service.rpc('finish_host_directory_invite_email', {
      p_id: notice.id, p_claim: data.claimId, p_actor: scope.p_actor, p_session: scope.p_session, p_state: state,
      ...(providerId ? { p_provider_id: providerId } : {}),
    });
    return !saved.error && saved.data === true ? { status: 200, body: { ...receipt, state } } : { status: 503 };
  } catch {
    return { status: 503 };
  }
}
