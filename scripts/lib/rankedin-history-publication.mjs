import { rankedinWinnersFromStandings } from '../../src/utils/rankedinTournamentResults.js';
import { done, fingerprint, label, numericId, playerId, record, SourceIssue } from './rankedin-history-source.mjs';
import { captureTournamentRoster } from './rankedin-history-roster.mjs';

const incomplete = () => new SourceIssue('historical_publication_incomplete');
const unpublished = () => new SourceIssue('historical_publication_unavailable', { permanent: true });
const object = value => value && typeof value === 'object' && !Array.isArray(value);
const sapaRankingId = '15809';
// The source MatchTypeId/AgeGroup pairs for the two official Main standings.
const mainRankingScopes = { '3:82': 'men', '4:83': 'women' };
const exactNumericId = value => typeof value === 'number' && !Number.isSafeInteger(value) ? undefined : numericId(value);
const publicPlayerRoute = /^(?:https?:\/\/(?:www\.)?rankedin\.com)?\/(?:[a-z-]+\/)?player\/(R\d{9})(?=[/?#]|$)/i;
const hidden = row => row?.IsPublished === false || row?.IsVisible === false || row?.IsHidden === true
    || row?.IsPrivate === true || row?.ShowResult === false;
const unavailableAwards = { rankingAwardEvidenceStatus: 'unavailable' };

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
        const Id = exactNumericId(item?.Id);
        const Name = label(item?.Name);
        if (!Id || !Name || typeof item.IsPublished !== 'boolean' || seenClasses.has(Id)) throw incomplete();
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
    if (!object(value) || (value.TournamentId != null && exactNumericId(value.TournamentId) !== eventId)
        || (classId && value.TournamentClassId != null && exactNumericId(value.TournamentClassId) !== classId)) throw incomplete();
}

function bracketSchedules(draws) {
    const schedules = new Map();
    function check(cell, classId, withheld = false) {
        if (!cell) return;
        const hidden = withheld || cell.ShouldShowSchedule === false || cell.ShowDate === false;
        const matchId = exactNumericId(cell.MatchId);
        if (matchId) {
            const key = `${classId}:${matchId}`;
            const date = label(cell.Date);
            const court = label(cell.Court) ?? label(cell.CourtName);
            const known = schedules.get(key);
            if (hidden) schedules.set(key, null);
            else if (date && court && known !== null) {
                schedules.set(key, known && (known.Date !== date || known.Court !== court) ? null : { Date: date, Court: court });
            }
        }
        check(cell.MatchCell, classId, hidden);
    }
    for (const draw of draws) {
        for (const section of draw.payload) {
            const cells = section.BaseType === 'Elimination'
                ? [...(section.Elimination.DrawData?.flat() ?? []), ...(section.Elimination.DrawCells ?? [])]
                : section.RoundRobin.Pool.flat();
            for (const cell of cells) check(cell, draw.classId);
        }
    }
    return schedules;
}

function publicationMatches(payload, classes, eventId, schedules) {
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
            ...fields(row, 'Draw TournamentDrawName'), MatchResult: result };
        if (row.ShouldShowSchedule === false || row.ShowDate === false) {
            projected.ScheduleWithheld = true;
        } else {
            const date = label(row.Date);
            const court = label(row.Court);
            const bracket = schedules.get(`${division.Id}:${Id}`);
            const agrees = bracket && (!date || date === bracket.Date) && (!court || court === bracket.Court);
            const scheduledDate = date ?? (agrees ? bracket.Date : undefined);
            const scheduledCourt = court ?? (agrees ? bracket.Court : undefined);
            if (scheduledDate) projected.Date = scheduledDate;
            if (scheduledCourt) projected.Court = scheduledCourt;
        }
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
        if (hidden(row) || numericId(award?.RankingId) !== sapaRankingId || award?.IsActive !== true || points === null
            || !players.length || !Number.isSafeInteger(standing) || standing < 1) return [];
        const through = nonnegative(row.StandingRangeTo);
        const position = Number.isSafeInteger(through) && through > standing ? `${standing}-${through}` : String(standing);
        return [{ position, players, points }];
    });
}

function verifiedProfileId(explicit, path) {
    const fromField = playerId(explicit);
    const fromRoute = playerId(label(path)?.match(publicPlayerRoute)?.[1]);
    return fromField && fromRoute && fromField !== fromRoute ? false : fromField ?? fromRoute ?? null;
}

function providerIndex(value) {
    const id = exactNumericId(value);
    return id && Number.isSafeInteger(Number(id)) ? Number(id) : null;
}

function decimalKey(value) {
    const [base, power = '0'] = value.split('e');
    const [whole, fraction = ''] = base.split('.');
    const digits = (whole + fraction).replace(/^0+/, '');
    const significant = digits.replace(/0+$/, '');
    return significant ? `${significant}e${Number(power) - fraction.length + digits.length - significant.length}` : '0';
}

function awardPoints(value) {
    // Reject coercions such as booleans, empty strings, hexadecimal and arrays.
    const text = typeof value === 'string' ? value.trim() : null;
    if (text !== null && !/^\d+(?:\.\d+)?$/.test(text)) return null;
    const points = nonnegative(value);
    if (points === null || points > Number.MAX_SAFE_INTEGER) return null;
    return text === null || decimalKey(text) === decimalKey(String(points)) ? points : null;
}

function numericPair(ids) {
    return ids.every(Boolean) && ids[0] !== ids[1] ? [...ids].sort().join(':') : null;
}

function rosterPairs(rows, eventId, classId) {
    const pairs = new Map();
    for (const raw of rows ?? []) {
        const team = raw?.Participant ?? raw;
        if (!object(team)) return null;
        if ([raw, team].some(row => (row.TournamentId != null && exactNumericId(row.TournamentId) !== eventId)
            || (row.TournamentClassId != null && exactNumericId(row.TournamentClassId) !== classId)
            || (row.ClassId != null && exactNumericId(row.ClassId) !== classId))) return null;
        const sides = 'FirstPlayer' in team || 'SecondPlayer' in team
            ? [team.FirstPlayer, team.SecondPlayer] : team.Players;
        if (sides?.length !== 2) continue;
        const ids = sides.map(side => exactNumericId(side?.Id));
        const key = numericPair(ids);
        if (!key) continue;
        if (pairs.has(key)) return null;
        const players = {};
        for (const [index, side] of sides.entries()) {
            const id = verifiedProfileId(side?.RankedinId, side?.PlayerUrl);
            if (id === false) return null;
            players[ids[index]] = id;
        }
        const withheld = hidden(raw) || hidden(team) || sides.some(hidden) || team.HasCancelation === true
            || team.HasCancellation === true || Boolean(team.Cancelation ?? team.Cancellation);
        pairs.set(key, { players, withheld });
    }
    return pairs;
}

function evidenceRoster(response, eventId, classId) {
    if (response.HasNextPage === true || response.hasNextPage === true) return null;
    const { Participants, Teams } = response;
    const roster = rosterPairs(Teams?.length ? Teams : Participants ?? Teams, eventId, classId);
    if (!roster || !Participants?.length || !Teams?.length) return roster;
    const other = rosterPairs(Participants, eventId, classId);
    const ordered = pairs => [...pairs].sort(([a], [b]) => a.localeCompare(b))
        .map(([pair, data]) => [pair, data.withheld, Object.entries(data.players).sort(([a], [b]) => a.localeCompare(b))]);
    return other && fingerprint(ordered(roster)) === fingerprint(ordered(other)) ? roster : null;
}

function captureAwardDivision(division, result, rows, roster) {
    const total = result.TotalCount ?? result.totalCount;
    if (roster === null || hidden(result) || result.HasNextPage === true || result.hasNextPage === true
        || (total != null && String(total) !== String(rows.length))) return null;
    const awards = [];
    const seenProviderIds = new Set();
    const seenNumericIds = new Set();
    let doubles = true;
    let singles = true;
    let hasScope = true;
    const matchType = providerIndex(result.MatchType);
    const ageGroup = providerIndex(result.AgeGroup);
    for (const row of rows) {
        const award = row.RankingPoint;
        if (award == null || award.IsActive === false) continue;
        const ranking = exactNumericId(award.RankingId);
        if (!ranking) return null;
        if (ranking !== sapaRankingId) continue;
        const entryId = exactNumericId(row.EventParticipantId);
        const first = providerIndex(row.Standing);
        // RankedIn uses zero to mean a single position rather than a range.
        const through = row.StandingRangeTo === 0 || row.StandingRangeTo === '0'
            ? first : providerIndex(row.StandingRangeTo);
        const points = awardPoints(award.Points);
        if (award.IsActive !== true || hidden(row) || hidden(award) || !entryId
            || entryId !== exactNumericId(award.EventParticipantId) || !first || first !== providerIndex(award.Standing)
            || (row.StandingRangeTo != null && (!through || through < first)) || points === null) return null;
        const awardMatchType = providerIndex(award.MatchTypeId);
        const awardAgeGroup = providerIndex(award.AgeGroup);
        if ((matchType !== null && awardMatchType !== null && matchType !== awardMatchType)
            || (ageGroup !== null && awardAgeGroup !== null && ageGroup !== awardAgeGroup)) return null;
        hasScope &&= matchType !== null && ageGroup !== null && awardMatchType !== null && awardAgeGroup !== null;

        const ids = [row.Player1ParticipantId, row.Player2ParticipantId].map(exactNumericId);
        const pair = numericPair(ids);
        // The official result's EventParticipantId and the roster entry ID are
        // different namespaces. Only the exact pair of numeric player IDs can
        // corroborate or fill the same two official result slots.
        const rosterPair = pair ? roster?.get(pair) : undefined;
        if (rosterPair?.withheld || (ids[0] && ids[0] === ids[1]) || ids.some(id => id && seenNumericIds.has(id))) return null;
        ids.filter(Boolean).forEach(id => seenNumericIds.add(id));
        const providerIds = [1, 2].map((slot, index) => {
            const direct = verifiedProfileId(row[`Player${slot}RankedinId`], row[`Player${slot}Url`]);
            const corroborated = rosterPair?.players[ids[index]];
            return direct === false || (direct && corroborated && direct !== corroborated) ? false : direct ?? corroborated ?? null;
        });
        if (providerIds.some(id => id === false || (id && seenProviderIds.has(id)))
            || (providerIds[0] && providerIds[0] === providerIds[1])) return null;
        providerIds.filter(Boolean).forEach(id => seenProviderIds.add(id));
        doubles &&= Boolean(pair || providerIds.every(Boolean));
        singles &&= Boolean(ids[0] || providerIds[0]) && row.Player2ParticipantId === null
            && row.Player2Url === null && !providerIds[1] && !label(row.Player2Name);
        const archivedNames = [row.Player1Name, row.Player2Name].map(label).map(name =>
            name && name.length <= 140 && !/[\p{Cc}\p{Cf}]/u.test(name) && !/^(bye|tbd|pending)$/i.test(name) ? name : null);
        awards.push({ entryId, position: through > first ? `${first}-${through}` : String(first), points, providerIds,
            providerParticipantIds: ids.map(id => id ?? null), archivedNames });
    }
    if (!awards.length) return null;
    return {
        classId: division.Id, entryType: doubles ? 'doubles' : singles ? 'singles' : 'unknown',
        category: hasScope ? mainRankingScopes[`${matchType}:${ageGroup}`] ?? 'other' : null,
        ...(hasScope && { sourceScope: { matchType, ageGroup } }),
        rows: awards,
    };
}

function rankingAwardEvidence(providerId, awardSources, awardRosters, rosterStatus) {
    if (!awardSources.length) return unavailableAwards;
    const divisions = awardSources.map(({ division, result, rows }) => captureAwardDivision(division, result, rows,
        rosterStatus === 'verified' ? awardRosters.get(division.Id) : undefined));
    if (divisions.some(division => !division)) return unavailableAwards;
    return {
        rankingAwardEvidenceStatus: 'verified',
        rankingAwardEvidence: { version: 1, identityReviewContextVersion: 1, rankingId: Number(sapaRankingId), providerId, divisions },
    };
}

async function captureClassResults(source, eventId, standings, classes) {
    const divisions = list(standings.Classes).map(item => exactNumericId(item?.Id));
    if (divisions.some(id => !id) || new Set(divisions).size !== divisions.length
        || classes.some(item => !divisions.includes(item.Id))) throw incomplete();
    const rankingIds = Array.isArray(standings.Rankings) ? standings.Rankings.map(item => exactNumericId(item?.Id)) : null;
    const hasSapa = rankingIds?.includes(sapaRankingId);
    const rankingId = hasSapa ? sapaRankingId : rankingIds?.[0] ?? '0';
    const winners = [];
    const pointsDivisions = [];
    const awardSources = [];
    for (const division of classes) {
        const result = await source.get('tournament/GetResultsAsync', {
            tournamentId: eventId, classId: division.Id, rankingId, language: 'en',
        });
        exactResponse(result, eventId, division.Id);
        if (result.IsPublished === false || result.IsFinished === false
            || (result.ClassId != null && exactNumericId(result.ClassId) !== division.Id)) throw incomplete();
        const rows = list(result.Data, result);
        const participants = rows.map(row => requiredId(row?.EventParticipantId));
        if (new Set(participants).size !== participants.length) throw incomplete();
        const winner = rankedinWinnersFromStandings(standings, division, { Data: rows.filter(row => !hidden(row)) });
        if (!winner) throw incomplete();
        winners.push({ ...winner, classId: division.Id });
        if (hasSapa) {
            const points = officialPointsRows(rows);
            if (points.length) pointsDivisions.push({ name: division.Name, rows: points });
            awardSources.push({ division, result, rows });
        }
    }
    // The archive merge strips nulls and can retain old fields. The status is authoritative.
    if (hasSapa && pointsDivisions.length === classes.length) {
        return { winners, awardSources, pointsStatus: 'verified', points: { rankingId: Number(sapaRankingId), divisions: pointsDivisions } };
    }
    if (!hasSapa && rankingIds?.every(Boolean)) return { winners, awardSources, pointsStatus: 'no-sapa', points: null };
    return { winners, awardSources, pointsStatus: 'unverified' };
}

export async function captureTournamentPublication(task, source) {
    const providerId = exactNumericId(task.args.event_id);
    if (!providerId) throw incomplete();
    const eventKey = `tournament:${providerId}`;
    const standings = await source.get('tournament/GetStandingsAsync', { id: providerId });
    if (exactNumericId(standings?.TournamentId) !== providerId) throw incomplete();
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
    const { awardSources, ...classResults } = await captureClassResults(source, providerId, standings, classes);
    const matches = publicationMatches(await source.get('tournament/GetMatchesSectionAsync', {
        Id: providerId, LanguageCode: 'en', IsReadonly: true,
    }), allClasses, providerId, bracketSchedules(draws));
    const awardRosters = new Map();
    const roster = await captureTournamentRoster(source, providerId, classes, (classId, response) => {
        if (awardSources.length) awardRosters.set(classId, evidenceRoster(response, providerId, classId));
    });
    const awardEvidence = rankingAwardEvidence(providerId, awardSources, awardRosters, roster.rosterStatus);
    if (fingerprint(await readClasses()) !== fingerprint(allClasses)) throw incomplete();
    return done([record('event', `published-tournament:${providerId}`, {
        version: 1, providerId, capturedAt: new Date().toISOString(), classes, matches, draws, ...classResults, ...roster, ...awardEvidence,
    }, eventKey)], [], 30);
}
