/** The XP bar along the top, with the level: fills smoothly, flashes and rolls over on a level-up. */
import { animate, EASE_BACK, el, StyleSlot, TextSlot } from '../dom';
import { formatPoints } from '../format';
import { XpModel } from '../xpModel';

export class XpBar {
  readonly root: HTMLDivElement;
  readonly model = new XpModel();
  private readonly fill: StyleSlot;
  private readonly flash: HTMLDivElement;
  private readonly badge: HTMLDivElement;
  private readonly level: TextSlot;
  private readonly numbers: TextSlot;
  private readonly track: HTMLDivElement;
  private xp = 0;
  private xpNext = 0;

  constructor(parent: HTMLElement) {
    this.root = el('div', 'sp-xp', parent);
    this.badge = el('div', 'sp-xp-badge', this.root);
    el('span', 'sp-xp-lv', this.badge, 'LV');
    this.level = new TextSlot(el('span', 'sp-xp-num', this.badge, '1'));
    this.track = el('div', 'sp-xp-track', this.root);
    this.fill = new StyleSlot(el('div', 'sp-xp-fill', this.track));
    this.flash = el('div', 'sp-xp-flash', this.track);
    this.numbers = new TextSlot(el('div', 'sp-xp-text sp-txt', this.root));
  }

  set(level: number, xp: number, xpNext: number): void {
    this.model.set(level, xp, xpNext);
    this.xp = xp;
    this.xpNext = xpNext;
  }

  /** A pulse when points are on their way (a bank). */
  pulse(): void {
    animate(this.track, [{ transform: 'scaleY(1)' }, { transform: 'scaleY(1.6)' }, { transform: 'scaleY(1)' }], { duration: 260, delay: 380 });
  }

  render(dt: number): void {
    const f = this.model.step(dt);
    this.fill.transform(`scaleX(${Math.round(f.fill * 1000) / 1000})`);
    this.level.set(String(f.level));
    this.numbers.set(this.model.pending > 0 ? 'LEVEL UP!' : `${formatPoints(this.xp)} / ${formatPoints(this.xpNext)}`);
    if (f.levelUps > 0) {
      animate(this.flash, [{ opacity: 1 }, { opacity: 0 }], { duration: 450, easing: 'ease-out' });
      animate(this.badge, [
        { transform: 'skewX(-10deg) scale(1)' },
        { transform: 'skewX(-10deg) scale(1.3) rotate(-4deg)' },
        { transform: 'skewX(-10deg) scale(1)' },
      ], { duration: 420, easing: EASE_BACK });
    }
  }

  snapshot(): { level: number; fill: number } {
    return { level: this.model.level, fill: Math.round(this.model.fill * 1000) / 1000 };
  }
}
