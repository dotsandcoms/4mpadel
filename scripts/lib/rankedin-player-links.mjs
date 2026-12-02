import { playerId } from './rankedin-history-source.mjs';

export function normalizeRankedinPlayerId(value) {
    return typeof value === 'string' ? playerId(value.trim()) : undefined;
}

export function rankedinProfilePlayerId(value) {
    if (!value) return undefined;
    try {
        const url = new URL(value, 'https://www.rankedin.com');
        if (url.protocol !== 'https:' || !['rankedin.com', 'www.rankedin.com'].includes(url.hostname)
            || url.username || url.password || url.port) return undefined;
        return playerId(url.pathname.match(/\/player\/(R[0-9]{9})(?:\/|$)/i)?.[1]);
    } catch {
        return undefined;
    }
}

export function rankedinLeaderboardPlayerId(row) {
    const declared = normalizeRankedinPlayerId(row.RankedinId);
    const fromUrl = rankedinProfilePlayerId(row.ParticipantUrl);
    if (declared && fromUrl && declared !== fromUrl) return undefined;
    return declared ?? fromUrl;
}

export function rankedinProfileUrl(id, savedUrl) {
    if (savedUrl && rankedinProfilePlayerId(savedUrl) === id) {
        const url = new URL(savedUrl, 'https://www.rankedin.com');
        const profilePath = url.pathname.match(/^\/en\/player\/R[0-9]{9}(?:\/[^/]+)?/i)?.[0];
        if (profilePath) return new URL(profilePath, 'https://www.rankedin.com').href;
    }
    return `https://www.rankedin.com/en/player/${id}`;
}

export function uniqueRankedinPlayerLinks(rows) {
    const players = new Map();
    const shared = new Set();
    let invalid = 0;
    for (const row of rows) {
        const id = normalizeRankedinPlayerId(row.rankedin_id);
        if (!id) {
            invalid++;
            continue;
        }
        if (shared.has(id)) continue;
        if (players.has(id)) {
            players.delete(id);
            shared.add(id);
            continue;
        }
        players.set(id, { ...row, rankedinPlayerId: id });
    }
    return { players, shared, invalid };
}

export async function loadUniqueRankedinPlayers(supabase, columns = '') {
    const rows = [];
    const pageSize = 500;
    const fields = columns ? `id,name,rankedin_id,${columns}` : 'id,name,rankedin_id';
    for (let offset = 0; ; offset += pageSize) {
        const { data, error } = await supabase.from('players').select(fields)
            .eq('approved', true)
            .eq('account_type', 'player')
            .not('rankedin_id', 'is', null)
            .order('id')
            .range(offset, offset + pageSize - 1);
        if (error) throw error;
        rows.push(...data);
        if (data.length < pageSize) break;
    }
    const { players, shared, invalid } = uniqueRankedinPlayerLinks(rows);
    console.log(`Rankedin links: ${players.size} unique, ${shared.size} shared IDs skipped, ${invalid} invalid IDs skipped.`);
    return players;
}

export function updateLinkedRankedinPlayer(supabase, player, patch) {
    return supabase.from('players').update(patch).eq('id', player.id)
        .eq('rankedin_id', player.rankedin_id).eq('approved', true).eq('account_type', 'player')
        .select('id').maybeSingle();
}
