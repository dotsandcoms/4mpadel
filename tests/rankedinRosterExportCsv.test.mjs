import assert from 'node:assert/strict';
import test from 'node:test';
import { parseRankedinRosterExport } from '../src/pages/admin-preview/calendarCompetitionRosterExport.js';

test('RankedIn players export keeps only the class and exact player ID from the official format', () => {
  const csv = '\uFEFFId,SPIN,Name,Class,TeamId,TeamName,EntryDate,EntryInfo,PaymentDate,PaymentInfo\r\n'
    + 'r000000001,,Player One,"Ladies, Open",20,Example team,2099-03-01,,,Private ledger\r\n'
    + 'F000000002,,Player Two,"Ladies, Open",20,Example team,,,,\r\n'
    + 'R000000001,,Player One,Mixed Open,21,Another team,,,,\r\n';
  assert.deepEqual(parseRankedinRosterExport(csv), { classes: [
    { name: 'Ladies, Open', players: ['R000000001', 'F000000002'] },
    { name: 'Mixed Open', players: ['R000000001'] },
  ] });
});

test('CSV parser accepts the documented player-ID alias, alternate delimiters and normalized class labels', () => {
  assert.deepEqual(parseRankedinRosterExport(' Rankedin ID ;Class;Email\nr000000003; Cafe\u0301 Open  ;unused@fixture.invalid'),
    { classes: [{ name: 'Café Open', players: ['R000000003'] }] });
});

test('CSV parser rejects malformed or ambiguous identity evidence', () => {
  assert.throws(() => parseRankedinRosterExport('Id,RankedIn ID,Class\nR000000001,F000000002,Open'), /one Id or RankedIn ID/);
  assert.throws(() => parseRankedinRosterExport('Id,Class,CLASS\nR000000001,Open,Open'), /one Class column/);
  assert.throws(() => parseRankedinRosterExport('Id,Class\nR000000001'), /incomplete row/);
  assert.throws(() => parseRankedinRosterExport('Id,Class\nR000000001,"Open'), /incomplete row/);
  assert.throws(() => parseRankedinRosterExport('Id,Class\nR000000000,Open'), /valid RankedIn ID/);
  assert.throws(() => parseRankedinRosterExport('Id,Class\nP000000001,Open'), /valid RankedIn ID/);
  assert.throws(() => parseRankedinRosterExport('Id,Class\nR000000001,"Open\nDoubles"'), /valid RankedIn ID and Class/);
  assert.throws(() => parseRankedinRosterExport('Id,Class\nR000000001,Open\nr000000001,Open'), /twice in the same class/);
  assert.throws(() => parseRankedinRosterExport('Id,Class\n' + Array.from({ length: 25 }, (_, i) => 'R000000001,Class ' + i).join('\n')), /up to 24 classes/);
});
