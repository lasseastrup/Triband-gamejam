/**
 * The game's own knobs in the debug menu (the backquote key, or Debug on the pause screen): the camera among the
 * buildings, the light and the look, the solo round, the display. Registered in the engine's tuning registry
 * (src/engine/debug/tuning.js, where the board's feel already is: src/skate/tuning.js) and read live where each value
 * is used, so a change shows on the next frame; a knob that acts later says so in its `hint`. The defaults are the
 * game's: only what differs is kept (per browser), and Copy changes in the menu hands it back to be written in here.
 *
 * Two fields of the menu's own ride along with the registry's (it keeps any field it is given): `hint`, a line under
 * the label, and `solo`, a knob of the round that only the page's own room reads. Online the server's room decides the
 * round for everyone and nothing of these goes on the wire: the menu shows them disabled, and the page's copy of the
 * rules (src/shared/rules) is never touched.
 */
import { defineTuning } from '@engine/debug/tuning.js';

/** A knob as `defineTuning` takes it, with the menu's `hint` and `solo`. */
export interface KnobDef {
  label: string;
  type: 'slider' | 'bool' | 'choice' | 'action';
  value?: number | boolean | string;
  min?: number;
  max?: number;
  step?: number;
  unit?: string;
  options?: readonly (string | { value: string; label: string })[];
  /** Read only when something is built: the menu says so and offers a restart. */
  reload?: boolean;
  /** 'Feature/Section' in the menu. */
  category?: string;
  /** A shortcut on the menu's first page, not tuning (Reset all and Copy changes leave it alone). */
  debug?: boolean;
  run?: () => void;
  /** A line under the label: what it acts on, or when. */
  hint?: string;
  /** Only the page's own (solo) room reads it: disabled in an online round. */
  solo?: boolean;
}

type ValueOf<D> = D extends { type: 'bool' } ? boolean : D extends { type: 'choice' } ? string : number;
/** The live values of a schema's knobs (actions have none). */
export type Values<S> = { readonly [K in keyof S as S[K] extends { type: 'action' } ? never : K]: ValueOf<S[K]> };

function define<const S extends Record<string, KnobDef>>(game: string, schema: S): Values<S> {
  return defineTuning(game, schema) as unknown as Values<S>;
}

type More = Partial<KnobDef>;
type Of<T extends KnobDef['type']> = KnobDef & { type: T };

function slider(label: string, min: number, max: number, step: number, value: number, unit: string, more: More = {}) {
  return { ...more, label, type: 'slider', min, max, step, value, unit } as Of<'slider'>;
}

/** A multiplier on the game's own number: 1 is as the game has it. */
function times(label: string, min: number, max: number, step: number, more: More = {}) {
  return slider(label, min, max, step, 1, '×', more);
}

function bool(label: string, value: boolean, more: More = {}) {
  return { ...more, label, type: 'bool', value } as Of<'bool'>;
}

/** A shortcut button of the solo round. */
function solo(label: string, run: () => void) {
  return { label, type: 'action', debug: true, solo: true, run } as Of<'action'>;
}

/** The sun in the skater's flat frame (LocalSkater): high, behind and a little left of where the skater first faces. */
export const SUN_FLAT: readonly [number, number, number] = [-0.35, 0.82, -0.46];
/** That sun's height over the horizon, in degrees: the Sun height knob's default. */
const SUN_HEIGHT = (Math.asin(SUN_FLAT[1] / Math.hypot(...SUN_FLAT)) * 180) / Math.PI;

const STREET_CAM = { category: 'Camera/Street camera' };

/** The chase camera among the buildings and the street furniture (StreetCamera.ts): its main numbers. */
export const STREET = define('shred-street', {
  on: bool('Street camera', true, { ...STREET_CAM, hint: 'Off: the board camera alone, walls and all' }),
  wallGap: slider('Gap kept off a wall', 0, 2, 0.05, 0.4, 'm', STREET_CAM),
  swingMost: slider('Swings up by a wall, at most', 0, 150, 1, 108, '°', {
    ...STREET_CAM,
    hint: 'Over the horizon: past 90° it looks back down',
  }),
  easeOut: slider('Eases back out at', 0.5, 30, 0.5, 6, 'm/s', STREET_CAM),
  furniture: bool('Moves for street furniture', true, STREET_CAM),
  liftMost: slider('Lifts over furniture, at most', 0, 5, 0.1, 2.2, 'm', STREET_CAM),
});

const SKY = { category: 'Look/Sky' };
const LIGHT = { category: 'Look/Light' };

/** The light and the look: the sun where you skate, the night, the picture. */
export const LOOK = define('shred-look', {
  sunHeight: slider('Sun height', -30, 90, 1, SUN_HEIGHT, '°', {
    ...SKY,
    hint: 'Under 0°: night where you skate, under the full moon',
  }),
  dayMinutes: slider('Day length', 0, 20, 0.5, 0, 'min', {
    ...SKY,
    hint: '0: the sun stands still; else it goes round, night and all',
  }),
  turn: times('Planet turn', 0, 10, 0.1, { ...SKY, hint: 'The stars overhead, and the title’s globe' }),
  sunlight: times('Sunlight', 0, 3, 0.05, LIGHT),
  moonlight: times('Moonlight', 0, 5, 0.1, { ...LIGHT, hint: 'The night side: a sun under 0°, or the title’s globe' }),
  exposure: times('Exposure', 0.2, 3, 0.05, LIGHT),
  bloom: times('Bloom', 0, 4, 0.1, LIGHT),
  haze: times('Haze', 0, 5, 0.1, { ...LIGHT, hint: 'The air’s mist toward the horizon' }),
});

/** What the round's shortcuts act on: the page's own room (null outside a solo round). */
export interface SoloRoomDebug {
  debugLevelUp(): void;
  debugWave(): void;
  debugClearEnemies(): void;
  debugHeal(): void;
  debugEndRound(): void;
}

let soloRoom: () => SoloRoomDebug | null = () => null;

/** The game says where its solo room is (`Game`): the round's shortcuts call it. */
export function setSoloRoom(get: () => SoloRoomDebug | null): void {
  soloRoom = get;
}

const ENEMIES = { category: 'Round/Enemies', solo: true };
const REWARDS = { category: 'Round/Rewards', solo: true };

/**
 * The solo round: the page's own room reads these live (the Room's `tuning`), from its next tick. Multipliers on the
 * rule book's numbers, which stay as they are.
 */
export const SOLO = define('shred-solo', {
  enemies: times('Enemies alive', 0, 3, 0.25, { ...ENEMIES, hint: 'Times the rule’s aim; the next wave brings them' }),
  enemySpeed: times('Enemy speed', 0, 3, 0.1, ENEMIES),
  enemyDamage: times('Enemy damage to you', 0, 5, 0.1, { ...ENEMIES, hint: 'Their touch and the spitters’ blobs' }),
  gain: times('Points and XP', 0, 10, 0.25, { ...REWARDS, hint: 'From the next combo or orb' }),
  magnet: times('Orb pull', 0.5, 20, 0.5, { ...REWARDS, hint: 'How far orbs fly to you' }),
  invulnerable: bool('Invulnerable', false, { debug: true, solo: true }),
  levelUp: solo('Level up', () => soloRoom()?.debugLevelUp()),
  wave: solo('Wave now', () => soloRoom()?.debugWave()),
  clear: solo('Clear enemies', () => soloRoom()?.debugClearEnemies()),
  heal: solo('Refill health', () => soloRoom()?.debugHeal()),
  endRound: solo('End round', () => soloRoom()?.debugEndRound()),
});

const SHOWN = { category: 'Display' };

/** The display: what is drawn over the game, and how sharp. */
export const DISPLAY = define('shred-display', {
  hideHud: bool('Hide the HUD', false, { ...SHOWN, hint: 'For screenshots: menus and touch controls stay' }),
  frameTime: bool('Frame time', false, { ...SHOWN, hint: 'Frames a second and the slowest frame, at the top' }),
  renderScale: times('Render scale', 0.25, 1.5, 0.05, {
    ...SHOWN,
    hint: 'Of the resolution the page picks (it still adapts)',
  }),
  quality: {
    label: 'Render quality',
    type: 'choice',
    options: [
      { value: 'auto', label: 'Auto' },
      { value: 'low', label: 'Low' },
      { value: 'medium', label: 'Medium' },
      { value: 'high', label: 'High' },
    ],
    value: 'auto',
    reload: true,
    ...SHOWN,
    hint: 'After a restart; ?quality= in the address wins',
  },
});
