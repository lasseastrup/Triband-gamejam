/**
 * The round's flow and the death screen: waiting, the countdown on a new planet ending in "GO!", the results with the
 * final scoreboard, and "WIPED OUT" with who did it, what was dropped and the respawn countdown.
 */
import type { RoundInfo, ScoreRow } from '../../shared/protocol';
import { animate, ClassSlot, EASE_BACK, EASE_OUT, el, show, TextSlot } from '../dom';
import { countdownNumber, formatCompact, formatPoints, shortName } from '../format';

export class Death {
  readonly root: HTMLDivElement;
  private readonly by: TextSlot;
  private readonly dropped: TextSlot;
  private readonly count: TextSlot;
  private readonly countEl: HTMLDivElement;
  private respawnAt = 0;
  private lastWhole = -1;
  private visible = false;

  constructor(parent: HTMLElement) {
    this.root = el('div', 'sp-death');
    parent.append(this.root);
    el('div', 'sp-death-title sp-txt', this.root, 'WIPED OUT');
    this.by = new TextSlot(el('div', 'sp-death-by sp-txt', this.root));
    this.dropped = new TextSlot(el('div', 'sp-death-drop', this.root));
    const back = el('div', 'sp-death-back', this.root);
    el('span', '', back, 'Back in');
    this.countEl = el('div', 'sp-death-count sp-txt', back);
    this.count = new TextSlot(this.countEl);
    show(this.root, false);
  }

  /** The player died: who did it (a name, or null), the points dropped. */
  show(by: string | null, dropped: number): void {
    this.by.set(by ? `by ${by}` : 'by the planet');
    this.dropped.set(dropped > 0 ? `−${formatPoints(dropped)} pts dropped` : 'nothing dropped');
    if (!this.visible) {
      this.visible = true;
      show(this.root, true);
      animate(this.root, [
        { transform: 'scale(1.8) rotate(-6deg)', opacity: 0 },
        { transform: 'scale(1) rotate(-3deg)', opacity: 1 },
      ], { duration: 380, easing: EASE_OUT });
    }
  }

  /** Seconds to the respawn (from the player's state), counted locally between updates. */
  setRespawn(seconds: number, now: number): void {
    this.respawnAt = now + Math.max(0, seconds);
  }

  hide(): void {
    if (!this.visible) return;
    this.visible = false;
    show(this.root, false);
  }

  get shown(): boolean {
    return this.visible;
  }

  render(now: number): void {
    if (!this.visible) return;
    const whole = countdownNumber(this.respawnAt - now);
    if (this.count.set(whole > 0 ? String(whole) : '…') && whole > 0 && whole !== this.lastWhole) {
      this.lastWhole = whole;
      animate(this.countEl, [{ transform: 'scale(1.6)' }, { transform: 'scale(1)' }], { duration: 300, easing: EASE_BACK });
    }
  }

  snapshot(): { shown: boolean; text: string } {
    return { shown: this.visible, text: this.visible ? (this.root.textContent ?? '') : '' };
  }
}

/** The centre banners of the round: waiting, the countdown and its "GO!". */
export class Countdown {
  readonly root: HTMLDivElement;
  private readonly label: TextSlot;
  private readonly sub: TextSlot;
  private readonly big: TextSlot;
  private readonly bigEl: HTMLDivElement;
  private readonly cls: ClassSlot;
  private mode: 'off' | 'waiting' | 'count' | 'go' = 'off';
  private endsAt = 0;
  private goUntil = 0;
  private last = '';

  constructor(parent: HTMLElement) {
    this.root = el('div', 'sp-count');
    parent.append(this.root);
    this.label = new TextSlot(el('div', 'sp-count-label sp-txt', this.root));
    this.bigEl = el('div', 'sp-count-big sp-txt', this.root);
    this.big = new TextSlot(this.bigEl);
    this.sub = new TextSlot(el('div', 'sp-count-sub', this.root));
    this.cls = new ClassSlot(this.root);
    show(this.root, false);
  }

  waiting(): void {
    this.mode = 'waiting';
    this.label.set('WARMING UP');
    this.big.set('');
    this.sub.set('Waiting for the round to start');
    this.update();
  }

  countdown(round: RoundInfo, now: number): void {
    this.mode = 'count';
    this.endsAt = round.endsAt ?? now;
    this.label.set(round.label || 'A new planet');
    this.sub.set(`Round ${round.index}`);
    this.update();
  }

  /** The round just started: "GO!" for a moment. */
  go(now: number): void {
    this.mode = 'go';
    this.goUntil = now + 1;
    this.big.set('GO!');
    this.last = 'GO!';
    this.update();
    animate(this.bigEl, [
      { transform: 'scale(.2) rotate(-10deg)', opacity: 0 },
      { transform: 'scale(1.35) rotate(-6deg)', opacity: 1, offset: 0.5 },
      { transform: 'scale(1) rotate(-6deg)', opacity: 1, offset: 0.7 },
      { transform: 'scale(2.4) rotate(-6deg)', opacity: 0 },
    ], { duration: 1000, easing: 'ease-out', fill: 'forwards' });
  }

  off(): void {
    this.mode = 'off';
    this.update();
  }

  render(now: number): void {
    if (this.mode === 'count') {
      const n = countdownNumber(this.endsAt - now);
      const text = n > 0 ? String(n) : 'GO!';
      if (text !== this.last) {
        this.last = text;
        this.big.set(text);
        animate(this.bigEl, [
          { transform: 'scale(2) rotate(-6deg)', opacity: 0 },
          { transform: 'scale(.92) rotate(-6deg)', opacity: 1, offset: 0.55 },
          { transform: 'scale(1) rotate(-6deg)', opacity: 1 },
        ], { duration: 420, easing: EASE_OUT });
      }
    } else if (this.mode === 'go' && now >= this.goUntil) {
      this.off();
    }
  }

  snapshot(): { mode: string; text: string } {
    return { mode: this.mode, text: this.mode === 'off' ? '' : (this.root.textContent ?? '') };
  }

  private update(): void {
    show(this.root, this.mode !== 'off');
    this.cls.set('sp-count-waiting', this.mode === 'waiting');
    this.cls.set('sp-count-go', this.mode === 'go');
  }
}

/** Results: the final scoreboard, you highlighted, the winner celebrated, and the time to the next planet. */
export class Results {
  readonly root: HTMLDivElement;
  private readonly winner: TextSlot;
  private readonly winnerSub: TextSlot;
  private readonly table: HTMLDivElement;
  private readonly next: TextSlot;
  private endsAt = 0;
  private visible = false;

  constructor(parent: HTMLElement) {
    this.root = el('div', 'sp-results');
    this.root.dataset.ui = '';
    parent.append(this.root);
    const panel = el('div', 'sp-results-panel', this.root);
    const head = el('div', 'sp-results-head', panel);
    // Confetti for the winner: plain blocks falling on CSS animations (transform only).
    const confetti = el('div', 'sp-confetti', head);
    for (let i = 0; i < 14; i++) el('i', '', confetti);
    el('div', 'sp-results-title sp-txt', head, 'ROUND OVER');
    const win = el('div', 'sp-results-winner', head);
    el('i', 'sp-crown', win);
    this.winner = new TextSlot(el('span', 'sp-results-wname sp-txt', win));
    this.winnerSub = new TextSlot(el('div', 'sp-results-wsub', head));
    this.table = el('div', 'sp-results-table', panel);
    this.table.setAttribute('role', 'table');
    this.next = new TextSlot(el('div', 'sp-results-next', panel));
    show(this.root, false);
  }

  show(rows: readonly ScoreRow[], you: string, endsAt: number | null, now: number): void {
    this.endsAt = endsAt ?? now;
    const sorted = [...rows].sort((a, b) => b[2] - a[2]);
    const top = sorted[0];
    if (top) {
      const youWon = top[0] === you;
      this.winner.set(youWon ? 'YOU WIN!' : `${shortName(top[1], 14)} WINS!`);
      this.winnerSub.set(`${formatPoints(top[2])} pts`);
    } else {
      this.winner.set('NOBODY SKATED');
      this.winnerSub.set('');
    }
    const frag = document.createDocumentFragment();
    const head = el('div', 'sp-rt-row sp-rt-head', frag);
    for (const [cls, text] of HEAD) el('span', cls, head, text);
    sorted.forEach((r, i) => {
      const row = el('div', 'sp-rt-row', frag);
      row.setAttribute('role', 'row');
      if (r[0] === you) row.classList.add('sp-you');
      if (i === 0) row.classList.add('sp-p1');
      el('span', 'sp-rt-place', row, String(i + 1));
      el('span', 'sp-rt-name', row, r[0] === you ? `${shortName(r[1], 16)} (you)` : shortName(r[1], 16));
      el('span', 'sp-rt-score', row, formatPoints(r[2]));
      el('span', 'sp-rt-lv', row, String(r[3]));
      el('span', 'sp-rt-k', row, String(r[4]));
      el('span', 'sp-rt-d', row, String(r[5]));
      el('span', 'sp-rt-best', row, formatCompact(r[6]));
    });
    this.table.replaceChildren(frag);
    if (!this.visible) {
      this.visible = true;
      show(this.root, true);
      animate(this.root.firstElementChild!, [
        { transform: 'translateY(30px) scale(.9)', opacity: 0 },
        { transform: 'translateY(0) scale(1)', opacity: 1 },
      ], { duration: 420, easing: EASE_BACK });
      animate(this.root.querySelector('.sp-results-winner')!, [
        { transform: 'scale(.2) rotate(-12deg)', opacity: 0 },
        { transform: 'scale(1.2) rotate(-4deg)', opacity: 1, offset: 0.6 },
        { transform: 'scale(1) rotate(-4deg)', opacity: 1 },
      ], { duration: 600, delay: 250, easing: 'ease-out', fill: 'backwards' });
    }
    // Your row in view on a long board.
    // (scrollIntoView would also scroll the HUD's own layers, which clip but can still scroll.)
    const mine = this.table.querySelector<HTMLElement>('.sp-you');
    this.table.scrollTop = mine ? Math.max(0, mine.offsetTop - this.table.clientHeight / 2) : 0;
  }

  hide(): void {
    if (!this.visible) return;
    this.visible = false;
    show(this.root, false);
  }

  get shown(): boolean {
    return this.visible;
  }

  render(now: number): void {
    if (!this.visible) return;
    const n = countdownNumber(this.endsAt - now);
    this.next.set(n > 0 ? `Next planet in ${n}` : 'Next planet…');
  }

  snapshot(): { shown: boolean; winner: string; rows: number; next: string } {
    return {
      shown: this.visible,
      winner: this.visible ? (this.root.querySelector('.sp-results-wname')?.textContent ?? '') : '',
      rows: this.visible ? this.table.querySelectorAll('.sp-rt-row:not(.sp-rt-head)').length : 0,
      next: this.visible ? (this.root.querySelector('.sp-results-next')?.textContent ?? '') : '',
    };
  }
}

const HEAD: ReadonlyArray<[string, string]> = [
  ['sp-rt-place', '#'],
  ['sp-rt-name', 'Skater'],
  ['sp-rt-score', 'Score'],
  ['sp-rt-lv', 'Lv'],
  ['sp-rt-k', 'KOs'],
  ['sp-rt-d', 'Falls'],
  ['sp-rt-best', 'Best'],
];
