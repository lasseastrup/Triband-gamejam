/**
 * What the interface needs to say about tricks and cards that the shared rules do not carry as data yet: each trick's
 * gesture (GAME-DESIGN.md "Controls", also written into the trick cards' descriptions) and each card family's
 * display name. Candidates to move into `src/shared/rules/` later.
 */
import { CARDS, STARTING_TRICKS, TRICKS, cardById, trickDef, type TrickDef, type UpgradeFamily } from '../shared/rules';

/** One flick of the stick. */
export type Flick = 'up' | 'down' | 'left' | 'right';
/** A gesture: flicks in order; `null` is the short pause between two separate flicks of a double ("←·←"). */
export type Gesture = ReadonlyArray<Flick | null>;

/** Stick gestures for flip tricks, drawn on screen any stance, just before releasing the Action button. */
export const GESTURES: Readonly<Record<string, Gesture>> = {
  kickflip: ['left'],
  heelflip: ['right'],
  shoveit: ['down'],
  varialKick: ['down', 'left'],
  varialHeel: ['down', 'right'],
  shove360: ['down', 'up'],
  doubleKick: ['left', null, 'left'],
  doubleHeel: ['right', null, 'right'],
  treflip: ['down', 'left', 'up'],
  laser: ['down', 'right', 'up'],
  hardflip: ['up', 'left', 'down'],
  inwardHeel: ['up', 'right', 'down'],
  impossible: ['up', 'down'],
};

/** How the tricks without a gesture are done, in a few words. */
export const HOW_TO: Readonly<Record<string, string>> = {
  Ollie: 'Hold Action, release',
  Spin: 'Stick ← / → in the air',
  VertAir: 'Off a ramp’s lip',
};

/** "Grind": how every grind is done (the board's angle on the rail picks the style). */
export const GRIND_HOW = 'Land on a rail';

export const FAMILY_NAMES: Readonly<Record<UpgradeFamily, string>> = {
  trick: 'Trick',
  board: 'Board',
  accessory: 'Gear',
  stat: 'Stat',
  wild: 'Wild',
};

export const ARROWS: Readonly<Record<Flick, string>> = { up: '↑', down: '↓', left: '←', right: '→' };

/** The gesture as text ("↓←↑", "←·←"), for screen readers and tests. */
export const gestureText = (g: Gesture): string => g.map((f) => (f ? ARROWS[f] : '·')).join('');

/** Display name of a trick ("Spin" has none of its own: it reads as its degrees). */
export function trickName(id: string): string {
  if (id === 'Spin') return '180 Spin';
  return trickDef(id)?.name ?? id;
}

export interface TrickRow {
  def: TrickDef;
  name: string;
  unlocked: boolean;
  gesture: Gesture | null;
  how: string | null;
  /** Card that unlocks it (null for the starting tricks). */
  card: string | null;
}

/** Every trick for the help screen, starting tricks first, in catalogue order, with what is unlocked. */
export function trickRows(unlocked: readonly string[] | null): TrickRow[] {
  const have = new Set(unlocked ?? STARTING_TRICKS);
  const unlockCard = new Map<string, string>();
  for (const c of CARDS) for (const t of c.tricks ?? []) unlockCard.set(t, c.name);
  return TRICKS.map((def) => ({
    def,
    name: trickName(def.id),
    unlocked: have.has(def.id),
    gesture: GESTURES[def.id] ?? null,
    how: GESTURES[def.id] ? null : (HOW_TO[def.id] ?? (def.family === 'grind' ? GRIND_HOW : null)),
    card: unlockCard.get(def.id) ?? null,
  }));
}

/** Names of the tricks a card unlocks ("Varial Kickflip", "Varial Heelflip"), for the "new trick" notice. */
export function unlockedBy(cardId: string): string[] {
  return (cardById(cardId)?.tricks ?? []).map(trickName);
}
