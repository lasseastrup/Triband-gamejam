/**
 * The level-up offer as a model: three cards, the selection, the timer to `until` (room time) and how a pick is made.
 *
 * - `menu1..3` (and a tap or click) take that card at once;
 * - `menuLeft` / `menuRight` move the selection, `confirm` takes the selected card;
 * - when the time runs out, the first card is the one the room takes, so it is marked from the start and shown taken.
 *
 * A pick is made once: the model reports it, then ignores everything until the next offer.
 */
import type { MenuAction } from '../game/input/Input';
import { OFFER } from '../shared/rules';
import type { OfferMsg } from '../shared/protocol';

export type OfferState = 'closed' | 'open' | 'taken';

export interface OfferCard {
  id: string;
  level: number;
}

export interface Pick {
  /** 0..2 */
  index: number;
  /** The offer's `n`, for the `pick` message. */
  n: number;
  /** How it was taken: by the player, or by the clock running out. */
  by: 'player' | 'timeout' | 'room';
}

export class OfferModel {
  state: OfferState = 'closed';
  cards: OfferCard[] = [];
  n = -1;
  until = 0;
  /** When the offer arrived (room time), for the timer's full length. */
  openedAt = 0;
  selected = 0;
  taken: Pick | null = null;

  open(msg: OfferMsg, now: number): void {
    this.cards = msg.cards.slice(0, OFFER.cards).map(([id, level]) => ({ id, level }));
    this.n = msg.n;
    this.until = msg.until;
    // An offer re-sent after a reconnect has less time left than the full six seconds; the timer shows what is left.
    this.openedAt = Math.min(now, msg.until - 0.001);
    this.selected = 0;
    this.taken = null;
    this.state = this.cards.length > 0 ? 'open' : 'closed';
  }

  close(): void {
    this.state = 'closed';
    this.taken = null;
  }

  /** Seconds left to choose. */
  left(now: number): number {
    return Math.max(0, this.until - now);
  }

  /** 1 when the offer arrived, 0 when the time is up. */
  fraction(now: number): number {
    const full = Math.max(0.001, this.until - this.openedAt);
    return Math.min(1, Math.max(0, (this.until - now) / full));
  }

  /** A menu action: returns the pick it makes, if any. */
  action(a: MenuAction): Pick | null {
    if (this.state !== 'open') return null;
    const count = this.cards.length;
    switch (a) {
      case 'menu1':
        return this.take(0, 'player');
      case 'menu2':
        return this.take(1, 'player');
      case 'menu3':
        return this.take(2, 'player');
      case 'menuLeft':
        this.selected = (this.selected + count - 1) % count;
        return null;
      case 'menuRight':
        this.selected = (this.selected + 1) % count;
        return null;
      case 'confirm':
        return this.take(this.selected, 'player');
    }
  }

  /** A tap or click on card `index`. */
  click(index: number): Pick | null {
    if (this.state !== 'open') return null;
    return this.take(index, 'player');
  }

  /** Per frame: when the time runs out the room takes the first card. */
  tick(now: number): Pick | null {
    if (this.state !== 'open' || now < this.until) return null;
    return this.take(0, 'timeout');
  }

  /** The room says which card was taken (`picked` for this player): show that one, whatever was predicted. */
  confirm(cardId: string): Pick | null {
    const index = this.cards.findIndex((c) => c.id === cardId);
    if (index < 0 || this.state === 'closed') return null;
    if (this.taken && this.taken.index === index) return null;
    this.state = 'taken';
    this.taken = { index, n: this.n, by: 'room' };
    return this.taken;
  }

  private take(index: number, by: Pick['by']): Pick | null {
    if (index < 0 || index >= this.cards.length) return null;
    this.state = 'taken';
    this.selected = index;
    this.taken = { index, n: this.n, by };
    return this.taken;
  }
}
