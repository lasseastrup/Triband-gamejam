/**
 * The level-up cards: three across the top (strips on a narrow portrait screen), so the board below stays in view
 * while the player keeps skating. The `OfferModel` decides selection, timeout and the pick; this draws them.
 */
import type { MenuAction } from '../../game/input/Input';
import type { OfferMsg } from '../../shared/protocol';
import { cardById, FAMILY_COLOURS } from '../../shared/rules';
import { FAMILY_NAMES } from '../catalog';
import { animate, cancelAnimations, ClassSlot, EASE_BACK, EASE_OUT, el, show, StyleSlot, TextSlot } from '../dom';
import { OfferModel, type Pick } from '../offerModel';

/** The device the player last used: what the card caps and the hint say. */
export type Device = 'keyboard' | 'gamepad' | 'touch';

/**
 * While riding, the game sends only menu1..3 (the steering keys and the ollie stay skating), so the caps name exactly
 * those: 1 2 3, or the pad's left, top and right face buttons. Touch taps the card and needs no cap.
 */
const CAPS: Record<Device, readonly string[]> = { keyboard: ['1', '2', '3'], gamepad: ['X', 'Y', 'B'], touch: ['', '', ''] };
const HINTS: Record<Device, string> = { keyboard: 'Press 1, 2 or 3', gamepad: 'Press X, Y or B', touch: 'Tap a card' };

interface CardNodes {
  root: HTMLButtonElement;
  cls: ClassSlot;
}

/** Seconds the picked card is celebrated before the cards leave. */
const CELEBRATE = 0.9;

export class Cards {
  readonly root: HTMLDivElement;
  readonly model = new OfferModel();
  /** A pick to send (`pick` message), made by the player. */
  onPick: ((pick: Pick, cardId: string) => void) | null = null;
  /** Any card taken (player, timeout or room), for notices. */
  onTaken: ((cardId: string, level: number) => void) | null = null;
  private readonly row: HTMLDivElement;
  private readonly timerFill: StyleSlot;
  private readonly timerText: TextSlot;
  private readonly cards: CardNodes[] = [];
  private readonly cls: ClassSlot;
  private leaveAt = Infinity;
  private now = 0;
  private reported = false;
  private device: Device = 'keyboard';
  private readonly hint: TextSlot;

  constructor(parent: HTMLElement) {
    this.root = el('div', 'sp-cards', parent);
    this.root.dataset.ui = '';
    this.root.setAttribute('role', 'dialog');
    this.root.setAttribute('aria-label', 'Level up: choose an upgrade');
    const head = el('div', 'sp-cards-head', this.root);
    el('div', 'sp-cards-title sp-txt', head, 'LEVEL UP!');
    el('div', 'sp-cards-shield', head, 'Shielded · keep skating');
    const timer = el('div', 'sp-cards-timer', head);
    this.timerFill = new StyleSlot(el('div', 'sp-cards-timer-fill', timer));
    this.timerText = new TextSlot(el('div', 'sp-cards-timer-text sp-txt', head));
    this.row = el('div', 'sp-cards-row', this.root);
    for (let i = 0; i < 3; i++) {
      const b = el('button', 'sp-card', this.row);
      b.type = 'button';
      b.dataset.ui = '';
      b.addEventListener('click', () => this.take(this.model.click(i)));
      this.cards.push({ root: b, cls: new ClassSlot(b) });
    }
    const hint = el('div', 'sp-cards-hint', this.root);
    this.hint = new TextSlot(el('span', 'sp-hint-text', hint, HINTS.keyboard));
    this.cls = new ClassSlot(this.root);
    this.cls.set('sp-dev-keyboard', true);
    show(this.root, false);
  }

  /** The caps and the hint follow the device; cards already shown are relabelled in place. */
  setDevice(device: Device): void {
    if (device === this.device) return;
    this.cls.set(`sp-dev-${this.device}`, false);
    this.device = device;
    this.cls.set(`sp-dev-${device}`, true);
    this.hint.set(HINTS[device]);
    this.cards.forEach((c, i) => {
      const cap = c.root.querySelector('.sp-card-key');
      if (cap) cap.textContent = CAPS[device][i];
    });
  }

  get open(): boolean {
    return this.model.state === 'open';
  }

  offer(msg: OfferMsg, now: number): void {
    this.model.open(msg, now);
    this.now = now;
    this.leaveAt = Infinity;
    this.reported = false;
    if (this.model.state !== 'open') return this.hide();
    this.model.cards.forEach((c, i) => this.fill(i, c.id, c.level));
    for (let i = 0; i < this.cards.length; i++) show(this.cards[i].root, i < this.model.cards.length);
    cancelAnimations(this.root);
    show(this.root, true);
    this.cls.set('sp-taken', false);
    this.cards.forEach((c, i) => {
      cancelAnimations(c.root);
      c.cls.set('sp-picked', false);
      c.cls.set('sp-out', false);
      animate(c.root, [
        { transform: 'translateY(-60%) rotate(-6deg) scale(.6)', opacity: 0 },
        { transform: 'translateY(0) rotate(0) scale(1)', opacity: 1 },
      ], { duration: 380, delay: i * 70, easing: EASE_BACK, fill: 'backwards' });
    });
  }

  /** The room says which card was taken (this player's `picked`). */
  picked(cardId: string): void {
    const p = this.model.confirm(cardId);
    if (p) this.celebrate(p, false);
  }

  /** Closes at once (a phase change). */
  hide(): void {
    this.model.close();
    this.leaveAt = Infinity;
    show(this.root, false);
  }

  menu(a: MenuAction): boolean {
    if (!this.open) return false;
    this.take(this.model.action(a));
    return true;
  }

  render(now: number): void {
    this.now = now;
    if (this.root.hidden) return;
    const timeout = this.model.tick(now);
    if (timeout) this.celebrate(timeout, true);
    if (this.model.state === 'open') {
      this.timerFill.transform(`scaleX(${Math.round(this.model.fraction(now) * 500) / 500})`);
      this.timerText.set(`${Math.ceil(this.model.left(now))}`);
      this.cls.set('sp-hurry', this.model.left(now) < 2);
    }
    if (now >= this.leaveAt || (this.model.state === 'closed' && !this.root.hidden)) this.hide();
  }

  snapshot(): { open: boolean; state: string; cards: string[]; selected: number; taken: number | null; left: number; device: Device; caps: string[]; hint: string } {
    return {
      device: this.device,
      caps: this.cards.map((c) => c.root.querySelector('.sp-card-key')?.textContent ?? ''),
      hint: HINTS[this.device],
      open: !this.root.hidden,
      state: this.model.state,
      cards: this.model.cards.map((c) => c.id),
      selected: this.model.selected,
      taken: this.model.taken?.index ?? null,
      left: Math.round(this.model.left(this.now) * 10) / 10,
    };
  }

  private take(p: Pick | null): void {
    if (!p) return;
    const card = this.model.cards[p.index];
    if (card) this.onPick?.(p, card.id);
    this.celebrate(p, false);
  }

  private celebrate(p: Pick, timeout: boolean): void {
    const card = this.model.cards[p.index];
    this.cls.set('sp-taken', true);
    this.cards.forEach((c, i) => {
      cancelAnimations(c.root);
      c.cls.set('sp-picked', i === p.index);
      c.cls.set('sp-out', i !== p.index);
      if (i === p.index) {
        animate(c.root, [
          { transform: 'scale(1)' },
          { transform: 'scale(1.12) rotate(-2deg)', offset: 0.35 },
          { transform: 'scale(1.04) rotate(-1deg)' },
        ], { duration: 420, easing: EASE_BACK, fill: 'forwards' });
      } else {
        animate(c.root, [
          { transform: 'translateY(0) rotate(0)', opacity: 1 },
          { transform: `translateY(80%) rotate(${i < p.index ? -14 : 14}deg) scale(.8)`, opacity: 0 },
        ], { duration: 360, easing: EASE_OUT, fill: 'forwards' });
      }
    });
    this.timerText.set(timeout ? 'AUTO' : '✓');
    this.leaveAt = this.now + CELEBRATE;
    animate(this.root, [{ opacity: 1 }, { opacity: 0 }], { duration: 250, delay: CELEBRATE * 1000 - 260, fill: 'forwards' });
    if (card && !this.reported) {
      this.reported = true;
      this.onTaken?.(card.id, card.level);
    }
  }

  private fill(i: number, id: string, level: number): void {
    const def = cardById(id);
    const b = this.cards[i].root;
    const colour = def ? FAMILY_COLOURS[def.family] : '#cccccc';
    b.style.setProperty('--sp-fam', colour);
    b.replaceChildren();
    const top = el('div', 'sp-card-top', b);
    el('span', 'sp-card-fam', top, def ? FAMILY_NAMES[def.family] : 'Card');
    el('span', `sp-card-key sp-cap-${i}`, top, CAPS[this.device][i]);
    el('div', 'sp-card-name', b, def?.name ?? id);
    el('div', 'sp-card-line', b, def ? def.describe(level) : '');
    const foot = el('div', 'sp-card-foot', b);
    const max = def?.maxLevel ?? 1;
    const pips = el('span', 'sp-card-pips', foot);
    if (max > 1) {
      for (let k = 1; k <= max; k++) el('i', k < level ? 'sp-pip sp-pip-have' : k === level ? 'sp-pip sp-pip-new' : 'sp-pip', pips);
      el('span', 'sp-card-lv', foot, `LV ${level}/${max}`);
    } else {
      el('span', 'sp-card-lv', foot, def?.family === 'trick' ? 'NEW TRICK' : 'ONE-OFF');
    }
    if (i === 0) el('span', 'sp-card-auto', b, 'AUTO');
    b.setAttribute('aria-label', `${i + 1}: ${def?.name ?? id}, ${def ? def.describe(level) : ''} Level ${level} of ${max}.`);
  }
}
