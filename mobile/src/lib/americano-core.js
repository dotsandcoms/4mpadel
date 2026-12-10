/** Generate rotating partnerships and count fixed-total rally points. */
export function generateAmericano(players, settings = {}) {
    return generateRotation(players, settings, false);
}

export function quickAmericanoRoundLimit(playerCount) {
    return playerCount % 4 === 0 ? playerCount - 1 : playerCount;
}

export function generateQuickAmericano(players, settings = {}) {
    return generateRotation(players, settings, true);
}

function generateRotation(players, settings, allowSitOuts) {
    const n = players.length;
    const sitOuts = n % 4;
    const matchesPerRound = Math.floor(n / 4);
    const roundLimit = allowSitOuts ? quickAmericanoRoundLimit(n) : n - 1;
    const { rounds = roundLimit, points = 24, courts = matchesPerRound } = settings;
    if (n < 4 || n > 64 || (!allowSitOuts && sitOuts)) {
        throw new Error(allowSitOuts ? 'Quick Americano needs 4–64 individual players.' : 'Americano needs 4–64 individual players, in multiples of four.');
    }
    if (new Set(players.map(p => p.id)).size !== n) throw new Error('Each player must appear once.');
    if (!Number.isInteger(rounds) || rounds < 1 || rounds > roundLimit) throw new Error('Choose 1–' + roundLimit + ' rounds.');
    if (!Number.isInteger(points) || points < 1 || points > 2147483647) throw new Error('Enter total rally points as a positive whole number (up to 2,147,483,647).');
    if (!Number.isInteger(courts) || courts < 1 || courts > matchesPerRound) throw new Error('Choose 1–' + matchesPerRound + ' courts.');
    const rotation = players.map(p => p.id);
    const base = sitOuts ? rotatingPairs(n, matchesPerRound) : [];
    const opponents = new Map();
    const meetings = (a, b) => opponents.get([a, b].sort().join(':')) || 0;
    const fixtures = [];
    for (let round = 1; round <= rounds; round++) {
        const pairs = sitOuts
            ? base.map(pair => pair.map(slot => rotation[(slot + round - 1) % n]))
            : Array.from({ length: n / 2 }, (_, i) => [rotation[i], rotation[n - 1 - i]]);
        // Match the fixed partnerships against the least-repeated opponents.
        let match = 0;
        while (pairs.length) {
            const one = pairs.shift();
            let best = 0;
            let cost = Infinity;
            pairs.forEach((two, i) => {
                const score = one.reduce((sum, a) => sum + two.reduce((s, b) => s + meetings(a, b), 0), 0);
                if (score < cost) { cost = score; best = i; }
            });
            const two = pairs.splice(best, 1)[0];
            one.forEach(a => two.forEach(b => opponents.set([a, b].sort().join(':'), meetings(a, b) + 1)));
            match++;
            fixtures.push({ id: 'r' + round + '-m' + match, round, court: (match - 1) % courts + 1, wave: Math.floor((match - 1) / courts) + 1, one, two, score: null });
        }
        if (!sitOuts) rotation.splice(1, 0, rotation.pop());
    }
    return { players, rounds, points, courts, fixtures };
}

// Rotate a matching around the roster. Every pair has a distinct cyclic distance
// below half the roster, so a full rotation shares rests evenly without repeat partners.
function rotatingPairs(playerCount, matchesPerRound) {
    if (playerCount % 2 === 0) {
        // One block supplies the odd distances and the other supplies the even ones.
        return Array.from({ length: matchesPerRound }, (_, i) => [
            [i, 2 * matchesPerRound - 1 - i],
            [2 * matchesPerRound + i, 4 * matchesPerRound - i],
        ]).flat();
    }
    const extraRest = playerCount % 4 === 3 ? Math.round(playerCount / 3) : 0;
    return Array.from({ length: (playerCount - 1) / 2 }, (_, i) => i + 1)
        .filter(distance => distance !== extraRest)
        .map(distance => [distance, playerCount - distance]);
}

export function americanoSitOuts(players, fixtures) {
    const playing = new Set(fixtures.flatMap(match => [...match.one, ...match.two]));
    return players.filter(player => !playing.has(player.id));
}

export function validateAmericanoScore(score, points) {
    return Number.isInteger(points) && points > 0 && points <= 2147483647 && Array.isArray(score) && score.length === 2 && score.every(n => Number.isInteger(n) && n >= 0) && score[0] + score[1] === points;
}

export function americanoStandings(state, { rankByAverage = false } = {}) {
    const rows = new Map(state.players.map(p => [p.id, { ...p, played: 0, won: 0, points: 0, against: 0 }]));
    state.fixtures.forEach(m => {
        if (!validateAmericanoScore(m.score, state.points)) return;
        [m.one, m.two].forEach((side, i) => side.forEach(id => {
            const row = rows.get(id);
            row.played++; row.points += m.score[i]; row.against += m.score[1 - i];
            if (m.score[i] > m.score[1 - i]) row.won++;
        }));
    });
    const ranked = [...rows.values()].map(row => ({ ...row, averagePoints: row.played ? row.points / row.played : null }));
    const compare = rankByAverage
        ? (a, b) => (b.averagePoints ?? -1) - (a.averagePoints ?? -1) || b.won / (b.played || 1) - a.won / (a.played || 1)
        : (a, b) => b.points - a.points || (b.points - b.against) - (a.points - a.against) || b.won - a.won;
    ranked.sort((a, b) => compare(a, b) || a.name.localeCompare(b.name));
    let position = 1;
    return ranked.map((row, index) => {
        if (index > 0 && compare(row, ranked[index - 1])) position = index + 1;
        return { ...row, position };
    });
}
