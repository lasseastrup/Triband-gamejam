/**
 * The debug menu: a drawer at the side of the running game (on a phone held upright, a sheet over the lower half) with
 * the tuning registry's knobs and shortcuts, laid out as debugModel.ts says. The pause screen's Debug button and the
 * backquote key open it (`Hud.toggleDebug`); its ×, the backquote and Escape close it.
 *
 * It never steers the board. Key presses aimed at it stay in it, and the board's keys work again the moment the focus
 * leaves it: a control used with the pointer hands the focus back as it is let go (a keyboard user tabbing through it
 * keeps it). Key releases go on to the game, so nothing stays held. Its root is `data-ui`, so the touch stick leaves
 * its touches alone.
 */
import {
  changedCount,
  changedText,
  featurePage,
  featureSummaries,
  formatValue,
  rowOf,
  shortcutRows,
  sliderValue,
  waitingForRestart,
  type DebugMode,
  type DebugRow,
  type DebugSource,
} from '../debugModel';
import { animate, ClassSlot, EASE_OUT, el, show, TextSlot } from '../dom';

/** Seconds between re-reads while open: what changes without the menu (a card's factor on a board number). */
const REREAD = 0.5;
/** Seconds Reset all waits for its second press. */
const RESET_ARMED = 3;
/** A control's value before it was first shown. */
const UNSHOWN = Symbol('unshown');

interface RowView {
  row: DebugRow;
  readonly section: string;
  readonly cls: ClassSlot;
  readonly value: TextSlot | null;
  readonly hint: TextSlot | null;
  readonly input: HTMLInputElement | HTMLSelectElement | HTMLButtonElement;
  readonly undo: HTMLButtonElement | null;
  /** The value the control shows (written only when it changes). */
  shown: unknown;
}

interface FeatureView {
  readonly text: TextSlot;
  readonly why: TextSlot;
}

function button(parent: ParentNode, cls: string, text: string, label?: string): HTMLButtonElement {
  const b = el('button', cls, parent, text);
  b.type = 'button';
  if (label) b.setAttribute('aria-label', label);
  return b;
}

export class DebugMenu {
  readonly root: HTMLDivElement;
  /** The menu asks to close (its ×, the backquote, Escape). */
  onClose: (() => void) | null = null;
  private readonly cls: ClassSlot;
  private readonly back: HTMLButtonElement;
  private readonly title: TextSlot;
  private readonly count: TextSlot;
  private readonly body: HTMLDivElement;
  private readonly restart: HTMLDivElement;
  private readonly restartText: TextSlot;
  private readonly restartButton: HTMLButtonElement;
  private readonly copied: HTMLDivElement;
  private readonly copiedNote: TextSlot;
  private readonly copiedText: HTMLTextAreaElement;
  private readonly resetButton: HTMLButtonElement;
  private views: RowView[] = [];
  private features: FeatureView[] = [];
  private shortcutWhy: TextSlot | null = null;
  /** The feature open, or null for the first page. */
  private page: string | null = null;
  private mode: DebugMode | null = null;
  private unsubscribe: (() => void) | null = null;
  private since = 0;
  private armed = 0;

  constructor(
    parent: HTMLElement,
    private readonly source: DebugSource,
  ) {
    this.root = el('div', 'sp-debug');
    this.root.dataset.ui = '';
    this.root.setAttribute('role', 'dialog');
    this.root.setAttribute('aria-label', 'Debug menu');
    parent.append(this.root);
    this.cls = new ClassSlot(this.root);
    const head = el('div', 'sp-debug-head', this.root);
    this.back = button(head, 'sp-debug-icon sp-debug-back', '‹', 'Back to the debug menu');
    this.back.addEventListener('click', () => this.go(null));
    this.title = new TextSlot(el('div', 'sp-debug-title sp-txt', head));
    this.count = new TextSlot(el('span', 'sp-debug-count', head));
    const close = button(head, 'sp-debug-icon sp-debug-close', '×', 'Close the debug menu');
    close.addEventListener('click', () => this.onClose?.());
    this.body = el('div', 'sp-debug-body', this.root);
    const foot = el('div', 'sp-debug-foot', this.root);
    this.restart = el('div', 'sp-debug-restart', foot);
    this.restartText = new TextSlot(el('span', '', this.restart));
    this.restartButton = button(this.restart, 'sp-btn sp-debug-small', 'Restart');
    this.restartButton.addEventListener('click', () => this.source.restart());
    this.copied = el('div', 'sp-debug-copied', foot);
    this.copiedNote = new TextSlot(el('div', 'sp-debug-hint', this.copied));
    this.copiedText = el('textarea', 'sp-debug-json', this.copied);
    this.copiedText.readOnly = true;
    this.copiedText.rows = 4;
    this.copiedText.setAttribute('aria-label', 'The changes, as JSON');
    const buttons = el('div', 'sp-debug-buttons', foot);
    this.resetButton = button(buttons, 'sp-btn sp-debug-reset', 'Reset all');
    this.resetButton.addEventListener('click', () => this.resetAll());
    button(buttons, 'sp-btn sp-btn-go sp-debug-copy', 'Copy changes').addEventListener('click', () => void this.copy());
    this.root.addEventListener('keydown', this.onKey);
    show(this.copied, false);
    show(this.root, false);
  }

  get shown(): boolean {
    return !this.root.hidden;
  }

  open(): void {
    if (this.shown) return;
    show(this.root, true);
    this.unsubscribe = this.source.subscribe(() => this.refresh());
    addEventListener('pointerup', this.onPointerUp, true);
    this.mode = this.source.mode();
    this.draw();
    // In from its side: the right, or below when it is the upright screen's sheet.
    const from = this.root.closest('.sp-portrait') ? 'translateY(16px)' : 'translateX(16px)';
    animate(this.root, [{ transform: from, opacity: 0 }, { transform: 'none', opacity: 1 }], {
      duration: 180,
      easing: EASE_OUT,
    });
  }

  close(): void {
    if (!this.shown) return;
    if (this.root.contains(document.activeElement)) (document.activeElement as HTMLElement).blur();
    show(this.root, false);
    show(this.copied, false);
    this.disarm();
    this.unsubscribe?.();
    this.unsubscribe = null;
    removeEventListener('pointerup', this.onPointerUp, true);
  }

  dispose(): void {
    this.close();
    this.root.remove();
  }

  /** Every rendered frame (`dt` in seconds): the round's mode, and what changed without the menu. */
  update(dt: number): void {
    if (!this.shown) return;
    if (this.armed > 0 && (this.armed -= dt) <= 0) this.disarm();
    const mode = this.source.mode();
    if (mode !== this.mode) {
      this.mode = mode;
      this.draw();
    } else if ((this.since += dt) >= REREAD) {
      this.refresh();
    }
  }

  /** How many knobs are off their defaults. */
  changed(): number {
    return changedCount(this.source);
  }

  snapshot() {
    return {
      shown: this.shown,
      page: this.page,
      mode: this.mode,
      changed: changedCount(this.source),
      rows: this.views.length,
      disabled: this.views.filter((v) => !v.row.enabled).length,
      restart: !this.restart.hidden,
    };
  }

  // --- Pages ---------------------------------------------------------------------------------------------------------

  private go(page: string | null): void {
    this.page = page;
    this.draw();
    this.body.scrollTop = 0;
  }

  /** Builds the open page (the first page, or a feature's) from the registry as it is now. */
  private draw(): void {
    const frag = document.createDocumentFragment();
    this.views = [];
    this.features = [];
    this.shortcutWhy = null;
    if (this.page !== null && !this.drawFeature(frag, this.page)) this.page = null;
    if (this.page === null) this.drawHome(frag);
    this.body.replaceChildren(frag);
    show(this.back, this.page !== null);
    this.title.set(this.page === null ? 'DEBUG' : this.page.toUpperCase());
    this.refresh();
  }

  /** The first page: the shortcuts as buttons, then the features to open. */
  private drawHome(frag: DocumentFragment): void {
    const shortcuts = shortcutRows(this.source);
    if (shortcuts.length) {
      el('h3', 'sp-debug-h', frag, 'Shortcuts');
      const grid = el('div', 'sp-debug-shortcuts', frag);
      for (const row of shortcuts) this.views.push(this.shortcut(grid, row));
      this.shortcutWhy = new TextSlot(el('div', 'sp-debug-hint sp-debug-why', frag));
    }
    el('h3', 'sp-debug-h', frag, 'Tuning');
    const list = el('div', 'sp-debug-features', frag);
    for (const f of featureSummaries(this.source)) {
      const b = button(list, 'sp-debug-feature', '');
      b.dataset.feature = f.name;
      el('b', '', b, f.name);
      el('i', 'sp-debug-chevron', b, '›');
      this.features.push({
        text: new TextSlot(el('span', 'sp-debug-feature-n', b)),
        why: new TextSlot(el('span', 'sp-debug-feature-why', b)),
      });
      b.addEventListener('click', () => this.go(f.name));
    }
  }

  /** A feature's page: its sections one after another. False when there is no such feature (any more). */
  private drawFeature(frag: DocumentFragment, name: string): boolean {
    const page = featurePage(this.source, name);
    if (!page) return false;
    for (const s of page) {
      if (s.name) el('h3', 'sp-debug-h', frag, s.name);
      const box = el('div', 'sp-debug-section', frag);
      for (const row of s.rows) this.views.push(this.knob(box, row, s.name));
    }
    return true;
  }

  private shortcut(parent: HTMLElement, row: DebugRow): RowView {
    const b = button(parent, 'sp-debug-shortcut', row.label);
    b.dataset.id = row.id;
    const cls = new ClassSlot(b);
    const view: RowView = { row, section: '', cls, value: null, hint: null, input: b, undo: null, shown: UNSHOWN };
    b.addEventListener('click', () => {
      // A bool shortcut toggles; an action runs (the press is all it shows: what it did is in the game).
      if (view.row.kind === 'bool') this.set(view, view.row.value !== true);
      else this.source.run(view.row.ref);
      animate(b, [{ transform: 'scale(0.92)' }, { transform: 'scale(1)' }], { duration: 160, easing: EASE_OUT });
    });
    return view;
  }

  private knob(parent: HTMLElement, row: DebugRow, section: string): RowView {
    const { knob } = row.ref;
    const root = el('div', `sp-debug-row sp-debug-row-${row.kind}`, parent);
    root.dataset.id = row.id;
    const top = el('div', 'sp-debug-top', root);
    const label = el('label', 'sp-debug-label', top, row.label);
    let value: TextSlot | null = null;
    let input: RowView['input'];
    if (row.kind === 'slider') {
      value = new TextSlot(el('output', 'sp-debug-value', top));
      const range = el('input', 'sp-debug-slider');
      range.type = 'range';
      range.min = String(knob.min ?? 0);
      range.max = String(knob.max ?? 1);
      range.step = knob.step ? String(knob.step) : 'any';
      input = range;
    } else if (row.kind === 'bool') {
      const sw = el('label', 'sp-switch sp-debug-switch', top);
      const box = el('input', '', sw);
      box.type = 'checkbox';
      el('i', 'sp-switch-knob', sw);
      input = box;
    } else if (row.kind === 'choice') {
      const select = el('select', 'sp-debug-select', top);
      for (const o of knob.options ?? []) el('option', '', select, o.label);
      input = select;
    } else {
      input = button(top, 'sp-btn sp-debug-small', 'Run');
    }
    const undo = row.kind === 'action' ? null : button(top, 'sp-debug-icon sp-debug-undo', '↺');
    undo?.setAttribute('aria-label', `Back to ${formatValue(knob, knob.value)}`);
    if (input instanceof HTMLInputElement && input.type === 'range') root.append(input);
    const hint = new TextSlot(el('div', 'sp-debug-hint', root));
    input.id = `sp-debug-${row.id.replace(/[^\w-]/g, '-')}`;
    label.htmlFor = input.id;
    const view: RowView = { row, section, cls: new ClassSlot(root), value, hint, input, undo, shown: UNSHOWN };
    if (input instanceof HTMLSelectElement) {
      const select = input;
      select.addEventListener('change', () => {
        const o = knob.options?.[select.selectedIndex];
        if (o) this.set(view, o.value);
        // Chosen: the board's keys again.
        select.blur();
      });
    } else if (input instanceof HTMLButtonElement) {
      input.addEventListener('click', () => this.source.run(view.row.ref));
    } else if (input.type === 'checkbox') {
      const box = input;
      box.addEventListener('change', () => this.set(view, box.checked));
    } else {
      const range = input;
      range.addEventListener('input', () => this.set(view, sliderValue(knob, Number(range.value))));
    }
    undo?.addEventListener('click', () => this.set(view, knob.value));
    return view;
  }

  // --- Values --------------------------------------------------------------------------------------------------------

  private set(view: RowView, value: unknown): void {
    this.source.set(view.row.ref, value);
    this.refresh();
  }

  /** Every row, the counts and the restart line as the registry has them now (only changed text is written). */
  private refresh(): void {
    this.since = 0;
    for (const v of this.views) this.refreshRow(v);
    if (this.page === null) {
      const summaries = featureSummaries(this.source);
      this.features.forEach((f, i) => {
        const s = summaries[i];
        if (!s) return;
        const knobs = `${s.knobs} knob${s.knobs === 1 ? '' : 's'}`;
        f.text.set(s.changed ? `${knobs} · ${s.changed} changed` : knobs);
        f.why.set(s.why);
      });
      // Why the greyed shortcuts are greyed, under them (a phone has no tooltips).
      this.shortcutWhy?.set([...new Set(this.views.filter((v) => !v.row.enabled).map((v) => v.row.why))].join(' · '));
    }
    const n = changedCount(this.source);
    this.count.set(changedText(n));
    this.cls.set('sp-debug-changed', n > 0);
    const waiting = waitingForRestart(this.source);
    show(this.restart, waiting.length > 0);
    if (waiting.length) {
      const kept = this.source.kept();
      // Without storage a restart would lose the change: say so instead of offering it.
      const when = kept ? 'acts after a restart' : 'acts after a restart, but this browser keeps no settings';
      this.restartText.set(`${waiting.join(', ')}: ${when}`);
      show(this.restartButton, kept);
    }
  }

  private refreshRow(v: RowView): void {
    const row = rowOf(this.source, v.row.ref, v.section);
    v.row = row;
    v.value?.set(row.text);
    v.hint?.set(row.enabled ? row.hint : row.why);
    v.cls.set('sp-changed', row.changed);
    v.cls.set('sp-off', !row.enabled);
    const input = v.input;
    if (input.disabled === row.enabled) {
      input.disabled = !row.enabled;
      input.title = row.why;
    }
    if (v.undo) show(v.undo, row.changed);
    if (row.value === v.shown) return;
    v.shown = row.value;
    if (input instanceof HTMLSelectElement) {
      input.selectedIndex = row.ref.knob.options?.findIndex((o) => o.value === row.value) ?? -1;
    } else if (input instanceof HTMLButtonElement) {
      if (row.kind === 'bool') input.setAttribute('aria-pressed', String(row.value === true));
    } else if (input.type === 'checkbox') {
      input.checked = row.value === true;
    } else if (Number(input.value) !== row.value) {
      input.value = String(row.value);
    }
  }

  private resetAll(): void {
    if (this.armed <= 0) {
      // Every change goes: ask once more.
      if (changedCount(this.source) === 0) return;
      this.armed = RESET_ARMED;
      this.resetButton.textContent = 'Sure? Reset';
      this.resetButton.classList.add('sp-debug-armed');
      return;
    }
    this.disarm();
    this.source.reset();
    show(this.copied, false);
    this.refresh();
  }

  private disarm(): void {
    if (this.armed === 0 && !this.resetButton.classList.contains('sp-debug-armed')) return;
    this.armed = 0;
    this.resetButton.textContent = 'Reset all';
    this.resetButton.classList.remove('sp-debug-armed');
  }

  /** Copy changes: the JSON to the clipboard where the page may write it, and always into the box to copy by hand. */
  private async copy(): Promise<void> {
    show(this.copied, true);
    if (changedCount(this.source) === 0) {
      this.copiedNote.set('Nothing to copy: every knob is at its default.');
      show(this.copiedText, false);
      return;
    }
    const text = this.source.changes();
    this.copiedText.value = text;
    show(this.copiedText, true);
    let copied = false;
    try {
      await navigator.clipboard.writeText(text);
      copied = true;
    } catch {
      // No clipboard (a page not served securely, a frame without the permission): the old way, from the box.
      this.copiedText.focus({ preventScroll: true });
      this.copiedText.select();
      try {
        copied = document.execCommand('copy');
      } catch {
        copied = false;
      }
    }
    this.copiedNote.set(copied ? 'Copied: paste it into the code.' : 'No clipboard here: copy it from the box.');
  }

  // --- Keys and focus ------------------------------------------------------------------------------------------------

  private readonly onKey = (e: KeyboardEvent): void => {
    if (e.code === 'Backquote' || e.code === 'Escape') {
      e.preventDefault();
      this.onClose?.();
    }
    // Arrows, Space and the rest work the menu's controls and never reach the board (releases still reach it).
    e.stopPropagation();
  };

  /**
   * Let go with the pointer: the focus goes back to the page, so the board's keys work at once. A select keeps it until
   * chosen from (its list opens on the press), and the copied text keeps it to be copied.
   */
  private readonly onPointerUp = (): void => {
    setTimeout(() => {
      const a = document.activeElement;
      if (!(a instanceof HTMLElement) || !this.root.contains(a)) return;
      if (a instanceof HTMLSelectElement || a instanceof HTMLTextAreaElement) return;
      a.blur();
    }, 0);
  };
}
