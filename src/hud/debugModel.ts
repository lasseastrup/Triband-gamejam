/**
 * The debug menu's model: what the drawer (widgets/Debug.ts) shows, built from the engine's tuning registry
 * (src/engine/debug/tuning.js) through a `DebugSource` that the game makes (src/game/debug/menu.ts). No DOM here, so
 * it is tested in node.
 *
 * The registry's design, drawn as it describes it: a first page with the debug shortcuts as buttons and the features
 * ('Feature/Section' categories) to open, a feature's sections one after another, Reset all and Copy changes over the
 * tuning (never the shortcuts), and a restart offered once a `reload` knob changed. What the game adds: a knob's `hint`
 * (a line under its label) and `solo` (only the page's own room reads it: disabled in an online round, with why).
 */

/** Where the game is: the title, a solo round (the room runs in the page), an online round (a server's room). */
export type DebugMode = 'title' | 'solo' | 'online';

export interface DebugOption {
  readonly value: unknown;
  readonly label: string;
}

/** A knob as the registry holds it (its schema entry and its key), with the game's `hint` and `solo`. */
export interface DebugKnob {
  readonly key: string;
  readonly label: string;
  readonly type: 'slider' | 'bool' | 'choice' | 'action';
  /** The game's default (the registry keeps the live value in its group's `values`). */
  readonly value?: unknown;
  readonly min?: number;
  readonly max?: number;
  readonly step?: number;
  readonly unit?: string;
  readonly options?: readonly DebugOption[];
  readonly reload?: boolean;
  /** The value when the page loaded: what a `reload` knob acts with until a restart. */
  readonly atLoad?: unknown;
  readonly category?: string;
  readonly debug?: boolean;
  readonly hint?: string;
  readonly solo?: boolean;
}

export interface DebugGroup {
  readonly game: string;
  readonly knobs: readonly DebugKnob[];
  readonly values: Readonly<Record<string, unknown>>;
}

export interface DebugRef {
  readonly group: DebugGroup;
  readonly knob: DebugKnob;
}

export interface DebugSection {
  readonly name: string;
  readonly rows: readonly DebugRef[];
}

export interface DebugFeature {
  readonly name: string;
  readonly sections: readonly DebugSection[];
}

/** What the menu reads and does: the registry as the game sees it. */
export interface DebugSource {
  /** Every group of knobs (`tuningGroups()`). */
  groups(): readonly DebugGroup[];
  /** The knobs by feature (`tuningFeatures()`), or null when no knob has a category. */
  features(): readonly DebugFeature[] | null;
  /** The shortcuts (`debugShortcuts()`). */
  shortcuts(): readonly DebugRef[];
  /** What a knob shows now (a board number without the cards' factor on it). */
  value(ref: DebugRef): unknown;
  /** A word on the value now (the cards' factor on a board number), or ''. */
  note(ref: DebugRef): string;
  set(ref: DebugRef, value: unknown): void;
  run(ref: DebugRef): void;
  /** Every knob back to the game's default (the shortcuts stay as they are). */
  reset(): void;
  /** The changed knobs as JSON to paste back into the code (`tuningChanges()`). */
  changes(): string;
  /** The changes are kept in this browser (false: a private window or blocked storage; they hold until a reload). */
  kept(): boolean;
  /** Reloads the page, for the `reload` knobs. */
  restart(): void;
  mode(): DebugMode;
  /** `fn` after any change, from the menu or elsewhere; returns the unsubscribe. */
  subscribe(fn: () => void): () => void;
}

/** One row as the drawer draws it. */
export interface DebugRow {
  /** `game.key`: unique on the page. */
  readonly id: string;
  readonly ref: DebugRef;
  readonly kind: DebugKnob['type'];
  /** The label, less its section's name where it starts with it ('Hover: ride height' under Hover). */
  readonly label: string;
  /** The line under the label: the knob's hint, a note on its value, when it acts. */
  readonly hint: string;
  readonly value: unknown;
  /** The value as shown, with its unit. */
  readonly text: string;
  /** Off the game's default (tuning only: a shortcut is never "changed"). */
  readonly changed: boolean;
  readonly enabled: boolean;
  /** Why it is disabled; '' when it is not. */
  readonly why: string;
}

export interface DebugFeatureSummary {
  readonly name: string;
  readonly knobs: number;
  readonly changed: number;
  /** Every knob in it disabled now: why. */
  readonly why: string;
}

/** A solo-only knob in an online round. */
export const ONLINE_WHY = 'Solo only: online, the room decides the round for everyone';
/** A solo-only shortcut on the title. */
export const TITLE_WHY = 'In a solo round';
/** The line under a `reload` knob that has no hint of its own. */
export const RELOAD_HINT = 'Acts after a restart';

/** A knob Reset all, Copy changes and the changed count are about: not an action, not a shortcut. */
export const tunes = (knob: DebugKnob): boolean => knob.type !== 'action' && !knob.debug;

export const knobId = (ref: DebugRef): string => `${ref.group.game}.${ref.knob.key}`;

/** Decimal places a step asks for (0.05: 2; 1: 0; 1e-7: 7, at most 6). */
function decimals(step: number | undefined): number {
  if (!step || !Number.isFinite(step)) return 2;
  const s = String(step);
  const e = s.indexOf('e-');
  if (e >= 0) return Math.min(6, Number(s.slice(e + 2)));
  const dot = s.indexOf('.');
  return dot < 0 ? 0 : Math.min(6, s.length - dot - 1);
}

/** A number to its step's places, or two more when it is off the step's grid (a default no slider stop lands on). */
export function formatNumber(v: number, step?: number): string {
  const d = decimals(step);
  const s = v.toFixed(d);
  return Math.abs(Number(s) - v) > 1e-9 ? v.toFixed(Math.min(6, d + 2)) : s;
}

/** A value as the menu shows it: '0.40 m', '108°', '×1.50', 'On', a choice's label. */
export function formatValue(knob: DebugKnob, value: unknown): string {
  if (knob.type === 'action') return '';
  if (knob.type === 'bool') return value ? 'On' : 'Off';
  if (knob.type === 'choice') return knob.options?.find((o) => o.value === value)?.label ?? String(value);
  if (typeof value !== 'number') return String(value);
  const n = formatNumber(value, knob.step);
  const unit = knob.unit ?? '';
  if (!unit) return n;
  if (unit === '×') return `×${n}`;
  return unit === '°' || unit === '%' ? `${n}${unit}` : `${n} ${unit}`;
}

/** The label under a section's heading: less the section's name where it starts with it, the rest capitalised. */
export function rowLabel(label: string, section: string): string {
  if (!section || !label.startsWith(`${section}: `)) return label;
  const rest = label.slice(section.length + 2);
  return rest.charAt(0).toUpperCase() + rest.slice(1);
}

/** Whether a knob can be used now, and why not. */
function gate(knob: DebugKnob, mode: DebugMode): string {
  if (!knob.solo) return '';
  if (mode === 'online') return ONLINE_WHY;
  return mode === 'title' && knob.type === 'action' ? TITLE_WHY : '';
}

export function rowOf(source: DebugSource, ref: DebugRef, section = ''): DebugRow {
  const { knob } = ref;
  const value = source.value(ref);
  const why = gate(knob, source.mode());
  const hint = [knob.hint ?? (knob.reload ? RELOAD_HINT : ''), source.note(ref)].filter(Boolean).join(' · ');
  return {
    id: knobId(ref),
    ref,
    kind: knob.type,
    label: rowLabel(knob.label, section),
    hint,
    value,
    text: formatValue(knob, value),
    changed: tunes(knob) && value !== knob.value,
    enabled: why === '',
    why,
  };
}

/** The features, or (no knob has a category) one per group, as the registry's panel lists them then. */
export function featuresOf(source: DebugSource): readonly DebugFeature[] {
  const features = source.features();
  if (features) return features;
  return source.groups().map((group) => ({
    name: group.game,
    sections: [{ name: '', rows: group.knobs.filter((knob) => !knob.debug).map((knob) => ({ group, knob })) }],
  }));
}

/** How many knobs are off their defaults. */
export function changedCount(source: DebugSource): number {
  let n = 0;
  for (const group of source.groups()) {
    for (const knob of group.knobs) if (tunes(knob) && source.value({ group, knob }) !== knob.value) n++;
  }
  return n;
}

/** The first page's list of features: how many knobs each has, how many changed, and why it is all disabled. */
export function featureSummaries(source: DebugSource): DebugFeatureSummary[] {
  const mode = source.mode();
  return featuresOf(source).map((f) => {
    let knobs = 0;
    let changed = 0;
    let why: string | null = null;
    for (const section of f.sections) {
      for (const ref of section.rows) {
        knobs++;
        if (tunes(ref.knob) && source.value(ref) !== ref.knob.value) changed++;
        const w = gate(ref.knob, mode);
        why = why === null ? w : why === w ? why : '';
      }
    }
    return { name: f.name, knobs, changed, why: why ?? '' };
  });
}

/** A feature's page: its sections, each with its rows. Null for a feature there is none of. */
export function featurePage(source: DebugSource, name: string): { name: string; rows: DebugRow[] }[] | null {
  const f = featuresOf(source).find((x) => x.name === name);
  if (!f) return null;
  return f.sections.map((s) => ({ name: s.name, rows: s.rows.map((ref) => rowOf(source, ref, s.name)) }));
}

/** The shortcuts, for the first page. */
export function shortcutRows(source: DebugSource): DebugRow[] {
  return source.shortcuts().map((ref) => rowOf(source, ref));
}

/** The `reload` knobs changed since the page loaded, which act after a restart: their labels. */
export function waitingForRestart(source: DebugSource): string[] {
  const out: string[] = [];
  for (const group of source.groups()) {
    for (const knob of group.knobs) {
      if (knob.reload && source.value({ group, knob }) !== knob.atLoad) out.push(knob.label);
    }
  }
  return out;
}

/** The header's word on the changes. */
export function changedText(n: number): string {
  return n === 0 ? 'Nothing changed' : n === 1 ? '1 changed' : `${n} changed`;
}

/** A slider's value from where it was let go: on its step's grid, inside its range. */
export function sliderValue(knob: DebugKnob, raw: number): number {
  const min = knob.min ?? -Infinity;
  const max = knob.max ?? Infinity;
  const step = knob.step ?? 0;
  let v = Math.min(max, Math.max(min, raw));
  if (step > 0 && Number.isFinite(min)) v = min + Math.round((v - min) / step) * step;
  // Float steps (0.05 × 7 = 0.35000000000000003): to the step's places.
  return Number(v.toFixed(decimals(step)));
}
