/**
 * The debug menu's view of the engine's tuning registry (src/engine/debug/tuning.js): the `DebugSource` that the
 * drawer (src/hud/widgets/Debug.ts) reads.
 *
 *   hud.setDebug(createDebugSource(() => (match ? (match.solo ? 'solo' : 'online') : 'title')));
 *
 * Two things in it are the game's:
 * - Places for the board's knobs. The board's code (src/skate/tuning.js) is vendored and gives them none, so each gets
 *   one here: its group is the feature (skate-drive: Drive, skate-pump: Push, ...), the start of its label the section
 *   ('Hover: ride height' under Hover). The game's own knobs bring their places (../tuning.ts). FEATURES is the order.
 * - The cards' factor. A level-up card scales some board numbers in place (skater/boardStats.ts): the menu shows, sets,
 *   resets and copies them as tuned, and says under the row what the cards make of it, so a card is never saved or
 *   copied as a change.
 */
import {
  debugShortcuts,
  onTuningChange,
  resetTuning,
  setTuning,
  tuningCategoryOrder,
  tuningChanges,
  tuningFeatures,
  tuningGroups,
} from '@engine/debug/tuning.js';
import type { DebugFeature, DebugGroup, DebugMode, DebugRef, DebugSource } from '../../hud/debugModel';
import { boardCardFactor, unscaledBoardValue, withUnscaledBoard } from '../skater/boardStats';
// The game's own knobs, registered before the menu orders them.
import '../tuning';

/** A knob and a group as the registry keeps them (it is plain JS): what this file reads and writes of them. */
interface RegistryKnob {
  readonly key: string;
  readonly label: string;
  readonly debug?: boolean;
  category?: string;
  readonly run?: () => void;
}
interface RegistryGroup {
  readonly game: string;
  readonly knobs: RegistryKnob[];
}

/** Each board group's feature in the menu. */
const BOARD_FEATURES: Readonly<Record<string, string>> = {
  'skate-drive': 'Drive',
  'skate-pump': 'Push',
  'skate-ollie': 'Ollie',
  'skate-grind': 'Grind',
  'skate-tricks': 'Tricks',
  'skate-rider': 'Rider',
  'skate-camera': 'Camera',
  'skate-audio': 'Sound',
};

/** The features in the menu's order: the game's own first (the round, what you see), then the board's feel. */
export const FEATURES = [
  'Round',
  'Camera',
  'Look',
  'Display',
  'Drive',
  'Push',
  'Ollie',
  'Grind',
  'Tricks',
  'Rider',
  'Sound',
];
/** Sections at the top of their feature: the board camera's field of view, then the camera among the buildings. */
const FIRST_SECTIONS = ['Camera/Lens', 'Camera/Street camera'];

/**
 * The section of a board knob: the start of its label up to ': ', or, for a label without one ('Hard floor
 * (anti-clip)'), the longest such start in its group that it begins with as a word; else none (the untitled section at
 * the top of the feature).
 */
export function boardSection(label: string, starts: readonly string[]): string {
  const i = label.indexOf(': ');
  if (i > 0) return label.slice(0, i);
  let best = '';
  for (const s of starts) {
    if (s.length > best.length && label.startsWith(s) && !/[A-Za-z0-9]/.test(label.charAt(s.length))) best = s;
  }
  return best;
}

/** Gives every board knob without a place its place (once; the knobs keep it), and sets the order of all of them. */
export function placeKnobs(): void {
  const groups = tuningGroups() as RegistryGroup[];
  for (const group of groups) {
    const feature = BOARD_FEATURES[group.game];
    if (!feature) continue;
    const starts = new Set<string>();
    for (const knob of group.knobs) {
      const i = knob.label.indexOf(': ');
      if (i > 0) starts.add(knob.label.slice(0, i));
    }
    const sections = [...starts];
    for (const knob of group.knobs) {
      if (knob.debug || knob.category) continue;
      const section = boardSection(knob.label, sections);
      knob.category = section ? `${feature}/${section}` : feature;
    }
  }
  tuningCategoryOrder(categoryOrder(groups));
}

/** Every category in the menu's order: by FEATURES, FIRST_SECTIONS first, a feature's untitled section next. */
function categoryOrder(groups: readonly RegistryGroup[]): string[] {
  const names: string[] = [];
  for (const group of groups) {
    for (const knob of group.knobs) {
      const name = knob.category ?? group.game;
      if (!knob.debug && !names.includes(name)) names.push(name);
    }
  }
  const rank = (name: string): [number, number] => {
    const slash = name.indexOf('/');
    const f = FEATURES.indexOf(slash < 0 ? name : name.slice(0, slash));
    const first = FIRST_SECTIONS.indexOf(name);
    // Within a feature: the first sections, the untitled one (no heading, so it must come before any heading), the
    // rest as they were defined.
    const n = FIRST_SECTIONS.length;
    const within = first >= 0 ? first : slash < 0 ? n : n + 1 + names.indexOf(name);
    return [f < 0 ? FEATURES.length : f, within];
  };
  return [...names].sort((a, b) => {
    const [fa, wa] = rank(a);
    const [fb, wb] = rank(b);
    return fa - fb || wa - wb;
  });
}

let kept: boolean | null = null;

/** Whether this browser keeps what the registry saves (it saves to localStorage, silently failing without it). */
function storageKept(): boolean {
  if (kept === null) {
    try {
      const key = 'shredplanet.debug.probe';
      localStorage.setItem(key, '1');
      localStorage.removeItem(key);
      kept = true;
    } catch {
      kept = false;
    }
  }
  return kept;
}

/** The registry as the menu sees it; `mode` says where the game is. */
export function createDebugSource(mode: () => DebugMode): DebugSource {
  placeKnobs();
  return {
    groups: () => tuningGroups() as DebugGroup[],
    features: () => tuningFeatures() as DebugFeature[] | null,
    shortcuts: () => debugShortcuts() as DebugRef[],
    value: (ref) => unscaledBoardValue(ref.group.values, ref.knob.key) ?? ref.group.values[ref.knob.key],
    note: (ref) => {
      const f = boardCardFactor(ref.group.values, ref.knob.key);
      return Math.abs(f - 1) < 1e-6 ? '' : `×${f.toFixed(2)} from your cards now`;
    },
    set: (ref, value) => withUnscaledBoard(() => setTuning(ref.group, ref.knob, value)),
    run: (ref) => (ref.knob as RegistryKnob).run?.(),
    reset: () => withUnscaledBoard(() => resetTuning()),
    changes: () => withUnscaledBoard(() => tuningChanges()),
    kept: storageKept,
    restart: () => location.reload(),
    mode,
    subscribe: (fn) => {
      let queued = false;
      // Told once the change is done: inside `set` the board's numbers are without the cards' factors, and the
      // numbers the menu shows are taken only as it returns. Many changes at once (Reset all) tell once.
      return onTuningChange(() => {
        if (queued) return;
        queued = true;
        queueMicrotask(() => {
          queued = false;
          fn();
        });
      });
    },
  };
}
