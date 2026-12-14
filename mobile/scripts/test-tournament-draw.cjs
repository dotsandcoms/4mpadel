const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), vm = require('node:vm'), ts = require('typescript');
const mod = { exports: {} };
vm.runInNewContext(ts.transpileModule(fs.readFileSync('src/lib/tournament-draw.ts', 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText, { module: mod, exports: mod.exports, URL, Intl, Date });
const { publishedDrawChoices, rankedinDrawSections, nativeDrawSections, drawMatchWhen } = mod.exports;
const fixture = require('./fixtures/tournament-draw.json');
const completedFixture = require('./fixtures/tournament-draw-results.json');
const adidasFixture = require('./fixtures/tournament-draw-adidas.json');
const directory = [{ id: 454, name: 'Brett Hilarides', rankedin_id: 'R000342302', image_url: 'https://test.invalid/brett.jpg' }];

test('Growthpoint exposes only published Men 35+ and Men 45+ draws', () => {
  assert.deepEqual(Array.from(publishedDrawChoices(fixture.classes), c => c.name), ['Men 35+', 'Men 45+']);
  assert.equal(publishedDrawChoices([{ IsPublished: false, ShowDraws: false, TournamentDraws: [{ Id: 1 }] }]).length, 0);
});
test('real Growthpoint bracket includes all 12 matches and all four placement sections without duplicates', () => {
  const before = JSON.stringify(fixture.draw), sections = rankedinDrawSections(fixture.draw, directory);
  assert.equal(sections.length, 4);
  assert.deepEqual(Array.from(sections[0].rounds, r => r.name), ['Quarterfinals', 'Semifinals', 'Final']);
  assert.deepEqual(Array.from(sections, s => s.rounds.reduce((n, r) => n + r.matches.length, 0)), [7, 1, 3, 1]);
  const match = sections[0].rounds[0].matches[0];
  assert.equal(match.one.players[0].name, 'Brett Hilarides'); assert.equal(match.one.players[0].photo, 'https://test.invalid/brett.jpg');
  assert.equal(match.one.players[1].name, 'Jason Blakey-Milner'); assert.equal(match.one.players[1].photo, null);
  assert.equal(match.one.players[0].country, 'ZA'); assert.equal(match.court, 'Century Crt 2');
  assert.match(drawMatchWhen(match.start), /10:00 SAST$/); assert.equal(JSON.stringify(fixture.draw), before);
});
test('published adidas knockout draws retain matches whose cell publication flag is false', () => {
  assert.ok(publishedDrawChoices(adidasFixture.classes).some(c => c.classId === '178811'));
  const cells = adidasFixture.knockout.flatMap(b => b.Elimination.DrawData.flat()).filter(c => c?.MatchId);
  assert.ok(cells.every(c => c.IsPublished === false));
  const before = JSON.stringify(adidasFixture.knockout);
  const sections = rankedinDrawSections(adidasFixture.knockout);
  const matches = sections.flatMap(s => s.rounds.flatMap(r => r.matches));
  assert.equal(sections.length, 4);
  assert.equal(matches.length, new Set(cells.map(c => c.MatchId)).size);
  assert.equal(matches.length, 60);
  const played = matches.find(m => m.id === '6983376');
  assert.equal(played.one.players[0].name, 'Adam Safieddine');
  assert.equal(played.two.players[0].name, 'Ali Kadhim Jaafar');
  assert.equal(played.completed, true);
  assert.equal(played.winner, 2);
  assert.deepEqual(Array.from(played.scores, s => Array.from(s)), [[4, 6], [3, 6]]);
  assert.equal(played.start, null, 'match publication must not override schedule visibility');
  assert.equal(JSON.stringify(adidasFixture.knockout), before);
});
test('published adidas group stages retain all 15 mirrored pool fixtures', () => {
  const cells = adidasFixture.roundRobin.RoundRobin.Pool.flat().map(c => c.MatchCell).filter(c => c?.MatchId);
  assert.ok(cells.every(c => c.IsPublished === false));
  const section = rankedinDrawSections([adidasFixture.roundRobin])[0];
  assert.equal(section.rounds[0].matches.length, 15);
  assert.equal(new Set(section.rounds[0].matches.map(m => m.id)).size, 15);
  assert.equal(section.standings.length, 6);
  assert.ok(section.rounds[0].matches.every(m => m.one.players.length === 2 && m.two.players.length === 2));
});
test('detailed sets, totals, winners and cancellation states retain their meaning', () => {
  const base = fixture.draw[0].Elimination.DrawCells[0];
  const payload = results => [{ BaseType: 'Elimination', Elimination: { DrawCells: [{ ...base, MatchViewModel: results }] } }];
  let match = rankedinDrawSections(payload({ IsPlayed: true, IsFirstParticipantWinner: false, Score: { DetailedScoring: [{ FirstParticipantScore: 0, SecondParticipantScore: 6 }, { FirstParticipantScore: 0, SecondParticipantScore: 6 }] } }))[0].rounds[0].matches[0];
  assert.deepEqual(Array.from(match.scores, s => Array.from(s)), [[0, 6], [0, 6]]); assert.equal(match.winner, 2); assert.equal(match.summary, false);
  match = rankedinDrawSections(payload({ IsPlayed: true, Score: { FirstParticipantScore: 2, SecondParticipantScore: 0 } }))[0].rounds[0].matches[0];
  assert.equal(match.summary, true); assert.equal(match.completed, true);
  match = rankedinDrawSections(payload({ HasCancellation: true, IsFirstParticipantWinner: true }))[0].rounds[0].matches[0];
  assert.equal(match.status, 'Walkover'); assert.equal(match.completed, true);
  match = rankedinDrawSections(payload({ IsPlayed: false, IsFirstParticipantWinner: true }))[0].rounds[0].matches[0];
  assert.equal(match.status, 'Walkover'); assert.equal(match.completed, true);
});
test('Nationals final highlights Ockie/Scott and assigns every set to the correct team', () => {
  const final = rankedinDrawSections(completedFixture.divisions[0].draw)[0].rounds.at(-1).matches[0];
  assert.deepEqual(Array.from(final.one.players, p => p.name), ['Brett Hilarides', 'Jason Blakey-Milner']);
  assert.deepEqual(Array.from(final.two.players, p => p.name), ['Ockie Oosthuizen', 'Scott Whysall']);
  assert.equal(final.winner, 2);
  assert.deepEqual(Array.from(final.scores, s => Array.from(s)), [[6, 3], [3, 6], [4, 6]]);
});
test('both Nationals divisions have one championship final and a separately named third-place playoff', () => {
  const expected = [
    [['Ockie Oosthuizen', 'Scott Whysall'], ['Martin Redelinghuys', 'James Munro']],
    [['Paul Atkinson', 'Paul Waldburger'], ['Brad Vermeulen', 'Brandon Weir-Smith']],
  ];
  completedFixture.divisions.forEach((division, i) => {
    const before = JSON.stringify(division.draw), sections = rankedinDrawSections(division.draw);
    const finals = sections.flatMap(s => s.rounds).filter(r => r.name === 'Final');
    assert.equal(finals.length, 1);
    assert.equal(finals[0].matches.length, 1);
    const playoff = sections.find(s => s.name === '3rd place playoff').rounds[0];
    assert.equal(playoff.name, '3rd place playoff');
    assert.equal(playoff.matches.length, 1);
    [finals[0], playoff].forEach((round, j) => {
      const match = round.matches[0];
      assert.deepEqual(Array.from((match.winner === 1 ? match.one : match.two).players, p => p.name), expected[i][j]);
    });
    assert.equal(JSON.stringify(division.draw), before);
  });
});
test('both completed Nationals divisions agree with the independently ordered RankedIn match results', () => {
  let reversed = 0, compared = 0, byes = 0;
  const names = values => Array.from(values, n => n.trim().replace(/\s+/g, ' '));
  for (const division of completedFixture.divisions) {
    const before = JSON.stringify(division.draw);
    const normalized = rankedinDrawSections(division.draw).flatMap(s => s.rounds.flatMap(r => r.matches));
    const cells = division.draw.flatMap(s => s.Elimination.DrawCells);
    assert.equal(normalized.length, cells.length);
    for (const cell of cells) {
      const match = normalized.find(m => m.id === String(cell.MatchId));
      const result = division.matches.find(m => m.Id === cell.ChallengeId);
      if (!result && (match.one.placeholder === 'Bye' || match.two.placeholder === 'Bye')) {
        assert.equal(match.status, 'Bye'); assert.equal(match.completed, true);
        assert.equal(match.winner, match.one.placeholder === 'Bye' ? 2 : 1);
        assert.equal(match.scores.length, 0); byes++;
        continue;
      }
      assert.ok(result, `match result missing for ${division.name} / ${cell.MatchId}`);
      const firstNames = names(match.one.players.map(p => p.name));
      const secondNames = names(match.two.players.map(p => p.name));
      const isReversed = firstNames.join('|') === names(result.Challenged).join('|');
      assert.deepEqual(firstNames, names(isReversed ? result.Challenged : result.Challenger));
      assert.deepEqual(secondNames, names(isReversed ? result.Challenger : result.Challenged));
      const firstWon = result.MatchResult.IsFirstParticipantWinner;
      assert.equal(typeof firstWon, 'boolean');
      assert.deepEqual(names((match.winner === 1 ? match.one : match.two).players.map(p => p.name)), names(firstWon ? result.Challenger : result.Challenged));
      const score = result.MatchResult.Score;
      const sets = !score ? [] : score.DetailedScoring.length ? score.DetailedScoring : [score];
      const expected = sets.map(s => isReversed ? [s.SecondParticipantScore, s.FirstParticipantScore] : [s.FirstParticipantScore, s.SecondParticipantScore]);
      assert.deepEqual(Array.from(match.scores, s => Array.from(s)), expected, `scores for ${division.name} / ${cell.MatchId}`);
      compared++;
      if (isReversed) reversed++;
    }
    assert.equal(JSON.stringify(division.draw), before);
  }
  assert.equal(compared, 36); assert.equal(byes, 6);
  assert.ok(reversed > 0, 'fixture must exercise reversed challenge/bracket order');
});
test('winner IDs handle string identities, reversed totals and score flags naming either side', () => {
  const base = completedFixture.divisions[0].draw[0].Elimination.DrawCells.at(-1);
  const normalize = cell => rankedinDrawSections([{ BaseType: 'Elimination', Elimination: { DrawCells: [cell] } }])[0].rounds[0].matches[0];
  let match = normalize({ ...base, WinnerParticipantId: String(base.WinnerParticipantId), MatchViewModel: { IsPlayed: true, IsFirstParticipantWinner: true, Score: { FirstParticipantScore: 2, SecondParticipantScore: 1 } } });
  assert.equal(match.winner, 2); assert.equal(match.summary, true);
  assert.deepEqual(Array.from(match.scores, s => Array.from(s)), [[1, 2]]);
  match = normalize({ ...base, WinnerParticipantId: base.ChallengerParticipant.EventParticipantId, MatchViewModel: { IsPlayed: true, IsFirstParticipantWinner: false, Score: { DetailedScoring: [{ FirstParticipantScore: 4, SecondParticipantScore: 6 }] } } });
  assert.equal(match.winner, 1);
  assert.deepEqual(Array.from(match.scores, s => Array.from(s)), [[6, 4]]);
  match = normalize({ ...base, MatchViewModel: { IsPlayed: true, IsFirstParticipantWinner: false, Score: { DetailedScoring: [{ FirstParticipantScore: 4, SecondParticipantScore: 6 }] } } });
  assert.equal(match.winner, 2);
  assert.deepEqual(Array.from(match.scores, s => Array.from(s)), [[4, 6]]);
  match = normalize({ ...base, MatchViewModel: { IsPlayed: false, IsFirstParticipantWinner: null, Score: null } });
  assert.equal(match.winner, 2); assert.equal(match.status, 'Walkover'); assert.equal(match.scores.length, 0);
  match = normalize({ ...base, WinnerParticipantId: 0, ChallengerParticipant: { EventParticipantId: 0 }, ChallengedParticipant: { EventParticipantId: 0 }, MatchViewModel: { IsPlayed: false, IsFirstParticipantWinner: null, Score: null } });
  assert.equal(match.winner, null); assert.equal(match.completed, false); assert.equal(match.status, 'Upcoming match');
});
test('round robin preserves standings, names and deduplicates mirrored pool matches', () => {
  const section = rankedinDrawSections([fixture.roundRobin])[0];
  assert.equal(section.standings.length, 6); assert.equal(section.rounds[0].matches.length, 15);
  const match = section.rounds[0].matches[0]; assert.equal(match.start, null);
  assert.equal(match.one.players[0].name, 'Nicolas Rajah'); assert.equal(match.two.players[0].name, 'Edwin de Villiers');
  assert.equal(match.winner, 2); assert.equal(match.summary, true);
  assert.deepEqual(Array.from(match.scores, s => Array.from(s)), [[2, 4]]);
});
test('ambiguous profiles and mismatched RankedIn identities cannot acquire someone else’s picture', () => {
  const mismatch = [{ ...directory[0], rankedin_id: 'wrong' }, { ...directory[0], id: 999, rankedin_id: 'wrong' }];
  assert.equal(rankedinDrawSections(fixture.draw, mismatch)[0].rounds[0].matches[0].one.players[0].photo, null);
});
test('native draws preserve groups, round labels, scores, winners and local player identity', () => {
  const sections = nativeDrawSections([{ id: 'm', round_number: 1, round_label: 'Quarterfinal', bracket_position: 1, entry_one_id: 'a', entry_two_id: 'b', winner_entry_id: 'b', status: 'completed' }], [{ id: 'a', player_one_id: 454, player_one_name: 'Brett Hilarides' }, { id: 'b', player_one_name: 'Opponent' }], [{ match_id: 'm', set_number: 1, entry_one_games: 4, entry_two_games: 6 }], [], [], directory);
  const match = sections[0].rounds[0].matches[0]; assert.equal(match.winner, 2); assert.equal(match.one.players[0].id, '454'); assert.equal(match.scores[0][1], 6);
  assert.equal(sections[0].rounds[0].name, 'Quarterfinal');
});
test('native fixed-pair scores show saved set totals when game scores were not recorded', () => {
  const base = { round_number: 1, round_label: 'Final', entry_one_id: 'a', entry_two_id: 'b' };
  const matches = [
    { ...base, id: 'total', bracket_position: 1, status: 'completed', winner_entry_id: 'b', result_summary: [1, 2] },
    { ...base, id: 'detailed', bracket_position: 2, status: 'completed', winner_entry_id: 'a', result_summary: [2, 0] },
    { ...base, id: 'live', bracket_position: 3, status: 'in_progress', result_summary: [0, 0] },
    { ...base, id: 'retirement', bracket_position: 4, status: 'retired', winner_entry_id: 'b', result_summary: [1, 0] },
    { ...base, id: 'unscored', bracket_position: 5, status: 'retired', winner_entry_id: 'a', result_summary: null },
    { ...base, id: 'invalid', bracket_position: 6, status: 'completed', winner_entry_id: 'a', result_summary: [2, null] },
  ];
  const entries = ['a', 'b'].map(id => ({ id, player_one_name: id }));
  const sets = [
    { match_id: 'detailed', set_number: 2, entry_one_games: 6, entry_two_games: 4 },
    { match_id: 'detailed', set_number: 1, entry_one_games: 6, entry_two_games: 2 },
  ];
  const [section] = nativeDrawSections(matches, entries, sets, [], []);
  const [total, detailed, live, retirement, unscored, invalid] = section.rounds[0].matches;
  const scores = match => Array.from(match.scores, pair => Array.from(pair));
  assert.deepEqual(scores(total), [[1, 2]]);
  assert.equal(total.summary, true);
  assert.equal(total.winner, 2);
  assert.deepEqual(scores(detailed), [[6, 2], [6, 4]]);
  assert.equal(detailed.summary, false);
  assert.equal(live.status, 'Live');
  assert.deepEqual(scores(live), []);
  assert.deepEqual(scores(retirement), [[1, 0]]);
  assert.equal(retirement.winner, 2);
  assert.deepEqual(scores(unscored), []);
  assert.deepEqual(scores(invalid), []);
  const board = drawBoard([section], total.id, true);
  assert.match(JSON.stringify(board.renderCard(board.cards[0])), /MATCH TOTAL/);
});
test('native finals and third-place playoffs sharing a round number stay separate in either input order', () => {
  const matches = [
    { id: 'final', stage: 'knockout', round_number: 3, round_label: 'Final', bracket_position: 1, entry_one_id: 'a', entry_two_id: 'b', winner_entry_id: 'a', status: 'completed' },
    { id: 'third', stage: 'placement', round_number: 3, round_label: '3rd place playoff', bracket_position: 2, entry_one_id: 'c', entry_two_id: 'd', winner_entry_id: 'c', status: 'completed' },
  ];
  const entries = ['a', 'b', 'c', 'd'].map(id => ({ id, player_one_name: id }));
  for (const input of [matches, [...matches].reverse()]) {
    const before = JSON.stringify(input), rounds = nativeDrawSections(input, entries, [], [], [])[0].rounds;
    assert.equal(new Set(rounds.map(r => r.id)).size, 2);
    assert.deepEqual(Array.from(rounds, r => [r.name, Array.from(r.matches, m => m.id)]), [['Final', ['final']], ['3rd place playoff', ['third']]]);
    assert.equal(JSON.stringify(input), before);
  }
});
function drawBoard(sections, matchId, results) {
  const hooks = { useState: initial => [initial, () => {}], useMemo: fn => fn(), useEffect() {} };
  const modules = {
    './tournament-bracket': { TournamentBracket: 'TournamentBracket' },
    react: hooks,
    'react/jsx-runtime': { jsx: (type, props) => ({ type, props }), jsxs: (type, props) => ({ type, props }), Fragment: 'Fragment' },
    'react-native': { ...Object.fromEntries(['ActivityIndicator', 'Pressable', 'ScrollView', 'Text', 'View'].map(name => [name, name])), StyleSheet: { create: value => value } },
    'expo-image': { Image: 'Image' }, '@expo/vector-icons': { Ionicons: 'Ionicons' }, 'expo-router': {},
    '@/lib/tournament-draw': mod.exports, '@/lib/tournament-draw-data': {}, '@/lib/player-hub': {}, '@/lib/supabase': {}, '@/theme/tokens': { lightBrand: {} },
  };
  const exports = {};
  const source = ts.transpileModule(fs.readFileSync('src/components/events/tournament-draw.tsx', 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } }).outputText;
  vm.runInNewContext(source, { exports, require: name => { assert.ok(name in modules, name); return modules[name]; } });
  const cards = [];
  function visit(node) {
    if (Array.isArray(node)) return node.forEach(visit);
    if (!node || typeof node !== 'object') return;
    if (node.type === exports.TournamentDrawMatch) cards.push(node.props);
    visit(node.props?.children);
  }
  visit(exports.TournamentDrawBoard({ sections, matchId, results }));
  return { cards, renderCard: props => exports.TournamentDrawMatch(props) };
}
test('Draws and Results show only the selected final or playoff and title each match card explicitly', () => {
  for (const division of completedFixture.divisions) {
    const sections = rankedinDrawSections(division.draw);
    for (const results of [false, true]) for (const section of sections.slice(0, 2)) {
      const round = section.rounds.at(-1), match = round.matches[0];
      const board = drawBoard(sections, match.id, results);
      assert.equal(board.cards.length, 1);
      assert.equal(board.cards[0].match.id, match.id);
      assert.equal(board.cards[0].roundLabel, round.name);
      assert.ok(JSON.stringify(board.renderCard(board.cards[0])).includes(round.name));
    }
  }
});
test('native Order of Play reads published rows across divisions with paginated SDK requests', async () => {
  const { createClient } = require('@supabase/supabase-js');
  const requests = [];
  const event = { id: 41, is_manual: true, is_visible: true, registration_access: 'public' };
  const matches = Array.from({ length: 1001 }, (_, index) => ({
    id: `m-${String(index).padStart(4, '0')}`, draw_id: 'fixed', stage: 'knockout', round_number: 1, round_label: 'Quarterfinals',
    entry_one_id: 'pair-a', entry_two_id: 'pair-b', winner_entry_id: 'pair-a', status: 'completed',
    scheduled_start: '2026-12-10T06:00:00Z', court_name: 'Court 2', result_summary: [2, 1],
    draws: { event_id: event.id, status: 'published', division_id: 'men', tournament_divisions: { name: 'Men Open' } },
  }));
  const rotation = { ...matches[0], id: 'rotation', draw_id: 'mixed', status: 'scheduled',
    americano_fixture_key: 'r1-m1', entry_one_id: null, entry_two_id: null, winner_entry_id: null, result_summary: null,
    scheduled_start: '2026-12-10T22:05:00Z', court_name: 'Court 10',
    draws: { event_id: event.id, status: 'in_progress', division_id: 'mixed', tournament_divisions: { name: 'Mixed' } },
  };
  const client = createClient('https://4m-order-of-play.example.test', 'fictional-key', {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: async input => {
      const url = new URL(input), query = url.searchParams;
      requests.push(url);
      const page = rows => rows.slice(Number(query.get('offset')), Number(query.get('offset')) + Number(query.get('limit')));
      let rows;
      switch (url.pathname) {
        case '/rest/v1/draw_matches':
          assert.match(query.get('select'), /result_summary.*draws!inner\(/);
          assert.equal(query.get('draws.event_id'), `eq.${event.id}`);
          assert.equal(query.get('draws.status'), 'in.(published,in_progress,completed)');
          assert.equal(query.get('scheduled_start'), 'not.is.null');
          assert.equal(query.get('status'), 'neq.cancelled');
          assert.equal(query.get('order'), 'id.asc');
          rows = page([...matches, rotation]);
          break;
        case '/rest/v1/draw_entries':
          assert.equal(query.get('id'), 'in.(pair-a,pair-b)');
          rows = [{ id: 'pair-a', player_one_name: 'Sébastien Fixture' }, { id: 'pair-b', player_one_name: 'Another Player' }];
          break;
        case '/rest/v1/draw_match_sets':
          assert.ok(query.get('match_id').slice(4, -1).split(',').length <= 100);
          rows = [];
          break;
        case '/rest/v1/draws':
          assert.equal(query.get('id'), 'in.(mixed)');
          assert.equal(query.get('event_id'), `eq.${event.id}`);
          assert.equal(query.get('status'), 'in.(published,in_progress,completed)');
          rows = [{ id: 'mixed', scoring_rules: { americano: {
            players: ['Lucy', 'David', 'Sarah', 'Fabio'].map(name => ({ id: name.toLowerCase(), name })),
            fixtures: [{ id: 'r1-m1', one: ['lucy', 'david'], two: ['sarah', 'fabio'], score: [15, 9] }],
          } } }];
          break;
        default: assert.fail(`Unexpected request: ${url.pathname}`);
      }
      return new Response(JSON.stringify(rows), { headers: { 'Content-Type': 'application/json' } });
    } },
  });
  const { fetchNativeOrderOfPlay } = loadDrawModule('tournament-draw-data', {
    './supabase': { supabase: client }, './event-draws': loadDrawModule('event-draws'), './tournament-draw': mod.exports,
  });
  const items = await fetchNativeOrderOfPlay(event, []);
  assert.equal(items.length, 1002);
  const ranges = requests.filter(url => url.pathname === '/rest/v1/draw_matches').map(url => url.searchParams.get('offset'));
  assert.deepEqual(ranges, ['0', '1000']);
  assert.deepEqual(JSON.parse(JSON.stringify(items[0].match.scores)), [[2, 1]]);
  const match = items.at(-1);
  assert.equal(match.divisionId, 'mixed');
  assert.equal(match.match.one.players[0].name, 'Lucy');
  assert.equal(match.match.winner, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(match.match.scores)), [[15, 9]]);
  const seen = requests.length;
  assert.equal((await fetchNativeOrderOfPlay({ ...event, registration_access: 'code' }, [])).length, 0);
  assert.equal((await fetchNativeOrderOfPlay({ ...event, is_manual: false, rankedin_id: '75512' }, [])).length, 0);
  assert.equal(requests.length, seen);
});
test('phone Draws and Results use the saved public Americano and Team Americano match rows', async () => {
  const { createClient } = require('@supabase/supabase-js');
  const event = { id: 41, is_manual: true, is_visible: true, registration_access: 'public' };
  const personKey = sequence => '00000000-0000-4000-8000-' + String(sequence).padStart(12, '0');
  const [a, b, c, d] = [31, 32, 33, 34].map(personKey);
  const partners = [a, a + ':partner', c, c + ':partner'];
  const names = ['Fictional Alpha', 'Fictional Bravo', 'Fictional Charlie', 'Fictional Delta'];
  const publicRoster = ids => ids.map((id, index) => ({ id, name: names[index] }));
  const matchRow = (draw, key, id, round, status, scheduledStart) => ({
    id, draw_id: draw, americano_fixture_key: key, group_id: null, stage: 'group', round_number: round,
    round_label: (draw === 'fixed-rotation' ? 'Team Americano' : 'Americano') + ' · Round ' + round,
    bracket_position: 1, entry_one_id: null, entry_two_id: null, winner_entry_id: null, result_summary: null,
    status, scheduled_start: scheduledStart, court_name: 'Court 2',
  });
  const [tied, future, unknown, fixed, missingDrawMatch] = [51, 52, 53, 54, 55].map(personKey);
  const records = {
    rotating: [
      matchRow('rotating', 'r1-m1', tied, 1, 'completed', '2026-12-10T06:00:00Z'),
      matchRow('rotating', 'r2-m1', future, 2, 'pending', null),
      matchRow('rotating', 'r3-m1', unknown, 3, 'pending', '2026-12-10T06:40:00Z'),
    ],
    'fixed-rotation': [matchRow('fixed-rotation', 'r1-m1', fixed, 1, 'completed', '2026-12-10T07:00:00Z')],
    'missing-draw': [matchRow('missing-draw', 'r1-m1', missingDrawMatch, 1, 'pending', null)],
  };
  const fixture = (id, round, one, two, score, scheduledStart) => ({
    id, round, court: 2, wave: 1, one, two, score, scheduled_start: scheduledStart, scheduled_end: null,
  });
  const rotations = {
    rotating: {
      rounds: 3, points: 24, courts: 2, players: publicRoster([a, b, c, d]),
      fixtures: [
        fixture('r1-m1', 1, [a, b], [c, d], [12, 12], '2026-12-10T06:00:00Z'),
        fixture('r2-m1', 2, [a, c], [b, d], null, null),
        fixture('r4-m1', 4, [a, d], [b, c], null, null),
      ],
    },
    'fixed-rotation': {
      variant: 'team', rounds: 1, points: 24, courts: 2, players: publicRoster(partners), rests: [],
      teams: [
        { id: 'team-1', name: names.slice(0, 2).join(' / '), players: partners.slice(0, 2) },
        { id: 'team-2', name: names.slice(2).join(' / '), players: partners.slice(2) },
      ],
      fixtures: [fixture('r1-m1', 1, partners.slice(0, 2), partners.slice(2), [8, 16], '2026-12-10T07:00:00Z')],
    },
  };
  const client = createClient('https://4m-published-rotation.example.test', 'fictional-key', {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: async input => {
      const url = new URL(input);
      const query = url.searchParams;
      let rows = [];
      switch (url.pathname) {
        case '/rest/v1/draw_matches': {
          assert.match(query.get('select'), /americano_fixture_key,draws!inner\(event_id,status\)/);
          assert.equal(query.get('draws.event_id'), 'eq.41');
          assert.equal(query.get('draws.status'), 'in.(published,in_progress,completed)');
          rows = records[query.get('draw_id')?.slice(3)] ?? [];
          break;
        }
        case '/rest/v1/draws': {
          assert.equal(query.get('event_id'), 'eq.41');
          assert.equal(query.get('status'), 'in.(published,in_progress,completed)');
          assert.equal(query.get('select'), 'id,scoring_rules');
          const drawId = query.get('id').slice(4, -1);
          if (rotations[drawId]) rows = [{ id: drawId, scoring_rules: { americano: rotations[drawId] } }];
          break;
        }
        case '/rest/v1/draw_entries':
        case '/rest/v1/draw_groups':
        case '/rest/v1/draw_standings':
        case '/rest/v1/draw_match_sets':
          break;
        default:
          assert.fail('Unexpected request outside the public draw reader: ' + url.pathname);
      }
      return new Response(JSON.stringify(rows), { headers: { 'Content-Type': 'application/json' } });
    } },
  });
  const { fetchTournamentDraw } = loadDrawModule('tournament-draw-data', {
    './supabase': { supabase: client }, './event-draws': loadDrawModule('event-draws'), './tournament-draw': mod.exports,
  });
  const read = id => fetchTournamentDraw(event, 'native', { id, classId: 'mixed', name: 'Mixed', stage: 0, strength: 0 }, []);
  const [rotating, team, missing] = await Promise.all([read('rotating'), read('fixed-rotation'), read('missing-draw')]);
  const matchesFrom = result => result.sections[0].rounds.flatMap(round => round.matches);
  const [tiedCard, futureCard, unknownCard] = matchesFrom(rotating);
  assert.deepEqual(Array.from(matchesFrom(rotating), match => match.id), [tied, future, unknown]);
  assert.equal(rotating.sections[0].kind, 'rotation');
  assert.equal(team.sections[0].kind, 'rotation');
  assert.deepEqual(Array.from(tiedCard.one.players, player => player.name), names.slice(0, 2));
  assert.deepEqual(Array.from(tiedCard.two.players, player => player.name), names.slice(2));
  assert.equal(tiedCard.completed, true);
  assert.equal(tiedCard.winner, null);
  assert.equal(tiedCard.scoreUnit, 'points');
  assert.deepEqual(JSON.parse(JSON.stringify(tiedCard.scores)), [[12, 12]]);

  assert.deepEqual(Array.from(futureCard.one.players, player => player.name), [names[0], names[2]]);
  assert.equal(futureCard.completed, false);
  assert.equal(futureCard.start, null);
  assert.equal(futureCard.scores.length, 0);
  assert.equal(unknownCard.one.players.length, 0);
  assert.equal(unknownCard.two.players.length, 0);
  assert.equal(unknownCard.scores.length, 0);
  assert.equal(matchesFrom(missing)[0].one.players.length, 0);

  const [fixedCard] = matchesFrom(team);
  assert.equal(fixedCard.id, fixed);
  assert.deepEqual(Array.from(fixedCard.one.players, player => player.name), names.slice(0, 2));
  assert.deepEqual(Array.from(fixedCard.two.players, player => player.name), names.slice(2));
  assert.equal(fixedCard.winner, 2);
  assert.deepEqual(JSON.parse(JSON.stringify(fixedCard.scores)), [[8, 16]]);
  assert.equal(fixedCard.one.players[1].id, null);
  assert.doesNotMatch(JSON.stringify([rotating, team]), /:partner|@|source_players/);

  const resultBoard = drawBoard(rotating.sections, tied, true);
  assert.deepEqual(resultBoard.cards.map(card => card.match.id), [tied]);
  assert.match(JSON.stringify(resultBoard.renderCard(resultBoard.cards[0])), /POINT TOTAL/);
});

test('Order of Play uses SAST dates, court order, divisions and accent-insensitive player search', () => {
  const { orderOfPlayBookings, orderOfPlayCourts } = loadDrawModule('tournament-order-of-play');
  const sample = (id, start, court, divisionId = 'open', status = 'Upcoming match') => ({ divisionId, division: 'Open', round: 'Final',
    match: { id, status, start, court, one: { players: [{ name: 'Sébastien Fourie' }] }, two: { players: [] } } });
  const bookings = orderOfPlayBookings([
    sample('j', '2026-12-10T22:05:00Z', 'Court 10'), sample('i', '2026-12-10T22:00:00Z', 'Court 2', 'mixed'),
    sample('h', '2026-12-10T21:55:00Z', 'Court 2'), sample('g', null, 'Court 2'),
    sample('f', '2026-12-10T22:05:00Z', 'Court 10', 'open', 'Cancelled'),
    sample('e', '2026-12-10T22:05:00Z', 'Court 10', 'open', 'Bye'),
  ]);
  assert.deepEqual(Array.from(bookings, item => [item.match.id, item.day]), [['h', '2026-12-10'], ['i', '2026-12-11'], ['j', '2026-12-11']]);
  assert.deepEqual(Array.from(orderOfPlayCourts(bookings, '2026-12-11', '', 'fourie sebastien'), ([court, matches]) => [court, matches.length]), [['Court 2', 1], ['Court 10', 1]]);
  assert.deepEqual(Array.from(orderOfPlayCourts(bookings, '2026-12-11', 'open', ''), ([court]) => court), ['Court 10']);
  assert.equal(orderOfPlayCourts(bookings, '2026-12-11', '', 'Does not exist').length, 0);
});
test('draw and results tabs render in-app rather than routing through a browser', () => {
  const screen = fs.readFileSync('src/app/(tabs)/(calendar)/events/[id].tsx', 'utf8');
  assert.match(screen, /<TournamentDraw event=/); assert.match(screen, /<TournamentOrderOfPlay key=/); assert.doesNotMatch(screen, /View published draws|openSitePath\(eventDrawPath/);
});
function loadDrawModule(name, modules = {}) {
  const module = { exports: {} };
  const code = ts.transpileModule(fs.readFileSync(`src/lib/${name}.ts`, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  vm.runInNewContext(code, { module, exports: module.exports, URL, AbortController, setTimeout, clearTimeout, require: key => modules[key] });
  return module.exports;
}
function drawLinks({ receipt, event, rankedInPublicEventsEnabled = true } = {}) {
  const routes = [], browsers = [], requests = [];
  const load = loadDrawModule;
  const sharedLinks = load('shared-links');
  const { openSitePath } = load('site', {
    'expo-router': { router: { push: route => routes.push(JSON.parse(JSON.stringify(route))) } },
    'expo-web-browser': { openBrowserAsync: url => browsers.push(url), WebBrowserPresentationStyle: { AUTOMATIC: 'automatic' } },
    './shared-links': sharedLinks,
    './tournament-handovers': load('tournament-handovers'),
    './public-event-source': { rankedInPublicEventsEnabled },
    './event-draws': load('event-draws'),
    './supabase': { supabase: {
      async rpc(name, args) {
        requests.push([name, JSON.parse(JSON.stringify(args))]);
        return receipt ? receipt(name, args) : { data: null, error: null };
      },
      from(table) {
        const query = {
          select() { return query; },
          eq(column, value) { requests.push([table, column, value]); return query; },
          abortSignal() { return query; },
          async maybeSingle() { return { data: event, error: null }; },
        };
        return query;
      },
    } },
  });
  return { openSitePath, routes, browsers, requests, ...sharedLinks };
}

test('website draw and event links open the requested native tab and preserve native notification targets', async () => {
  const { openSitePath, routes, browsers, requests } = drawLinks();
  for (const path of ['/draws/nationals', '/results/nationals', '/native-draws/nationals?division=d&match=m']) await openSitePath(path);
  assert.equal(browsers.length, 0); assert.equal(routes[0].params.tab, 'Draws'); assert.equal(routes[1].params.tab, 'Results');
  assert.equal(routes[2].params.drawSource, 'native'); assert.equal(routes[2].params.division, 'd'); assert.equal(routes[2].params.match, 'm');

  const draw = '30000000-0000-4000-8000-000000000001';
  const match = '30000000-0000-4000-8000-000000000002';
  await openSitePath(`/native-draws/470?tab=results&draw=${draw}&match=${match}`);
  assert.deepEqual(routes[3], { pathname: '/events/[id]', params: { id: '470', tab: 'Results', drawSource: 'native', drawChoice: draw, match } });
  await openSitePath('/results/nationals?tab=draws');
  assert.equal(routes[4].params.tab, 'Draws');
  await openSitePath('/calendar/nationals?tab=results');
  assert.deepEqual(routes[5], { pathname: '/events/[id]', params: { id: 'nationals', tab: 'Results' } });
  await openSitePath('/calendar/nationals?tab=unsupported');
  assert.deepEqual(routes[6], { pathname: '/events/[id]', params: { id: 'nationals' } });
  await openSitePath(`/native-draws/470?tab=order-of-play&match=${match}`);
  assert.deepEqual(routes[7], { pathname: '/events/[id]', params: { id: '470', tab: 'Order of Play', drawSource: 'native', match } });
  assert.deepEqual(requests, []);
});

test('official Calendar fixture links keep one exact fixture in the native Draws tab', async () => {
  const { openSitePath, routes, browsers, requests, sharedLinkDestination, deferSharedLink, consumeSharedLink } = drawLinks();
  const match = 'b3000000-0000-4000-8000-000000000026';
  const origin = 'https://4mpadel.co.za';
  const cases = [
    [`?tab=Fixtures&match=${match.toUpperCase()}#fixtures`, { tab: 'Draws', match }],
    [`?tab=Draws&match=${match}&drawSource=rankedin`, { tab: 'Draws', match }],
    [`?tab=Draws&match=${match}&%6datch=${match}`, { tab: 'Draws' }],
    [`?tab=Draws&match=${match}&match=%ZZ`, { tab: 'Draws' }],
    [`?tab=Draws&tab=results&match=${match}`, { tab: 'Draws' }],
    ['?tab=fixtures&match=75218', { tab: 'Draws' }],
    [`?tab=fixtures&match=${match}=unexpected`, { tab: 'Draws' }],
    [`?tab=Results&match=${match}`, { tab: 'Results' }],
    [`?tab=order-of-play&match=${match}`, { tab: 'Order of Play', match }],
    [`?match=${match}`, {}],
    [`#?tab=Draws&match=${match}`, {}],
  ];
  for (const [query, params] of cases) {
    const path = `/calendar/club-league${query}`;
    await openSitePath(path);
    assert.deepEqual(routes.at(-1), { pathname: '/events/[id]', params: { id: 'club-league', ...params } });
    const expected = `/events/club-league${params.tab ? `?tab=${encodeURIComponent(params.tab)}` : ''}${params.match ? `&match=${params.match}` : ''}`;
    const destination = sharedLinkDestination(`${origin}${path}`);
    assert.equal(destination, expected);
    deferSharedLink(destination);
    assert.equal(consumeSharedLink(), expected);
    assert.equal(consumeSharedLink(), null);
  }
  assert.equal(sharedLinkDestination(`https://4mpadel.co.za.invalid/calendar/club-league?tab=draws&match=${match}`), null);
  assert.deepEqual(requests, []);
  await openSitePath(`/calendar/club-league?tab=fixtures&match=${match}`, { forceBrowser: true });
  assert.deepEqual(browsers, [`${origin}/calendar/club-league?tab=fixtures&match=${match}`]);
});

const movedEvent = { id: 470, is_manual: true, is_visible: true, registration_access: 'public' };
const movedReceipt = { data: { status: 'moved', eventId: '470', slug: 'nationals' }, error: null };

test('old numeric Draws and Results links follow handover to the original Calendar event in the app', async () => {
  const { openSitePath, routes, browsers, requests } = drawLinks({ receipt: () => movedReceipt, event: movedEvent });
  await openSitePath('/draws/75153');
  await openSitePath('/results/75153?division=1712&match=5822');
  await openSitePath('/draws/75153?tab=results');

  assert.deepEqual(routes, ['Draws', 'Results', 'Results'].map(tab => ({
    pathname: '/events/[id]', params: { id: '470', tab, drawSource: 'native' },
  })));
  assert.deepEqual(requests, Array.from({ length: 3 }, () => [
    ['get_public_event_competition_handover', { p_provider_id: '75153' }],
    ['calendar', 'id', '470'],
  ]).flat());
  assert.deepEqual(browsers, []);
});

test('still-linked numeric draw links and unparseable links retain the web fallback', async () => {
  const { openSitePath, routes, browsers, requests } = drawLinks();
  await openSitePath('/draws/75153');
  await openSitePath('/results/75153');
  await openSitePath('/draws/%ZZ');
  await openSitePath('/draws/%ZZ', { forceBrowser: true });
  await openSitePath('/draws/75153', { forceBrowser: true });
  assert.deepEqual(routes, []);
  assert.equal(requests.length, 2);
  assert.deepEqual(browsers, ['https://4mpadel.co.za/draws/75153', 'https://4mpadel.co.za/results/75153',
    'https://4mpadel.co.za/draws/%ZZ', 'https://4mpadel.co.za/draws/%ZZ', 'https://4mpadel.co.za/draws/75153']);
});

test('saved-only historical bookmarks open an exact native Calendar event or the Calendar availability notice', async () => {
  const verified = { ...movedEvent, is_manual: false, rankedin_id: '75153', event_status: 'completed' };
  const linked = drawLinks({ event: verified, rankedInPublicEventsEnabled: false });
  await linked.openSitePath('/results/75153');
  assert.deepEqual(linked.routes, [{ pathname: '/events/[id]', params: { id: '470', tab: 'Results' } }]);
  assert.deepEqual(linked.requests.at(-1), ['calendar', 'rankedin_id', '75153']);
  assert.deepEqual(linked.browsers, []);
  for (const event of [null, { ...verified, rankedin_id: '75154' }, { ...verified, is_visible: false }, { ...verified, registration_access: 'code' }]) {
    const missing = drawLinks({ event, rankedInPublicEventsEnabled: false });
    await missing.openSitePath('/draws/75153');
    assert.deepEqual(missing.routes, [{ pathname: '/calendar', params: { historical: 'unavailable' } }]);
    assert.deepEqual(missing.browsers, []);
  }
});

test('unavailable, failed and stale handover evidence never selects a Calendar event in the app', async () => {
  const fixtures = [
    { receipt: () => ({ data: { status: 'unavailable' } }), event: movedEvent },
    { receipt: () => { throw new Error('offline'); }, event: movedEvent },
    { receipt: () => ({ error: { code: 'PGRST202' } }), event: movedEvent },
    { receipt: () => movedReceipt, event: null },
    ...[{ id: 75153 }, { is_visible: false }, { is_manual: false }, { is_league: true },
      { event_status: 'archived' }, { cancelled_at: '2026-12-05' }, { sanction_status: 'pending' },
      { registration_access: 'code' }, { rankedin_id: '75153' }].map(fields => ({
      receipt: () => movedReceipt, event: { ...movedEvent, ...fields },
    })),
  ];
  for (const fixture of fixtures) {
    const { openSitePath, routes, browsers } = drawLinks(fixture);
    await openSitePath('/results/75153');
    assert.deepEqual(routes, []);
    assert.deepEqual(browsers, ['https://4mpadel.co.za/results/75153']);
  }
});

test('a late handover lookup cannot replace a subsequently opened link', async () => {
  let finish;
  const receipt = () => new Promise(resolve => { finish = resolve; });
  const { openSitePath, routes, browsers, requests } = drawLinks({ receipt, event: movedEvent });
  const pending = openSitePath('/draws/75153');
  await openSitePath('/calendar/nationals?tab=results');
  finish(movedReceipt);
  await pending;
  assert.deepEqual(routes, [{ pathname: '/events/[id]', params: { id: 'nationals', tab: 'Results' } }]);
  assert.equal(requests.length, 1);
  assert.deepEqual(browsers, []);
});
