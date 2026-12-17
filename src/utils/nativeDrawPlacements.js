const resolvedStatuses = new Set(['completed', 'walkover', 'retired']);

const ordinal = place => {
    const suffix = place % 100 >= 11 && place % 100 <= 13 ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' }[place % 10] || 'th');
    return `${place}${suffix}`;
};

function placementDetails(low, high, tierCode, legacy) {
    // Keep existing placement labels for event-specific overrides and receipts.
    const placement = low === high ? ordinal(low)
        : low === 9 && high === 16 && tierCode !== 'major' ? 'R16'
        : low === 17 && high === 32 ? 'R32'
        : `${ordinal(low)}–${ordinal(high)}`;
    let roundCode = null;
    if (low === high && low === 1) roundCode = 'winner';
    else if (low === high && low === 2) roundCode = 'finalist';
    else if (!legacy && low === high && low >= 3 && low <= 16) roundCode = `playoff_${low}`;
    // Only an exact finish earns a playoff allocation. A shared place keeps
    // the points for the round reached, even in a partially played back draw.
    else if (low >= 3 && high <= 4) roundCode = 'semifinal';
    else if (low >= 5 && high <= 8) roundCode = 'quarterfinal';
    else if (low >= 9 && high <= 16) roundCode = 'r16';
    else if (low >= 17 && high <= 32) roundCode = 'r32';
    if (legacy && tierCode === 'major') {
        if (roundCode === 'quarterfinal') roundCode = 'quarterfinal_5_8';
        else if (roundCode === 'r32') roundCode = 'r32_17';
        else if (roundCode === 'r16') {
            if (low === high && low <= 10) roundCode = `r16_${low}`;
            else if (low >= 11 && high <= 12) roundCode = 'r16_11_12';
            else if (low >= 13) roundCode = 'r16_13_16';
            else roundCode = null;
        }
    }
    return { placement, roundCode, ...(!roundCode ? { requiresManualPlacement: true, note: 'The recorded placement does not identify a configured points band. Review the official placement.' } : {}) };
}

/**
 * Converts a completed knockout draw into review-only finishing proposals.
 * It intentionally does not award or change any player points.
 */
export const deriveKnockoutPlacementProposals = ({ entries = [], matches = [], tierCode = null, legacy = false }) => {
    const finish = (low, high) => placementDetails(low, high, tierCode, legacy);
    const knockoutMatches = matches.filter((match) => match.stage === 'knockout');
    const finalRound = Math.max(0, ...knockoutMatches.map((match) => Number(match.round_number) || 0));
    if (!finalRound) return [];

    const proposalByEntryId = new Map();
    const precision = new Map();
    const addProposal = (entryId, details, span) => {
        if (!entryId || (precision.has(entryId) && precision.get(entryId) <= span)) return;
        proposalByEntryId.set(entryId, { entry_id: entryId, ...details });
        precision.set(entryId, span);
    };

    knockoutMatches.forEach((match) => {
        if (!resolvedStatuses.has(match.status)) return;
        const roundsFromFinal = finalRound - (Number(match.round_number) || 0);
        const winnerId = match.winner_entry_id || match.winner?.id || null;
        const loserId = match.loser_entry_id || null;

        if (roundsFromFinal === 0) addProposal(winnerId, finish(1, 1), 0);
        const width = 2 ** roundsFromFinal;
        if (loserId) addProposal(loserId, width >= 32
            ? { placement: 'Placement not configured', roundCode: null, requiresManualPlacement: true,
                note: 'This bracket round does not have a configured ranking-points outcome.' }
            : finish(width + 1, width * 2), width - 1);
    });

    // Follow every placement range, including Silver and Bronze. Losing in the
    // 9–16 semifinals establishes 11–12; its final establishes 9 and 10. A later
    // finishing match can narrow a band, but never replace an exact placement
    // with a wider band if rows are loaded in a different order.
    matches.filter(match => match.stage === 'placement' && resolvedStatuses.has(match.status))
        .forEach(match => {
            const range = match.round_code === '3_4' ? [null, '3', '4', '1'] : /^places_(\d+)_(\d+)_r(\d+)$/.exec(match.round_code || '');
            if (!range) return;
            const [, lowValue, highValue, roundValue] = range;
            const low = Number(lowValue), high = Number(highValue), round = Number(roundValue);
            const width = high - low + 1, finalRound = Math.log2(width);
            if (low < 3 || !Number.isInteger(finalRound) || round < 1 || round > finalRound) return;
            const winnerId = match.winner_entry_id || match.winner?.id || null;
            const loserId = match.loser_entry_id || null;
            if (round === finalRound) addProposal(winnerId, finish(low, low), 0);
            const loserLow = low + width / 2 ** round;
            const loserHigh = low + width / 2 ** (round - 1) - 1;
            addProposal(loserId, finish(loserLow, loserHigh), loserHigh - loserLow);
        });

    return entries
        .filter((entry) => proposalByEntryId.has(entry.id))
        .map((entry) => ({ ...proposalByEntryId.get(entry.id), entry }))
        .sort((a, b) => {
            const order = item => Number(/\d+/.exec(item.placement)?.[0]) || 99;
            return order(a) - order(b) || String(a.entry?.team_name || '').localeCompare(String(b.entry?.team_name || ''));
        });
};
