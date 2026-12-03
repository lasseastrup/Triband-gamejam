// A skateboard seen from another screen (Lasse, 2026-11-11: "make this whole scene and all functionality in it work
// with multiplayer"). The engine sends each player's Sasquatch (walking, carrying); a board is ours, so its device
// sends what drawing it needs: where the board is and how it is turned, how fast it goes, and the dozen things the
// rider's state machine and the board's sounds read (in the air, grinding which way, charging the ollie, a flip and how
// far round it is, the mount hop), plus the board's events since the last time (ollie, push, grind start and end) for
// its sounds. On the other screens a GhostBoard stands in for the Skateboard: the very same Rider (rider.js) poses the
// Sasquatch on it from those numbers, the same SkateAudio hears it. A board nobody controls (an NPC skater on a guest's
// screen) is drawn the same way from what the host sends.
//
//   const s = packBoard(board, events, extra)       on the sending device
//   ghost.apply(a, b, k)                             on the others, between two packs (k: 0..1 from a to b)
import * as THREE from 'three';
import { makeState } from './board.js'; // PLANET: vendored next to the board (upstream: ../../../skateshop/src/skate/board.js)
import { FLIPS } from './flips.js'; // PLANET: vendored next to the board (upstream: ../../../skateshop/src/skate/flips.js)
import { TRICKS } from './tuning.js'; // PLANET: vendored next to the board (upstream: ../../../skateshop/src/skate/tuning.js)

// The pack: one flat array, rounded (a millimetre, a ten-thousandth of a turn is plenty).
const I = {
	flags: 0, px: 1, py: 2, pz: 3, qx: 4, qy: 5, qz: 6, qw: 7, vx: 8, vy: 9, vz: 10, wy: 11,
	steer: 12, charge: 13, landingClip: 14, stance: 15, fwd: 16, pumpIntent: 17, pumpSpeed: 18, effort: 19,
	tfx: 20, tfz: 21, gtx: 22, gtz: 23, grind: 24, flip: 25, flipK: 26, mountT: 27, mfx: 28, mfy: 29, mfz: 30, mfyaw: 31,
	events: 32, extra: 33,
};
const FLAG = {
	riding: 1, fakie: 2, chargePosed: 4, jumpFakie: 8, airborne: 16, ollieActive: 32, grindJump: 64, landingSoon: 128,
	grindIncoming: 256, grinding: 512, grounded: 1024, charging: 2048, grindCharge: 4096, mounting: 8192, shown: 16384,
};
const r3 = (v) => Math.round(v * 1000) / 1000;
const r4 = (v) => Math.round(v * 10000) / 10000;
const r2 = (v) => Math.round(v * 100) / 100;

/**
 * What another screen needs to draw `board` now. `events`: its event types since the last pack (the sounds); `shown`:
 * the board model is in the world (not on the shop's display); `extra`: anything else the sender adds (plain JSON).
 */
export function packBoard(board, { events = [], shown = true, extra = null } = {}) {
	const S = board.state, C = board.chassis, p = C.position, q = C.rotation, v = C.linearVelocity;
	const m = board.mounting, f = board.flips?.flip;
	let flags = 0;
	if (board.riding) flags |= FLAG.riding;
	if (S.isFakie) flags |= FLAG.fakie;
	if (S.ollieChargePosed) flags |= FLAG.chargePosed;
	if (S.jumpFakie) flags |= FLAG.jumpFakie;
	if (S.airborne) flags |= FLAG.airborne;
	if (S.ollieActive) flags |= FLAG.ollieActive;
	if (S.grindJumpActive) flags |= FLAG.grindJump;
	if (S.landingSoon) flags |= FLAG.landingSoon;
	if (S.grindIncoming) flags |= FLAG.grindIncoming;
	if (S.isGrinding) flags |= FLAG.grinding;
	if (S.anyProbeGrounded) flags |= FLAG.grounded;
	if (S.ollieCharging) flags |= FLAG.charging;
	if (board.grind?.chargePosed) flags |= FLAG.grindCharge;
	if (m) flags |= FLAG.mounting;
	if (shown) flags |= FLAG.shown;
	return [
		flags, r3(p.x), r3(p.y), r3(p.z), r4(q.x), r4(q.y), r4(q.z), r4(q.w), r2(v.x), r2(v.y), r2(v.z), r2(C.angularVelocity.y),
		r2(S.steer), r2(S.chargeAmount), S.landingClip | 0, S.stanceSign < 0 ? -1 : 1, r2(S.forwardSpeed),
		r2(board.pump?.intent ?? 0), r2(board.pump?.pumpSpeed ?? 1), r2(board.pump?.effort ?? 0),
		r2(S.travelForward.x), r2(S.travelForward.z), r2(S.grindTravel.x), r2(S.grindTravel.z),
		S.isGrinding && S.grindStyle ? S.grindStyle.name : '', f ? f.id : '', f ? r3(Math.min(1, f.t / f.seconds)) : 0,
		m ? r3(m.t) : 0, m ? r3(m.from.x) : 0, m ? r3(m.from.y) : 0, m ? r3(m.from.z) : 0, m ? r3(m.fromYaw) : 0,
		events.length ? events : 0, extra ?? 0,
	];
}

/** Is the pack's board in the world, and its rider on it? */
export const packShown = (s) => !!(s[I.flags] & FLAG.shown);
export const packRiding = (s) => !!(s[I.flags] & FLAG.riding);
export const packEvents = (s) => (Array.isArray(s[I.events]) ? s[I.events] : []);
export const packExtra = (s) => (s[I.extra] === 0 ? null : s[I.extra]);
/** Where the pack's board is ({ x, y, z }). */
export const packAt = (s) => ({ x: s[I.px], y: s[I.py], z: s[I.pz] });

const _qa = new THREE.Quaternion(), _qb = new THREE.Quaternion();
const lerp = (a, b, k) => a + (b - a) * k;

/**
 * Stands in for a Skateboard where it is only drawn: what Rider and SkateAudio read, set from packs. Nothing here
 * simulates; the rider's own clips and blends run at this screen's frame rate on top.
 */
export class GhostBoard {
	constructor() {
		this.state = makeState();
		this.riding = false;
		this.mounting = null;
		this.disabled = false;
		this.shown = false;
		this.events = []; // the rider's pump pushes land here: dropped (the sounds come with the packs)
		this.pump = { intent: 0, pumpSpeed: 1, effort: 0, handlePump() {} };
		this.grind = { chargePosed: false };
		this._flip = null; // { def, k }
		const ghost = this;
		this.flips = {
			get active() {
				return !!ghost._flip;
			},
			/** The board's extra turn now (as SkateFlips.pose, from how far round it is) and its lift. */
			pose(outQ) {
				const f = ghost._flip;
				outQ.identity();
				if (!f) return 0;
				const e = 1 - Math.pow(1 - f.k, 2.2);
				const d = f.def, tmp = new THREE.Quaternion(), TAU = Math.PI * 2;
				if (d.yaw) outQ.multiply(tmp.setFromAxisAngle(new THREE.Vector3(0, 1, 0), d.yaw * TAU * e));
				if (d.pitch) outQ.multiply(tmp.setFromAxisAngle(new THREE.Vector3(1, 0, 0), -d.pitch * TAU * e));
				if (d.roll) outQ.multiply(tmp.setFromAxisAngle(new THREE.Vector3(0, 0, 1), -d.roll * TAU * e));
				return Math.sin(Math.min(1, f.k) * Math.PI) * TRICKS.flipCatchHeight;
			},
		};
		this.chassis = {
			position: new THREE.Vector3(),
			rotation: new THREE.Quaternion(),
			linearVelocity: new THREE.Vector3(),
			angularVelocity: new THREE.Vector3(),
			forward: new THREE.Vector3(0, 0, 1),
			interpolate(alpha, outPos, outRot) {
				outPos.copy(this.position);
				outRot.copy(this.rotation);
			},
			getPointVelocity() {
				return this.linearVelocity;
			},
		};
	}

	get position() {
		return this.chassis.position;
	}

	get heading() {
		const f = this.chassis.forward;
		return Math.atan2(f.x, f.z);
	}

	get speed() {
		return Math.abs(this.state.forwardSpeed);
	}

	/** The board between two packs: where it is and how it turns smoothly, the rest as of the nearer one. */
	apply(a, b, k) {
		const s = k < 0.5 ? a : b, S = this.state, C = this.chassis, F = s[I.flags];
		C.position.set(lerp(a[I.px], b[I.px], k), lerp(a[I.py], b[I.py], k), lerp(a[I.pz], b[I.pz], k));
		_qa.set(a[I.qx], a[I.qy], a[I.qz], a[I.qw]).normalize();
		_qb.set(b[I.qx], b[I.qy], b[I.qz], b[I.qw]).normalize();
		C.rotation.slerpQuaternions(_qa, _qb, k);
		C.forward.set(0, 0, 1).applyQuaternion(C.rotation);
		C.linearVelocity.set(lerp(a[I.vx], b[I.vx], k), lerp(a[I.vy], b[I.vy], k), lerp(a[I.vz], b[I.vz], k));
		C.angularVelocity.set(0, lerp(a[I.wy], b[I.wy], k), 0);
		this.riding = !!(F & FLAG.riding);
		this.shown = !!(F & FLAG.shown);
		S.isFakie = !!(F & FLAG.fakie);
		S.ollieChargePosed = !!(F & FLAG.chargePosed);
		S.jumpFakie = !!(F & FLAG.jumpFakie);
		S.airborne = S.inAir = !!(F & FLAG.airborne);
		S.ollieActive = !!(F & FLAG.ollieActive);
		S.grindJumpActive = !!(F & FLAG.grindJump);
		S.landingSoon = !!(F & FLAG.landingSoon);
		S.grindIncoming = !!(F & FLAG.grindIncoming);
		S.isGrinding = !!(F & FLAG.grinding);
		S.anyProbeGrounded = !!(F & FLAG.grounded);
		S.ollieCharging = !!(F & FLAG.charging);
		this.grind.chargePosed = !!(F & FLAG.grindCharge);
		S.steer = lerp(a[I.steer], b[I.steer], k);
		S.chargeAmount = lerp(a[I.charge], b[I.charge], k);
		S.landingClip = s[I.landingClip];
		S.stanceSign = s[I.stance];
		S.forwardSpeed = lerp(a[I.fwd], b[I.fwd], k);
		this.pump.intent = lerp(a[I.pumpIntent], b[I.pumpIntent], k);
		this.pump.pumpSpeed = lerp(a[I.pumpSpeed], b[I.pumpSpeed], k);
		this.pump.effort = lerp(a[I.effort], b[I.effort], k);
		S.travelForward.set(lerp(a[I.tfx], b[I.tfx], k), 0, lerp(a[I.tfz], b[I.tfz], k));
		S.grindTravel.set(lerp(a[I.gtx], b[I.gtx], k), 0, lerp(a[I.gtz], b[I.gtz], k));
		S.grindStyle = s[I.grind] ? { name: s[I.grind] } : null;
		// A flip: how far round, between the two (the same flip in both), else as of the nearer pack.
		const flipId = s[I.flip];
		const def = flipId ? FLIPS[flipId] : null;
		if (!def) this._flip = null;
		else this._flip = { def, k: a[I.flip] === b[I.flip] ? lerp(a[I.flipK], b[I.flipK], k) : s[I.flipK] };
		if (F & FLAG.mounting) {
			this.mounting ??= { t: 0, from: new THREE.Vector3(), fromYaw: 0 };
			this.mounting.t = s[I.mountT];
			this.mounting.from.set(s[I.mfx], s[I.mfy], s[I.mfz]);
			this.mounting.fromYaw = s[I.mfyaw];
		} else this.mounting = null;
		this.events.length = 0;
	}
}
