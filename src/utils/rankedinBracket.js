export function rankedinBracketName(section, index) {
    if (section.BaseType === 'RoundRobin') return section.RoundRobin?.Name || `Group ${index + 1}`;
    const bracket = section.Elimination;
    if (!bracket) return section.name || `Draw section ${index + 1}`;
    const first = Number(bracket.PlacesStartPos);
    const last = Number(bracket.PlacesEndPos);
    if (first === 3 && last === 4) return '3rd place playoff';
    if (first > 1 && last >= first) return first === last ? `Place ${first}` : `Places ${first}–${last}`;
    return bracket.IsQualification ? 'Qualifying draw' : bracket.Consolation ? 'Consolation draw' : 'Main draw';
}

export function rankedinEliminationCells(bracket) {
    const cells = bracket?.DrawCells;
    if (Array.isArray(cells) && cells.length) return cells;
    return Array.isArray(bracket?.DrawData) ? bracket.DrawData.flat() : [];
}

function hasScore(result) {
    return result?.HasScore === true || (result?.Score?.FirstParticipantScore != null && result?.Score?.SecondParticipantScore != null);
}

export function rankedinBracketOutcome(cell, matchesById) {
    const match = cell.MatchCell || cell;
    const own = [match.MatchResults, match.MatchViewModel, match].find(hasScore);
    const external = match.MatchId && matchesById.get(String(match.MatchId));
    const result = own || (hasScore(external?.MatchResult) ? external.MatchResult : undefined);
    if (!result) return { played: false };

    const first = cell.ChallengerParticipant || match.ChallengerParticipant;
    const second = cell.ChallengedParticipant || match.ChallengedParticipant;
    const includes = (team, id) => id && String(id) !== '0' && [team?.Id, team?.EventParticipantId].some(value => value != null && String(value) === String(id));
    const winnerId = result.WinnerParticipantId || result.Score?.WinnerParticipantId || match.WinnerParticipantId;
    if (includes(first, winnerId)) return { played: true, firstWon: true };
    if (includes(second, winnerId)) return { played: true, firstWon: false };

    const firstWon = result.IsFirstParticipantWinner ?? result.Score?.IsFirstParticipantWinner;
    if (typeof firstWon !== 'boolean') return { played: true };
    if (own) return { played: true, firstWon };
    const challenger = external.Challenger?.EventParticipantId || external.Challenger?.Id;
    if (includes(first, challenger)) return { played: true, firstWon };
    if (includes(second, challenger)) return { played: true, firstWon: !firstWon };
    return { played: true };
}
