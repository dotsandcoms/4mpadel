export const INVITATIONAL = 'invitational';

export const invitationalRounds = {
    group: { gamesToWin: 3, label: 'Best of 5 games (first to 3)' },
    quarterfinal: { gamesToWin: 4, label: 'First to 4 games' },
    fullSet: { label: 'One full set' },
};

export function selectMatchFormat(config, value) {
    if (value === INVITATIONAL) {
        if (config.format !== 'group_knockout') return config;
        return { ...config, match_format: INVITATIONAL, sets_to_win: 1, match_tiebreak: false };
    }
    const { match_format: _preset, ...standard } = config;
    return { ...standard, sets_to_win: Number(value) };
}

// Knockout codes count back from the final (r1), independent of bracket size.
export function matchScoring(draw, match) {
    const rules = draw?.scoring_rules;
    if (draw?.draw_kind === 'main' && draw.format === 'group_knockout' && rules?.match_format === INVITATIONAL) {
        const round = match.stage === 'group' ? invitationalRounds.group
            : match.stage === 'knockout' && match.round_code === 'r3' ? invitationalRounds.quarterfinal
                : invitationalRounds.fullSet;
        return { setsToWin: 1, matchTiebreak: false, ...round };
    }
    const setsToWin = Number(rules?.sets_to_win ?? 2);
    return { setsToWin, matchTiebreak: Boolean(rules?.match_tiebreak),
        label: setsToWin === 1 ? 'One set' : `Best of ${setsToWin * 2 - 1} sets` };
}
