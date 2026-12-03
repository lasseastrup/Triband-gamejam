// Flip tricks from stick motions (new, not in Featherless; Lasse, 2026-11-09: "perform tricks by doing some motions on
// the stick just before releasing a charged Ollie"). While the ollie charges, the stick's path is recorded; on the
// release, the motion drawn in the last moment picks the trick, and the board flips in the air on top of the rider's
// ollie clip. Directions are on screen (the skate camera rides behind the board), the same in any stance:
//
//   ←  kickflip            →  heelflip           ↓  pop shove-it        ↑↓  impossible
//   ↓←  varial kickflip    ↓→  varial heelflip   ↓↑  360 shove-it
//   ←·←  double kickflip   →·→  double heelflip  (flick, back to the middle, flick again)
//   ↓←↑  360 flip          ↓→↑  laser flip       ↑←↓  hardflip          ↑→↓  inward heelflip
//
// No motion (or just holding the stick the way it was as the crouch began: pushing, carving) is a plain ollie.
import * as THREE from 'three';
import { TRICKS } from './tuning.js';

const TAU = Math.PI * 2;
/** Each trick: its name, points tier, and the board's turn over the flip: roll (about its length, + = kickflip way),
 * yaw (about its up, + = backside shove), pitch (end over end). Turns are in full rotations. */
export const FLIPS = {
	kickflip: { name: 'Kickflip', tier: 'flip', roll: 1, yaw: 0, pitch: 0 },
	heelflip: { name: 'Heelflip', tier: 'flip', roll: -1, yaw: 0, pitch: 0 },
	shoveit: { name: 'Pop Shove-it', tier: 'flip', roll: 0, yaw: 0.5, pitch: 0 },
	varialKick: { name: 'Varial Kickflip', tier: 'varial', roll: 1, yaw: 0.5, pitch: 0 },
	varialHeel: { name: 'Varial Heelflip', tier: 'varial', roll: -1, yaw: -0.5, pitch: 0 },
	shove360: { name: '360 Shove-it', tier: 'varial', roll: 0, yaw: 1, pitch: 0 },
	doubleKick: { name: 'Double Kickflip', tier: 'big', roll: 2, yaw: 0, pitch: 0, seconds: 1.4 },
	doubleHeel: { name: 'Double Heelflip', tier: 'big', roll: -2, yaw: 0, pitch: 0, seconds: 1.4 },
	treflip: { name: '360 Flip', tier: 'big', roll: 1, yaw: 1, pitch: 0, seconds: 1.15 },
	laser: { name: 'Laser Flip', tier: 'big', roll: -1, yaw: -1, pitch: 0, seconds: 1.15 },
	hardflip: { name: 'Hardflip', tier: 'big', roll: 1, yaw: -0.5, pitch: 0.5 },
	inwardHeel: { name: 'Inward Heelflip', tier: 'big', roll: -1, yaw: 0.5, pitch: 0 },
	impossible: { name: 'Impossible', tier: 'big', roll: 0, yaw: 0, pitch: 1 },
};

const PATTERNS = [
	['DLU', 'treflip'], ['DRU', 'laser'], ['ULD', 'hardflip'], ['URD', 'inwardHeel'],
	['LCL', 'doubleKick'], ['RCR', 'doubleHeel'],
	['DL', 'varialKick'], ['DR', 'varialHeel'], ['DU', 'shove360'], ['UD', 'impossible'],
	['L', 'kickflip'], ['R', 'heelflip'], ['D', 'shoveit'],
];

/** The stick's direction: U D L R, C in the middle, null between the two (off the middle but not far enough to count). */
export function dirOf(x, y, min = TRICKS.gestureMinStick) {
	const m = Math.hypot(x, y);
	if (m < 0.3) return 'C';
	if (m < min) return null;
	// A diagonal counts as its side: on keys, W held to push plus A is a kickflip, not an ollie.
	if (Math.abs(x) >= Math.abs(y) * 0.9) return x > 0 ? 'R' : 'L';
	return y > 0 ? 'U' : 'D';
}

/**
 * The motion as a string of U D L R (and C for back in the middle), repeats collapsed. `held`: the direction the stick
 * was already in when the crouch began (pushing forward, carving): kept on from there it is riding, not drawing.
 */
export function motionOf(samples, now, window = TRICKS.gestureWindow, min = TRICKS.gestureMinStick, held = null) {
	let s = '';
	let riding = !!held && held !== 'C';
	for (const p of samples) {
		if (now - p.t > window) continue;
		const c = dirOf(p.x, p.y, min);
		if (c === null) continue;
		if (riding) {
			if (c === held) continue;
			riding = false;
		}
		if (s[s.length - 1] !== c) s += c;
	}
	return s;
}

/** The trick the motion ends with: the longest pattern it is or ends with (the last thing drawn counts). */
function match(m) {
	for (const [p, id] of PATTERNS) if (m === p || m.endsWith(p) || m.replace(/C/g, '') === p) return id;
	const plain = m.replace(/C/g, '');
	for (const [p, id] of PATTERNS) if (plain.endsWith(p)) return id;
	return null;
}

/** Picks the trick for a motion, or null (a plain ollie). */
export function trickFor(motion) {
	// The middle at either end is nothing.
	const m = motion.replace(/^C+|C+$/g, '');
	if (!m || m === 'U') return null;
	const id = match(m);
	if (id) return id;
	// Back to forward after the flick (on keys, W still held to push) doesn't undo it.
	return /[LRD]C*U$/.test(m) ? match(m.replace(/C*U$/, '')) : null;
}

export class SkateFlips {
	constructor(board) {
		this.board = board;
		this.samples = [];
		this.charging = false;
		this.flip = null; // { id, def, t, seconds, landedEarly }
	}

	beginCharge() {
		this.charging = true;
		this.samples.length = 0;
		const s = this.board.input.absoluteInput;
		this.held = dirOf(s.x, s.z); // already held as the crouch begins: riding, not drawing
	}

	cancelCharge() {
		this.charging = false;
	}

	/** Every fixed tick: the raw stick while charging (x right, y up on screen). */
	record() {
		if (!this.charging) return;
		const s = this.board.input.absoluteInput;
		this.samples.push({ t: this.board.time, x: s.x, y: s.z });
		if (this.samples.length > 200) this.samples.shift();
	}

	/** The pop: the motion becomes a trick (or null), and the board starts to flip. */
	release() {
		this.charging = false;
		if (!TRICKS.flipTricks) return null;
		const motion = motionOf(this.samples, this.board.time, undefined, undefined, this.held);
		let id = trickFor(motion);
		this.samples.length = 0;
		// PLANET: "A gesture for a trick you have not unlocked is a plain ollie" (docs/GAME-DESIGN.md, Controls).
		if (id && this.board.unlocked && !this.board.unlocked.has(id)) id = null;
		if (!id) return null;
		const def = FLIPS[id];
		this.flip = { id, def, t: 0, seconds: TRICKS.flipSeconds * (def.seconds ?? 1), landed: false, done: false };
		return { id, name: def.name, tier: def.tier, motion };
	}

	/** The flip's progress, advanced per fixed tick; true while turning. Landing before it is done is a sketchy catch. */
	step(dt) {
		const f = this.flip;
		if (!f) return;
		f.t += dt;
		if (f.t >= f.seconds) {
			f.done = true;
		}
	}

	/** Called on touchdown: how complete the flip was (1 = caught clean). The board snaps the rest round fast. */
	land() {
		const f = this.flip;
		if (!f) return 1;
		const k = Math.min(1, f.t / f.seconds);
		f.landed = true;
		f.t = Math.max(f.t, f.seconds * 0.999);
		this.flip = null;
		return k;
	}

	/** The board's extra turn now, for drawing (a quaternion in the board's frame) and its lift. */
	pose(outQ) {
		const f = this.flip;
		if (!f) {
			outQ.identity();
			return 0;
		}
		const k = Math.min(1, f.t / f.seconds);
		// Fast off the foot, slowing into the catch.
		const e = 1 - Math.pow(1 - k, 2.2);
		const d = f.def;
		const q = outQ.identity();
		const tmp = new THREE.Quaternion();
		if (d.yaw) q.multiply(tmp.setFromAxisAngle(new THREE.Vector3(0, 1, 0), d.yaw * TAU * e));
		if (d.pitch) q.multiply(tmp.setFromAxisAngle(new THREE.Vector3(1, 0, 0), -d.pitch * TAU * e));
		if (d.roll) q.multiply(tmp.setFromAxisAngle(new THREE.Vector3(0, 0, 1), -d.roll * TAU * e));
		return Math.sin(Math.min(1, k) * Math.PI) * TRICKS.flipCatchHeight;
	}

	get active() {
		return !!this.flip;
	}
}
