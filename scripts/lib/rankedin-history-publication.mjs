import { rankedinWinnersFromStandings } from '../../src/utils/rankedinTournamentResults.js';
import { done, fingerprint, label, numericId, playerId, record, SourceIssue } from './rankedin-history-source.mjs';
import { captureTournamentRoster } from './rankedin-history-roster.mjs';

const incomplete = () => new SourceIssue('historical_publication_incomplete');
const unpublished = () => new SourceIssue('historical_publication_unavailable', { permanent: true });
const object = value => value && typeof value === 'object' && !Array.isArray(value);
const sapaRankingId = '15809';

function list(value, envelope) {
    if (!Array.isArray(value) || envelope?.HasMore === true || envelope?.hasMore === true
        || Number(envelope?.TotalCount ?? envelope?.totalCount) > value.length) throw incomplete();
    return value;
}

function requiredId(value) {
    const id = numericId(value);
    if (!id) throw incomplete();
    return id;
}

function requiredIndex(value) {
    const index = /^\d+$/.test(String(value)) ? Number(value) : -1;
    if (!Number.isSafeInteger(index) || index < 0) throw incomplete();
    return index;
}

function fields(source, names) {
    const result = {};
    for (const name of names.split(' ')) {
        const value = source?.[name];
        if (typeof value === 'string' || typeof value === 'boolean' || Number.isFinite(value)) result[name] = value;
    }
    return result;
}

function person(source) {
    const result = fields(source, 'Name CountryShort RatingBegin');
    const id = playerId(source.RankedinId) ?? playerId(source.PlayerUrl?.match?.(/\/player\/(R\d{9})(?=[/?#]|$)/i)?.[1]);
    if (id) result.RankedinId = id;
    return result;
}

function participant(source) {
    const result = fields(source, 'Id EventParticipantId Player1Id Player2Id Name Player2Name Seed');
    for (const key of ['FirstPlayer', 'SecondPlayer']) {
        if (object(source[key])) result[key] = person(source[key]);
    }
    if (Array.isArray(source.Players)) result.Players = source.Players.filter(object).map(person);
    return result;
}

function score(source) {
    if (!object(source)) return undefined;
    const result = fields(source, 'WinnerParticipantId IsFirstParticipantWinner');
    const pairs = 'FirstParticipantScore SecondParticipantScore';
    const usable = value => [value?.FirstParticipantScore, value?.SecondParticipantScore]
        .every(points => Number.isSafeInteger(points) && points >= 0);
    if (usable(source)) Object.assign(result, fields(source, pairs));
    const sets = source.DetailedScoring == null ? [] : list(source.DetailedScoring).map(set => {
        if (!usable(set)) throw incomplete();
        return fields(set, pairs);
    });
    if (sets.length) result.DetailedScoring = sets;
    return usable(result) || sets.length ? result : undefined;
}

function matchResult(source) {
    if (source.ShowResult === false) return {};
    const result = fields(source, 'IsPlayed HasScore HasCancellation WinnerParticipantId IsFirstParticipantWinner');
    const publicScore = score(source.Score);
    if (publicScore) result.Score = publicScore;
    else delete result.HasScore;
    return result;
}

function cell(source, inherited = {}) {
    if (source == null) return null;
    if (!object(source)) throw incomplete();
    const hideSchedule = inherited.hideSchedule || source.ShouldShowSchedule === false || source.ShowDate === false;
    const hideResult = inherited.hideResult || source.ShowResult === false || source.MatchCell?.ShowResult === false;
    const result = fields(source, 'MatchId Round MatchOrder ShouldShowSchedule ShowDate');
    if (!hideSchedule) {
        Object.assign(result, fields(source, 'Date Court CourtName'));
    }
    for (const key of ['ParticipantCell', 'ChallengerParticipant', 'ChallengedParticipant']) {
        if (object(source[key])) result[key] = participant(source[key]);
    }
    if (object(source.MatchCell)) result.MatchCell = cell(source.MatchCell, { hideSchedule, hideResult });
    if (!hideResult) {
        for (const key of ['MatchViewModel', 'MatchResults']) {
            if (object(source[key])) result[key] = matchResult(source[key]);
        }
        const publicScore = score(source.Score);
        if (publicScore) {
            result.Score = publicScore;
            Object.assign(result, fields(source, 'HasScore'));
        }
        Object.assign(result, fields(source, 'WinnerParticipantId'));
    }
    return result;
}

function grid(value) {
    return list(value).map(row => list(row).map(entry => cell(entry)));
}

function bracket(source) {
    if (source?.BaseType === 'Elimination' && object(source.Elimination)) {
        const draw = source.Elimination;
        const safe = fields(draw, 'Name PlacesStartPos PlacesEndPos IsQualification');
        if (draw.DrawData != null) safe.DrawData = grid(draw.DrawData);
        if (draw.DrawCells != null) safe.DrawCells = list(draw.DrawCells).map(entry => cell(entry));
        const cells = [...(safe.DrawData?.flat() ?? []), ...(safe.DrawCells ?? [])];
        if (!cells.some(entry => numericId(entry?.MatchCell?.MatchId ?? entry?.MatchId))) throw incomplete();
        return { BaseType: source.BaseType, Elimination: safe };
    }
    if (source?.BaseType === 'RoundRobin' && object(source.RoundRobin)) {
        const group = source.RoundRobin;
        const Pool = grid(group.Pool);
        if (!Pool.flat().some(entry => numericId(entry?.MatchCell?.MatchId))) throw incomplete();
        const Standings = list(group.Standings).map(row => {
            if (!object(row) || !numericId(row.ParticipantId) && !label(row.ParticipantName) && !label(row.DoublesPlayer1Model?.Name)) throw incomplete();
            const projected = fields(row, 'ParticipantId ParticipantName Standing Played Wins Losses MatchPoints');
            for (const key of ['DoublesPlayer1Model', 'DoublesPlayer2Model']) {
                if (object(row[key])) projected[key] = person(row[key]);
            }
            return projected;
        });
        return { BaseType: source.BaseType, RoundRobin: { ...fields(group, 'Name'), Pool, Standings } };
    }
    throw incomplete();
}

function publicationClasses(payload) {
    const seenClasses = new Set();
    const seenDraws = new Set();
    const classes = list(payload).map(item => {
        const Id = requiredId(item?.Id);
        const Name = label(item?.Name);
        if (!Name || typeof item.IsPublished !== 'boolean' || seenClasses.has(Id)) throw incomplete();
        seenClasses.add(Id);
        if (!item.IsPublished) return { Id, Name, IsPublished: false, TournamentDraws: [] };
        const TournamentDraws = list(item.TournamentDraws).map(draw => {
            const drawId = requiredId(draw?.Id);
            const Stage = requiredIndex(draw?.Stage);
            const Strength = requiredIndex(draw?.Strength);
            const key = `${Id}:${Stage}:${Strength}`;
            if (seenDraws.has(key)) throw incomplete();
            seenDraws.add(key);
            return { Id: drawId, ...fields(draw, 'Name'), Stage, Strength };
        });
        if (!TournamentDraws.length) throw incomplete();
        return { Id, Name, IsPublished: true, TournamentDraws };
    });
    if (!classes.length) throw incomplete();
    if (!seenDraws.size) throw unpublished();
    return classes;
}

function exactResponse(value, eventId, classId) {
    if (!object(value) || (value.TournamentId != null && numericId(value.TournamentId) !== eventId)
        || (classId && value.TournamentClassId != null && numericId(value.TournamentClassId) !== classId)) throw incomplete();
}

function publicationMatches(payload, classes, eventId) {
    exactResponse(payload, eventId);
    if (payload.AreMatchesPublished !== true) throw unpublished();
    const rows = list(payload.Matches, payload);
    const seen = new Set();
    const matches = [];
    for (const row of rows) {
        exactResponse(row, eventId);
        const possible = classes.filter(item => row.TournamentClassId != null
            ? item.Id === numericId(row.TournamentClassId) : item.Name === label(row.TournamentClassName));
        if (possible.length !== 1) throw incomplete();
        const division = possible[0];
        if (!division.IsPublished || row.ShowResult === false) continue;
        const result = object(row.MatchResult) ? matchResult(row.MatchResult) : {};
        const cancellation = row.Cancellation != null && row.Cancellation !== false || result.HasCancellation === true;
        const awarded = !result.IsPlayed && (typeof result.IsFirstParticipantWinner === 'boolean' || numericId(result.WinnerParticipantId));
        if (!result.IsPlayed && !awarded && !cancellation) continue;
        if (result.IsPlayed && !result.Score && !cancellation) throw incomplete();
        const Id = requiredId(row.Id);
        if (seen.has(Id)) throw incomplete();
        seen.add(Id);
        const projected = { Id, TournamentClassId: division.Id, TournamentClassName: division.Name,
            ...fields(row, 'Date Court Draw TournamentDrawName'), MatchResult: result };
        if (cancellation) projected.Cancellation = true;
        for (const key of ['Challenger', 'Challenged']) {
            if (object(row[key])) projected[key] = participant(row[key]);
        }
        matches.push(projected);
    }
    if (classes.some(item => item.IsPublished && !matches.some(match => match.TournamentClassId === item.Id))) throw incomplete();
    return matches;
}

function nonnegative(value) {
    if (typeof value !== 'number' && !label(value)) return null;
    const number = Number(value);
    return Number.isFinite(number) && number >= 0 ? number : null;
}

function officialPointsRows(rows) {
    return rows.flatMap(row => {
        const award = row.RankingPoint;
        const points = nonnegative(award?.Points);
        const players = [row.Player1Name, row.Player2Name].map(label).filter(name => name && !/^(bye|tbd|pending)$/i.test(name));
        const standing = nonnegative(row.Standing);
        if (numericId(award?.RankingId) !== sapaRankingId || award?.IsActive !== true || points === null
            || !players.length || !Number.isSafeInteger(standing) || standing < 1) return [];
        const through = nonnegative(row.StandingRangeTo);
        const position = Number.isSafeInteger(through) && through > standing ? `${standing}-${through}` : String(standing);
        return [{ position, players, points }];
    });
}

async function captureClassResults(source, eventId, standings, classes) {
    const divisions = list(standings.Classes).map(item => requiredId(item?.Id));
    if (new Set(divisions).size !== divisions.length || classes.some(item => !divisions.includes(item.Id))) throw incomplete();
    const rankingIds = Array.isArray(standings.Rankings) ? standings.Rankings.map(item => numericId(item?.Id)) : null;
    const hasSapa = rankingIds?.includes(sapaRankingId);
    const rankingId = hasSapa ? sapaRankingId : rankingIds?.[0] ?? '0';
    const winners = [];
    const pointsDivisions = [];
    for (const division of classes) {
        const result = await source.get('tournament/GetResultsAsync', {
            tournamentId: eventId, classId: division.Id, rankingId, language: 'en',
        });
        exactResponse(result, eventId, division.Id);
        if (result.IsPublished === false || result.IsFinished === false
            || (result.ClassId != null && numericId(result.ClassId) !== division.Id)) throw incomplete();
        const rows = list(result.Data, result);
        const participants = rows.map(row => requiredId(row?.EventParticipantId));
        if (new Set(participants).size !== participants.length) throw incomplete();
        const winner = rankedinWinnersFromStandings(standings, division, { Data: rows });
        if (!winner) throw incomplete();
        winners.push({ ...winner, classId: division.Id });
        if (hasSapa) {
            const points = officialPointsRows(rows);
            if (points.length) pointsDivisions.push({ name: division.Name, rows: points });
        }
    }
    // The archive merge strips nulls and can retain old fields. The status is authoritative.
    if (hasSapa && pointsDivisions.length === classes.length) {
        return { winners, pointsStatus: 'verified', points: { rankingId: Number(sapaRankingId), divisions: pointsDivisions } };
    }
    if (!hasSapa && rankingIds?.every(Boolean)) return { winners, pointsStatus: 'no-sapa', points: null };
    return { winners, pointsStatus: 'unverified' };
}

export async function captureTournamentPublication(task, source) {
    const providerId = requiredId(task.args.event_id);
    const eventKey = `tournament:${providerId}`;
    const standings = await source.get('tournament/GetStandingsAsync', { id: providerId });
    if (numericId(standings?.TournamentId) !== providerId) throw incomplete();
    if (standings.IsFinished !== true) throw unpublished();
    const readClasses = async () => publicationClasses(await source.get('tournament/GetClassesAndDrawNamesAsync/', { tournamentId: providerId }));
    const allClasses = await readClasses();
    const classes = allClasses.filter(item => item.IsPublished);
    const draws = [];
    for (const division of classes) {
        for (const draw of division.TournamentDraws) {
            const payload = await source.get('tournament/GetDrawsForStageAndStrengthAsync', {
                tournamentClassId: division.Id, drawStrength: draw.Strength, drawStage: draw.Stage, isReadonly: true, language: 'en',
            });
            const sections = list(payload).map(bracket);
            if (!sections.length) throw incomplete();
            draws.push({ classId: division.Id, stage: draw.Stage, strength: draw.Strength, payload: sections });
        }
    }
    const classResults = await captureClassResults(source, providerId, standings, classes);
    const matches = publicationMatches(await source.get('tournament/GetMatchesSectionAsync', {
        Id: providerId, LanguageCode: 'en', IsReadonly: true,
    }), allClasses, providerId);
    const roster = await captureTournamentRoster(source, providerId, classes);
    if (fingerprint(await readClasses()) !== fingerprint(allClasses)) throw incomplete();
    return done([record('event', `published-tournament:${providerId}`, {
        version: 1, providerId, capturedAt: new Date().toISOString(), classes, matches, draws, ...classResults, ...roster,
    }, eventKey)], [], 30);
}
