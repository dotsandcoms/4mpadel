export type AmericanoPlayer = { id: string; name: string };
export type AmericanoScore = [number, number];
export type AmericanoFixture = {
  id: string; round: number; court: number; wave: number;
  one: [string, string]; two: [string, string]; score: AmericanoScore | null;
};
export type AmericanoState = {
  players: AmericanoPlayer[]; rounds: number; points: number; courts: number; fixtures: AmericanoFixture[];
};
export function generateAmericano(players: AmericanoPlayer[], settings?: Partial<Pick<AmericanoState, 'rounds' | 'points' | 'courts'>>): AmericanoState;
export function quickAmericanoRoundLimit(playerCount: number): number;
export function generateQuickAmericano(players: AmericanoPlayer[], settings?: Partial<Pick<AmericanoState, 'rounds' | 'points' | 'courts'>>): AmericanoState;
export function americanoSitOuts<T extends AmericanoPlayer>(players: readonly T[], fixtures: readonly AmericanoFixture[]): T[];
export function validateAmericanoScore(score: unknown, points: number): score is AmericanoScore;
export function americanoStandings(state: AmericanoState, settings?: { rankByAverage?: boolean }): (AmericanoPlayer & {
  played: number; won: number; points: number; against: number; averagePoints: number | null; position: number;
})[];
