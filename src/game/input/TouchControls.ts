import './touch.css';

/**
 * Touch controls: a floating stick on the left half of the screen and an Action button on the right. The stick is the
 * engine's (flamingo-web-engine `sim/touchStick.js`): the base appears under the finger, the knob follows it clamped to
 * the radius, no drag threshold, no recentring; sizes scale with the screen from a 1080 x 1920 reference, so a thumb
 * travels as far as in the game. Nothing shows until the screen is touched (or the device has a coarse pointer).
 */

const REF_W = 1080;
const REF_H = 1920;
const RADIUS = 200;
const KNOB = 30;
/** After letting go, the knob springs back, lingers, then the stick fades (seconds). */
const SPRING_BACK = 0.2;
const LINGER = 1.0;
const FADE = 0.75;
const POP = 0.5;

// The skateboard's ollie glyph (upstream riding.js, OLLIE_GLYPH): a board popping up.
const OLLIE_GLYPH =
  'M3 15.5c0-.8.7-1.5 1.5-1.5h15c.8 0 1.5.7 1.5 1.5S20.3 17 19.5 17h-15C3.7 17 3 16.3 3 15.5zm3 3.2a1.6 1.6 0 1 1 3.2 0 1.6 1.6 0 0 1-3.2 0zm8.8 0a1.6 1.6 0 1 1 3.2 0 1.6 1.6 0 0 1-3.2 0zM12 2l4.5 5.2h-3V12h-3V7.2h-3z';

const outQuad = (t: number) => 1 - (1 - t) * (1 - t);
const outBack = (t: number) => 1 + 2.70158 * (t - 1) ** 3 + 1.70158 * (t - 1) ** 2;

interface Point {
  x: number;
  y: number;
}

export class TouchControls {
  /** Held: the Action button is down. */
  actionHeld = false;
  /** The screen has been touched (or it is a phone): show the controls. */
  used: boolean;
  private readonly el: HTMLDivElement;
  private readonly baseEl: HTMLDivElement;
  private readonly knobEl: HTMLDivElement;
  private readonly button: HTMLButtonElement;
  private pointerId: number | null = null;
  private actionPointer: number | null = null;
  private value: Point = { x: 0, y: 0 };
  private base: Point = { x: 0, y: 0 };
  private knob: Point = { x: 0, y: 0 };
  private releaseKnob: Point = { x: 0, y: 0 };
  private pressedAt = -Infinity;
  private releasedAt = -Infinity;

  constructor(private readonly allowMouse = new URLSearchParams(location.search).has('touch')) {
    this.used = matchMedia('(pointer: coarse)').matches;
    this.el = document.createElement('div');
    this.el.className = 'touch-stick';
    this.el.innerHTML = '<div class="touch-stick-base"></div><div class="touch-stick-knob"></div>';
    this.baseEl = this.el.firstElementChild as HTMLDivElement;
    this.knobEl = this.el.lastElementChild as HTMLDivElement;
    this.button = document.createElement('button');
    this.button.className = 'touch-action';
    this.button.dataset.ui = '';
    this.button.setAttribute('aria-label', 'Ollie');
    this.button.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${OLLIE_GLYPH}"/></svg>`;
    this.button.hidden = true;
    document.body.append(this.el, this.button);

    this.button.addEventListener('pointerdown', this.onActionDown);
    this.button.addEventListener('pointerup', this.onActionUp);
    this.button.addEventListener('pointercancel', this.onActionUp);
    this.button.addEventListener('lostpointercapture', this.onActionUp);
    this.button.addEventListener('contextmenu', (e) => e.preventDefault());
    addEventListener('pointerdown', this.onDown, { passive: false });
    addEventListener('pointermove', this.onMove, { passive: false });
    addEventListener('pointerup', this.onUp);
    addEventListener('pointercancel', this.onUp);
  }

  dispose(): void {
    removeEventListener('pointerdown', this.onDown);
    removeEventListener('pointermove', this.onMove);
    removeEventListener('pointerup', this.onUp);
    removeEventListener('pointercancel', this.onUp);
    this.el.remove();
    this.button.remove();
  }

  /** The raw stick, x right, y up (forward); the input applies the dead zone. */
  read(): Point {
    return this.value;
  }

  /** Per render frame: the stick's spring-back and fade, and whether the Action button shows. */
  render(showAction: boolean): void {
    this.button.hidden = !(this.used && showAction);
    document.body.classList.toggle('touch', this.used);
    if (!this.used) {
      this.el.style.opacity = '0';
      return;
    }
    const s = scale();
    const now = performance.now() / 1000;
    let knob = this.knob;
    let opacity = 1;
    let pop = 1;
    if (this.pointerId === null) {
      const t = now - this.releasedAt;
      const k = outQuad(Math.min(t / SPRING_BACK, 1));
      knob = {
        x: this.releaseKnob.x + (this.base.x - this.releaseKnob.x) * k,
        y: this.releaseKnob.y + (this.base.y - this.releaseKnob.y) * k,
      };
      opacity = t < LINGER ? 1 : 1 - outQuad(Math.min((t - LINGER) / FADE, 1));
    } else {
      pop = outBack(Math.min((now - this.pressedAt) / POP, 1));
    }
    const r = RADIUS * s;
    const kr = KNOB * s;
    this.el.style.opacity = String(opacity);
    this.baseEl.style.width = this.baseEl.style.height = `${2 * r}px`;
    this.baseEl.style.transform = `translate3d(${this.base.x - r}px, ${this.base.y - r}px, 0) scale(${pop})`;
    this.knobEl.style.width = this.knobEl.style.height = `${2 * kr}px`;
    this.knobEl.style.transform = `translate3d(${knob.x - kr}px, ${knob.y - kr}px, 0)`;
  }

  private accepts(e: PointerEvent): boolean {
    return e.pointerType === 'touch' || e.pointerType === 'pen' || (this.allowMouse && e.pointerType === 'mouse');
  }

  private readonly onDown = (e: PointerEvent) => {
    if (!this.accepts(e)) return;
    this.used = true;
    if (this.pointerId !== null) return;
    if ((e.target as Element | null)?.closest?.('[data-ui]')) return; // buttons own their touches
    if (e.clientX > innerWidth / 2) return; // the stick is the left half's
    e.preventDefault();
    this.pointerId = e.pointerId;
    this.base = { x: e.clientX, y: e.clientY };
    this.knob = { ...this.base };
    this.pressedAt = performance.now() / 1000;
    this.update(e);
  };

  private readonly onMove = (e: PointerEvent) => {
    if (e.pointerId !== this.pointerId) return;
    e.preventDefault();
    this.update(e);
  };

  private readonly onUp = (e: PointerEvent) => {
    if (e.pointerId !== this.pointerId) return;
    this.pointerId = null;
    this.value = { x: 0, y: 0 };
    this.releasedAt = performance.now() / 1000;
    this.releaseKnob = { ...this.knob };
  };

  private update(e: PointerEvent): void {
    const r = RADIUS * scale();
    let dx = e.clientX - this.base.x;
    let dy = e.clientY - this.base.y;
    const d = Math.hypot(dx, dy);
    if (d > r) [dx, dy] = [(dx / d) * r, (dy / d) * r];
    this.knob = { x: this.base.x + dx, y: this.base.y + dy };
    this.value = { x: dx / r, y: -dy / r }; // screen down is stick back
  }

  private readonly onActionDown = (e: PointerEvent) => {
    e.preventDefault();
    e.stopPropagation();
    this.used = true;
    this.actionHeld = true;
    this.actionPointer = e.pointerId;
    try {
      this.button.setPointerCapture(e.pointerId);
    } catch {
      // A synthetic pointer cannot be captured; its pointerup still arrives on the button.
    }
  };

  private readonly onActionUp = (e: PointerEvent) => {
    if (this.actionPointer !== null && e.pointerId !== this.actionPointer) return;
    this.actionPointer = null;
    this.actionHeld = false;
  };
}

function scale(): number {
  return Math.sqrt((innerWidth / REF_W) * (innerHeight / REF_H));
}
