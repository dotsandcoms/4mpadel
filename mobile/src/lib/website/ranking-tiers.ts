// Shared by the Expo app, the website and Event Builder. Database categories
// are one-based. Keep the order stable for divisions already configured.
export const rankingDivisions = ['Open', 'Advanced', 'Intermediate'] as const;

const winners = {
  Major: 2600,
  'Super Gold': 1500,
  Gold: 1000,
  Silver: 400,
  Bronze: 200,
} as const;

export const sapaWinnerPoints = {
  None: '',
  ...Object.fromEntries(Object.entries(winners).map(([name, value]) => [name, String(value)])),
};

// Exact percentages in thousandths of a percent, including the half-point
// cases. Round Open first, then scale each division independently.
const finishRates = [
  100000, 60000, 48000, 36000, 31500, 27000, 22500, 18000,
  16875, 15750, 14625, 13500, 12375, 11250, 10125, 9000,
];
const roundFinishes = [
  ['Winner', 1], ['Finalist', 2], ['Semi-finalist', 4],
  ['Quarter-finalist', 8], ['Round of 16', 16], ['Round of 32', 32],
] as const;

function points(max: number, rate: number) {
  const open = Math.round(max * rate / 100000);
  return [open, Math.round(open * 4 / 25), Math.round(open * 4 / 75)];
}

export const rankingTiers = Object.entries(winners).map(([name, maxPoints]) => {
  const playoffs = finishRates.map((rate, index) => ({
    label: ['1st', '2nd', '3rd'][index] ?? `${index + 1}th`,
    points: points(maxPoints, rate),
  }));
  const rounds = roundFinishes.map(([label, lastPlace]) => ({
    label,
    points: lastPlace === 32 ? points(maxPoints, 4500) : playoffs[lastPlace - 1].points,
  }));
  return { name, maxPoints, rounds, playoffs };
});
