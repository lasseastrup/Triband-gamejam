/**
 * Health: bar and number, a hit flash (with a red edge on the screen), regeneration, the shield with its seconds, and
 * a low-health warning.
 */
import { animate, ClassSlot, el, show, StyleSlot, svg, TextSlot } from '../dom';

const HEART = 'M12 21s-7.5-4.6-9.6-9.3C.9 8.3 3 4.5 6.6 4.5c2.2 0 3.6 1.2 5.4 3.2 1.8-2 3.2-3.2 5.4-3.2 3.6 0 5.7 3.8 4.2 7.2C19.5 16.4 12 21 12 21z';
const SHIELD = 'M12 2 20 5v6.5c0 5-3.4 8.7-8 10.5-4.6-1.8-8-5.5-8-10.5V5z';

/** Below this share of max HP the bar warns. */
export const LOW_HP = 0.3;

export class Health {
  readonly root: HTMLDivElement;
  private readonly fill: StyleSlot;
  private readonly ghost: StyleSlot;
  private readonly num: TextSlot;
  private readonly shieldEl: HTMLDivElement;
  private readonly shieldText: TextSlot;
  private readonly bar: HTMLDivElement;
  private readonly cls: ClassSlot;
  private readonly edge: HTMLDivElement;
  private readonly lowEdge: HTMLDivElement;
  private hp = 100;
  private maxHp = 100;
  private shown = 1;
  /** The trailing "damage taken" bar: lags behind, then catches up. */
  private ghostShare = 1;
  private ghostHold = 0;
  private shieldUntil = 0;
  private regenUntil = 0;
  private alive = true;
  private now = 0;
  private started = false;

  constructor(parent: HTMLElement, edgeParent: HTMLElement) {
    this.root = el('div', 'sp-hp');
    parent.append(this.root);
    this.root.append(svg('0 0 24 24', [HEART], 'sp-hp-heart'));
    this.bar = el('div', 'sp-hp-bar', this.root);
    this.ghost = new StyleSlot(el('div', 'sp-hp-ghost', this.bar));
    this.fill = new StyleSlot(el('div', 'sp-hp-fill', this.bar));
    el('div', 'sp-hp-sheen', this.bar);
    this.num = new TextSlot(el('div', 'sp-hp-num sp-txt', this.root));
    this.shieldEl = el('div', 'sp-hp-shield', this.root);
    this.shieldEl.append(svg('0 0 24 24', [SHIELD]));
    this.shieldText = new TextSlot(el('span', '', this.shieldEl));
    this.cls = new ClassSlot(this.root);
    this.edge = el('div', 'sp-edge', edgeParent);
    // A separate layer: the hit flash animates the first one's opacity, the warning pulses this one in CSS.
    this.lowEdge = el('div', 'sp-edge-low', edgeParent);
    show(this.lowEdge, false);
    show(this.shieldEl, false);
  }

  set(hp: number, maxHp: number, shield: number, alive: boolean, now: number): void {
    const prev = this.hp;
    this.maxHp = Math.max(1, maxHp);
    this.hp = Math.max(0, Math.min(this.maxHp, hp));
    this.shieldUntil = shield > 0 ? now + shield : 0;
    const wasAlive = this.alive;
    this.alive = alive;
    if (!this.started) {
      this.started = true;
      this.shown = this.ghostShare = this.hp / this.maxHp;
      return;
    }
    if (this.hp < prev - 0.5 && alive) this.hit(prev - this.hp);
    else if (this.hp > prev + 0.01 && wasAlive && alive) this.regenUntil = now + 1.2;
  }

  /** A hit landed on the player (also called from `hits` for an instant flash before the next state arrives). */
  hit(amount: number): void {
    this.ghostHold = 0.45;
    animate(this.bar, [
      { transform: 'translateX(0)' },
      { transform: 'translateX(-6px)' },
      { transform: 'translateX(5px)' },
      { transform: 'translateX(-3px)' },
      { transform: 'translateX(0)' },
    ], { duration: 260 });
    animate(this.bar.querySelector('.sp-hp-sheen')!, [{ opacity: 0.95 }, { opacity: 0 }], { duration: 300 });
    const strength = Math.min(1, 0.45 + amount / 40);
    animate(this.edge, [{ opacity: strength }, { opacity: 0 }], { duration: 550, easing: 'ease-out' });
  }

  render(now: number, dt: number): void {
    this.now = now;
    const share = this.hp / this.maxHp;
    // The bar eases down quickly (it must read as the hit), up smoothly (regeneration).
    this.shown += (share - this.shown) * Math.min(1, dt * (share < this.shown ? 20 : 6));
    if (Math.abs(share - this.shown) < 0.001) this.shown = share;
    this.ghostHold -= dt;
    if (this.ghostShare < this.shown) this.ghostShare = this.shown;
    else if (this.ghostHold <= 0) this.ghostShare += (this.shown - this.ghostShare) * Math.min(1, dt * 5);
    this.fill.transform(`scaleX(${Math.round(this.shown * 500) / 500})`);
    this.ghost.transform(`scaleX(${Math.round(this.ghostShare * 500) / 500})`);
    this.num.set(String(Math.ceil(this.hp)));
    const shield = this.shieldUntil - now;
    show(this.shieldEl, shield > 0.05 && this.alive);
    if (shield > 0.05) this.shieldText.set(shield.toFixed(1));
    const low = this.alive && share < LOW_HP;
    this.cls.set('sp-low', low);
    this.cls.set('sp-shielded', shield > 0.05 && this.alive);
    this.cls.set('sp-regen', now < this.regenUntil && share < 1);
    this.cls.set('sp-dead', !this.alive);
    show(this.lowEdge, low);
  }

  snapshot(): { hp: number; max: number; shield: number; low: boolean } {
    return {
      hp: Math.ceil(this.hp),
      max: this.maxHp,
      shield: Math.max(0, Math.round((this.shieldUntil - this.now) * 10) / 10),
      low: this.alive && this.hp / this.maxHp < LOW_HP,
    };
  }
}
