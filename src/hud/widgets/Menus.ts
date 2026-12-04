/**
 * The title screen (name, Play, room code, solo, connection state, how to play) and the pause / help overlay (the
 * controls and the trick list with what is unlocked). Both are real controls: pointer events on, `data-ui` so the
 * touch stick leaves their touches alone, and key presses in their text fields kept from the game's key handler.
 */
import { cleanName, NAME_MAX } from '../../shared/protocol';
import { AIR_POINTS_PER_METRE, GRIND_POINTS_PER_SECOND, SPIN_POINTS_PER_180 } from '../../shared/rules';
import { GESTURES, gestureText, trickRows, type Gesture } from '../catalog';
import type { MenuAction } from '../../game/input/Input';
import { animate, ARROW_PATH, EASE_BACK, EASE_OUT, el, show, svg, TextSlot } from '../dom';
import { graphemes } from '../format';
import type { Device } from './Cards';

export interface PlayRequest {
  name: string;
  /** A room code to join, or null for the default room. */
  room: string | null;
  solo: boolean;
}

export type ConnectionKind = 'checking' | 'online' | 'solo' | 'offline';

const NAME_KEY = 'shredplanet.name';
const SOLO_KEY = 'shredplanet.solo';
const ROOM_MAX = 12;

/** Local storage that may not be there (private windows, blocked site data): every access is wrapped. */
export function loadSetting(storage: Storage | null, key: string): string | null {
  try {
    return storage?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

export function saveSetting(storage: Storage | null, key: string, value: string): void {
  try {
    storage?.setItem(key, value);
  } catch {
    // Not remembered: fine.
  }
}

/** A gesture drawn as arrows. */
export function gestureNode(g: Gesture): HTMLSpanElement {
  const s = el('span', 'sp-gesture');
  s.setAttribute('aria-label', gestureText(g));
  for (const f of g) {
    if (!f) {
      el('i', 'sp-gdot', s);
      continue;
    }
    const a = el('i', 'sp-arrow', s);
    a.dataset.dir = f;
    a.append(svg('0 0 24 24', [ARROW_PATH]));
  }
  return s;
}

const CONTROLS: ReadonlyArray<[string, string, string, string]> = [
  ['Push & steer', 'WASD / arrows', 'Left stick', 'Drag on the left'],
  ['Crouch', 'Hold Space', 'Hold A', 'Hold Action'],
  ['Ollie', 'Release', 'Release', 'Release'],
  ['Flip', 'Draw on the stick, release', 'Same', 'Same'],
  ['Spin', '← / → in the air', 'Same', 'Same'],
  ['Grind', 'Land on a rail', 'Same', 'Same'],
  ['Pick a card', '1 / 2 / 3', 'X / Y / B', 'Tap it'],
  ['Pause', 'Esc', 'Start', 'II'],
  ['Debug menu', '` (left of 1)', '—', 'II, then Debug'],
];

function controlsTable(parent: HTMLElement): void {
  const t = el('div', 'sp-ctl', parent);
  const head = el('div', 'sp-ctl-row sp-ctl-head', t);
  for (const h of ['', 'Keyboard', 'Gamepad', 'Touch']) el('span', '', head, h);
  for (const r of CONTROLS) {
    const row = el('div', 'sp-ctl-row', t);
    el('b', '', row, r[0]);
    for (let i = 1; i < 4; i++) el('span', '', row, r[i]);
  }
}

function flipGrid(parent: HTMLElement, unlocked: readonly string[] | null): void {
  const g = el('div', 'sp-flips', parent);
  for (const row of trickRows(unlocked)) {
    if (!row.gesture) continue;
    const cell = el('div', row.unlocked ? 'sp-flip' : 'sp-flip sp-locked', g);
    cell.append(gestureNode(GESTURES[row.def.id]));
    el('span', 'sp-flip-name', cell, row.name);
  }
}

/**
 * The three things a first-time player needs before the round starts (push and steer, crouch and ollie, flips), in
 * the words of the input in use: the line under the title's "How to play" button.
 */
const FIRST_STEPS: Readonly<Record<Device, string>> = {
  keyboard: 'WASD to push and steer · hold Space, let go to ollie · draw on WASD as you let go to flip',
  gamepad: 'Left stick to push and steer · hold A, let go to ollie · draw on the stick as you let go to flip',
  touch: 'Drag on the left to push and steer · hold Action, let go to ollie · draw on the stick as you let go to flip',
};

export function firstSteps(device: Device): string {
  return FIRST_STEPS[device];
}

/** What can happen to the title's "How to play" panel: its button, its close button, Esc, a press inside or outside it. */
export type HelpPress = 'button' | 'close' | 'escape' | 'inside' | 'outside';

/**
 * The title's "How to play" panel: closed at first; the button opens and closes it, the close button, Esc and a press
 * outside it close it. A press outside is not swallowed (it goes on to what it hit: Play plays). Play (the confirm
 * action, Enter) works while it is open, and closes it.
 */
export class TitleHelpModel {
  open = false;

  /** True when the panel opened or closed. */
  press(p: HelpPress): boolean {
    const was = this.open;
    if (p === 'button') this.open = !this.open;
    else if (p !== 'inside') this.open = false;
    return was !== this.open;
  }

  /** The key is the panel's (kept from the game): Esc while it is open. */
  takesKey(key: string): boolean {
    return this.open && key === 'Escape';
  }

  /** A menu action on the title: confirm plays, open or not (and the panel goes with the title). */
  menu(action: MenuAction): 'play' | null {
    if (action !== 'confirm') return null;
    this.open = false;
    return 'play';
  }
}

/** The room the title leaves the planet (px, the page's coordinates), or null when it does not keep it clear. */
export interface TitleFrame {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export class Title {
  readonly root: HTMLDivElement;
  onPlay: ((req: PlayRequest) => void) | null = null;
  private readonly name: HTMLInputElement;
  private readonly room: HTMLInputElement;
  private readonly solo: HTMLInputElement;
  private readonly status: TextSlot;
  private readonly statusEl: HTMLDivElement;
  private readonly play: HTMLButtonElement;
  private readonly roomRow: HTMLDivElement;
  private readonly main: HTMLDivElement;
  private readonly howto: HTMLButtonElement;
  private readonly steps: TextSlot;
  private readonly helpLayer: HTMLDivElement;
  private readonly help: HTMLDivElement;
  private readonly helpClose: HTMLButtonElement;
  private readonly helpModel = new TitleHelpModel();
  private soloOnly = false;

  constructor(parent: HTMLElement, private readonly storage: Storage | null) {
    this.root = el('div', 'sp-title');
    this.root.dataset.ui = '';
    parent.append(this.root);
    const wrap = el('div', 'sp-title-wrap', this.root);
    const left = el('div', 'sp-title-main', wrap);
    this.main = left;
    const logo = el('h1', 'sp-logo', left);
    el('span', 'sp-logo-1 sp-txt', logo, 'SHRED');
    el('span', 'sp-logo-2 sp-txt', logo, 'PLANET');
    el('p', 'sp-tagline', left, 'Skate a tiny planet. Land combos. Your bank is your blast.');

    const form = el('form', 'sp-form', left);
    form.noValidate = true;
    const nameLabel = el('label', 'sp-field', form);
    el('span', '', nameLabel, 'Your name');
    this.name = el('input', 'sp-input', nameLabel);
    this.name.type = 'text';
    this.name.setAttribute('autocomplete', 'nickname');
    this.name.spellcheck = false;
    this.name.maxLength = NAME_MAX * 4; // grapheme-limited below; this only stops a paste of a novel
    this.name.placeholder = 'Skater';
    this.name.value = graphemes(loadSetting(storage, NAME_KEY) ?? '').slice(0, NAME_MAX).join('');
    this.name.addEventListener('input', () => {
      const g = graphemes(this.name.value);
      if (g.length > NAME_MAX) this.name.value = g.slice(0, NAME_MAX).join('');
    });

    const row = el('div', 'sp-form-row', form);
    this.roomRow = row;
    const roomLabel = el('label', 'sp-field sp-field-room', row);
    el('span', '', roomLabel, 'Room code');
    this.room = el('input', 'sp-input', roomLabel);
    this.room.type = 'text';
    this.room.autocomplete = 'off';
    this.room.spellcheck = false;
    this.room.maxLength = ROOM_MAX;
    this.room.placeholder = 'optional';
    this.room.addEventListener('input', () => {
      const v = this.room.value.toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, ROOM_MAX);
      if (v !== this.room.value) this.room.value = v;
    });
    const soloLabel = el('label', 'sp-switch', row);
    this.solo = el('input', '', soloLabel);
    this.solo.type = 'checkbox';
    this.solo.checked = loadSetting(storage, SOLO_KEY) === '1';
    el('i', 'sp-switch-knob', soloLabel);
    el('span', '', soloLabel, 'Solo');

    this.play = el('button', 'sp-play sp-txt', form, 'PLAY');
    this.play.type = 'submit';
    this.statusEl = el('div', 'sp-conn sp-conn-checking', form);
    el('i', 'sp-conn-dot', this.statusEl);
    this.status = new TextSlot(el('span', '', this.statusEl, 'Looking for the server…'));
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      this.submit();
    });

    // How to play: a button under Play and the first three things to know; the panel opens over the planet's side.
    const howtoRow = el('div', 'sp-title-howto-row', left);
    this.howto = el('button', 'sp-btn sp-title-howto', howtoRow, 'How to play');
    this.howto.type = 'button';
    this.howto.setAttribute('aria-expanded', 'false');
    this.howto.setAttribute('aria-controls', 'sp-title-help');
    this.steps = new TextSlot(el('p', 'sp-title-steps', howtoRow, firstSteps('keyboard')));

    this.helpLayer = el('div', 'sp-title-help-layer', this.root);
    const help = el('div', 'sp-title-help', this.helpLayer);
    this.help = help;
    help.id = 'sp-title-help';
    help.setAttribute('role', 'dialog');
    help.setAttribute('aria-label', 'How to play');
    const head = el('div', 'sp-title-help-head', help);
    el('h2', 'sp-h2 sp-txt', head, 'How to play');
    this.helpClose = el('button', 'sp-btn sp-title-help-close', head, 'Close');
    this.helpClose.type = 'button';
    el('p', 'sp-help-p', help,'Land tricks back to back to build a combo. When the link runs out it banks: points × multiplier, and a shockwave that hits everything near you. Grab the orbs that drop. Points are XP: level up, pick a card.');
    controlsTable(help);
    el('h3', 'sp-h3', help, 'Flips: draw on the stick, then release. Cards unlock the dim ones');
    flipGrid(help, null);
    show(this.helpLayer, false);

    this.howto.addEventListener('click', () => this.pressHelp('button'));
    this.helpClose.addEventListener('click', () => this.pressHelp('close'));
    // The game's key handler sits on the window and would swallow WASD and Space typed into a name.
    for (const input of [this.name, this.room]) {
      input.addEventListener('keydown', (e) => e.stopPropagation());
    }
    // ... and takes Enter and Space as Play (keeping the page from pressing the focused button): these two press
    // themselves.
    for (const button of [this.howto, this.helpClose]) {
      button.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') e.stopPropagation();
      });
    }
    show(this.root, false);
  }

  /** Esc closes the panel (and the game does not see it). */
  private readonly onHelpKey = (e: KeyboardEvent): void => {
    if (!this.helpModel.takesKey(e.key)) return;
    e.stopPropagation();
    e.preventDefault();
    this.pressHelp('escape');
  };

  /** A press outside the panel closes it and goes on to what it hit (Play plays); its button toggles it itself. */
  private readonly onHelpPointer = (e: PointerEvent): void => {
    const t = e.target as Node | null;
    if (t && (this.howto.contains(t) || this.help.contains(t))) return;
    this.pressHelp('outside');
  };

  private pressHelp(p: HelpPress): void {
    if (!this.helpModel.press(p)) return;
    this.showHelp(this.helpModel.open, p !== 'outside');
  }

  /** Shows or hides the panel; `moveFocus`: into it on opening, back to its button on closing (keyboard users). */
  private showHelp(on: boolean, moveFocus: boolean): void {
    show(this.helpLayer, on);
    this.howto.setAttribute('aria-expanded', String(on));
    this.root.classList.toggle('sp-title-help-open', on);
    if (on) {
      document.addEventListener('keydown', this.onHelpKey, true);
      document.addEventListener('pointerdown', this.onHelpPointer, true);
      this.help.scrollTop = 0;
      if (moveFocus) this.helpClose.focus({ preventScroll: true });
      animate(this.help, [
        { transform: 'translateY(14px)', opacity: 0 },
        { transform: 'none', opacity: 1 },
      ], { duration: 220, easing: EASE_OUT });
    } else {
      document.removeEventListener('keydown', this.onHelpKey, true);
      document.removeEventListener('pointerdown', this.onHelpPointer, true);
      if (this.help.contains(document.activeElement)) (document.activeElement as HTMLElement).blur();
      if (moveFocus && this.shown) this.howto.focus({ preventScroll: true });
    }
  }

  /** The "How to play" panel is open. */
  get helpOpen(): boolean {
    return this.helpModel.open;
  }

  /** The device the player uses: the line under "How to play" names its controls. */
  setDevice(device: Device): void {
    this.steps.set(firstSteps(device));
  }

  /**
   * The room the title leaves the planet, inside the safe edges: right of the left column; above it when the title
   * is one column (upright, narrow) and stands at the foot of the screen; null when there is too little room there
   * (the planet stays centred, behind the column) or the title is hidden. The panel does not count: open, it may
   * cover the planet.
   */
  frame(): TitleFrame | null {
    if (!this.shown) return null;
    const w = innerWidth;
    const h = innerHeight;
    const col = this.main.getBoundingClientRect();
    if (col.width <= 0) return null;
    if (h > w || w < 720) {
      const bottom = col.top - 8;
      return bottom > h * 0.3 ? { left: 12, top: 8, right: w - 12, bottom } : null;
    }
    const left = col.right + 12;
    if (w - left < w * 0.3) return null;
    return { left, top: 8, right: w - 12, bottom: h - 10 };
  }

  get shown(): boolean {
    return !this.root.hidden;
  }

  open(): void {
    show(this.root, true);
    animate(this.root.querySelector('.sp-logo')!, [
      { transform: 'scale(.5) rotate(-8deg)', opacity: 0 },
      { transform: 'scale(1) rotate(-4deg)', opacity: 1 },
    ], { duration: 500, easing: EASE_BACK });
  }

  close(): void {
    if (this.helpModel.press('close')) this.showHelp(false, false);
    if (this.root.contains(document.activeElement)) (document.activeElement as HTMLElement).blur();
    show(this.root, false);
  }

  /** A menu action from the game (Enter, Space, the pad's A): confirm plays, with the panel open or not. */
  menu(action: MenuAction): boolean {
    if (action !== 'confirm' || this.typing) return false;
    if (this.play.disabled) return true;
    const wasOpen = this.helpModel.open;
    if (this.helpModel.menu(action) === 'play') {
      if (wasOpen) this.showHelp(false, false);
      this.submit();
    }
    return true;
  }

  setConnection(kind: ConnectionKind, text: string): void {
    this.statusEl.className = `sp-conn sp-conn-${kind}`;
    this.status.set(text);
  }

  /** A build that only plays solo: no room code, no Solo switch (the name and Play only). */
  setSoloOnly(on: boolean): void {
    this.soloOnly = on;
    this.roomRow.hidden = on;
  }

  /** False: the game cannot start here, so Play is not offered. */
  setPlayable(on: boolean): void {
    this.play.hidden = !on;
    this.play.disabled = !on;
  }

  /** Play, as if the button was pressed. */
  submit(): void {
    if (this.play.disabled) return;
    const name = cleanName(this.name.value);
    saveSetting(this.storage, NAME_KEY, this.name.value.trim());
    if (!this.soloOnly) saveSetting(this.storage, SOLO_KEY, this.solo.checked ? '1' : '0');
    animate(this.play, [{ transform: 'skewX(-10deg) scale(.92)' }, { transform: 'skewX(-10deg) scale(1)' }], { duration: 200, easing: EASE_BACK });
    this.onPlay?.(this.soloOnly ? { name, room: null, solo: true } : { name, room: this.room.value.trim() || null, solo: this.solo.checked });
  }

  /** A text field has focus: the game should leave the keyboard alone. */
  get typing(): boolean {
    const a = document.activeElement;
    return this.shown && (a === this.name || a === this.room);
  }

  snapshot(): { shown: boolean; name: string; room: string; solo: boolean; status: string; help: boolean; steps: string } {
    return {
      shown: this.shown,
      name: this.name.value,
      room: this.room.value,
      solo: this.solo.checked,
      status: this.statusEl.textContent ?? '',
      help: this.helpModel.open,
      steps: this.steps.node.textContent ?? '',
    };
  }

  /** For tests and the demo. */
  fill(name: string, room = '', solo = false): void {
    this.name.value = name;
    this.name.dispatchEvent(new Event('input'));
    this.room.value = room;
    this.room.dispatchEvent(new Event('input'));
    this.solo.checked = solo;
  }
}

export class Pause {
  readonly root: HTMLDivElement;
  onResume: (() => void) | null = null;
  onLeave: (() => void) | null = null;
  /** The sound button: the sound wanted on (true) or off. */
  onSound: ((on: boolean) => void) | null = null;
  /** The Debug button (there once the game has a debug menu: `setDebug`). */
  onDebug: (() => void) | null = null;
  private readonly tricks: HTMLDivElement;
  private readonly sound: HTMLButtonElement;
  private readonly debug: HTMLButtonElement;
  private readonly debugCount: TextSlot;
  private soundOn = true;
  private unlocked: readonly string[] | null = null;
  private drawnFor = '';

  constructor(parent: HTMLElement) {
    this.root = el('div', 'sp-pause');
    this.root.dataset.ui = '';
    this.root.setAttribute('role', 'dialog');
    this.root.setAttribute('aria-label', 'Paused');
    parent.append(this.root);
    const panel = el('div', 'sp-pause-panel', this.root);
    const head = el('div', 'sp-pause-head', panel);
    el('div', 'sp-pause-title sp-txt', head, 'PAUSED');
    el('div', 'sp-pause-note', head, 'The round goes on without you: you are not shielded.');
    const buttons = el('div', 'sp-pause-buttons', head);
    const resume = el('button', 'sp-btn sp-btn-go', buttons, 'Resume');
    resume.type = 'button';
    resume.addEventListener('click', () => this.onResume?.());
    const leave = el('button', 'sp-btn', buttons, 'Leave to title');
    leave.type = 'button';
    leave.addEventListener('click', () => this.onLeave?.());
    // Sound on and off (M on a keyboard; touch has no key for it).
    this.sound = el('button', 'sp-btn sp-pause-sound', buttons);
    this.sound.type = 'button';
    this.sound.addEventListener('click', () => this.onSound?.(!this.soundOn));
    this.setSound(true);
    // The debug menu (the backquote on a keyboard): it opens over the game, which runs on.
    this.debug = el('button', 'sp-btn sp-pause-debug', buttons, 'Debug');
    this.debug.type = 'button';
    this.debugCount = new TextSlot(el('i', 'sp-pause-debug-n', this.debug));
    this.debug.addEventListener('click', () => this.onDebug?.());
    show(this.debug, false);
    const body = el('div', 'sp-pause-body', panel);
    const tcol = el('div', 'sp-pause-col', body);
    el('h2', 'sp-h2 sp-txt', tcol, 'Your tricks');
    this.tricks = el('div', 'sp-tricks', tcol);
    const ccol = el('div', 'sp-pause-col', body);
    el('h2', 'sp-h2 sp-txt', ccol, 'Controls');
    controlsTable(ccol);
    show(this.root, false);
  }

  get shown(): boolean {
    return !this.root.hidden;
  }

  /** Shows the sound as on or off (the button offers the other). */
  setSound(on: boolean): void {
    this.soundOn = on;
    this.sound.textContent = on ? 'Sound: on' : 'Sound: off';
    this.sound.setAttribute('aria-pressed', String(on));
  }

  /** Shows the Debug button (the game has a debug menu), with how many knobs are off their defaults. */
  setDebug(on: boolean, changed = 0): void {
    show(this.debug, on);
    this.debugCount.set(changed > 0 ? String(changed) : '');
  }

  /** The tricks the player may land (`PrivateState.stats.tricks`), or null for the starting set. */
  setUnlocked(tricks: readonly string[] | null): void {
    this.unlocked = tricks;
    if (this.shown) this.draw();
  }

  open(): void {
    this.draw();
    show(this.root, true);
    animate(this.root.firstElementChild!, [{ transform: 'translateY(24px)', opacity: 0 }, { transform: 'translateY(0)', opacity: 1 }], {
      duration: 260,
      easing: EASE_BACK,
    });
    (this.root.querySelector('.sp-btn-go') as HTMLButtonElement | null)?.focus({ preventScroll: true });
  }

  close(): void {
    if (this.root.contains(document.activeElement)) (document.activeElement as HTMLElement).blur();
    show(this.root, false);
  }

  snapshot(): { shown: boolean; unlocked: number; locked: number; sound: boolean } {
    return {
      shown: this.shown,
      sound: this.soundOn,
      unlocked: this.tricks.querySelectorAll('.sp-trick-row:not(.sp-locked)').length,
      locked: this.tricks.querySelectorAll('.sp-trick-row.sp-locked').length,
    };
  }

  private draw(): void {
    const key = (this.unlocked ?? []).join(',');
    if (key === this.drawnFor && this.tricks.childElementCount > 0) return;
    this.drawnFor = key;
    const frag = document.createDocumentFragment();
    const rows = trickRows(this.unlocked);
    // Unlocked first, so what you can do reads at a glance.
    rows.sort((a, b) => Number(b.unlocked) - Number(a.unlocked));
    for (const r of rows) {
      const row = el('div', r.unlocked ? 'sp-trick-row' : 'sp-trick-row sp-locked', frag);
      el('span', 'sp-trick-name', row, r.name);
      const how = el('span', 'sp-trick-how', row);
      if (r.gesture) how.append(gestureNode(r.gesture));
      else how.textContent = r.how ?? '';
      el('span', 'sp-trick-pts', row, pointsText(r.def.id, r.def.family, r.def.points));
      el('span', 'sp-trick-lock', row, r.unlocked ? '' : (r.card ? `${r.card} card` : 'locked'));
    }
    this.tricks.replaceChildren(frag);
  }
}

function pointsText(id: string, family: string, points: number): string {
  if (id === 'Spin') return `${SPIN_POINTS_PER_180} / 180`;
  if (family === 'grind') return `${points} +${GRIND_POINTS_PER_SECOND}/s`;
  if (family === 'air') return `${points} +${AIR_POINTS_PER_METRE}/m`;
  return String(points);
}
