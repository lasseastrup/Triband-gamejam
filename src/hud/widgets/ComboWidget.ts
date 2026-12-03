/**
 * The combo, centre-low: the trick string, points × multiplier, the link window, and the bank or the bail. The
 * `ComboModel` decides what is shown; this draws it, rebuilding the string's nodes only when the string changes.
 */
import { ComboModel, type ComboEvent, type ComboInput, type ComboView } from '../comboModel';
import { animate, cancelAnimations, ClassSlot, EASE_BACK, EASE_OUT, el, show, StyleSlot, TextSlot } from '../dom';
import { formatMult, formatPoints, formatSeconds } from '../format';

export class ComboWidget {
  readonly root: HTMLDivElement;
  readonly model = new ComboModel();
  /** Called when a bank's total should fly to the score: the total and where it starts (screen px). */
  onBank: ((total: number, from: DOMRect, tier: number) => void) | null = null;
  private readonly line: HTMLDivElement;
  private readonly tricks: HTMLDivElement;
  private readonly score: HTMLDivElement;
  private readonly base: TextSlot;
  private readonly mult: TextSlot;
  private readonly multEl: HTMLSpanElement;
  private readonly linkWrap: HTMLDivElement;
  private readonly linkFill: StyleSlot;
  private readonly result: HTMLDivElement;
  private readonly total: TextSlot;
  private readonly grade: TextSlot;
  private readonly best: HTMLDivElement;
  private readonly bailEl: HTMLDivElement;
  private readonly cls: ClassSlot;
  private version = -1;
  private liveTick: { secs: TextSlot; pts: TextSlot } | null = null;
  private shownBase = 0;
  private popNewest = false;
  private readonly gradeEl: HTMLDivElement;

  constructor(parent: HTMLElement) {
    this.root = el('div', 'sp-combo', parent);
    this.root.setAttribute('aria-live', 'off');
    this.line = el('div', 'sp-combo-line', this.root);
    this.tricks = el('div', 'sp-combo-tricks sp-txt', this.line);
    this.score = el('div', 'sp-combo-score sp-txt', this.root);
    this.base = new TextSlot(el('span', 'sp-combo-base', this.score));
    this.multEl = el('span', 'sp-combo-mult', this.score);
    this.mult = new TextSlot(this.multEl);
    this.linkWrap = el('div', 'sp-combo-link', this.root);
    this.linkFill = new StyleSlot(el('div', 'sp-combo-link-fill', this.linkWrap));
    this.result = el('div', 'sp-combo-result', this.root);
    // The total and the best badge share a row: the badge adds no height over the board.
    const row = el('div', 'sp-combo-row', this.result);
    this.total = new TextSlot(el('div', 'sp-combo-total sp-txt', row));
    this.gradeEl = el('div', 'sp-combo-grade sp-txt', this.result);
    this.grade = new TextSlot(this.gradeEl);
    this.best = el('div', 'sp-combo-best', row, 'NEW BEST!');
    this.bailEl = el('div', 'sp-combo-bail sp-txt', this.root, 'BAIL!');
    this.cls = new ClassSlot(this.root);
    show(this.result, false);
    show(this.bailEl, false);
    this.cls.set('sp-idle', true);
  }

  /** Width and font size the string may use (on resize). */
  layout(widthPx: number, fontPx: number): void {
    this.root.style.setProperty('--sp-cfs', `${fontPx}px`);
    this.root.style.setProperty('--sp-cw', `${Math.round(widthPx)}px`);
    this.model.setRoom(widthPx, fontPx);
  }

  set(input: ComboInput | null): void {
    this.react(this.model.set(input));
  }

  bank(total?: number): void {
    this.react(this.model.bank(total));
  }

  bail(): void {
    this.react(this.model.bail());
  }

  /** Per frame (real seconds). */
  render(dt: number): void {
    this.react(this.model.step(dt));
    const v = this.model.view();
    if (v.version !== this.version && v.phase === 'live') this.rebuild(v);
    this.cls.set('sp-idle', v.phase === 'idle');
    this.cls.set('sp-live', v.phase === 'live');
    this.cls.set('sp-banked', v.phase === 'banked');
    this.cls.set('sp-bailed', v.phase === 'bailed');
    this.cls.set('sp-urgent', v.urgent);
    if (v.phase === 'live') {
      // Points count up quickly to the running base rather than jumping (a grind ticks smoothly).
      const target = v.base;
      this.shownBase = target < this.shownBase ? target : this.shownBase + (target - this.shownBase) * Math.min(1, dt * 18);
      if (target - this.shownBase < 1) this.shownBase = target;
      this.base.set(formatPoints(this.shownBase));
      this.mult.set(formatMult(Math.max(1, v.multiplier)));
      show(this.linkWrap, v.link !== null);
      if (v.link !== null) this.linkFill.transform(`scaleX(${Math.round(v.link * 400) / 400})`);
      if (this.liveTick) {
        const last = v.pieces[v.pieces.length - 1];
        if (last?.live) {
          this.liveTick.secs.set(formatSeconds(last.seconds));
          this.liveTick.pts.set(`+${formatPoints(last.points)}`);
        }
      }
    } else {
      show(this.linkWrap, false);
    }
  }

  /** What is on screen, for tests. */
  snapshot(): { phase: string; text: string; points: string; mult: string; total: string; grade: string; best: boolean } {
    const v = this.model.view();
    return {
      phase: v.phase,
      text: this.tricks.textContent ?? '',
      points: this.score.querySelector('.sp-combo-base')?.textContent ?? '',
      mult: this.multEl.textContent ?? '',
      total: v.phase === 'banked' ? (this.result.querySelector('.sp-combo-total')?.textContent ?? '') : '',
      grade: v.phase === 'banked' ? (v.grade?.word ?? '') : '',
      best: v.phase === 'banked' && v.best,
    };
  }

  private react(events: ComboEvent[]): void {
    for (const e of events) {
      switch (e) {
        case 'start':
          this.shownBase = 0;
          show(this.result, false);
          show(this.bailEl, false);
          cancelAnimations(this.line);
          cancelAnimations(this.score);
          animate(this.root, [{ transform: 'translateX(-50%) scale(.7)', opacity: 0 }, { transform: 'translateX(-50%) scale(1)', opacity: 1 }], {
            duration: 220,
            easing: EASE_BACK,
          });
          break;
        case 'trick':
          // The newest piece pops in after the rebuild of this frame.
          this.popNewest = true;
          break;
        case 'mult':
          animate(this.multEl, [{ transform: 'scale(1)' }, { transform: 'scale(1.7) rotate(-6deg)' }, { transform: 'scale(1)' }], {
            duration: 320,
            easing: EASE_BACK,
          });
          break;
        case 'bank':
          this.showBank();
          break;
        case 'bail':
          this.showBail();
          break;
        case 'clear':
          cancelAnimations(this.line);
          cancelAnimations(this.score);
          show(this.result, false);
          show(this.bailEl, false);
          break;
      }
    }
  }

  private rebuild(v: ComboView): void {
    this.version = v.version;
    const frag = document.createDocumentFragment();
    if (v.hidden > 0) el('span', 'sp-combo-more', frag, `+${v.hidden}`);
    this.liveTick = null;
    let newest: HTMLElement | null = null;
    v.pieces.forEach((p, i) => {
      if (i > 0 || v.hidden > 0) el('span', 'sp-combo-plus', frag, '+');
      const span = el('span', p.decayed ? 'sp-combo-trick sp-dec' : 'sp-combo-trick', frag, p.label);
      if (p.decayed) el('sup', 'sp-combo-pct', span, `${Math.round(p.share * 100)}%`);
      if (p.live) {
        const tick = el('span', 'sp-combo-tick', span);
        this.liveTick = { secs: new TextSlot(el('span', '', tick)), pts: new TextSlot(el('span', 'sp-combo-tick-pts', tick)) };
      }
      newest = span;
    });
    this.tricks.replaceChildren(frag);
    this.tricks.dataset.size = v.size;
    // The model's width estimate can be off for unusual type: if the string still overflows, it is anchored right so
    // the oldest tricks are the ones cut (one layout read, only when the string changes).
    this.line.classList.toggle('sp-over', this.tricks.scrollWidth > this.line.clientWidth + 1);
    if (newest && this.popNewest) {
      animate(newest, [{ transform: 'scale(1.5)', opacity: 0.3 }, { transform: 'scale(1)', opacity: 1 }], { duration: 200, easing: EASE_BACK });
    }
    this.popNewest = false;
  }

  private showBank(): void {
    const v = this.model.view();
    const tier = v.grade?.tier ?? -1;
    this.total.set(`+${formatPoints(v.total)}`);
    this.grade.set(v.grade?.word ?? '');
    this.result.dataset.tier = String(tier);
    show(this.result, true);
    show(this.best, v.best);
    show(this.bailEl, false);
    // The string goes up and away; the total slams in past its size and settles.
    animate(this.line, [{ transform: 'translateY(0)', opacity: 1 }, { transform: 'translateY(-60%) scale(.9)', opacity: 0 }], {
      duration: 320,
      easing: EASE_OUT,
      fill: 'forwards',
    });
    animate(this.score, [{ opacity: 1 }, { opacity: 0 }], { duration: 200, fill: 'forwards' });
    const big = 1.15 + Math.min(4, Math.max(0, tier)) * 0.08;
    animate(this.result, [
      { transform: 'scale(.3) skewX(-8deg)', opacity: 0 },
      { transform: `scale(${big}) skewX(-8deg)`, opacity: 1, offset: 0.55 },
      { transform: 'scale(1) skewX(-8deg)', opacity: 1 },
    ], { duration: 420, easing: EASE_OUT });
    animate(this.gradeEl, [
      { transform: 'translateY(40%) scale(1.8) rotate(-8deg)', opacity: 0 },
      { transform: 'translateY(0) scale(1) rotate(-4deg)', opacity: 1 },
    ], { duration: 360, delay: 120, easing: EASE_BACK, fill: 'backwards' });
    if (tier >= 3) {
      const a = 4 + tier * 1.5;
      animate(this.root, [
        { transform: 'translateX(-50%)' },
        { transform: `translate(calc(-50% + ${a}px), ${-a / 2}px)` },
        { transform: `translate(calc(-50% - ${a}px), ${a / 2}px)` },
        { transform: `translate(calc(-50% + ${a / 2}px), 0)` },
        { transform: 'translateX(-50%)' },
      ], { duration: 300, delay: 160 });
    }
    if (v.best) {
      animate(this.best, [{ transform: 'scale(0) rotate(-20deg)' }, { transform: 'scale(1) rotate(-6deg)' }], {
        duration: 400,
        delay: 260,
        easing: EASE_BACK,
        fill: 'backwards',
      });
    }
    this.onBank?.(v.total, this.result.getBoundingClientRect(), tier);
  }

  private showBail(): void {
    show(this.result, false);
    show(this.bailEl, true);
    // The string breaks apart: every piece falls its own way.
    const pieces = Array.from(this.tricks.children) as HTMLElement[];
    pieces.forEach((p, i) => {
      const dir = (i % 2 ? 1 : -1) * (12 + ((i * 37) % 30));
      const rot = (i % 2 ? 1 : -1) * (10 + ((i * 53) % 25));
      animate(p, [
        { transform: 'translate(0,0) rotate(0)', opacity: 1 },
        { transform: `translate(${dir}px, 70px) rotate(${rot}deg)`, opacity: 0 },
      ], { duration: 650, delay: i * 25, easing: 'cubic-bezier(.5,0,.9,.6)', fill: 'forwards' });
    });
    animate(this.score, [{ opacity: 1, transform: 'scale(1)' }, { opacity: 0, transform: 'scale(.8)' }], { duration: 400, fill: 'forwards' });
    animate(this.bailEl, [
      { transform: 'scale(2.2) rotate(-12deg)', opacity: 0 },
      { transform: 'scale(.9) rotate(-5deg)', opacity: 1, offset: 0.6 },
      { transform: 'scale(1) rotate(-5deg)', opacity: 1 },
    ], { duration: 360, easing: EASE_OUT });
    animate(this.root, [
      { transform: 'translateX(-50%)' },
      { transform: 'translate(calc(-50% - 7px), 2px)' },
      { transform: 'translate(calc(-50% + 6px), -2px)' },
      { transform: 'translateX(-50%)' },
    ], { duration: 260, delay: 80 });
    this.version = -1;
  }
}
