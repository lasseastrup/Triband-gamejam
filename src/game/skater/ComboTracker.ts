/**
 * The running combo, read off the local board: upstream's TrickScorer rules (src/skate/tricks.js) for what counts as a
 * trick and when, reporting the tricks as data (`ComboTrick` of src/shared/rules) instead of scoring them. Scoring is
 * `scoreCombo(tracker.tricks, stats.multGrowth)`, the same function the room runs.
 *
 *   const tracker = new ComboTracker();
 *   tracker.linkWindow = stats.linkWindow;
 *   tracker.onBank = (tricks) => send(tricks);            // the link window ran out: the combo is banked
 *   tracker.onBail = (reason) => hud.comboBailed();       // 'catch' | 'slam' | whatever bail(reason) was given
 *   // every fixed tick, after the board stepped and the world stepped, with that tick's board events:
 *   tracker.step(dt, board, events);
 *   if (tracker.grindOver) skater.leaveGrind();           // the grind's time is up: the line lets go of the board
 *   hud.setCombo(tracker.tricks.length ? { tricks: tracker.tricks, score, linkLeft: tracker.linkLeft, linkFull: tracker.linkWindow } : null);
 *   tracker.bail('water');                                // from outside: water, death
 *   if (tracker.stunned) ...                              // COMBO.bailStun seconds after any bail (see GatedInput)
 *
 * What counts (upstream TrickScorer):
 * - the pop: `Ollie`, or the flip's id (flips.js FLIPS) with the spin made in that air (degrees, absolute);
 * - air without a pop (off a bump, off a rail's end) with 130° or more of spin: `Spin` (a bump's air is read from
 *   `state.airborne`, which upstream does not do);
 * - a vert pop: `VertAir` with its spin and its metres over the lip (vertLanded);
 * - a grind: its style name, once it has lasted MIN_GRIND_SECONDS (Featherless's StepGrind), its seconds growing
 *   while it lasts and set to the board's own count when it ends, never more than GRIND_MAX_SECONDS. At that cap
 *   `grindOver` asks the game to make the board leave the line (LocalSkater.leaveGrind: a pop off it, whose air scores
 *   nothing; the link window runs after it as after any grind); `grindLeft` counts down to it, for the HUD's warning.
 * The air's trick lands when the board comes down on its wheels or onto a rail. Landing on the ground (or rolling off
 * a rail's end) starts the link window: `linkWindow` seconds on the ground, not grinding, to pop the next trick.
 *
 * Bails (the combo is lost, `onBail`, then COMBO.bailStun seconds of `stunned`):
 * - a flip caught less than COMBO.catchToLand of the way round, on the ground (upstream);
 * - a slam: an `impact` closing at COMBO.slamSpeed or more along the normal (board.js's `closing`), while not stunned;
 * - `bail(reason)` from outside.
 *
 * No DOM, no three.js: the board is read through `TrackerBoard` and the events as plain objects.
 */
import { COMBO } from '../../shared/rules/combo';
import { GRIND_MAX_SECONDS, MIN_GRIND_SECONDS, type ComboTrick } from '../../shared/rules/tricks';

/** What the tracker reads of the vendored board. */
export interface TrackerBoard {
  /** Yaw of the board's forward, radians (`board.heading`). */
  readonly heading: number;
  /** `airborne`: off the ground a moment without a pop (a bump), so a spin there counts (optional: no bump airs). */
  readonly state: { readonly isGrinding: boolean; readonly anyProbeGrounded: boolean; readonly airborne?: boolean };
}

/** A board event as the vendored board emits it (only the fields the tracker reads). */
export interface TrackerEvent {
  type: string;
  /** ollie: the flip drawn, or null for a plain ollie. */
  trick?: { id: string } | null;
  /** flipLanded */
  completion?: number;
  onRail?: boolean;
  /** grindStart, grindEnd */
  style?: string;
  seconds?: number;
  jumped?: boolean;
  /** vertLanded */
  height?: number;
  /** impact: speed along the normal. */
  closing?: number;
}

export type BailReason = 'catch' | 'slam' | (string & {});

interface Air {
  /** Radians turned since the air began (signed sum). */
  yaw: number;
  lastHeading: number;
  /** The pop's trick: 'Ollie', a flip id, or null (no pop). */
  trick: string | null;
  vert: boolean;
  metres: number;
}

const RAD = 180 / Math.PI;

export class ComboTracker {
  /** Seconds on the ground to start the next trick (the game sets it from `stats.linkWindow`). */
  linkWindow = COMBO.linkWindow;
  /** The link window ran out with tricks in the combo: they are banked (the list is cleared after this). */
  onBank: ((tricks: ComboTrick[]) => void) | null = null;
  /** A bail: the combo is lost (`lost` is what it held). */
  onBail: ((reason: BailReason, lost: ComboTrick[]) => void) | null = null;
  /** Seconds of stun left after a bail. */
  stunLeft = 0;

  private list: ComboTrick[] = [];
  private air: Air | null = null;
  private pendingGrind: { id: string; seconds: number } | null = null;
  /** The grind in the list that is still going (its seconds tick). */
  private liveGrind: ComboTrick | null = null;
  /** Infinity: waiting for the landing; a number: the link window running. */
  private link = Infinity;
  private grinding = false;

  /** The running combo (do not change it; it is replaced when banked or lost). */
  get tricks(): readonly ComboTrick[] {
    return this.list;
  }

  /** Seconds left to start the next trick, or null while a trick is under way (in the air, on a rail) or no combo. */
  get linkLeft(): number | null {
    if (!this.list.length || this.air || this.grinding || this.link === Infinity) return null;
    return Math.max(0, this.link);
  }

  /**
   * Seconds left before the line lets go of the board (GRIND_MAX_SECONDS from the grind's start), or null when no
   * grind is counting.
   */
  get grindLeft(): number | null {
    if (!this.grinding) return null;
    const seconds = this.pendingGrind?.seconds ?? this.liveGrind?.seconds;
    if (seconds == null) return null;
    const left = GRIND_MAX_SECONDS - seconds;
    return left > 1e-6 ? left : 0;
  }

  /** The grind has lasted GRIND_MAX_SECONDS: the game makes the board leave the line (LocalSkater.leaveGrind). */
  get grindOver(): boolean {
    return this.grindLeft === 0;
  }

  get stunned(): boolean {
    return this.stunLeft > 0;
  }

  /** One fixed tick: this tick's board events, then the air's spin, the grind's time and the link window. */
  step(dt: number, board: TrackerBoard, events: readonly TrackerEvent[]): void {
    if (this.stunLeft > 0) this.stunLeft = Math.max(0, this.stunLeft - dt);
    for (const e of events) this.event(e, board);
    this.grinding = board.state.isGrinding;
    // New (upstream only reads airs from the pop): off a bump with no pop, the air begins once the board is airborne.
    if (!this.air && !this.grinding && board.state.airborne) this.beginAir(board);
    const a = this.air;
    if (a) {
      let d = board.heading - a.lastHeading;
      d = Math.atan2(Math.sin(d), Math.cos(d));
      a.yaw += d;
      a.lastHeading = board.heading;
      // A bump's air (no pop) has no `land` event of its own: it ends when the wheels are down again. Without this a
      // flicker of `airborne` after a landing kept an air open for ever and the link window never ran out.
      if (!a.trick && !a.vert && board.state.anyProbeGrounded && !board.state.airborne) this.endAir();
    }
    if (this.grinding) {
      const p = this.pendingGrind;
      if (p) {
        p.seconds += dt;
        if (p.seconds >= MIN_GRIND_SECONDS) this.countGrind(p.seconds);
      } else if (this.liveGrind) this.liveGrind.seconds = grindSeconds(this.liveGrind.seconds + dt);
    }
    if (this.list.length && this.link !== Infinity && !this.air && !this.grinding) {
      this.link -= dt;
      if (this.link <= 0) this.bank();
    }
  }

  /** A bail from outside (water, death): the combo is lost and the board stunned. */
  bail(reason: BailReason): void {
    const lost = this.list;
    this.clear();
    this.stunLeft = COMBO.bailStun;
    this.onBail?.(reason, lost);
  }

  /** A new round or a respawn: nothing running, no stun. */
  reset(): void {
    this.clear();
    this.stunLeft = 0;
  }

  private clear(): void {
    this.list = [];
    this.air = null;
    this.pendingGrind = null;
    this.liveGrind = null;
    this.link = Infinity;
  }

  private bank(): void {
    const tricks = this.list;
    this.clear();
    this.onBank?.(tricks);
  }

  private add(trick: ComboTrick): void {
    this.list.push(trick);
    this.link = Infinity; // in a trick: the window waits for the landing
  }

  private event(e: TrackerEvent, board: TrackerBoard): void {
    switch (e.type) {
      case 'ollie':
        this.beginAir(board);
        this.air!.trick = e.trick ? e.trick.id : 'Ollie';
        break;
      case 'vertPop':
        this.beginAir(board);
        this.air!.vert = true;
        break;
      case 'flipLanded':
        if ((e.completion ?? 1) < COMBO.catchToLand && !e.onRail) this.bail('catch');
        break;
      case 'grindStart':
        this.endAir();
        this.liveGrind = null;
        this.pendingGrind = { id: e.style ?? '50-50', seconds: 0 };
        this.grinding = true;
        break;
      case 'grindEnd': {
        if (this.pendingGrind) this.countGrind(Math.max(this.pendingGrind.seconds, e.seconds ?? 0));
        else if (this.liveGrind && e.seconds != null) this.liveGrind.seconds = grindSeconds(e.seconds);
        this.liveGrind = null;
        this.grinding = false;
        if (e.jumped || !board.state.anyProbeGrounded) this.beginAir(board);
        else this.landed();
        break;
      }
      case 'land':
        this.endAir();
        this.landed();
        break;
      case 'vertLanded': {
        const h = e.height ?? 0;
        if (this.air?.vert) this.air.metres = h;
        else {
          const last = this.list[this.list.length - 1];
          if (last?.id === 'VertAir' && last.metres === 0) last.metres = h;
        }
        break;
      }
      case 'impact':
        if (!this.stunned && (e.closing ?? 0) >= COMBO.slamSpeed) this.bail('slam');
        break;
      default:
    }
  }

  private beginAir(board: TrackerBoard): void {
    if (this.air) return;
    this.air = { yaw: 0, lastHeading: board.heading, trick: null, vert: false, metres: 0 };
  }

  /** The air's trick lands (on the ground or a rail). */
  private endAir(): void {
    const a = this.air;
    if (!a) return;
    this.air = null;
    const spin = Math.abs(a.yaw) * RAD;
    const spun = Math.floor((spin + 50) / 180) > 0;
    if (a.vert) {
      // Upstream names a vert air after its flip only when it did not spin; an Air otherwise.
      if (a.trick && a.trick !== 'Ollie' && !spun) this.add({ id: a.trick, spin: 0, seconds: 0, metres: 0 });
      else this.add({ id: 'VertAir', spin: spun ? spin : 0, seconds: 0, metres: a.metres });
      return;
    }
    if (!a.trick) {
      if (spun) this.add({ id: 'Spin', spin, seconds: 0, metres: 0 });
      return;
    }
    this.add({ id: a.trick, spin: spun ? spin : 0, seconds: 0, metres: 0 });
  }

  private countGrind(seconds: number): void {
    const p = this.pendingGrind;
    this.pendingGrind = null;
    if (!p || seconds < MIN_GRIND_SECONDS) return;
    const trick = { id: p.id, spin: 0, seconds: grindSeconds(seconds), metres: 0 };
    this.add(trick);
    this.liveGrind = this.grinding ? trick : null;
  }

  private landed(): void {
    if (this.list.length) this.link = this.linkWindow;
  }
}

/**
 * A grind's seconds as reported: never more than GRIND_MAX_SECONDS (the board leaves the line then; its own count at
 * the end is a tick or two over), which the room takes with a second to spare (`COMBO_LIMITS.maxGrindSeconds`).
 */
function grindSeconds(seconds: number): number {
  return Math.min(seconds, GRIND_MAX_SECONDS);
}
