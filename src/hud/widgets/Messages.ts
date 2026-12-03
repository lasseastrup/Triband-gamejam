/**
 * The feed (short lines that fade: "Ada wiped out Bo") and the notices (top centre: a new trick unlocked, second
 * wind, and the connection banner that stays while the link is down).
 */
import { animate, EASE_BACK, el, show, TextSlot } from '../dom';

export type FeedKind = 'kill' | 'death' | 'level' | 'card' | 'join' | 'info';
export type NoticeKind = 'trick' | 'good' | 'bad' | 'info';
export type LinkState = 'ok' | 'reconnecting' | 'lost';

/** Seconds a feed line stays before fading. */
const FEED_LIFE = 5;
const FEED_LINES = 5;

/** A part of a feed line: plain text, or a name (drawn as a name, still as text). */
export type FeedPart = string | { name: string; you?: boolean };

interface Line {
  node: HTMLDivElement;
  until: number;
}

export class Feed {
  readonly root: HTMLDivElement;
  private readonly lines: Line[] = [];
  private now = 0;

  constructor(parent: HTMLElement) {
    this.root = el('div', 'sp-feed', parent);
    this.root.setAttribute('aria-live', 'polite');
  }

  push(parts: FeedPart[], kind: FeedKind = 'info'): void {
    // Reuse the oldest line when full: the feed never grows.
    let line = this.lines.length >= FEED_LINES ? this.lines.shift()! : null;
    if (!line) line = { node: el('div', ''), until: 0 };
    const n = line.node;
    n.className = `sp-feed-line sp-feed-${kind}`;
    n.replaceChildren();
    for (const p of parts) {
      if (typeof p === 'string') n.append(p);
      else el('b', p.you ? 'sp-feed-name sp-feed-you' : 'sp-feed-name', n, p.name);
    }
    line.until = this.now + FEED_LIFE;
    this.root.append(n);
    this.lines.push(line);
    animate(n, [{ transform: 'translateX(-30px)', opacity: 0 }, { transform: 'translateX(0)', opacity: 1 }], { duration: 260, easing: EASE_BACK });
  }

  render(now: number): void {
    this.now = now;
    while (this.lines.length > 0 && this.lines[0].until <= now) {
      const l = this.lines.shift()!;
      const a = animate(l.node, [{ opacity: 1 }, { opacity: 0 }], { duration: 400 });
      if (a) a.onfinish = () => l.node.remove();
      else l.node.remove();
    }
  }

  clear(): void {
    for (const l of this.lines) l.node.remove();
    this.lines.length = 0;
  }

  snapshot(): string[] {
    return this.lines.map((l) => l.node.textContent ?? '');
  }
}

interface Toast {
  node: HTMLDivElement;
  until: number;
}

export class Notices {
  readonly root: HTMLDivElement;
  private readonly link: HTMLDivElement;
  private readonly linkText: TextSlot;
  private readonly toasts: Toast[] = [];
  private now = 0;
  private linkState: LinkState = 'ok';
  private held = false;
  private readonly queue: Array<[string, string | null, NoticeKind, number, Node | undefined]> = [];

  constructor(parent: HTMLElement) {
    this.root = el('div', 'sp-notices', parent);
    this.root.setAttribute('aria-live', 'assertive');
    this.link = el('div', 'sp-link', this.root);
    el('i', 'sp-link-spin', this.link);
    this.linkText = new TextSlot(el('span', '', this.link));
    show(this.link, false);
  }

  setLink(state: LinkState, text?: string): void {
    this.linkState = state;
    show(this.link, state !== 'ok');
    this.link.className = `sp-link sp-link-${state}`;
    this.linkText.set(text ?? (state === 'lost' ? 'Connection lost' : 'Reconnecting…'));
  }

  /** A notice: a title, a smaller line under it (both text), for `seconds`. */
  push(title: string, sub: string | null, kind: NoticeKind = 'info', seconds = 2.6, extra?: Node): void {
    if (this.held) {
      this.queue.push([title, sub, kind, seconds, extra]);
      if (this.queue.length > 3) this.queue.shift();
      return;
    }
    if (this.toasts.length >= 3) this.drop(this.toasts.shift()!);
    const node = el('div', `sp-note sp-note-${kind}`, this.root);
    el('div', 'sp-note-title sp-txt', node, title);
    if (sub || extra) {
      const s = el('div', 'sp-note-sub', node, sub ?? '');
      if (extra) s.append(extra);
    }
    this.toasts.push({ node, until: this.now + seconds });
    animate(node, [
      { transform: 'scale(.4) skewX(-8deg)', opacity: 0 },
      { transform: 'scale(1.12) skewX(-8deg)', opacity: 1, offset: 0.6 },
      { transform: 'scale(1) skewX(-8deg)', opacity: 1 },
    ], { duration: 380, easing: 'ease-out' });
  }

  /** While the level-up cards are up, notices wait (they would sit on the cards); then they show in order. */
  hold(on: boolean): void {
    if (on === this.held) return;
    this.held = on;
    if (!on) for (const q of this.queue.splice(0)) this.push(...q);
  }

  render(now: number): void {
    this.now = now;
    while (this.toasts.length > 0 && this.toasts[0].until <= now) this.drop(this.toasts.shift()!);
  }

  snapshot(): { link: LinkState; notes: string[] } {
    return { link: this.linkState, notes: this.toasts.map((t) => t.node.textContent ?? '') };
  }

  private drop(t: Toast): void {
    const a = animate(t.node, [{ opacity: 1, transform: 'translateY(0)' }, { opacity: 0, transform: 'translateY(-12px)' }], { duration: 300 });
    if (a) a.onfinish = () => t.node.remove();
    else t.node.remove();
  }
}
