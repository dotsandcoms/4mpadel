import assert from 'node:assert/strict';
import { captureTournamentPublication } from '../../scripts/lib/rankedin-history-publication.mjs';

const privateValue = 'private-data-do-not-publish';
const played = {
    IsPlayed: true,
    HasScore: true,
    Score: { IsFirstParticipantWinner: true, FirstParticipantScore: 2, SecondParticipantScore: 0,
        DetailedScoring: [{ FirstParticipantScore: 6, SecondParticipantScore: 0, Notes: privateValue }],
        Comment: privateValue },
};
const player = { Name: 'Fixture Player', PlayerUrl: '/en/player/R000000123/profile?secret=' + privateValue, Email: privateValue };
const cell = { MatchId: 112, Round: 1, MatchOrder: 0, MatchResults: played, ChallengerParticipant: { FirstPlayer: player },
    Court: 'Court 1', Date: '2026-10-10T14:00:00', AdminNotes: privateValue };
const hiddenCell = { ShowResult: false, ShouldShowSchedule: false, MatchCell: { ...cell, MatchId: 199 } };
const knockout = { BaseType: 'Elimination', Elimination: { DrawData: [[null, { MatchCell: cell }, hiddenCell]], ExportToken: privateValue } };
const group = { BaseType: 'RoundRobin', RoundRobin: { Name: 'Pool 1', Pool: [[null, { MatchCell: cell }]], Standings: [{
    ParticipantId: 27, DoublesPlayer1Model: player, Standing: 1, MatchPoints: 3, Contact: privateValue,
}] } };
const standings = { TournamentId: 75314, IsFinished: true, Classes: [{ Id: 21 }, { Id: 22 }, { Id: 23 }], Rankings: [{ Id: 15809 }] };
const classes = [
    { Id: 21, Name: 'Open', IsPublished: true, TournamentDraws: [{ Id: 1, Name: 'Main and plates', Stage: 0, Strength: 0, AdminLink: privateValue }] },
    { Id: 22, Name: 'Ladies', IsPublished: true, TournamentDraws: [{ Id: 2, Name: 'Pool', Stage: 1, Strength: 0 }] },
    { Id: 23, Name: 'Draft', IsPublished: false, ShowDraws: true, TournamentDraws: [{ Id: 3, Stage: 0, Strength: 0 }] },
];
const matches = { TournamentId: 75314, AreMatchesPublished: true, Matches: [
    { Id: 112, TournamentClassName: 'Open', Date: '2026-10-10T14:00:00', MatchResult: played, Challenger: { Name: player.Name, Email: privateValue } },
    { Id: 113, TournamentClassId: 22, TournamentClassName: 'Ladies', MatchResult: played },
    { Id: 114, TournamentClassId: 23, TournamentClassName: 'Open', MatchResult: played, Challenger: { Name: privateValue } },
    { Id: 115, TournamentClassId: 21, ShowResult: false, MatchResult: played, Challenger: { Name: privateValue } },
    { Id: 116, TournamentClassId: 21, Cancellation: { Reason: privateValue }, MatchResult: { IsFirstParticipantWinner: true } },
] };

const rosterPayload = {
    Participants: [
        { Participant: { TournamentPlayerId: 171, FirstPlayer: { ...player, CountryShort: 'za' }, SecondPlayer: { Name: 'Pair Partner' },
            DoublesPaidSum: 999, SignInDate: privateValue } },
        { Participant: { TournamentPlayerId: 172, FirstPlayer: { Name: 'Archived Solo', RankedinId: 'R000000124' },
            SecondPlayer: null, ParticipantsCount: 1 } },
        { Participant: { TournamentPlayerId: 173, HasCancelation: true, FirstPlayer: { Name: privateValue } } },
    ],
    Teams: [],
};

export function tournamentPublicationFixture(change = (route, args, payload) => payload) {
    const calls = [];
    const source = { async get(route, args) {
        calls.push([route, args]);
        let payload;
        if (route.endsWith('/GetStandingsAsync')) payload = standings;
        else if (route.endsWith('/GetClassesAndDrawNamesAsync/')) payload = classes;
        else if (route.endsWith('/GetDrawsForStageAndStrengthAsync')) {
            assert.notEqual(args.tournamentClassId, '23');
            payload = args.tournamentClassId === '21' ? Array.from({ length: 8 }, () => knockout) : [group];
        } else if (route.endsWith('/GetMatchesSectionAsync')) payload = matches;
        else if (route.endsWith('/GetResultsAsync')) {
            assert.notEqual(args.classId, '23');
            payload = { TournamentId: 75314, ClassId: Number(args.classId), Data: [
                { EventParticipantId: 10, Standing: 1, Player1Name: 'Winner ' + args.classId, Player2Name: 'Partner', Email: privateValue },
                { EventParticipantId: 11, Standing: 2, Player1Name: 'Runner-up' },
            ] };
        } else if (route.endsWith('/GetPlayersTabAsync')) payload = classes.map(item => ({ Id: item.Id, Name: 'Roster ' + item.Name }));
        else if (route.endsWith('/GetPlayersForClassAsync')) {
            assert.notEqual(args.tournamentClassId, '23');
            payload = { ...rosterPayload, TournamentId: 75314, TournamentClassId: Number(args.tournamentClassId) };
        } else assert.fail('Unexpected source route ' + route);
        return change(route, args, structuredClone(payload), calls);
    } };
    return { source, calls };
}

export function tournamentPublicationWithAwardsFixture() {
    const award = points => ({ RankingId: 15809, Points: points, IsActive: true, InternalNotes: privateValue });
    return tournamentPublicationFixture((route, _args, payload) => {
        if (route.endsWith('/GetStandingsAsync')) return { ...payload, Rankings: [{ Id: 111 }, { Id: 15809 }] };
        if (!route.endsWith('/GetResultsAsync')) return payload;
        payload.Data[0].RankingPoint = award('0');
        payload.Data[1].RankingPoint = { ...award(3200), RankingId: 111 };
        payload.Data.push(
            { EventParticipantId: 12, Standing: 3, StandingRangeTo: 4, Player1Name: ' Player Three ', Player2Name: ' BYE ', RankingPoint: award(30.5) },
            { EventParticipantId: 13, Standing: 5, Player1Name: 'Inactive', RankingPoint: { ...award(4), IsActive: false } },
            { EventParticipantId: 14, Standing: 6, Player1Name: 'Negative', RankingPoint: award(-1) },
            { EventParticipantId: 15, Standing: 7, Player1Name: 'Pending', RankingPoint: award(5) },
            { EventParticipantId: 16, Standing: 8, Player1Name: 'Invalid award', RankingPoint: award(true) },
        );
        return payload;
    });
}

export async function savedTournamentSnapshot() {
    const { source } = tournamentPublicationWithAwardsFixture();
    const cache = new Map();
    const providerId = '75314';
    await captureTournamentPublication({ args: { event_id: providerId } }, {
        async get(route, params) {
            const url = new URL('https://api.rankedin.com/v1/' + route.toLowerCase().replace(/\/$/, ''));
            url.search = new URLSearchParams(Object.entries(params).reverse());
            const payload = await source.get(route, params);
            if (route.endsWith('/GetResultsAsync')) {
                payload.Data = payload.Data.filter(row => row.EventParticipantId < 14);
            }
            cache.set(String(url), { url: String(url), payload });
            return payload;
        },
    });
    return {
        eventId: '9007199254740993',
        providerId,
        endDate: '2026-10-10',
        capturedAt: '2026-10-11T12:30:00+02:00',
        responses: [...cache.values()],
    };
}
