// The skateboard: Featherless's InteractableVehicleSkateboard put together. The chassis (chassis.js) and its modules in
// Featherless's order (drive, pump, grind, ollie, vert pop), the flip tricks, the state they share (ActorVehicleData),
// the rider's input, the Ride pin, the hop on (0.5 s, a 0.25 m arc), the step off, and the player's riding mode.
//
//   const board = new Skateboard({ RAPIER, world, park, at, yaw });           // park: surfaceOf(collider), railOf(collider)
//   interactions.add((feet) => board.candidate(feet, () => board.mount(player)));
//   player.modes.push(() => (board.riding ? board.mode : null));
//   fixed step:  player.step(dt); board.step(dt); world.step(); board.afterWorldStep();
//   render:      player.render(alpha, frameDt); rider.render(alpha, frameDt); skateCam.render(alpha, frameDt);
import * as THREE from 'three';
import { Chassis } from './chassis.js';
import { SkateDrive } from './drive.js';
import { SkateFlips } from './flips.js';
import { SkateGrind } from './grind.js';
import { SkateOllie, SkateVert } from './ollie.js';
import { SkatePump } from './pump.js';
import { DRIVE, RIDER } from './tuning.js';

// The four hover probes, as on the prefab's Container: front/back right/left, 12 cm up, the wheelbase 1.2 m.
const PROBES = [[0.1, 0.12, 0.6], [-0.1, 0.12, 0.6], [0.1, 0.12, -0.6], [-0.1, 0.12, -0.6]];
const REST_SECONDS = 1.0; // a parked board that has been still this long stops simulating until something wakes it
// PLANET: the impact event (see Skateboard._tagBackstopImpacts): steeper than this is a floor or a ceiling, not a hit
// (Featherless's ActorSkateboardAudioModule.MaxImpactNormalY, 0.5); a rail is not hit for this long after a grind.
const IMPACT_MAX_NORMAL_Y = 0.5;
const IMPACT_RAIL_GRACE = 0.25;

export function makeState() {
	return {
		probes: PROBES.map((p) => ({
			anchorLocal: new THREE.Vector3(...p), anchorWorld: new THREE.Vector3(), isGrounded: false, currentLength: 0.16,
			contactPoint: new THREE.Vector3(), contactNormal: new THREE.Vector3(0, 1, 0), appliedSpringForce: 0, collider: null,
		})),
		groundNormal: new THREE.Vector3(0, 1, 0), climbPushScale: 1, suspensionLoaded: false, currentTransition: null,
		ballisticLaunchActive: false, ballisticPlainGravity: false, grindJumpActive: false, ollieCharging: false,
		// FEATHERLESS 2026-11-27: ActorVehicleData.JumpAssistSteering (set by the grind's jump assist; the drive reads it as air).
		jumpAssistSteering: false,
		ollieChargePosed: false, chargeAmount: 0, isTucked: false, airGravityScale: 1, timeToTouchdown: Infinity,
		desiredTravelDirection: new THREE.Vector3(), headingAssistWeight: 0, effectiveSteer: 0, currentTilt: 0,
		yawForward: new THREE.Vector3(0, 0, 1), yawRight: new THREE.Vector3(1, 0, 0), stanceSign: 1,
		travelForward: new THREE.Vector3(0, 0, 1), isFakie: false, isReverting: false, forwardSpeed: 0, lateralSpeed: 0,
		longitudinalAcceleration: 0, topSpeed: 7.5, throttle: 0, steer: 0, groundedProbeCount: 0, anyProbeGrounded: false,
		isGrounded: false, ollieActive: false, inAir: false, airborne: false, landingSoon: false, landingClip: 0,
		jumpFakie: false, isGrinding: false, grindEndedTime: -999, grindIncoming: false, grindStyle: null,
		grindForwardSign: 1, grindYawSign: 1, grindSpeed: 0, grindTravel: new THREE.Vector3(), brakeIntensityTarget: 0,
		trickInput: false,
	};
}

/** The rider's controls while riding: the ollie button (Space, E, the pad's A, the touch Action button) and the stick. */
export class SkateButtons {
	constructor(input, { touch = true } = {}) {
		this.input = input;
		this.touchHeld = false;
		const el = touch ? document.getElementById('action') : null;
		if (el) {
			const down = (e) => {
				e.preventDefault();
				e.stopPropagation();
				this.touchHeld = true;
				try { el.setPointerCapture?.(e.pointerId); } catch { /* not capturable */ }
			};
			const up = () => (this.touchHeld = false);
			el.addEventListener('pointerdown', down);
			el.addEventListener('pointerup', up);
			el.addEventListener('pointercancel', up);
			el.addEventListener('lostpointercapture', up);
		}
	}

	// The rider's own keys (a second player on the same screen has the other half of the keyboard: Enter), their own
	// controller, and on a phone the Action button (the first player's only).
	get held() {
		const keys = this.input.down;
		const mine = this.input.keys?.interact ?? ['Space', 'KeyE'];
		if (mine.some((k) => keys.has(k))) return true;
		const pad = this.input.gamepad ? this.input.gamepad() : navigator.getGamepads?.().find((p) => p && p.connected);
		if (pad && (pad.buttons[0]?.pressed || pad.buttons[2]?.pressed)) return true;
		return this.touchHeld;
	}
}

export class Skateboard {
	constructor({ RAPIER, world, park, at, yaw = 0, buttons = null }) {
		this.RAPIER = RAPIER;
		this.world = world;
		this.park = park;
		this.buttons = buttons;
		this.time = 0;
		this.state = makeState();
		this.input = { hasDriver: false, cameraAlignedInput: new THREE.Vector3(), absoluteInput: new THREE.Vector3(), actionHeld: false };
		this.events = [];
		// PLANET: the tricks this rider may land (ids as in src/shared/rules/tricks.ts: FLIPS ids, grind style names), or
		// null for all of them (upstream). A locked flip pops as a plain ollie (flips.js), a locked grind style is never
		// picked (grind.js selectStyle).
		this.unlocked = null;
		// FEATHERLESS 2026-11-06: VehicleImpactRelay's OnCollisionEnter: the colliders the chassis touched last tick (by
		// handle), so a new touch is an impact, and the body's velocity going into the step (Unity's relativeVelocity).
		this._touching = new Set();
		this._touchingNow = new Set();
		this._vIntoStep = new THREE.Vector3();
		this.chassis = new Chassis(RAPIER, world, { at: new THREE.Vector3(at.x, (at.y ?? 0) + 0.02, at.z), yaw, mass: DRIVE.mass, comY: DRIVE.comY });
		this.chassis.setRiderCollider(false);
		this.drive = new SkateDrive(this);
		this.pump = new SkatePump(this);
		this.grind = new SkateGrind(this);
		this.ollie = new SkateOllie(this);
		this.vert = new SkateVert(this);
		this.flips = new SkateFlips(this);
		this.riding = false;
		this.mounting = null; // { t, from: Vector3, yaw } while hopping on
		this.player = null;
		this.still = 0;
		this.resting = false;
		this.mode = new SkateMode(this);
		this.listeners = new Set();
	}

	/** What the park says about a collider the probes hit: { transition: { launchBoostScale } | null, topY }. */
	surfaceOf(collider) {
		return collider ? this.park.surfaceOf(collider) : null;
	}

	railOf(collider) {
		return collider ? this.park.railOf(collider) : null;
	}

	get position() {
		return this.chassis.position;
	}

	get heading() {
		const f = this.chassis.forward;
		return Math.atan2(f.x, f.z);
	}

	/** Travel speed along the board (m/s), signed by stance. */
	get speed() {
		return Math.abs(this.state.forwardSpeed);
	}

	/** The Ride pin (docs/Interaction-UI.md: the steering wheel, at the board's foot, toward the camera). */
	candidate(feet, use, { reach = 1.6 } = {}) {
		if (this.riding || this.mounting || this.disabled) return null;
		const p = this.chassis.position;
		const d = Math.hypot(feet.x - p.x, feet.z - p.z);
		if (d > reach || this.chassis.linearVelocity.length() > 1.5) return null;
		return { name: 'ride', glyph: 'ride', distance: d - 0.2, pinAt: new THREE.Vector3(p.x, p.y + 0.05, p.z), approach: { x: p.x, z: p.z, within: 0.7 }, use };
	}

	/** Hop on: the player's capsule goes, the rider jumps onto the deck over RIDER.mountSeconds, then rides. */
	mount(player) {
		if (this.riding || this.mounting) return;
		this.player = player;
		this.wake();
		player.body.collider.setEnabled(false);
		const f = player.curr.feet;
		this.mounting = { t: 0, from: new THREE.Vector3(f.x, f.y, f.z), fromYaw: player.curr.yaw };
		this.chassis.setRiderCollider(true);
		this.emit('mount');
	}

	/** Off: only nearly stopped, on the ground (Featherless: under 10 m/s and grounded). The board rolls on. */
	get canDismount() {
		const S = this.state;
		return this.riding && !this.mounting && S.anyProbeGrounded && !S.isGrinding && !S.inAir && this.chassis.linearVelocity.length() < RIDER.dismountSpeed;
	}

	dismount() {
		if (!this.riding) return false;
		const player = this.player;
		this.riding = false;
		this.input.hasDriver = false;
		this.state.ollieCharging = false;
		this.flips.cancelCharge();
		this.chassis.setRiderCollider(false);
		// Step off to the rider's side of the board, onto the ground beside it.
		const ch = this.chassis;
		const side = new THREE.Vector3(1, 0, 0).applyQuaternion(ch.rotation).setY(0).normalize();
		const spot = this.freeSpotBeside(side);
		player.body.collider.setEnabled(true);
		placePlayer(player, spot, Math.atan2(ch.forward.x, ch.forward.z));
		this.player = null;
		this.emit('dismount');
		return true;
	}

	freeSpotBeside(side) {
		const p = this.chassis.position;
		for (const s of [1, -1]) {
			for (const d of [0.65, 0.95]) {
				const at = new THREE.Vector3(p.x + side.x * d * s, p.y, p.z + side.z * d * s);
				const ball = new this.RAPIER.Ball(0.35);
				const hit = this.world.intersectionWithShape({ x: at.x, y: at.y + 0.75, z: at.z }, { x: 0, y: 0, z: 0, w: 1 }, ball, this.RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, undefined, undefined, this.chassis.body);
				if (!hit) return at;
			}
		}
		return p.clone();
	}

	/** Puts the board somewhere still (a reset, the shop handing it over). */
	place(at, yaw = 0) {
		const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw);
		this.chassis.teleport(new THREE.Vector3(at.x, (at.y ?? 0) + 0.02, at.z), q);
		this.wake();
	}

	wake() {
		this.resting = false;
		this.still = 0;
		this.chassis.body.wakeUp();
	}

	on(fn) {
		this.listeners.add(fn);
		return () => this.listeners.delete(fn);
	}

	emit(type, data) {
		for (const f of this.listeners) f(type, data);
	}

	/** One fixed tick, before the world steps. The input comes from the riding mode (SkateMode) this tick. */
	step(dt) {
		// FEATHERLESS 2026-12-03: Featherless steps PhysX at its fixed tick (TimeManager Fixed Timestep 0.02 s) and every
		// module integrates with that same dt. Rapier steps its own default (1/60 s) unless told, so with the 50 Hz tick the
		// body moved 5/6 of the way each tick and Rapier's gravity ran at 5/6 against the modules' forces. The world is the
		// game's; better still, set world.timestep = TUNING.dt where the game makes it. The board is the only dynamic body.
		if (this.world.timestep !== dt) this.world.timestep = dt;
		this.time += dt;
		if (this.mounting) {
			this.mounting.t += dt;
			if (this.mounting.t >= RIDER.mountSeconds) {
				this.mounting = null;
				this.riding = true;
				this.input.hasDriver = true;
				this.emit('mounted');
			}
		}
		if (!this.riding) this.input.hasDriver = false;
		// A parked board at rest sleeps (Featherless's RigidbodyRest).
		if (!this.riding && !this.mounting) {
			const moving = this.chassis.linearVelocity.length() > 0.05 || this.chassis.angularVelocity.length() > 0.05;
			this.still = moving ? 0 : this.still + dt;
			if (this.still > REST_SECONDS && this.state.anyProbeGrounded) {
				if (!this.resting) {
					this.resting = true;
					this.chassis.setLinearVelocity(new THREE.Vector3());
					this.chassis.setAngularVelocity(new THREE.Vector3());
				}
			}
		}
		if (this.resting) {
			this.chassis.body.setLinvel({ x: 0, y: 0, z: 0 }, false);
			this.chassis.body.setAngvel({ x: 0, y: 0, z: 0 }, false);
			this.chassis.body.sleep();
			return;
		}
		this.flips.record();
		this.drive.fixedStep(dt);
		this.pump.update(dt);
		this.pump.fixedStep(dt);
		this.grind.update(dt);
		this.grind.fixedStep(dt);
		this.ollie.fixedStep(dt);
		this.vert.fixedStep(dt);
		this.flips.step(dt);
		// A flip ends when the board comes down on its wheels or onto a rail: how far round it got decides the catch.
		const f = this.flips.flip;
		if (f && f.t > 0.08 && ((this.state.suspensionLoaded && this.state.anyProbeGrounded) || this.state.isGrinding)) {
			const id = f.id;
			const completion = this.flips.land();
			this.events.push({ type: 'flipLanded', id, completion, onRail: this.state.isGrinding });
		}
		this.chassis.flush(dt);
		const v = this.chassis.body.linvel(); // FEATHERLESS 2026-11-06: the velocity the collision begins with
		this._vIntoStep.set(v.x, v.y, v.z);
		this._tagBackstopImpacts(); // PLANET: the backstop's impacts name what they hit, or go
	}

	// PLANET: new method (the impact event). The game reads `impact` to decide a slam, so every impact names what it hit
	// (`collider`: the other collider's handle, for park.surfaceOf / railOf; `source`: 'backstop' or 'contact') and none
	// comes from a floor or a ceiling (|normal.y| over IMPACT_MAX_NORMAL_Y, the sound's own rule; but ramming the round
	// top of a rail rolling along is a hit), the board's own parts or the rail it grinds. `closing` is the speed along the
	// normal (`speed` is the whole relative speed for a contact). The backstop (drive.js) pushes its event without the
	// collider: it is found again here, the collider nearest the hit point.
	_tagBackstopImpacts() {
		for (let i = this.events.length - 1; i >= 0; i--) {
			const e = this.events[i];
			if (e.type !== 'impact' || e.source) continue;
			const hit = this.world.projectPoint({ x: e.point.x, y: e.point.y, z: e.point.z }, true, undefined, undefined, undefined, this.chassis.body);
			if (!hit || !this._impactCounts(hit.collider, e.normal, e.velocity ?? this._vIntoStep)) {
				this.events.splice(i, 1);
				continue;
			}
			e.source = 'backstop';
			e.collider = hit.collider.handle;
			e.closing = e.speed; // PLANET: the backstop's speed is already the part along the normal
		}
	}

	// PLANET: new method (the impact event): a contact that may be an impact (see _tagBackstopImpacts).
	_impactCounts(other, normal, velocity) {
		if (!other || other.parent?.() === this.chassis.body || other.isSensor?.()) return false;
		const S = this.state;
		const rail = !!this.park?.railOf?.(other);
		if (rail && (S.isGrinding || S.grindIncoming || this.time - S.grindEndedTime < IMPACT_RAIL_GRACE)) return false;
		if (Math.abs(normal.y) <= IMPACT_MAX_NORMAL_Y) return true;
		// A rail is round: rolling into its top is a hit when it stops more travel than fall (a landing on it is not).
		const across = Math.abs(velocity.x * normal.x + velocity.z * normal.z), down = Math.abs(velocity.y * normal.y);
		return rail && across > down;
	}

	/** After the world stepped: read the body back, and the walls the chassis touched (for the wall glance). */
	afterWorldStep() {
		this.chassis.sync();
		if (this.resting) {
			this._touching.clear(); // FEATHERLESS 2026-11-06
			return;
		}
		const ch = this.chassis;
		this._touchingNow.clear(); // FEATHERLESS 2026-11-06
		// FEATHERLESS 2026-11-09: port gap, OnChassisCollision: every real contact point, at any speed (the wall swing
		// gates itself at 1 m/s planar). A manifold with no solver contacts is only speculative, not touching: Unity never
		// reports one, and its point (the chassis position) gave the flattened normal a random side.
		for (const c of ch.colliders) {
			this.world.contactPairsWith(c, (other) => {
				if (other.parent?.() === ch.body) return;
				this.world.contactPair(c, other, (manifold) => {
					const count = manifold.numSolverContacts?.() ?? 0;
					if (count === 0) return;
					const n = manifold.normal();
					// FEATHERLESS 2026-11-06: port gap, VehicleImpactRelay.OnCollisionEnter -> ActorSkateboardAudioModule.HandleImpact:
					// a collider the chassis was not touching last tick is an impact, at the relative speed going in, with contact 0's
					// normal. The backstop (drive.js) reports the walls it stops the board short of; this reports the ones it does
					// not see, as a head-on hit where the nose capsule reaches the wall before the deck sweep. The sound sorts floors
					// from walls (|normal.y|) and keeps its cooldown.
					if (!this._touchingNow.has(other.handle)) {
						this._touchingNow.add(other.handle);
						// PLANET: only a wall or a prop is an impact (_impactCounts), and once a tick per collider: the backstop may
						// already have reported this one, and its event stays.
						const already = this.events.find((e) => e.type === 'impact' && e.collider === other.handle);
						const ob = other.parent?.();
						const ov = ob ? ob.linvel() : { x: 0, y: 0, z: 0 };
						const rel = new THREE.Vector3(this._vIntoStep.x - ov.x, this._vIntoStep.y - ov.y, this._vIntoStep.z - ov.z);
						// PLANET: and touching, not speculative: Rapier's solver contacts include ones still apart, which this step's
						// motion may not close (the nearest must be within this step's travel along the normal, plus 1 cm).
						let gap = Infinity;
						for (let i = 0; i < count; i++) gap = Math.min(gap, manifold.solverContactDist?.(i) ?? 0);
						const reach = Math.abs(this._vIntoStep.x * n.x + this._vIntoStep.y * n.y + this._vIntoStep.z * n.z) * this.world.timestep + 0.01;
						if (!this._touching.has(other.handle) && this._impactCounts(other, n, rel) && !already && gap <= reach) {
							const p0 = manifold.solverContactPoint(0);
							this.events.push({ type: 'impact', speed: rel.length(), point: new THREE.Vector3(p0.x, p0.y, p0.z),
								normal: new THREE.Vector3(n.x, n.y, n.z), collider: other.handle, source: 'contact',
								closing: Math.abs(rel.x * n.x + rel.y * n.y + rel.z * n.z) }); // PLANET: collider, source, closing (along the normal)
						}
					}
					for (let i = 0; i < count; i++) {
						const p = manifold.solverContactPoint(i);
						this.drive.noteWallContact(new THREE.Vector3(n.x, n.y, n.z), new THREE.Vector3(p.x, p.y, p.z), other);
					}
				});
			});
		}
		[this._touching, this._touchingNow] = [this._touchingNow, this._touching]; // FEATHERLESS 2026-11-06
	}

	/** Drains this tick's events (ollie, land, grindStart, ...). */
	takeEvents() {
		const e = this.events;
		this.events = [];
		return e;
	}
}

/** The player's movement mode while riding: the stick and the button go to the board; the feet follow it. */
class SkateMode {
	constructor(board) {
		this.board = board;
		this.result = { feet: new THREE.Vector3(), speed: 0 };
		this.backwards = false;
	}

	step(player, move, dt) {
		const B = this.board, I = B.input;
		const { f, r } = player.cam.groundBasis();
		I.cameraAlignedInput.set(move.wishX, 0, move.wishZ);
		I.absoluteInput.set(move.wishX * r.x + move.wishZ * r.z, 0, move.wishX * f.x + move.wishZ * f.z);
		I.actionHeld = !!B.buttons?.held && !B.mounting;
		if (B.mounting) I.cameraAlignedInput.set(0, 0, 0);
		const p = B.chassis.position;
		this.result.feet.set(p.x, p.y, p.z);
		this.result.speed = 0; // the walking clips stay still: the rider's own clips play (rider.js)
		player.mover.vx = player.mover.vz = 0;
		player.mover.yaw = B.heading;
		player.mover.yawVel = 0;
		return this.result;
	}
}

/** Puts the walking player at a 3D spot (the board can stop on a ramp or a ledge), still, facing `yaw`. */
export function placePlayer(player, at, yaw) {
	const body = player.body;
	const y = at.y + body.centerY + 0.03;
	body.body.setTranslation({ x: at.x, y, z: at.z }, true);
	body.body.setNextKinematicTranslation({ x: at.x, y, z: at.z });
	body.vy = 0;
	player.curr.feet.set(at.x, at.y, at.z);
	player.prev.feet.copy(player.curr.feet);
	player.drawnY = null;
	player.mover.vx = player.mover.vz = 0;
	player.mover.windUp = 0;
	player.mover.yaw = yaw;
	player.mover.yawVel = 0;
	player.curr.yaw = player.prev.yaw = yaw;
	player.anim.speed = player.anim.speedVel = 0;
}
