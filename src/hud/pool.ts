/**
 * Node pools for the world-anchored labels, kept free of the DOM so they are tested in Node: the widgets give them a
 * factory and a way to show or hide an item.
 *
 * - `RingPool`: a fixed number of short-lived items (damage numbers). Taking one when all are busy reuses the oldest,
 *   so a storm of hits costs nothing more than the pool.
 * - `KeyedPool`: one item per key (name tags), refreshed every frame; `sweep` hides those not refreshed since the last
 *   sweep and keeps them for reuse, so skaters leaving and joining never create or remove nodes after warm-up.
 */

export interface RingItem<T> {
  item: T;
  /** When it was taken (any clock the caller uses). */
  since: number;
  busy: boolean;
}

export class RingPool<T> {
  readonly slots: RingItem<T>[];
  private next = 0;

  constructor(size: number, make: (i: number) => T) {
    this.slots = Array.from({ length: Math.max(1, size) }, (_, i) => ({ item: make(i), since: -Infinity, busy: false }));
  }

  /** A free item, else the oldest busy one. */
  take(now: number): T {
    let pick = -1;
    for (let k = 0; k < this.slots.length; k++) {
      const i = (this.next + k) % this.slots.length;
      if (!this.slots[i].busy) {
        pick = i;
        break;
      }
    }
    if (pick < 0) {
      let oldest = 0;
      for (let i = 1; i < this.slots.length; i++) if (this.slots[i].since < this.slots[oldest].since) oldest = i;
      pick = oldest;
    }
    const slot = this.slots[pick];
    slot.busy = true;
    slot.since = now;
    this.next = (pick + 1) % this.slots.length;
    return slot.item;
  }

  /** Frees the items taken more than `life` ago; returns them so the caller can hide them. */
  expire(now: number, life: number, out: T[] = []): T[] {
    for (const s of this.slots) {
      if (s.busy && now - s.since >= life) {
        s.busy = false;
        out.push(s.item);
      }
    }
    return out;
  }

  get busyCount(): number {
    return this.slots.reduce((n, s) => n + (s.busy ? 1 : 0), 0);
  }
}

export class KeyedPool<T> {
  private readonly live = new Map<string, { item: T; touched: number }>();
  private readonly spare: T[] = [];
  private frame = 0;
  created = 0;

  constructor(
    private readonly make: () => T,
    private readonly hide: (item: T) => void,
  ) {}

  /** The item for `key`, marked as used this frame (a spare one, or a new one when there is none). */
  touch(key: string): { item: T; fresh: boolean } {
    let e = this.live.get(key);
    let fresh = false;
    if (!e) {
      const item = this.spare.pop() ?? (this.created++, this.make());
      e = { item, touched: this.frame };
      this.live.set(key, e);
      fresh = true;
    }
    e.touched = this.frame;
    return { item: e.item, fresh };
  }

  /** Hides and keeps for reuse every item not touched since the last sweep. */
  sweep(): number {
    let hidden = 0;
    for (const [key, e] of this.live) {
      if (e.touched !== this.frame) {
        this.live.delete(key);
        this.hide(e.item);
        this.spare.push(e.item);
        hidden++;
      }
    }
    this.frame++;
    return hidden;
  }

  /** Hides everything. */
  clear(): void {
    for (const e of this.live.values()) {
      this.hide(e.item);
      this.spare.push(e.item);
    }
    this.live.clear();
  }

  get size(): number {
    return this.live.size;
  }

  get(key: string): T | undefined {
    return this.live.get(key)?.item;
  }
}
