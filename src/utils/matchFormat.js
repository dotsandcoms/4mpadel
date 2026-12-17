export const ROUND_FORMATS = {
    first_to_3: { setsToWin: 1, gamesToWin: 3, label: 'Best of 5 games (first to 3)' },
    first_to_4: { setsToWin: 1, gamesToWin: 4, label: 'First to 4 games' },
    one_set: { setsToWin: 1, label: 'One full set' },
    best_of_3: { setsToWin: 2, label: 'Best of 3 sets' },
};

// A timed round robin uses one pair of game totals for the entire match.
// Keep this out of the options for knockout and placement rounds.
export const TIMED_GAMES = { setsToWin: 1, timedGames: true, minutes: 30, label: 'Timed games (30 minutes)' };
export const isTimedRoundRobin = draw => draw?.format === 'group_only'
    && (draw.scoring_rules ?? draw).match_format?.group === 'timed_games_30';

const knockoutDefaults = { r3: 'first_to_4', r2: 'one_set', r1: 'one_set' };
const groupDefaults = { group: 'first_to_3', ...knockoutDefaults };
const hasKnockout = format => format === 'group_knockout' || format === 'knockout';

// A published draw may still carry the original preset. Expand it for display
// and editing without rewriting any saved scores or locked draw settings.
export function roundFormats(config) {
    if (config.format === 'group_knockout' && config.match_format === 'invitational') return groupDefaults;
    if (config.format !== 'group_only' && !hasKnockout(config.format)) return null;
    return config.match_format && !Array.isArray(config.match_format) && typeof config.match_format === 'object' ? config.match_format : null;
}

export function matchFormatValue(config) {
    const rounds = roundFormats(config);
    if (rounds) return config.format === 'group_only' ? rounds.group : 'by_round';
    return Number(config.sets_to_win) === 1 ? 'one_set' : 'best_of_3';
}

export function matchFormatLabel(config) {
    if (isTimedRoundRobin(config)) return TIMED_GAMES.label;
    const value = matchFormatValue(config);
    return value === 'by_round' ? 'Custom by round' : ROUND_FORMATS[value]?.label;
}

export function selectMatchFormat(config, value) {
    const { match_format: _previous, ...standard } = config;
    if (value === 'one_set' || value === 'best_of_3') {
        return { ...standard, sets_to_win: ROUND_FORMATS[value].setsToWin };
    }
    const base = { ...standard, sets_to_win: 1, match_tiebreak: false };
    if (config.format === 'group_only' && value === 'timed_games_30') {
        return { ...base, groups: 1, match_format: { group: value } };
    }
    if (value === 'by_round' && hasKnockout(config.format)) {
        return { ...base, match_format: { ...(config.format === 'group_knockout' ? groupDefaults : knockoutDefaults) } };
    }
    if (config.format === 'group_only' && ROUND_FORMATS[value]?.gamesToWin) {
        return { ...base, match_format: { group: value } };
    }
    return config;
}

export function changeCompetitionFormat(config, format) {
    const next = { ...config, format };
    if (!config.match_format || format === config.format) return next;
    if (isTimedRoundRobin(config)) return selectMatchFormat(next, 'one_set');
    const previous = roundFormats(config);
    if (previous && config.format === 'group_only' && format === 'group_knockout') {
        return { ...next, match_format: { ...knockoutDefaults, group: previous.group } };
    }
    if (previous && hasKnockout(format) && hasKnockout(config.format)) {
        const { group, ...knockout } = previous;
        return { ...next, match_format: format === 'knockout' ? knockout : { group: group || 'first_to_3', ...knockout } };
    }
    return selectMatchFormat(next, format === 'group_only' && previous?.group ? previous.group : 'one_set');
}

// Round codes count back from the final, independently of the bracket size.
export function roundFields(config, bracketSize) {
    const fields = [];
    if (config.format === 'group_knockout') fields.push(['group', 'Group stage']);
    for (let round = Math.min(16, Math.ceil(Math.log2(bracketSize))); round >= 4; round--) {
        fields.push(['r' + round, 'Round of ' + 2 ** round]);
    }
    fields.push(['r3', 'Quarterfinals'], ['r2', 'Semifinals'], ['r1', 'Final']);
    if (['all', 'custom'].includes(config.plate_mode) || Array.isArray(config.plate_mode)
        || ['top4', 'top8'].includes(config.playoff_mode)) fields.push(['placement', 'Placement matches']);
    return fields;
}

export function matchScoring(draw, match) {
    if (isTimedRoundRobin(draw) && match.stage === 'group') return { ...TIMED_GAMES, matchTiebreak: false };
    const rules = draw?.scoring_rules;
    const rounds = draw?.draw_kind === 'main' && roundFormats({ format: draw.format, match_format: rules?.match_format });
    if (rounds) {
        const key = match.stage === 'knockout' ? match.round_code : match.stage;
        const format = ROUND_FORMATS[rounds[key]] || ROUND_FORMATS.one_set;
        return { ...format, matchTiebreak: false };
    }
    const setsToWin = Number(rules?.sets_to_win ?? 2);
    return { setsToWin, matchTiebreak: Boolean(rules?.match_tiebreak),
        label: setsToWin === 1 ? 'One set' : `Best of ${setsToWin * 2 - 1} sets` };
}
