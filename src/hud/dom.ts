/**
 * Small DOM helpers for the HUD. Every write goes through a cache so a frame that changes nothing touches nothing, and
 * every text from outside goes in as text (never HTML): player names are untrusted.
 */

type Tag = keyof HTMLElementTagNameMap;

/** A new element with classes (space-separated), optional parent and text. */
export function el<K extends Tag>(tag: K, cls = '', parent?: ParentNode | null, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  parent?.append(e);
  return e;
}

/** Text that is written only when it changes. */
export class TextSlot {
  private last: string | null = null;
  constructor(readonly node: HTMLElement) {}
  set(text: string): boolean {
    if (text === this.last) return false;
    this.last = text;
    this.node.textContent = text;
    return true;
  }
}

/** A transform or opacity written only when it changes (rounded so sub-pixel noise does not count as change). */
export class StyleSlot {
  private t = '';
  private o = -1;
  constructor(readonly node: HTMLElement) {}
  transform(v: string): void {
    if (v !== this.t) {
      this.t = v;
      this.node.style.transform = v;
    }
  }
  opacity(v: number): void {
    const r = Math.round(v * 100) / 100;
    if (r !== this.o) {
      this.o = r;
      this.node.style.opacity = String(r);
    }
  }
}

/** Toggles a class only when it changes (classList.toggle itself is cheap, but this keeps writes countable). */
export class ClassSlot {
  private readonly on = new Map<string, boolean>();
  constructor(readonly node: Element) {}
  set(cls: string, value: boolean): boolean {
    if (this.on.get(cls) === value) return false;
    this.on.set(cls, value);
    this.node.classList.toggle(cls, value);
    return true;
  }
}

/** Shows or hides with the `hidden` attribute, only on change. */
export function show(node: HTMLElement, visible: boolean): void {
  if (node.hidden === !visible) return;
  node.hidden = !visible;
}

const SVG_NS = 'http://www.w3.org/2000/svg';

/** An inline SVG from path data (our own constants only, never outside text). */
export function svg(viewBox: string, paths: string[], cls = ''): SVGSVGElement {
  const s = document.createElementNS(SVG_NS, 'svg');
  s.setAttribute('viewBox', viewBox);
  s.setAttribute('aria-hidden', 'true');
  if (cls) s.setAttribute('class', cls);
  for (const d of paths) {
    const p = document.createElementNS(SVG_NS, 'path');
    p.setAttribute('d', d);
    s.append(p);
  }
  return s;
}

/** An arrow pointing up; rotated by CSS for the other directions. */
export const ARROW_PATH = 'M12 2.5 21 12.5h-5.6V21.5H8.6V12.5H3z';

let reduced: boolean | null = null;

/** The player asked for less motion (checked once; the HUD can be told otherwise). */
export function reducedMotion(): boolean {
  if (reduced === null) {
    reduced = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  }
  return reduced;
}

export function setReducedMotion(v: boolean): void {
  reduced = v;
}

/**
 * Web Animations, transform and opacity only (no layout, no forced reflow to restart a CSS animation). With reduced
 * motion, movement is dropped and only the keyframes' opacity is kept, shortened.
 */
export function animate(node: Element, frames: Keyframe[], options: KeyframeAnimationOptions): Animation | null {
  if (typeof node.animate !== 'function') return null;
  if (reducedMotion()) {
    const fades = frames.map((f) => ({ offset: f.offset, opacity: f.opacity ?? 1 }));
    if (fades.every((f) => f.opacity === 1)) return null;
    return node.animate(fades as Keyframe[], { ...options, duration: Math.min(250, Number(options.duration) || 250) });
  }
  return node.animate(frames, options);
}

/** Ends the Web Animations running on a node (those that hold their last frame included). */
export function cancelAnimations(node: Element): void {
  if (typeof node.getAnimations !== 'function') return;
  for (const a of node.getAnimations()) a.cancel();
}

/** Overshoot: a pop that lands past its size and settles. */
export const EASE_BACK = 'cubic-bezier(.34,1.56,.64,1)';
export const EASE_OUT = 'cubic-bezier(.22,1,.36,1)';
