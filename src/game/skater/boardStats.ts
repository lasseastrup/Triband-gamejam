/**
 * Upgrade effects on the local skateboard: `applyBoardStats` turns the board factors of a player's `Stats`
 * (src/shared/rules/upgrades.ts) into the vendored board's tuning, and `RocketTail` is the Rocket tail card's burst.
 *
 *   applyBoardStats({ pushSpeed, topSpeed, turn, ollieHeight, flipSpeed });  // after every pick, and with all ones
 *                                                                            // at a new round (restores upstream's)
 *   const rocket = new RocketTail();
 *   rocket.start(stats.rocketBurst, stats.rocketSeconds);                     // on a banked combo
 *   rocket.step(dt, board);                                                    // every fixed tick, before board.step
 *
 * The tuning objects (src/skate/tuning.js) are module singletons that every board on the page reads. Only the local
 * skater's board simulates on a client (the others are drawn from network packs), so scaling them is the local board's
 * feel and nobody else's. Each number is the pristine value (captured the first time this runs) times its factor, so
 * applying twice is applying once, and all ones gives back every number bit for bit.
 *
 * What each factor means (measured on flat ground in the yard page, 2026-12-03; upstream's numbers in brackets):
 * - topSpeed ×f: the speed a long push settles at, ×f [8.02 m/s]. Every speed in the push loop scales together (the
 *   cap, the push impulse, the kick start's limit), so the whole speed curve is ×f and the time to reach it barely
 *   moves. Measured: ×1.3 gives ×1.298, ×0.8 gives ×0.799.
 * - pushSpeed ×f: how fast it gets there [2.28 s to 90 %]: the pushes come f times as often (the push clip's speed ×f,
 *   each push's window ÷f) and their bleed above the cap is ×f, so the settled speed does not move. Measured: ×1.4
 *   gives 1.70 s (÷1.34) and the same top speed within 0.2 %; the time is in whole pushes, so it lands within 5 %.
 * - turn ×f: the carve's turn rate at a given speed ×f, at every speed (standing, carving, high-speed and the
 *   low-speed heading assist's rates). Measured: ×0.85 gives ×0.849 to ×0.850 from 1.5 to 11 m/s.
 * - ollieHeight ×f: the apex of a full and of a tap ollie ×f [1.06 m and 0.36 m]: the pop speeds × √f. Measured:
 *   ×1.3 gives ×1.286 (full) and ×1.277 (tap); ×0.8 gives ×0.808 and ×0.814.
 * - flipSpeed ×f: a flip comes round in 1/f of the time [0.42 s; doubles and 360 flips 1.4 and 1.15 times that].
 */
import { DRIVE, OLLIE, PUMP, TRICKS } from '../../skate/tuning.js';
import type { Stats } from '../../shared/rules/upgrades';

export type BoardStats = Pick<Stats, 'pushSpeed' | 'topSpeed' | 'turn' | 'ollieHeight' | 'flipSpeed'>;

/** Upstream's feel: every factor 1. */
export const NEUTRAL_BOARD_STATS: Readonly<BoardStats> = { pushSpeed: 1, topSpeed: 1, turn: 1, ollieHeight: 1, flipSpeed: 1 };

type Knobs = Record<string, number>;
const drive = DRIVE as unknown as Knobs;
const pump = PUMP as unknown as Knobs;
const ollie = OLLIE as unknown as Knobs;
const tricks = TRICKS as unknown as Knobs;

/** The pop speed's power of the height factor: ballistic height goes with the pop speed squared. */
export const OLLIE_EXPONENT = 0.5;

/** The numbers this scales, as they were before anything scaled them. */
let pristine: { drive: Knobs; pump: Knobs; ollie: Knobs; tricks: Knobs } | null = null;

const DRIVE_KEYS = ['topSpeed', 'turnRate', 'standingTurnRate', 'highSpeedTurnRate', 'assistTurnRate'] as const;
const PUMP_KEYS = ['pumpImpulse', 'kickStartMaxSpeed', 'overspeedDecayRate', 'pumpSpeedAtStandstill', 'pumpSpeedAtTopSpeed', 'pushDuration'] as const;
const OLLIE_KEYS = ['minJumpUp', 'maxJumpUp'] as const;
const TRICK_KEYS = ['flipSeconds'] as const;

function capture(): NonNullable<typeof pristine> {
  const pick = (from: Knobs, keys: readonly string[]) => Object.fromEntries(keys.map((k) => [k, from[k]]));
  return { drive: pick(drive, DRIVE_KEYS), pump: pick(pump, PUMP_KEYS), ollie: pick(ollie, OLLIE_KEYS), tricks: pick(tricks, TRICK_KEYS) };
}

/** The factors last applied. */
let factors: BoardStats = { ...NEUTRAL_BOARD_STATS };

/** Scales the board's tuning to these factors (1 = upstream's). Idempotent; all ones restores the pristine values. */
export function applyBoardStats(stats: BoardStats): void {
  pristine ??= capture();
  const p = pristine;
  const { pushSpeed, topSpeed, turn, ollieHeight, flipSpeed } = stats;
  factors = { pushSpeed, topSpeed, turn, ollieHeight, flipSpeed };
  drive.topSpeed = p.drive.topSpeed * topSpeed;
  drive.turnRate = p.drive.turnRate * turn;
  drive.standingTurnRate = p.drive.standingTurnRate * turn;
  drive.highSpeedTurnRate = p.drive.highSpeedTurnRate * turn;
  drive.assistTurnRate = p.drive.assistTurnRate * turn;
  pump.pumpImpulse = p.pump.pumpImpulse * topSpeed;
  pump.kickStartMaxSpeed = p.pump.kickStartMaxSpeed * topSpeed;
  pump.overspeedDecayRate = p.pump.overspeedDecayRate * pushSpeed;
  pump.pumpSpeedAtStandstill = p.pump.pumpSpeedAtStandstill * pushSpeed;
  pump.pumpSpeedAtTopSpeed = p.pump.pumpSpeedAtTopSpeed * pushSpeed;
  pump.pushDuration = p.pump.pushDuration / pushSpeed;
  const pop = Math.pow(ollieHeight, OLLIE_EXPONENT);
  ollie.minJumpUp = p.ollie.minJumpUp * pop;
  ollie.maxJumpUp = p.ollie.maxJumpUp * pop;
  tricks.flipSeconds = p.tricks.flipSeconds / flipSpeed;
}

/** The current values of every number applyBoardStats sets (for tests and the yard). */
export function boardTuningNow(): Record<string, number> {
  const out: Record<string, number> = {};
  for (const k of DRIVE_KEYS) out[`DRIVE.${k}`] = drive[k];
  for (const k of PUMP_KEYS) out[`PUMP.${k}`] = pump[k];
  for (const k of OLLIE_KEYS) out[`OLLIE.${k}`] = ollie[k];
  for (const k of TRICK_KEYS) out[`TRICKS.${k}`] = tricks[k];
  return out;
}

/** The pristine numbers of the tuning object `values` (DRIVE, PUMP, OLLIE or TRICKS), or null. */
function pristineOf(values: object): Knobs | null {
  if (!pristine) return null;
  if (values === DRIVE) return pristine.drive;
  if (values === PUMP) return pristine.pump;
  if (values === OLLIE) return pristine.ollie;
  if (values === TRICKS) return pristine.tricks;
  return null;
}

/**
 * A board number as the debug menu shows and sets it: as tuned, without the cards' factor. Undefined for a number the
 * cards do not scale (read the tuning object itself).
 */
export function unscaledBoardValue(values: object, key: string): number | undefined {
  return pristineOf(values)?.[key];
}

/** The cards' factor on a board number now (1: none, or a number the cards do not scale). */
export function boardCardFactor(values: object, key: string): number {
  const base = pristineOf(values)?.[key];
  return base === undefined || base === 0 ? 1 : (values as Knobs)[key] / base;
}

/**
 * Runs `fn` on the board's numbers as tuned, without the cards' factors, then puts the factors back on what it left.
 * The debug menu sets, resets and copies the tuning inside it: the registry must neither keep nor hand back a card's
 * scaling as a change, and a change must not be lost to the next card (each number is its pristine times a factor).
 */
export function withUnscaledBoard<T>(fn: () => T): T {
  const p = pristine;
  if (!p) return fn();
  for (const k of DRIVE_KEYS) drive[k] = p.drive[k];
  for (const k of PUMP_KEYS) pump[k] = p.pump[k];
  for (const k of OLLIE_KEYS) ollie[k] = p.ollie[k];
  for (const k of TRICK_KEYS) tricks[k] = p.tricks[k];
  try {
    return fn();
  } finally {
    pristine = capture();
    applyBoardStats(factors);
  }
}

/** What RocketTail needs of the vendored board. */
export interface RocketBoard {
  chassis: { forward: { x: number; y: number; z: number }; addForce(f: { x: number; y: number; z: number }, mode: string): void };
  state: { stanceSign: number; anyProbeGrounded: boolean; isGrinding: boolean };
}

/**
 * The Rocket tail card: `metresPerSecond` more speed along the board's travel, spread evenly over `seconds` (UP.rocket*:
 * 3 / 4.5 / 6 m/s over 0.6 s). Pushed as an acceleration on the chassis while it is on the ground or a rail (a burst
 * in the air would only push the landing away). Nothing caps it: the speed rides above the top speed and bleeds off by
 * the drive's own rules. Measured from a settled push (8 m/s): +6 m/s peaks at 12.4 m/s still pushing (the pushes'
 * overspeed bleed works against it during the burst) and is back to 9 m/s 1.2 s later; coasting it peaks at 13.1 m/s
 * and is still at 10.3 m/s 1.2 s later.
 */
export class RocketTail {
  private left = 0;
  private accel = 0;

  /** Starts a burst (replacing one under way). */
  start(metresPerSecond: number, seconds: number): void {
    if (!(metresPerSecond > 0) || !(seconds > 0)) return;
    this.left = seconds;
    this.accel = metresPerSecond / seconds;
  }

  /** True while the burst pushes. */
  get active(): boolean {
    return this.left > 1e-9;
  }

  /** Every fixed tick, before the board steps. */
  step(dt: number, board: RocketBoard): void {
    if (this.left <= 1e-9) return;
    const k = Math.min(dt, this.left) / dt;
    this.left -= dt;
    const S = board.state;
    if (!S.anyProbeGrounded && !S.isGrinding) return;
    const f = board.chassis.forward, a = this.accel * k * (S.stanceSign < 0 ? -1 : 1);
    board.chassis.addForce({ x: f.x * a, y: f.y * a, z: f.z * a }, 'acceleration');
  }

  cancel(): void {
    this.left = 0;
  }
}
