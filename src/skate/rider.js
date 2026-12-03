// The rider on screen: Featherless's Skateboard animator layer (PlayerController.controller) as a small state machine
// over the Sasquatch's skate clips, plus the pose modules: BoardPose (the board follows the rig's Skateboard bone on top
// of the physics board; the grind clips move the rider instead), DeckRoll (the deck rolls with a carve), RiderLean (the
// spine leans into it), RiderPose (the head looks along travel, fakie picks the mirrored clips) and the blend bridge.
//
// States and transitions are the controller's, durations included (any-state transitions first: grind, ollie jump,
// ollie charge). Fakie plays the mirrored clips baked by scripts/bake-skate.mjs.
import * as THREE from 'three';
import { loadClips } from '@engine/render/clips.js';
import { clamp01, lerp } from './drive.js';
import { RIDER, TRICKS } from './tuning.js';

const P = 'Sasquatch_Skating@';
const CLIPS = ['Idle', 'Push_Slow', 'Push_Fast', 'Charge', 'Ollie', 'Airborne', 'Landing_Low', 'Landing_High', 'Kickflip',
	'Grind_5050', 'Grind_50', 'Grind_Boardslide', 'Grind_Crooked', 'Grind_Nosegrind', 'Grind_NoseSlide', 'Grind_Smith', 'Grind_TailSlide',
	'Idle_Mirror', 'Push_Slow_Mirror', 'Push_Fast_Mirror', 'Charge_Mirror', 'Ollie_Mirror', 'Airborne_Mirror', 'Landing_Low_Mirror', 'Landing_High_Mirror'];
export const SKATE_CLIPS = CLIPS.map((c) => P + c);
// The push clips' SkatePump event (normalized time, from the FBX import settings).
const PUSH_EVENT = 0.655;
// AnimatorStyle on each grind style (the GrindStyle int).
const GRIND_STATE = { Boardslide: 'Grind Boardslide', '50-50': 'Grind 50-50', '5-0': 'Grind 5-0', Nosegrind: 'Grind Nosegrind', Noseslide: 'Grind Noseslide', Tailslide: 'Grind Tailslide', Smith: 'Grind Smith', Crooked: 'Grind Crooked' };
const GRIND_CLIP = { 'Grind Boardslide': 'Grind_Boardslide', 'Grind 50-50': 'Grind_5050', 'Grind 5-0': 'Grind_50', 'Grind Nosegrind': 'Grind_Nosegrind', 'Grind Noseslide': 'Grind_NoseSlide', 'Grind Tailslide': 'Grind_TailSlide', 'Grind Smith': 'Grind_Smith', 'Grind Crooked': 'Grind_Crooked' };

/** The blend inside a state: [clip, weight] pairs from the params. */
const fk = (p, a, b) => [[a, 1 - p.ollieFakie], [b, p.ollieFakie]];
const STATES = {
	Cruise: { loop: true, blend: (p) => [['Idle', 1 - p.fakieBlend], ['Idle_Mirror', p.fakieBlend]] },
	Push: { loop: true, speed: (p) => p.pumpSpeed, blend: (p) => [['Push_Slow', 1 - p.moveEffort], ['Push_Fast', p.moveEffort]], push: true },
	'Push Fakie': { loop: true, speed: (p) => p.pumpSpeed, blend: (p) => [['Push_Slow_Mirror', 1 - p.moveEffort], ['Push_Fast_Mirror', p.moveEffort]], push: true },
	'Ollie Charge Up': { loop: true, blend: (p) => {
		const a = p.ollieCharge;
		return [['Idle', (1 - a) * (1 - p.ollieFakie)], ['Charge', a * (1 - p.ollieFakie)], ['Idle_Mirror', (1 - a) * p.ollieFakie], ['Charge_Mirror', a * p.ollieFakie]];
	} },
	'Ollie Jump': { loop: false, blend: (p) => fk(p, 'Ollie', 'Ollie_Mirror') },
	Airborne: { loop: true, blend: (p) => fk(p, 'Airborne', 'Airborne_Mirror') },
	'Land Ready': { loop: false, speed: () => 0, blend: (p) => fk(p, 'Landing_Low', 'Landing_Low_Mirror') },
	'Land Low': { loop: false, blend: (p) => fk(p, 'Landing_Low', 'Landing_Low_Mirror') },
	'Land High': { loop: false, blend: (p) => fk(p, 'Landing_High', 'Landing_High_Mirror') },
	'Grind Ollie Charge Up': { loop: true, blend: () => [['Charge', 1]] },
	Grind: { loop: true, blend: () => [['Idle', 1]], rail: true },
};
for (const [state, clip] of Object.entries(GRIND_CLIP)) STATES[state] = { loop: true, blend: () => [[clip, 1]], rail: true };

const landing = (p) => p.landingClip;
const pushable = (p) => p.pump > 0.1 && p.moveBlendX > -0.5 && p.moveBlendX < 0.5;
// Each state's own transitions: [to, condition, duration, exitTime?].
const TRANSITIONS = {
	Cruise: [
		['Airborne', (p) => p.airborne && !p.jumping && !p.landingSoon, 0.25],
		['Push', (p) => pushable(p) && p.fakie < 0.5, 0.25],
		['Push Fakie', (p) => pushable(p) && p.fakie > 0.5, 0.25],
	],
	Push: [
		['Airborne', (p) => p.airborne && !p.jumping && !p.landingSoon, 0.25],
		['Cruise', (p) => p.pump < 0.1 || p.moveBlendX < -0.5 || p.moveBlendX > 0.5 || p.fakie > 0.5, 0.25, 0.8214],
	],
	'Push Fakie': [
		['Airborne', (p) => p.airborne && !p.jumping && !p.landingSoon, 0.25],
		['Cruise', (p) => p.pump < 0.1 || p.moveBlendX < -0.5 || p.moveBlendX > 0.5 || p.fakie < 0.5, 0.25, 0.8214],
	],
	'Ollie Charge Up': [['Cruise', (p) => !p.ollieCharging && !p.jumping, 0.2]],
	'Ollie Jump': [
		['Land Low', (p) => landing(p) === 1 && !p.grindIncoming, 0.1],
		['Land High', (p) => landing(p) === 2 && !p.grindIncoming, 0.1],
		['Land Ready', (p) => p.landingSoon && !p.grindIncoming, 0.15],
		['Airborne', (p) => p.jumping && !p.landingSoon, 0.1, 1],
		['Cruise', (p) => !p.airborne && !p.jumping && !p.grindIncoming, 0.25],
	],
	Airborne: [
		['Land Low', (p) => landing(p) === 1 && !p.grindIncoming, 0.1],
		['Land High', (p) => landing(p) === 2 && !p.grindIncoming, 0.1],
		['Land Ready', (p) => p.landingSoon && !p.grindIncoming, 0.15],
		['Cruise', (p) => !p.airborne && !p.jumping && !p.grindIncoming, 0.25],
	],
	'Land Ready': [
		['Land Low', (p) => landing(p) === 1, 0.1],
		['Land High', (p) => landing(p) === 2, 0.1],
		['Airborne', (p) => !p.landingSoon && p.airborne, 0.25],
		['Cruise', (p) => !p.airborne && !p.jumping && !p.landingSoon, 0.25],
	],
	'Grind Ollie Charge Up': [['Ollie Jump', (p) => !p.grindCharging, 0.25]],
};
const LAND_OUT = [
	['Airborne', (p) => landing(p) === 0 && p.airborne && !p.landingSoon && !p.grindIncoming, 0.25],
	['Push', (p) => pushable(p) && p.fakie < 0.5, 0.25, 0.5],
	['Push Fakie', (p) => pushable(p) && p.fakie > 0.5, 0.25, 0.5],
	['Cruise', () => true, 0.1, 0.9],
];
TRANSITIONS['Land Low'] = LAND_OUT;
TRANSITIONS['Land High'] = LAND_OUT;
// FEATHERLESS 2026-11-09 (port gap; PlayerController.controller): Grind* -> Grind Ollie Charge Up starts the Charge clip
// 0.15 in (transition offset 0.15). The fifth entry is the offset (the fourth, the exit time, is unused here).
for (const s of [...Object.keys(GRIND_CLIP), 'Grind']) TRANSITIONS[s] = [['Grind Ollie Charge Up', (p) => p.grindCharging, 0.08, undefined, 0.15], ['Cruise', (p) => !p.grind, 0.25]];
// Any-state transitions, checked first, in the controller's order (never into the state already playing).
// FEATHERLESS 2026-11-09 (port gap; PlayerController.controller): AnyState -> Ollie Charge Up has offset 0.15 (the fourth
// entry), and AnyState -> Grind 5-0 / Nosegrind / 50-50 blend in over 0.25 s, the other five styles over 0.15 s.
const ANY = [
	['Grind', (p) => p.grind && !p.grindCharging && !p.grindState, 0.25],
	['Ollie Jump', (p) => p.jumping && !p.airborne, 0.06],
	['Ollie Charge Up', (p) => p.ollieCharging && !p.jumping, 0.08, 0.15],
	['$grind', (p) => p.grind && !p.grindCharging && !!p.grindState, (state) => (GRIND_SLOW_BLEND.has(state) ? 0.25 : 0.15)],
];
const GRIND_SLOW_BLEND = new Set(['Grind 5-0', 'Grind Nosegrind', 'Grind 50-50']);
// FEATHERLESS 2026-11-09 (port gap; ActorVehicleBoardPoseModule): the state tagged RailFrameSwitch, whose clip stands the
// rider the other way round on the board.
const RAIL_FRAME_SWITCH = 'Grind Tailslide';

const _m = new THREE.Matrix4(), _m2 = new THREE.Matrix4(), _q = new THREE.Quaternion(), _v = new THREE.Vector3();

export class Rider {
	/** Loads the skate clips (models/clips/Sasquatch_Skating-*.json). */
	static async loadClips() {
		return loadClips(SKATE_CLIPS);
	}

	constructor({ avatar, board, boardModel, clips }) {
		this.avatar = avatar;
		this.board = board;
		this.model = boardModel; // the board's visual root (look.js), posed here every frame
		this.clips = new Map(clips.map((c) => [c.name.slice(P.length), c]));
		this.actions = new Map(); // `${state}|${clip}` -> action (each state its own copy of a clip, its own time)
		this.playing = []; // [{ name, w, time, entered }] the states in the blend; the last is current
		this.params = { fakie: 0, fakieBlend: 0, pump: 0, pumpSpeed: 1, moveEffort: 0, moveBlendX: 0, ollieCharging: false, ollieCharge: 0,
			ollieFakie: 0, airborne: false, jumping: false, landingSoon: false, landingClip: 0, grindIncoming: false, grind: false, grindState: null, grindCharging: false };
		this.fade = 0.25;
		this.attached = false;
		this.weight = 0; // the skate layer over the walking clips (mount and dismount blends)
		this.deckRoll = 0;
		this.lean = 0;
		this.flipQ = new THREE.Quaternion();
		this.bones = {};
		this.restBone = null; // the Skateboard bone's pose in Cruise (Idle), relative to the rig root
		this.drawPos = new THREE.Vector3();
		this.drawRot = new THREE.Quaternion();
		this.lookYaw = 0;
		this._origUpdate = null;
		this.enter('Cruise', 0);
	}

	action(state, clipName) {
		const key = `${state}|${clipName}`;
		let a = this.actions.get(key);
		if (!a) {
			const src = this.clips.get(clipName);
			if (!src) return null;
			const clip = src.clone();
			clip.name = key;
			a = this.avatar.mixer.clipAction(clip);
			a.play();
			a.setEffectiveTimeScale(0);
			a.setEffectiveWeight(0);
			this.actions.set(key, a);
		}
		return a;
	}

	enter(name, duration, offset = 0) {
		if (this.current?.name === name) return;
		this.fade = Math.max(1e-3, duration);
		// FEATHERLESS 2026-11-09 (port gap; PlayerController.controller, every Skateboard transition has Interruption Source
		// None): while a transition runs, the destination's own transitions wait for it to finish. Checked at once, a
		// take-off went Ollie Jump > Land Low (the last landing's VehicleLanding, still 1 on the pop tick) > Ollie Jump
		// (any state) > ... within one tick.
		this.transitionLeft = duration;
		const existing = this.playing.findIndex((s) => s.name === name);
		const st = existing >= 0 ? this.playing.splice(existing, 1)[0] : { name, w: 0 };
		// FEATHERLESS 2026-11-09 (port gap): a transition's offset starts the destination that far into its clip.
		st.time = offset > 0 ? offset * this._duration(name) : 0;
		st.lastFrac = 0;
		this.playing.push(st);
		this.current = st;
	}

	/** Takes the avatar over (riding): its walking update stands down while the skate clips play. */
	attach() {
		if (this.attached) return;
		this.attached = true;
		const av = this.avatar;
		this._origUpdate = av.update.bind(av);
		av.update = () => {}; // render() poses the rider once the root is on the board
		this.weight = 0;
		this.enter('Cruise', 0);
		this.current.w = 1;
		this.playing = [this.current];
	}

	detach() {
		if (!this.attached) return;
		this.attached = false;
		const av = this.avatar;
		av.update = this._origUpdate;
		for (const a of this.actions.values()) a.setEffectiveWeight(0);
		av.idle.setEffectiveWeight(1);
		av.root.quaternion.identity();
		av.root.rotation.set(0, av.root.rotation.y, 0);
		this.model.visible = true;
	}

	_params(dt) {
		const B = this.board, S = B.state, p = this.params;
		const k = 1 - Math.exp(-10 * dt);
		p.fakie = S.isFakie ? 1 : 0;
		// FEATHERLESS 2026-11-09 (port gap; ActorVehicleRiderPoseModule.UpdateFootRelease/UpdateStanceFeet): the stance blend
		// eases at 8/s (_stanceFootSmoothing) and snaps once the feet are 95% off the board (in the air or on a rail, whose
		// clips are all animated), so a spin in the air lands in the new stance at once. The feet's release eases at 16/s
		// toward released and 5/s back (_ollieFootReleaseSmoothing, _ollieFootReturnSmoothing). RIDER.stanceBlendSeconds
		// is no longer read.
		const release = (!S.isGrinding && S.inAir) || S.isGrinding;
		this.footRelease = this.footRelease ?? 0;
		this.footRelease += ((release ? 1 : 0) - this.footRelease) * (1 - Math.exp(-(release ? 16 : 5) * dt));
		const stanceTarget = S.isFakie ? 1 : 0;
		p.fakieBlend = this.footRelease >= 0.95 ? stanceTarget : p.fakieBlend + (stanceTarget - p.fakieBlend) * (1 - Math.exp(-8 * dt));
		p.pump = B.pump.intent;
		p.pumpSpeed = B.pump.pumpSpeed;
		p.moveEffort = B.pump.effort;
		p.moveBlendX = lerp(p.moveBlendX, S.steer, k);
		p.ollieCharging = S.ollieChargePosed;
		p.ollieCharge = S.chargeAmount;
		p.ollieFakie = S.jumpFakie ? 1 : 0;
		p.airborne = S.airborne;
		p.jumping = S.ollieActive || S.grindJumpActive;
		p.landingSoon = S.landingSoon;
		p.landingClip = S.landingClip;
		p.grindIncoming = S.grindIncoming;
		p.grind = S.isGrinding;
		p.grindState = S.isGrinding && S.grindStyle ? GRIND_STATE[S.grindStyle.name] ?? null : null;
		p.grindCharging = B.grind.chargePosed;
	}

	_transitions() {
		const p = this.params, cur = this.current;
		for (const [to, cond, dur, offset] of ANY) {
			if (!cond(p)) continue;
			const target = to === '$grind' ? p.grindState : to;
			if (target && target !== cur.name) {
				this.enter(target, typeof dur === 'function' ? dur(target) : dur, offset);
				return;
			}
		}
		if (this.transitionLeft > 0) return; // FEATHERLESS 2026-11-09: no interruption (see enter)
		const list = TRANSITIONS[cur.name] ?? [];
		const def = STATES[cur.name];
		for (const [to, cond, dur, exitTime, offset] of list) {
			if (exitTime !== undefined) {
				const clipLen = this._duration(cur.name);
				const norm = cur.time / Math.max(1e-3, clipLen);
				const frac = def.loop ? norm % 1 : norm;
				if (frac < exitTime && !(def.loop && cur.lastFrac > frac)) continue;
			}
			if (cond(p)) {
				this.enter(to, dur, offset);
				return;
			}
		}
	}

	_duration(state) {
		const blend = STATES[state].blend(this.params);
		let d = 0, w = 0;
		for (const [clip, cw] of blend) {
			const c = this.clips.get(clip);
			if (!c || cw <= 0) continue;
			d += c.duration * cw;
			w += cw;
		}
		return w > 0 ? d / w : 1;
	}

	/** The avatar's update while riding: the state machine, the weights and times, then the pose layers. */
	update(dt) {
		const av = this.avatar;
		this._params(dt);
		this._transitions();
		// Crossfade: the current state rises, every other falls, over the transition's duration.
		const step = dt / this.fade;
		this.transitionLeft -= dt; // FEATHERLESS 2026-11-09: no interruption (see enter)
		for (const s of this.playing) s.w = s === this.current ? Math.min(1, s.w + step) : Math.max(0, s.w - step);
		this.playing = this.playing.filter((s) => s.w > 0 || s === this.current);
		const total = this.playing.reduce((n, s) => n + s.w, 0) || 1;
		const used = new Set();
		for (const s of this.playing) {
			const def = STATES[s.name];
			const speed = def.speed ? def.speed(this.params) : 1;
			const dur = this._duration(s.name);
			const prevNorm = s.time / Math.max(1e-3, dur);
			s.lastFrac = def.loop ? prevNorm % 1 : prevNorm;
			s.time += dt * speed;
			const norm = s.time / Math.max(1e-3, dur);
			if (!def.loop && norm > 1) s.time = dur;
			// The push clips' foot-down frame: the pump's push and its sound (only the current state pushes).
			if (def.push && s === this.current) {
				const a = prevNorm % 1, b = norm % 1;
				if ((a < PUSH_EVENT && b >= PUSH_EVENT) || (b < a && (a < PUSH_EVENT || b >= PUSH_EVENT))) {
					this.board.pump.handlePump();
					this.board.events.push({ type: 'push' });
				}
			}
			for (const [clip, cw] of def.blend(this.params)) {
				const a = this.action(s.name, clip);
				if (!a) continue;
				const len = a.getClip().duration;
				a.time = def.loop ? (norm % 1) * len : Math.min(norm, 1) * len;
				a.setEffectiveWeight(((s.w / total) * cw) * this.weight);
				used.add(a);
			}
		}
		for (const a of this.actions.values()) if (!used.has(a)) a.setEffectiveWeight(0);
		// The walking clips stand down under the skate layer.
		const rest = 1 - this.weight;
		av.idle.setEffectiveWeight(rest);
		for (const [, a] of av.moveActions) a.setEffectiveWeight(0);
		av.mixer.update(dt);
		this._poseLayers(dt);
	}

	_bonesReady() {
		if (this.bones.skateboard) return true;
		const m = this.avatar.model;
		this.bones = {
			skateboard: m.getObjectByName('Skateboard'),
			root: m.getObjectByName('Root'),
			spine: m.getObjectByName('Spine_02'),
			chest: m.getObjectByName('Spine_03'),
			head: m.getObjectByName('Head'),
		};
		return !!this.bones.skateboard;
	}

	/** The Skateboard bone relative to the avatar's root (the rig's frame). */
	_boneInRoot(out) {
		const av = this.avatar;
		av.root.updateMatrixWorld(true);
		_m2.copy(av.root.matrixWorld).invert();
		return out.multiplyMatrices(_m2, this.bones.skateboard.matrixWorld);
	}

	_poseLayers(dt) {
		if (!this._bonesReady()) return;
		const B = this.board, S = B.state, av = this.avatar;
		// FEATHERLESS 2026-11-09 (port gap; ActorVehicleSkateboardDeckRollModule/ActorVehicleRiderLeanModule.OnLateUpdate):
		// both read the drive's EffectiveSteer (steer x carve authority: none standing still), unsmoothed (their own
		// smoothing is the only one), not the blend bridge's smoothed MoveBlendX. The deck's yaw rate is about the
		// board's own up; the lean's about world up.
		const steer = S.effectiveSteer;
		const boardUp = new THREE.Vector3(0, 1, 0).applyQuaternion(B.chassis.rotation);
		const yawRate = B.chassis.angularVelocity.dot(boardUp) * (180 / Math.PI);
		const leanYawRate = B.chassis.angularVelocity.y * (180 / Math.PI);
		// DeckRoll and RiderLean: steer plus a share of the yaw rate, smoothed, inverted as on the prefab. Both turn about
		// the board's length axis, which points backwards in fakie, so the stance flips them ("In fakie the board's length
		// axis points backwards, so the roll flips sign"): riding fakie the deck and the rider tip into the turn, not out.
		const stance = S.stanceSign < 0 ? -1 : 1;
		const carve = THREE.MathUtils.clamp(steer * RIDER.rollSteerWeight + (yawRate / RIDER.rollYawRateReference) * RIDER.rollYawRateWeight, -1, 1);
		// FEATHERLESS 2026-11-09 (port gap; DeckRoll): "IsGrounded && !BallisticLaunchActive" (and not on a rail, where the
		// grind suspends DeckRoll).
		const grounded = S.anyProbeGrounded && !S.isGrinding && !S.ballisticLaunchActive;
		const rollTarget = grounded ? -carve * RIDER.maxRollAngle * stance : 0;
		this.deckRoll += (rollTarget - this.deckRoll) * (1 - Math.exp(-RIDER.rollSmoothness * dt));
		const leanCarve = THREE.MathUtils.clamp(steer * RIDER.leanSteerWeight + (leanYawRate / RIDER.rollYawRateReference) * RIDER.leanYawRateWeight, -1, 1);
		const leanTarget = grounded ? -leanCarve * RIDER.maxLeanAngle * stance : 0;
		this.lean += (leanTarget - this.lean) * (1 - Math.exp(-RIDER.leanSmoothness * dt));
		if (this.bones.spine && Math.abs(this.lean) > 0.01) {
			// Lean the spine sideways over the board: about the board's forward axis, in world terms.
			const axis = new THREE.Vector3(0, 0, 1).applyQuaternion(av.root.quaternion);
			// FEATHERLESS 2026-11-09 (port gap; ActorVehicleRiderLeanModule.OnLateUpdate): the head keeps its world rotation
			// through the lean, so it stays level while the spine banks (the look then turns it).
			const headQ = this.bones.head ? this.bones.head.getWorldQuaternion(new THREE.Quaternion()) : null;
			rotateBoneWorld(this.bones.spine, _q.setFromAxisAngle(axis, (this.lean * Math.PI) / 180 * this.weight));
			if (headQ) setBoneWorldQuaternion(this.bones.head, headQ);
		}
		if (RIDER.lookAlongTravel && this.bones.head && this.weight > 0) this._look(dt);
	}

	/** RiderPose's look: the head (and a little of the chest) turns toward a point ahead along travel. */
	_look(dt) {
		const B = this.board, S = B.state;
		const head = this.bones.head;
		let travel = S.isGrinding ? S.grindTravel.clone() : new THREE.Vector3().copy(B.chassis.linearVelocity).setY(0);
		if (travel.lengthSq() < 0.25) travel.copy(S.travelForward);
		travel.setY(0).normalize();
		// The head's facing in the rig is its rest facing (model +Z) carried by the bone.
		head.updateMatrixWorld(true);
		const hq = head.getWorldQuaternion(new THREE.Quaternion());
		this._headFwd ??= (() => {
			const restWorld = head.getWorldQuaternion(new THREE.Quaternion());
			const rootQ = this.avatar.root.getWorldQuaternion(new THREE.Quaternion());
			// Calibrated on first use: the face's direction in the head bone's frame, from the rig at rest facing +Z.
			return new THREE.Vector3(0, 0, 1).applyQuaternion(rootQ).applyQuaternion(restWorld.invert());
		})();
		const face = this._headFwd.clone().applyQuaternion(hq).setY(0);
		if (face.lengthSq() < 1e-6) return;
		face.normalize();
		let yaw = Math.atan2(face.x * travel.z - face.z * travel.x, face.dot(travel));
		const max = (RIDER.lookMaxYaw * Math.PI) / 180;
		yaw = THREE.MathUtils.clamp(-yaw, -max, max);
		this.lookYaw += (yaw - this.lookYaw) * (1 - Math.exp(-8 * dt));
		const up = new THREE.Vector3(0, 1, 0);
		if (this.bones.chest) rotateBoneWorld(this.bones.chest, _q.setFromAxisAngle(up, this.lookYaw * RIDER.lookBodyWeight * this.weight));
		rotateBoneWorld(head, _q.setFromAxisAngle(up, this.lookYaw * RIDER.lookHeadWeight * this.weight));
	}

	/**
	 * Per frame after player.render: the rider stands on the physics board (BoardPose's shift down onto the bone), and
	 * the board model sits on the board with the clip's Skateboard bone motion on top (the pop, a kickflip, a landing),
	 * the deck roll and a flip trick's turn. Grind clips are rail-frame: their board turn and slide go onto the rider
	 * instead, so the board keeps the grind's pose and the rider stands on it.
	 */
	render(alpha, frameDt) {
		frameDt = Math.max(0, frameDt); // the shell can hand a negative frame after advance() (tests)
		const B = this.board, av = this.avatar, model = this.model;
		B.chassis.interpolate(alpha, this.drawPos, this.drawRot);
		const up = new THREE.Vector3(0, 1, 0).applyQuaternion(this.drawRot);
		const riding = B.riding || B.mounting;
		const targetW = riding ? 1 : 0;
		this.weight += (targetW - this.weight) * clamp01(frameDt / 0.2);
		if (Math.abs(this.weight - targetW) < 0.01) this.weight = targetW;
		// The board model rests on the chassis when nobody rides it.
		const boardAt = this.drawPos.clone().addScaledVector(up, RIDER.boardDrop);
		if (!riding || !this.attached || !this._bonesReady()) {
			model.position.copy(boardAt);
			model.quaternion.copy(this.drawRot);
			this._roll(model);
			return;
		}
		// The mount hop: from where the player stood to the deck, on an arc.
		const m = B.mounting;
		const riderAt = this.drawPos.clone().addScaledVector(up, RIDER.riderDrop);
		if (m) {
			const t = clamp01(m.t / Math.max(1e-3, RIDER.mountSeconds));
			const e = t * t * (3 - 2 * t);
			av.root.position.lerpVectors(m.from, riderAt, e);
			av.root.position.y += Math.sin(t * Math.PI) * RIDER.mountArc;
			const from = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), m.fromYaw);
			av.root.quaternion.slerpQuaternions(from, this.drawRot, e);
		} else {
			av.root.position.copy(riderAt);
			av.root.quaternion.copy(this.drawRot);
		}
		av.root.updateMatrixWorld(true);
		this.update(frameDt);
		// The bone's motion from its Cruise rest, in the rig's frame.
		const bone = this._boneInRoot(new THREE.Matrix4());
		if (!this.restBone) this.restBone = bone.clone();
		const delta = new THREE.Matrix4().multiplyMatrices(bone, new THREE.Matrix4().copy(this.restBone).invert());
		// FEATHERLESS 2026-11-09 (port gap; ActorVehicleBoardPoseModule.RailFrameActive): "True while a rail-frame state is in
		// the board layer's blend. switchWeight = the switch states' share of it." Not only while the current state is a
		// rail state and the board grinds: the frame holds through the blend out, so the clip's board turn doesn't snap back.
		let railFrame = false, switchWeight = 0;
		const blendTotal = this.playing.reduce((n, st) => n + st.w, 0) || 1;
		for (const st of this.playing) {
			if (st.w <= 0 && st !== this.current) continue;
			if (STATES[st.name]?.rail) railFrame = true;
			if (st.name === RAIL_FRAME_SWITCH) switchWeight += st.w / blendTotal;
		}
		if (railFrame) {
			// Rail frame: the clip's board turn about up and slide along the ground move onto the rider, the other way.
			const p = new THREE.Vector3(), q = new THREE.Quaternion(), s = new THREE.Vector3();
			delta.decompose(p, q, s);
			const e = new THREE.Euler().setFromQuaternion(q, 'YXZ');
			const yawSlide = new THREE.Matrix4().compose(new THREE.Vector3(p.x, 0, p.z), new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), e.y), new THREE.Vector3(1, 1, 1));
			const inv = yawSlide.clone().invert();
			let rigFrame = inv;
			// FEATHERLESS 2026-11-09 (port gap; UpdateRigFrame): "A switch clip stands the rider the other way round on the
			// board. Turning the rig round as it blends in, the short way past the clip's turn, keeps them in stance; the
			// board's tilt turns round with them." The turn is about the bone's rest point in the rig.
			let halfTurn = null;
			if (switchWeight > 0) {
				const pivot = new THREE.Vector3().setFromMatrixPosition(this.restBone);
				const turnRound = new THREE.Matrix4().makeRotationY(((e.y >= 0 ? 180 : -180) * switchWeight * Math.PI) / 180);
				rigFrame = new THREE.Matrix4().makeTranslation(pivot.x, pivot.y, pivot.z).multiply(turnRound)
					.multiply(new THREE.Matrix4().makeTranslation(-pivot.x, -pivot.y, -pivot.z)).multiply(inv);
				halfTurn = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI);
			}
			const riderM = new THREE.Matrix4().compose(av.root.position, av.root.quaternion, new THREE.Vector3(1, 1, 1)).multiply(rigFrame);
			riderM.decompose(av.root.position, av.root.quaternion, s);
			av.root.updateMatrixWorld(true);
			delta.premultiply(inv);
			if (halfTurn) {
				const dp = new THREE.Vector3(), dq = new THREE.Quaternion(), ds = new THREE.Vector3();
				delta.decompose(dp, dq, ds);
				const turned = halfTurn.clone().multiply(dq).multiply(halfTurn.clone().invert());
				delta.compose(dp, dq.slerp(turned, switchWeight), ds);
			}
		}
		// Board model = chassis pose x (bone delta) x roll x flip (about the deck's middle).
		const base = new THREE.Matrix4().compose(boardAt, this.drawRot, new THREE.Vector3(1, 1, 1)).multiply(delta);
		const flipLift = B.flips.pose(this.flipQ);
		if (B.flips.active) {
			const mid = new THREE.Vector3(0, 0.1 + flipLift, 0);
			base.multiply(new THREE.Matrix4().makeTranslation(mid.x, mid.y, mid.z))
				.multiply(new THREE.Matrix4().makeRotationFromQuaternion(this.flipQ))
				.multiply(new THREE.Matrix4().makeTranslation(0, -0.1, 0));
		}
		base.decompose(model.position, model.quaternion, model.scale);
		this._roll(model);
	}

	_roll(model) {
		const roll = model.userData.rollNode;
		if (roll) roll.rotation.z = (this.deckRoll * Math.PI) / 180;
	}
}

// FEATHERLESS 2026-11-09: for RiderLean's "keep the head" (sets a bone's world rotation, its parent's as it is now).
function setBoneWorldQuaternion(bone, worldQ) {
	bone.parent.updateWorldMatrix(true, false);
	const parentQ = bone.parent.getWorldQuaternion(new THREE.Quaternion());
	bone.quaternion.copy(parentQ.invert().multiply(worldQ));
	bone.updateMatrixWorld(true);
}

function rotateBoneWorld(bone, delta) {
	const parentQ = bone.parent.getWorldQuaternion(new THREE.Quaternion());
	const q = bone.getWorldQuaternion(new THREE.Quaternion()).premultiply(delta);
	bone.quaternion.copy(parentQ.invert().multiply(q));
	bone.updateMatrixWorld(true);
}

export const _keep = TRICKS;
