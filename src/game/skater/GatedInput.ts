/**
 * An input source that goes neutral while a predicate says so (stunned after a bail, the round's countdown, dead), so
 * the board coasts: no stick, no action button.
 *
 *   const input = new GatedInput(gameInput, () => tracker.stunned || countdown > 0);
 *   const frame = input.sample(dt);   // the inner source is still sampled, so its scripted clocks keep running
 *
 * A neutral frame lets go of the action button. If the board was charging an ollie, that reads as a release and it
 * pops, so on a bail also call `cancelOllieCharge(board)`: the crouch ends without a pop.
 */
import type { InputFrame, InputSource } from '../input/Input';

const NEUTRAL: InputFrame = Object.freeze({ move: Object.freeze({ x: 0, y: 0 }), action: false });

export class GatedInput implements InputSource {
  constructor(
    private readonly inner: InputSource,
    /** True: neutral input. */
    public gate: () => boolean,
  ) {}

  sample(dt: number): InputFrame {
    const frame = this.inner.sample(dt);
    return this.gate() ? NEUTRAL : frame;
  }
}

/** What cancelOllieCharge reaches into (the vendored board's ollie and flips). */
export interface ChargingBoard {
  ollie: { charging: boolean };
  flips?: { cancelCharge(): void } | null;
}

/** Ends an ollie charge without the pop (a crouch held into a bail). */
export function cancelOllieCharge(board: ChargingBoard): void {
  board.ollie.charging = false;
  board.flips?.cancelCharge();
}
