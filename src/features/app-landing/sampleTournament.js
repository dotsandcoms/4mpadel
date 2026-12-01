export const sampleEventName = 'Club Open';

const [pairA, pairB, pairC, pairD] = ['Pair A', 'Pair B', 'Pair C', 'Pair D'];
export const sampleMatches = [
    {
        stage: 'Semi-final 1',
        players: [pairA, pairD],
        court: 1,
        time: '09:00',
    },
    {
        stage: 'Semi-final 2',
        players: [pairB, pairC],
        court: 2,
        time: '09:00',
    },
    {
        stage: 'Final',
        players: [pairA, pairB],
        court: 1,
        time: '11:30',
    },
];
