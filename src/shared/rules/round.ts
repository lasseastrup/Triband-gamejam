/** The round's timings and the room's clock. */
export type RoundPhase = 'waiting' | 'countdown' | 'playing' | 'results';

export const ROUND = {
  /** The room's fixed tick. */
  tickRate: 20,
  playSeconds: 300,
  /** Between rounds: the new planet is built and everyone is placed on it. */
  countdownSeconds: 5,
  resultsSeconds: 12,
  /** Snapshots go out every this many ticks (10 Hz). */
  snapshotEvery: 2,
  /** A player's private state goes out at most every this many ticks unless something big changed. */
  privateEvery: 4,
  /** The scoreboard goes out this often while it changes, seconds. */
  scoreboardEvery: 1,
};

/** How often a client reports its skater, per second. */
export const REPORT_HZ = 15;
