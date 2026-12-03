/**
 * Top-right: the round clock (urgent in the last ten seconds), your score counting up (orb pickups as small "+60"
 * ticks), the top three and your own place when you are not among them.
 */
import type { ScoreRow } from '../../shared/protocol';
import { animate, ClassSlot, EASE_BACK, el, show, TextSlot } from '../dom';
import { formatClock, formatCompact, formatPoints, ordinal, shortName } from '../format';
import { RingPool } from '../pool';

/** The clock turns urgent below this many seconds. */
export const URGENT_SECONDS = 10;
const TICK_LIFE = 0.9;

interface Row {
  root: HTMLDivElement;
  place: TextSlot;
  name: TextSlot;
  score: TextSlot;
  cls: ClassSlot;
}

export class Board {
  readonly root: HTMLDivElement;
  private readonly clockEl: HTMLDivElement;
  private readonly clock: TextSlot;
  private readonly clockCls: ClassSlot;
  private readonly scoreEl: HTMLSpanElement;
  private readonly score: TextSlot;
  private readonly rows: Row[] = [];
  private readonly ticks: RingPool<HTMLDivElement>;
  private readonly tickWrap: HTMLDivElement;
  private endsAt: number | null = null;
  private running = false;
  private target = 0;
  private shown = 0;
  private lastWhole = -1;
  private you = '';
  private top: ScoreRow[] = [];
  private mine: { place: number; row: ScoreRow } | null = null;
  private dirty = true;

  constructor(parent: HTMLElement) {
    this.root = el('div', 'sp-board', parent);
    this.clockEl = el('div', 'sp-clock sp-txt', this.root, '5:00');
    this.clock = new TextSlot(this.clockEl);
    this.clockCls = new ClassSlot(this.clockEl);
    const scoreLine = el('div', 'sp-score', this.root);
    this.scoreEl = el('span', 'sp-score-num sp-txt', scoreLine, '0');
    this.score = new TextSlot(this.scoreEl);
    el('span', 'sp-score-unit', scoreLine, 'PTS');
    this.tickWrap = el('div', 'sp-ticks', this.root);
    this.ticks = new RingPool(6, () => {
      const t = el('div', 'sp-tick sp-txt', this.tickWrap);
      t.hidden = true;
      return t;
    });
    const list = el('div', 'sp-top', this.root);
    for (let i = 0; i < 4; i++) {
      const root = el('div', 'sp-top-row', list);
      const row = {
        root,
        place: new TextSlot(el('span', 'sp-top-place', root)),
        name: new TextSlot(el('span', 'sp-top-name', root)),
        score: new TextSlot(el('span', 'sp-top-score', root)),
        cls: new ClassSlot(root),
      };
      root.hidden = true;
      this.rows.push(row);
    }
  }

  setYou(id: string): void {
    this.you = id;
    this.dirty = true;
  }

  /** The clock runs to `endsAt` (room time) while `running`; otherwise it shows a dash. */
  setClock(endsAt: number | null, running: boolean): void {
    this.endsAt = endsAt;
    this.running = running;
  }

  setScore(score: number, instant = false): void {
    this.target = Math.max(0, score);
    if (instant || this.target < this.shown) this.shown = this.target;
  }

  setRows(rows: readonly ScoreRow[]): void {
    const sorted = [...rows].sort((a, b) => b[2] - a[2]);
    this.top = sorted.slice(0, 3);
    const i = sorted.findIndex((r) => r[0] === this.you);
    this.mine = i >= 3 ? { place: i + 1, row: sorted[i] } : null;
    this.dirty = true;
  }

  /** A small "+60" under the score (an orb). */
  tick(value: number, now: number): void {
    const t = this.ticks.take(now);
    t.textContent = `+${formatPoints(value)}`;
    t.hidden = false;
    animate(t, [
      { transform: 'translateY(6px) scale(.6)', opacity: 0 },
      { transform: 'translateY(0) scale(1.1)', opacity: 1, offset: 0.2 },
      { transform: 'translateY(-26px) scale(1)', opacity: 0 },
    ], { duration: TICK_LIFE * 1000, easing: 'ease-out', fill: 'forwards' });
  }

  /** Where flying points should land (screen px). */
  scoreRect(): DOMRect {
    return this.scoreEl.getBoundingClientRect();
  }

  bump(): void {
    animate(this.scoreEl, [{ transform: 'scale(1)' }, { transform: 'scale(1.3)' }, { transform: 'scale(1)' }], { duration: 300, easing: EASE_BACK });
  }

  render(now: number, dt: number): void {
    for (const t of this.ticks.expire(now, TICK_LIFE)) t.hidden = true;
    // The clock.
    const left = this.endsAt === null || !this.running ? null : this.endsAt - now;
    this.clock.set(left === null ? '–:––' : formatClock(left, URGENT_SECONDS));
    const urgent = left !== null && left < URGENT_SECONDS && left > 0;
    this.clockCls.set('sp-urgent', urgent);
    if (urgent) {
      const whole = Math.ceil(left);
      if (whole !== this.lastWhole) {
        this.lastWhole = whole;
        animate(this.clockEl, [{ transform: 'scale(1.45)' }, { transform: 'scale(1)' }], { duration: 380, easing: EASE_BACK });
      }
    } else this.lastWhole = -1;
    // The score counts up: fast for big jumps, never slower than a few hundred a second.
    if (this.shown < this.target) {
      const gap = this.target - this.shown;
      this.shown = Math.min(this.target, this.shown + Math.max(gap * Math.min(1, dt * 6), 400 * dt));
    }
    this.score.set(formatPoints(this.shown));
    if (this.dirty) this.drawRows();
  }

  snapshot(): { clock: string; score: string; rows: string[] } {
    return {
      clock: this.clockEl.textContent ?? '',
      score: this.scoreEl.textContent ?? '',
      rows: this.rows.filter((r) => !r.root.hidden).map((r) => r.root.textContent ?? ''),
    };
  }

  private drawRows(): void {
    this.dirty = false;
    const entries: Array<{ place: number; row: ScoreRow }> = this.top.map((row, i) => ({ place: i + 1, row }));
    if (this.mine) entries.push(this.mine);
    this.rows.forEach((r, i) => {
      const e = entries[i];
      show(r.root, !!e);
      if (!e) return;
      const isYou = e.row[0] === this.you;
      r.place.set(e.place <= 3 ? String(e.place) : ordinal(e.place));
      r.name.set(isYou ? 'YOU' : shortName(e.row[1], 10));
      r.score.set(formatCompact(e.row[2]));
      r.cls.set('sp-you', isYou);
      r.cls.set('sp-p1', e.place === 1);
      r.cls.set('sp-p2', e.place === 2);
      r.cls.set('sp-p3', e.place === 3);
      r.cls.set('sp-far', e.place > 3);
    });
  }
}
