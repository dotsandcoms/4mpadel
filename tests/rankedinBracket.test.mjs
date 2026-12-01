import test from 'node:test';
import assert from 'node:assert/strict';
import { rankedinBracketName, rankedinBracketOutcome, rankedinEliminationCells } from '../src/utils/rankedinBracket.js';

test('flat published drawing cells and placement labels from the provider remain selectable', () => {
    const cells = [{ MatchId: 4, Round: 0 }];
    assert.equal(rankedinEliminationCells({ DrawCells: cells, DrawData: [] }), cells);
    assert.deepEqual(rankedinEliminationCells({ DrawCells: [], DrawData: [cells] }), cells);
    assert.equal(rankedinBracketName({ Elimination: { PlacesStartPos: 3, PlacesEndPos: 4 } }, 0), '3rd place playoff');
    assert.equal(rankedinBracketName({ Elimination: { PlacesStartPos: 17, PlacesEndPos: 32 } }, 3), 'Places 17–32');
});

test('a bracket adopts a result only for its exact match and orients it by participant identity', () => {
    const cell = { MatchId: 10, ChallengerParticipant: { EventParticipantId: 77, Name: 'Same team' },
        ChallengedParticipant: { EventParticipantId: 88, Name: 'Other team' } };
    const displayMatch = { Challenger: { EventParticipantId: 88, Name: 'Other team' }, Challenged: { EventParticipantId: 77, Name: 'Same team' },
        MatchResult: { HasScore: true, Score: { IsFirstParticipantWinner: true, FirstParticipantScore: 2, SecondParticipantScore: 0 } } };
    assert.deepEqual(rankedinBracketOutcome(cell, new Map([['11', displayMatch]])), { played: false });
    assert.deepEqual(rankedinBracketOutcome(cell, new Map([['10', displayMatch]])), { played: true, firstWon: false });
    assert.deepEqual(rankedinBracketOutcome({ ...cell, MatchResults: { Score: {} } }, new Map()), { played: false });
    assert.deepEqual(rankedinBracketOutcome({ ...cell, MatchViewModel: { HasScore: true, WinnerParticipantId: 77 } }, new Map()),
        { played: true, firstWon: true });
});
