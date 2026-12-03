/**
 * Timestamped snapshots from one sender, read back a little in the past so the network's unevenness never shows.
 *
 * Two clocks meet here: the sender's stamps (`push`) and this screen's clock (`now` in `sample`), which need not agree
 * on anything but the rate. The buffer watches how late the snapshots arrive (each one's arrival minus its stamp) over
 * the last couple of seconds, and plays back behind the fastest of them by what it takes to always have the next
 * snapshot in hand: the usual gap between snapshots, plus the spread of the lateness (the jitter), plus `margin`. So
 * the drawing sits as close behind the sender as this connection allows, whatever its latency, and grows its cushion
 * when the connection gets bumpier.
 *
 * The playout clock runs at the speed of this screen's frames and is nudged (at most 10 % faster or slower) toward
 * that target, so it never jumps for small changes. When the snapshots stop, it runs past the newest and the reading
 * holds on it; after a long gap the reading jumps to the new one rather than sliding across the gap.
 */
export interface BufferSample<T> {
  /** The snapshots around the playout time; `a === b` when holding. */
  a: T;
  b: T;
  /** The share of `b`, 0..1. */
  k: number;
}

/** Arrivals remembered for the estimates: about two seconds at 15 Hz. */
const WINDOW = 30;
/** Further from the target than this, the playout clock jumps instead of easing (seconds). */
const SNAP = 0.5;

export class SnapshotBuffer<T> {
  /** The playout time on the sender's clock, null before the first sample. */
  playT: number | null = null;
  /** The newest stamp pushed. */
  latest = -Infinity;
  private readonly list: { t: number; v: T }[] = [];
  /** Recent arrivals: stamp and lateness (arrival minus stamp). */
  private readonly arrivals: { t: number; lag: number }[] = [];
  private lastNow: number | null = null;

  /**
   * @param margin seconds of cushion on top of the measured gap and jitter
   * @param maxGap snapshots further apart than this are not blended: the reading jumps to the newer one
   */
  constructor(
    readonly margin = 0.03,
    readonly maxGap = 0.5,
    private readonly capacity = 64,
  ) {}

  /**
   * Adds a snapshot stamped `t` (sender's clock) that arrived at `arrival` (this screen's clock; by default the last
   * `now` sampled, up to a frame early). An old or repeated stamp is dropped (returns false).
   */
  push(t: number, v: T, arrival: number | null = this.lastNow): boolean {
    if (!(t > this.latest)) return false;
    this.latest = t;
    this.list.push({ t, v });
    if (this.list.length > this.capacity) this.list.shift();
    if (arrival !== null) {
      this.arrivals.push({ t, lag: arrival - t });
      if (this.arrivals.length > WINDOW) this.arrivals.shift();
    }
    return true;
  }

  get size(): number {
    return this.list.length;
  }

  /** The fastest recent lateness (arrival minus stamp), null before any. */
  get lag(): number | null {
    if (!this.arrivals.length) return null;
    let min = Infinity;
    for (const a of this.arrivals) min = Math.min(min, a.lag);
    return min;
  }

  /** How far behind the fastest arrival the playout aims: the usual gap, the jitter and the margin (seconds). */
  get delay(): number {
    const A = this.arrivals;
    if (A.length < 2) return 0.1 + this.margin;
    let min = Infinity;
    let max = -Infinity;
    for (const a of A) {
      min = Math.min(min, a.lag);
      max = Math.max(max, a.lag);
    }
    const gap = (A[A.length - 1].t - A[0].t) / (A.length - 1);
    return Math.min(gap, this.maxGap) + (max - min) + this.margin;
  }

  /** Seconds the playout time is past the newest snapshot (0 while there is something ahead to blend toward). */
  get starved(): number {
    return this.playT === null ? 0 : Math.max(0, this.playT - this.latest);
  }

  /** Advances the playout clock by `dt` toward its target at `now` and reads the snapshots there (null before any). */
  sample(now: number, dt: number): BufferSample<T> | null {
    this.lastNow = now;
    const L = this.list;
    if (!L.length) return null;
    const goal = now - (this.lag ?? now - this.latest) - this.delay;
    if (this.playT === null || Math.abs(goal - this.playT) > SNAP) this.playT = goal;
    else this.playT += Math.max(0, dt) * (1 + clamp((goal - this.playT) * 2, -0.1, 0.1));
    while (L.length >= 2 && L[1].t <= this.playT) L.shift();
    const a = L[0];
    const b = L[1] ?? a;
    if (b === a) return { a: a.v, b: a.v, k: 0 };
    if (b.t - a.t > this.maxGap) return this.playT >= a.t ? { a: b.v, b: b.v, k: 0 } : { a: a.v, b: a.v, k: 0 };
    return { a: a.v, b: b.v, k: clamp((this.playT - a.t) / (b.t - a.t), 0, 1) };
  }

  clear(): void {
    this.list.length = 0;
    this.arrivals.length = 0;
    this.latest = -Infinity;
    this.playT = null;
  }
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}
