type MatchAlert = { type: string; expires_at?: string | null; data?: { urgent_match_alert?: boolean } | null };

function isUrgentMatchAlert(outbox: MatchAlert) {
  return outbox.data?.urgent_match_alert === true
    && ['schedule_published', 'schedule_changed', 'tournament_live'].includes(outbox.type);
}

export function expoDeliveryOptions(outbox: MatchAlert) {
  if (!isUrgentMatchAlert(outbox) || !outbox.expires_at) return {};
  const expires = Date.parse(outbox.expires_at);
  return Number.isFinite(expires) ? { expiration: Math.floor(expires / 1000), priority: 'high' as const } : {};
}

export function deliveryDecision(
  outbox: MatchAlert & { email: string; created_at: string },
  token: { email: string; token_kind: string } | null,
  prefs: Record<string, unknown>,
  now = Date.now(),
): string | null {
  if (!token || token.token_kind !== 'expo' || token.email.trim().toLowerCase() !== outbox.email.trim().toLowerCase()) return 'Device no longer belongs to recipient';
  if (prefs.push_enabled === false || prefs[outbox.type] === false) return 'Disabled in notification settings';
  if (isUrgentMatchAlert(outbox) && !(Number(expoDeliveryOptions(outbox).expiration) * 1000 > now)) return 'Notification expired';
  if (now - Date.parse(outbox.created_at) > 24 * 60 * 60 * 1000) return 'Notification expired';
  return null;
}
export function retryDelay(attempt: number) { return Math.min(3600000, 30000 * 2 ** Math.max(0, attempt - 1)); }
