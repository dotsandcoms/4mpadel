import { readAll } from './playersData.js';
import { resolveRegistrationLicenseCategory } from '../../utils/registrationLicense.js';
import { registrationCountsAsPaid, registrationIsCompedEntry } from '../../utils/paymentRegistrationMatch.admin.js';
import { eventLicenseCategory } from './eventLicenseData.js';

export async function readEventProfiles(client, emails, signal) {
  const rows = [];
  const unique = [...new Set(emails.filter(Boolean).map(email => String(email).trim().toLowerCase()))];
  for (let i = 0; i < unique.length; i += 40) {
    const filter = unique.slice(i, i + 40).map(email => `email.ilike."${email.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`).join(',');
    rows.push(...await readAll(() => client.from('players').select('id,name,email,contact_number,image_url,home_club,rank_label,license_type,paid_registration,points,rankings,preferred_ranking,active_ranking_label,category,gender,created_at,temporary_licenses(id,event_id,revoked_at)').or(filter).order('id'), signal));
  }
  return rows;
}

// At-a-glance fee snapshot for the imported participant workspace.
export function eventSnapshot(event, registrations, participants, players, payments) {
  const result = { entries: 0, paid: 0, comped: 0, billed: 0, collected: 0, outstanding: 0, full: 0, temp: 0, none: 0 };
  const counted = new Set();
  if (event.is_manual) {
    const byEmail = new Map(players.map(player => [String(player.email || '').trim().toLowerCase(), player]));
    registrations.filter(row => String(row.event_id) === String(event.id) && String(row.status).toLowerCase() !== 'withdrawn').forEach(row => {
      result.entries++;
      const comped = registrationIsCompedEntry(row, payments);
      const fee = Number(row.tournament_divisions?.entry_fee || 0);
      if (comped) result.comped++;
      else { result.billed += fee; if (registrationCountsAsPaid(row)) { result.paid++; result.collected += fee; } }
      const email = String(row.email || '').trim().toLowerCase();
      if (email && !counted.has(email)) { counted.add(email); result[resolveRegistrationLicenseCategory(email, event.id, byEmail.get(email), payments)]++; }
    });
  } else {
    const byId = new Map(players.map(player => [String(player.id), player]));
    participants.filter(row => String(row.event_id) === String(event.id)).forEach(row => {
      result.entries++;
      const fee = Number(event.category_fees?.[row.class_name] || event.entry_fee || 0);
      result.billed += fee;
      if (row.is_paid) { result.paid++; result.collected += fee; }
      const key = row.profile_id || String(row.full_name || '').trim().toLowerCase();
      if (key && !counted.has(key)) {
        counted.add(key);
        const player = byId.get(String(row.profile_id));
        const type = eventLicenseCategory(player, event.id) || (player?.license_type === 'full' ? 'full' : player?.temporary_licenses?.some(license => !license.revoked_at && String(license.event_id) === String(event.id)) ? 'temp' : 'none');
        result[type]++;
      }
    });
  }
  result.outstanding = result.billed - result.collected;
  return result;
}
