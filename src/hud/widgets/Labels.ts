/**
 * World-anchored labels, positioned by the game in screen pixels: name tags with a small health bar over other
 * skaters (pooled by player id, hidden when not refreshed in a frame), damage numbers that pop and float (a fixed
 * ring of nodes), and an off-screen pointer. Positions are written as transforms only.
 */
import { animate, el, StyleSlot, TextSlot } from '../dom';
import { formatPoints, shortName } from '../format';
import { KeyedPool, RingPool } from '../pool';

interface TagNodes {
  root: HTMLDivElement;
  pos: StyleSlot;
  name: TextSlot;
  level: TextSlot;
  hp: StyleSlot;
  hpEl: HTMLDivElement;
  colour: string;
  low: boolean;
}

interface NumberNodes {
  root: HTMLDivElement;
  text: HTMLSpanElement;
}

export interface TagOptions {
  /** The player's colour (a CSS colour from our own palette, not from the wire). */
  colour?: string;
  level?: number;
  /** 0..1 of a tag's normal size, for distance (default 1). */
  scale?: number;
}

export type DamageKind = 'mine' | 'other' | 'me';

const NUMBER_LIFE = 0.9;
const NUMBERS = 40;

export class Labels {
  readonly root: HTMLDivElement;
  private readonly tags: KeyedPool<TagNodes>;
  private readonly numbers: RingPool<NumberNodes>;
  private readonly pointerEl: HTMLDivElement;
  private readonly pointerPos: StyleSlot;
  private pointerOn = false;
  private now = 0;
  private w = 1280;
  private h = 720;

  constructor(parent: HTMLElement) {
    this.root = el('div', 'sp-labels', parent);
    this.tags = new KeyedPool(() => this.makeTag(), (t) => (t.root.hidden = true));
    this.numbers = new RingPool(NUMBERS, () => {
      const root = el('div', 'sp-dmg', this.root);
      root.hidden = true;
      return { root, text: el('span', 'sp-txt', root) };
    });
    this.pointerEl = el('div', 'sp-ptr', this.root);
    el('i', '', this.pointerEl);
    this.pointerEl.hidden = true;
    this.pointerPos = new StyleSlot(this.pointerEl);
  }

  resize(w: number, h: number): void {
    this.w = w;
    this.h = h;
  }

  /** A skater's tag this frame at (x, y) screen px (the point above their head). */
  tag(id: string, name: string, hpShare: number, x: number, y: number, opts: TagOptions = {}): void {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    const { item: t, fresh } = this.tags.touch(id);
    if (fresh) t.root.hidden = false;
    t.name.set(shortName(name, 14));
    t.level.set(opts.level ? String(opts.level) : '');
    const share = Math.min(1, Math.max(0, hpShare));
    t.hp.transform(`scaleX(${Math.round(share * 50) / 50})`);
    const low = share < 0.3;
    if (low !== t.low) {
      t.low = low;
      t.hpEl.classList.toggle('sp-low', low);
    }
    const colour = opts.colour ?? '';
    if (colour !== t.colour) {
      t.colour = colour;
      t.root.style.setProperty('--sp-tag', colour || '#ffffff');
    }
    const s = Math.round(Math.min(1.2, Math.max(0.55, opts.scale ?? 1)) * 20) / 20;
    t.pos.transform(`translate3d(${Math.round(x)}px, ${Math.round(y)}px, 0) scale(${s})`);
  }

  /** A damage number at (x, y): yours (dealt by you), someone else's, or one you took. Kills are bigger. */
  damage(x: number, y: number, amount: number, kind: DamageKind, kill = false): void {
    if (!Number.isFinite(x) || !Number.isFinite(y) || !(amount > 0)) return;
    const n = this.numbers.take(this.now);
    n.root.hidden = false;
    n.root.className = `sp-dmg sp-dmg-${kind}${kill ? ' sp-dmg-kill' : ''}`;
    n.text.textContent = kill ? `${formatPoints(Math.max(1, Math.round(amount)))}!` : formatPoints(Math.max(1, Math.round(amount)));
    n.root.style.transform = `translate3d(${Math.round(x)}px, ${Math.round(y)}px, 0)`;
    // A little sideways scatter so a burst of hits does not stack into one blob.
    const dx = ((this.numbers.busyCount * 29) % 41) - 20;
    const up = kill ? 70 : 48;
    animate(n.text, [
      { transform: 'translate(-50%, 0) scale(.3)', opacity: 0 },
      { transform: `translate(calc(-50% + ${dx * 0.3}px), -${up * 0.3}px) scale(${kill ? 1.6 : 1.25})`, opacity: 1, offset: 0.18 },
      { transform: `translate(calc(-50% + ${dx * 0.6}px), -${up * 0.6}px) scale(1)`, opacity: 1, offset: 0.6 },
      { transform: `translate(calc(-50% + ${dx}px), -${up}px) scale(.9)`, opacity: 0 },
    ], { duration: NUMBER_LIFE * 1000, easing: 'ease-out', fill: 'forwards' });
  }

  /**
   * An arrow at the screen's edge toward (x, y) when that point is off screen (or behind the camera: pass
   * `behind`), or nothing when `x` is null or the point is on screen.
   */
  pointer(x: number | null, y = 0, behind = false): void {
    const off = x !== null && (behind || x < 0 || y < 0 || x > this.w || y > this.h);
    if (off !== this.pointerOn) {
      this.pointerOn = off;
      this.pointerEl.hidden = !off;
    }
    if (!off || x === null) return;
    const cx = this.w / 2;
    const cy = this.h / 2;
    let dx = x - cx;
    let dy = y - cy;
    if (behind) [dx, dy] = [-dx, Math.abs(dy) + this.h];
    const margin = 36;
    const k = Math.min((cx - margin) / Math.max(1e-3, Math.abs(dx)), (cy - margin) / Math.max(1e-3, Math.abs(dy)));
    const px = cx + dx * k;
    const py = cy + dy * k;
    const deg = Math.round((Math.atan2(dy, dx) * 180) / Math.PI);
    this.pointerPos.transform(`translate3d(${Math.round(px)}px, ${Math.round(py)}px, 0) rotate(${deg}deg)`);
  }

  /** End of the game's frame of labels: tags not refreshed hide; finished numbers hide. */
  sweep(now: number): void {
    this.now = now;
    this.tags.sweep();
    for (const n of this.numbers.expire(now, NUMBER_LIFE)) n.root.hidden = true;
  }

  clear(): void {
    this.tags.clear();
    this.pointer(null);
  }

  snapshot(): { tags: number; numbers: number } {
    return { tags: this.tags.size, numbers: this.numbers.busyCount };
  }

  private makeTag(): TagNodes {
    const root = el('div', 'sp-tag', this.root);
    const top = el('div', 'sp-tag-top', root);
    const level = el('span', 'sp-tag-lv', top);
    const name = el('span', 'sp-tag-name sp-txt', top);
    const bar = el('div', 'sp-tag-bar', root);
    const hpEl = el('div', 'sp-tag-hp', bar);
    return {
      root,
      pos: new StyleSlot(root),
      name: new TextSlot(name),
      level: new TextSlot(level),
      hp: new StyleSlot(hpEl),
      hpEl,
      colour: '',
      low: false,
    };
  }
}
