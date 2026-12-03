/**
 * Every number in this folder that is only a look: sizes, colours, timings of flourishes, pool capacities. Game rules
 * (enemy radii, wave radius, orb lifetime, orbit radius...) are never here: they come from `src/shared/rules/`.
 *
 * Colours are sRGB hex (converted to linear where three.js wants it). Lengths are metres, times seconds.
 */

/** How many of each thing the layer can draw at once. Past a capacity the extra is simply not drawn. */
export const CAPACITY = {
  /** Per enemy kind (the room caps all enemies at 120; the extra covers the ones still dying). */
  enemiesPerKind: 160,
  orbs: 420,
  blobs: 64,
  players: 32,
  orbitBoards: 32 * 4,
  /** Dynamic ribbon vertices (rings, walls, arcs, fire discs), for each of the two blend modes. */
  ribbonVerts: 24000,
  particles: 2500,
  shadows: 640,
  bars: 160,
};

/** Enemy bodies: base colours (vertex colours on the low-poly creatures) and how they move. */
export const ENEMY_LOOK = {
  grub: {
    body: '#e2349c',
    belly: '#7d1f63',
    spots: '#ff8ad0',
    eye: '#ffffff',
    pupil: '#1a0d16',
    antennaTip: '#ffe14a',
    /** Hops a second at full speed, and how high. */
    hopRate: 3.2,
    hopHeight: 0.32,
  },
  brute: {
    body: '#3e3580',
    plate: '#8a7fd0',
    horn: '#f2ead2',
    eye: '#ff8a1c',
    fist: '#2a2460',
    /** Lumber: steps a second, the roll each step and the bob. */
    stepRate: 1.4,
    roll: 0.11,
    bob: 0.12,
  },
  spitter: {
    body: '#1fc2b0',
    neck: '#138a85',
    frill: '#ff6a3d',
    mouth: '#3a0d25',
    sac: '#c6ff3a',
    feet: '#0e5e5c',
    sway: 0.12,
    swayRate: 1.1,
    /** Seconds of wind-up before a shot (leans back, swells). */
    windup: 0.7,
  },
  /** Seconds to grow in, and to die. */
  spawnTime: 0.45,
  dieTime: 0.38,
  /** A hit's white flash and its flinch. */
  flashTime: 0.14,
  flinchTime: 0.22,
  flinch: 0.25,
  /** Status tints. */
  frost: '#9fdcff',
  burn: '#ff6a14',
  /** How quickly the facing turns toward travel (per second). */
  turnRate: 8,
  /** Health bar: shown this long after a hit (only when not at full health). */
  barSeconds: 3,
  barWidth: 1.1,
  barHeight: 0.14,
  barHigh: '#7dff5a',
  barLow: '#ff3b2f',
  barBack: '#1b1420',
};

/** Orbs: value to size and colour (see orbLook.ts). */
export const ORB_LOOK = {
  /** Gem radius at the smallest and the largest value. */
  minSize: 0.2,
  maxSize: 0.44,
  /** Colour stops by value: cyan for the small change, gold for a kill's worth, coral for a jackpot. */
  stops: [
    { value: 20, colour: '#38e6ff' },
    { value: 100, colour: '#ffd23a' },
    { value: 300, colour: '#ff7a3a' },
  ],
  /** From this value up, a ring circles the gem. */
  ringFrom: 150,
  hover: 0.65,
  bob: 0.1,
  bobRate: 2.2,
  spinRate: 2.4,
  /** Blinking in its last seconds: rate at the start of the blink and at the end. */
  blinkRateStart: 2.5,
  blinkRateEnd: 7,
  /** Someone else's: greyed and dimmed. */
  reservedGrey: 0.75,
  flyTime: 0.32,
  popTime: 0.28,
  appearTime: 0.3,
};

/** Shockwaves. */
export const WAVE_LOOK = {
  /** Seconds to race out to the full radius, then to hold and fade at the edge (so you see where it reached). */
  expand: 0.32,
  hold: 0.38,
  segments: 72,
  /** Wall height for the weakest and the strongest wave, and the damage that counts as strongest. */
  minHeight: 0.45,
  maxHeight: 1.7,
  strongDamage: 200,
  weakDamage: 9,
  /** Ground band trailing inside the wall, as a share of the radius. */
  band: 0.22,
  /** A plain wave's hue (0..1, may pass 1 to wrap) from the weakest to the strongest: cyan round through violet to gold. */
  weakHue: 0.54,
  strongHue: 1.12,
  saturation: 0.95,
  lightness: 0.56,
  fire: '#ff5a1a',
  fireTop: '#ffd23a',
  ice: '#7fe0ff',
  iceTop: '#f2fdff',
  /** An aftershock: this much of the alpha and the height. */
  afterAlpha: 0.55,
  afterHeight: 0.6,
  lift: 0.06,
};

export const FIRE_LOOK = {
  rings: 5,
  segments: 40,
  char: '#3a160a',
  inner: '#ff4a12',
  edge: '#ffbf2e',
  emberRate: 26,
  /** Seconds to flare up and to die down at the ends of its life. */
  fadeIn: 0.25,
  fadeOut: 0.6,
};

export const BLOB_LOOK = {
  size: 0.42,
  colour: '#b8ff2a',
  warn: '#ff3b2f',
  splashTime: 0.5,
  splashRadius: 1.6,
};

export const ARC_LOOK = {
  life: 0.35,
  colour: '#c9a8ff',
  core: '#ffffff',
  width: 0.22,
  segments: 9,
  jitter: 0.55,
  height: 0.9,
};

export const PLAYER_LOOK = {
  /** The stand-in for a player with no board to draw: a figure on a board under a floating beacon. */
  boardLength: 0.85,
  figureHeight: 1.35,
  beaconHeight: 2.6,
  /** Default colours when the game gives none (players are told apart by index in the game). */
  palette: ['#e8402f', '#f58a1f', '#f4d02a', '#4cc23a', '#19b8c4', '#2f63e0', '#9a4fe0', '#f05aa6'],
  shield: '#9be8ff',
  shieldRadius: 1.25,
  secondWind: '#ffe680',
  death: '#ff4a3a',
  spawn: '#ffffff',
  spawnTime: 1.4,
  sparks: '#ffd56a',
  orbitBoard: '#ffcf4a',
  hitFlash: 0.18,
};

export const SHADOW_LOOK = {
  opacity: 0.32,
};
