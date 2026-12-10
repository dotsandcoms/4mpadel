export { generateAmericano, validateAmericanoScore, americanoStandings } from '../../mobile/src/lib/americano-core.js';

/** Individual Americano: fixed partner rotation, fixed-total rally scoring. */
export function americanoPlayers(registrations) {
    const players = new Map();
    for (const row of registrations) {
        if (String(row.status || '').toLowerCase() === 'withdrawn' || (String(row.payment_status || '').toLowerCase() !== 'paid' && !row.draw_exception?.trim())) continue;
        // Every player needs their own paid registration. Never infer an entrant
        // from an optional partner name (which may be unpaid or ambiguous).
        const key = row.player_id ? `player:${row.player_id}` : String(row.email || row.id).trim().toLowerCase();
        if (!players.has(key)) players.set(key, { id: String(row.id), name: row.full_name || `Player ${players.size + 1}` });
    }
    return [...players.values()];
}

/** Schedule complete waves; all players finish a round before the next starts. */
export function scheduleAmericano(state, playDays, existingMatches = [], { minutes = 15, restMinutes = 5 } = {}) {
    if (!Number.isInteger(minutes) || minutes < 1 || !Number.isInteger(restMinutes) || restMinutes < 0) throw new Error('Use whole minutes for match duration and rest.');
    const days = playDays.filter(d => d.is_active && Number(d.courts_count) >= state.courts)
        .map(d => ({start: Date.parse(`${d.play_date}T${d.start_time}`), end: Date.parse(`${d.play_date}T${d.end_time}`)}))
        .filter(d => Number.isFinite(d.start) && d.end > d.start).sort((a,b) => a.start - b.start);
    const reservations = existingMatches.filter(m => m.status !== 'cancelled' && m.scheduled_start).map(m => ({ court: m.court_name, start: Date.parse(m.scheduled_start), end: m.scheduled_end ? Date.parse(m.scheduled_end) : Date.parse(m.scheduled_start) + minutes * 60000 }));
    // Preserve the played portion of the rotation, including partially scored waves.
    const waveOrder = m => (m.round - 1) * Math.max(1, ...state.fixtures.map(m=>m.wave)) + m.wave;
    const lastPlayedWave = Math.max(0, ...state.fixtures.filter(m => m.score).map(waveOrder));
    let cursor = days[0]?.start;
    const fixtures = [];
    for (let round = 1; round <= state.rounds; round++) {
        for (let wave = 1; wave <= Math.max(1, ...state.fixtures.map(m=>m.wave)); wave++) {
            const matches = state.fixtures.filter(m => m.round === round && m.wave === wave);
            if (matches.length && waveOrder(matches[0]) <= lastPlayedWave) {
                if (matches.some(m => !Number.isFinite(Date.parse(m.scheduled_start)) || !Number.isFinite(Date.parse(m.scheduled_end)))) {
                    throw new Error('Played rounds need recorded court times before the remaining rounds can be scheduled.');
                }
                fixtures.push(...matches);
                cursor = Math.max(cursor || 0, ...matches.map(m => Date.parse(m.scheduled_end)));
                continue;
            }
            let slot;
            for (const day of days) {
                let start = Math.max(day.start, cursor);
                while (start + minutes * 60000 <= day.end) {
                    const end = start + minutes * 60000;
                    const conflicts = reservations.filter(r => matches.some(m => `Court ${m.court}` === r.court) && r.start < end && r.end > start);
                    if (!conflicts.length) { slot = {start,end}; break; }
                    start = Math.max(...conflicts.map(r => r.end));
                }
                if (slot) break;
            }
            if (!slot) throw new Error('Not enough court time for every Americano round. Add play time or reduce rounds.');
            matches.forEach(m => fixtures.push({...m, scheduled_start:new Date(slot.start).toISOString(), scheduled_end:new Date(slot.end).toISOString()}));
            cursor = slot.end;
        }
        cursor += restMinutes * 60000;
    }
    return {...state, fixtures};
}
