/**
 * The XP bar's animation as a model: the shown level and fill chase the player's real level and XP. A level-up runs
 * the bar to full, flashes, rolls over to empty and goes on; several levels at once roll over several times, faster,
 * so a three-level jump never takes long. A lower level than shown (a new round) snaps.
 */

/** Seconds for the fill to cross the whole bar while catching up at the slowest. */
const FULL_SWEEP = 0.45;
/** Ease towards the target: share of the remaining gap closed per second (exponential). */
const EASE = 9;
/** At most this many rollovers are animated. */
export const MAX_ROLLOVERS = 4;

export interface XpFrame {
  level: number;
  /** 0..1 */
  fill: number;
  /** Level-ups that happened in this step (flash once per step, however many). */
  levelUps: number;
}

export class XpModel {
  level = 1;
  fill = 0;
  private targetLevel = 1;
  private targetFill = 0;
  private started = false;

  /** The real state (from `PrivateState`). */
  set(level: number, xp: number, xpNext: number): void {
    const frac = xpNext > 0 ? Math.min(1, Math.max(0, xp / xpNext)) : 0;
    const lvl = Math.max(1, Math.floor(level));
    if (!this.started || lvl < this.level) {
      // The first value, or a new round: no animation backwards.
      this.started = true;
      this.level = this.targetLevel = lvl;
      this.fill = this.targetFill = frac;
      return;
    }
    // A huge jump (a reconnect, a test) shows its last few rollovers, not dozens.
    if (lvl - this.level > MAX_ROLLOVERS) {
      this.level = lvl - MAX_ROLLOVERS;
      this.fill = 0;
    }
    this.targetLevel = lvl;
    this.targetFill = frac;
    if (lvl === this.level && frac < this.fill) this.fill = frac;
  }

  /** Levels still to roll over. */
  get pending(): number {
    return this.targetLevel - this.level;
  }

  step(dt: number): XpFrame {
    let levelUps = 0;
    let left = Math.max(0, dt);
    // Several rollovers can happen in one long frame; each is spent from the frame's time.
    for (let guard = 0; guard < 64 && left > 0; guard++) {
      if (this.level < this.targetLevel) {
        const speed = (1 / FULL_SWEEP) * (1 + 0.75 * (this.targetLevel - this.level - 1));
        const need = (1 - this.fill) / speed;
        if (need <= left) {
          left -= need;
          this.level++;
          this.fill = 0;
          levelUps++;
          continue;
        }
        this.fill += speed * left;
        left = 0;
      } else {
        const gap = this.targetFill - this.fill;
        if (Math.abs(gap) < 1e-4) this.fill = this.targetFill;
        else this.fill += gap * (1 - Math.exp(-EASE * left));
        left = 0;
      }
    }
    return { level: this.level, fill: this.fill, levelUps };
  }
}
