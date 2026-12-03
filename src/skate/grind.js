// Grinding: Featherless's ActorVehicleGrindModule. "A box swept down under the board finds a Rail, then the chassis
// slides along its spline until the rider jumps off, the rail ends or a sharp bend throws them off." The style (50-50,
// 5-0, nosegrind, crooked, smith, noseslide, tailslide, boardslide) is the one whose pose is nearest the board's at
// entry: its angle to the rail plus where along the deck the rail runs. Hold the action button to charge a jump off,
// the stick aims it. While grinding the drive and the pump are off and the board ignores the rail it is on.
// The jump assist (ActorVehicleGrindModule.JumpAssist.cs) can bend an ollie onto a rail.
import * as THREE from 'three';
import { RAIL_QUERY_GROUPS, shapeCast } from './chassis.js';
import { GRIND, OLLIE } from './tuning.js';
import { angle, signedAngle, GRAVITY, UP } from './drive.js';

const JUMP_STICK_GRACE = 0.15;
const BACK_STICK_DEAD_ANGLE = 30;
const DEG = Math.PI / 180;

// FEATHERLESS 2026-11-27: the jump assist's constants (ActorVehicleGrindModule.JumpAssist.cs).
const ASSIST_CONTACT_MARGIN = 0.05; // "The chassis aims this far (m) above its grind height, so the deck is over the rail as it touches."
const ASSIST_CLEARANCE = 0.1; // "A new aim needs the top of the jump this far (m) above that height."
const ASSIST_KEEP_BELOW = 0.35; // "An aimed rail is kept while the chassis is at most this far (m) below that height."
const ASSIST_CONVERGE_LEAD = 0.05; // "The board is put over the rail line this long (s) before it comes down to it."
const ASSIST_MIN_AIM_TIME = 0.12; // "A new aim needs this long (s) before touchdown, and at most this share of the push to get there."
const ASSIST_AIM_PUSH_SHARE = 0.85;
const ASSIST_KEEP_REACH_SCALE = 1.25; // "An aimed rail is kept while the landing stays within this multiple of the reach it was aimed with."
const ASSIST_HEADING_COVER_SHARE = 0.5; // "Heading for the rail only counts if the jump, unhelped, already covers this share of the gap."
const ASSIST_ON_LINE_GAP = 0.1; // "Within this gap (m) the board is on the rail line, and its heading says nothing."
const ASSIST_ALONG_TOLERANCE = 0.15; // "The nearest rail point may lie this far (m) along the rail from the landing; farther, the landing is past an end."
const ASSIST_APPROACH_SAFETY = 5; // "A new aim's bent flight must meet the rail this much (deg) inside the grind's Max Approach Angle."
const ASSIST_SEARCH_DEPTH = 1; // "Rails down to this far (m) below the board are searched."
const ASSIST_INCOMING_TIME = 0.3; // "Grind Incoming goes on this long (s) before an assisted touchdown."
const ASSIST_MIN_LIFT_UP_SPEED = 0.5; // "Lift is only added while the jump rises at least this fast (m/s), at this rate (m/s^2)."
const ASSIST_LIFT_ACCELERATION = 40;
const ASSIST_SOLVE_ROUNDS = 3;

/** "The flat part of v across a flat unit rail direction." */
const acrossRail = (v, railDirection) => {
	const f = new THREE.Vector3(v.x, 0, v.z);
	return f.addScaledVector(railDirection, -f.dot(railDirection));
};
const flatDistance = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
/** "Degrees between a flat velocity (along and across the rail) and the rail line, folded to 0-90." */
const foldedAngle = (along, across) => Math.atan2(Math.abs(across), Math.abs(along)) / DEG;
/** "Every jump ends below the rail, so a height reason never replaces another one." */
const missRank = (reason) => (reason === 'BelowRail' ? 0 : reason === 'TooHigh' ? 1 : 2);

/** Featherless's styles, as on the prefab: yaw from travel, nose-up pitch, the rail anchor on the deck, the clip. */
export const GRIND_STYLES = [
	{ name: 'Nosegrind', yawFromTravel: 0, noseUpPitch: -14, anchorZ: 0.37, clip: 'Grind_Nosegrind' },
	{ name: '5-0', yawFromTravel: 0, noseUpPitch: 16, anchorZ: -0.37, clip: 'Grind_50' },
	{ name: '50-50', yawFromTravel: 0, noseUpPitch: 0, anchorZ: 0, clip: 'Grind_5050' },
	{ name: 'Crooked', yawFromTravel: -38, noseUpPitch: -10, anchorZ: 0.41, clip: 'Grind_Crooked' },
	{ name: 'Smith', yawFromTravel: -29, noseUpPitch: -8, anchorZ: -0.12, clip: 'Grind_Smith' },
	{ name: 'Noseslide', yawFromTravel: -89, noseUpPitch: 0, anchorZ: 0.51, clip: 'Grind_NoseSlide' },
	{ name: 'Tailslide', yawFromTravel: -92, noseUpPitch: 0, anchorZ: -0.52, clip: 'Grind_TailSlide' },
	{ name: 'Boardslide', yawFromTravel: -90, noseUpPitch: 0, anchorZ: 0.04, clip: 'Grind_Boardslide' },
];
export const GRIND_NAMES = { Nosegrind: 'Nosegrind', '5-0': '5-0', '50-50': '50-50', Crooked: 'Crooked Grind', Smith: 'Smith Grind', Noseslide: 'Noseslide', Tailslide: 'Tailslide', Boardslide: 'Boardslide' };

const lookRotation = (forward, up, out = new THREE.Quaternion()) => {
	const z = forward.clone().normalize();
	const x = new THREE.Vector3().crossVectors(up, z);
	if (x.lengthSq() < 1e-8) x.set(1, 0, 0);
	x.normalize();
	const y = new THREE.Vector3().crossVectors(z, x);
	return out.setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, y, z));
};
const safeNormalize = (v, fallback) => (v.lengthSq() > 1e-6 ? v.clone().normalize() : fallback.clone());
const smoothStep = (t) => t * t * (3 - 2 * t);

export class SkateGrind {
	constructor(board) {
		this.board = board;
		this.grinding = false;
		this.rail = null;
		this.style = null;
		this.t = 0;
		this.dir = 1;
		this.speed = 0;
		this.retainedSpeed = 0;
		this.cooldown = 0;
		this.lastRail = null;
		this.lastRailCooldown = 0;
		this.exitRequested = false;
		this.exitIsJump = false;
		this.exitIsBend = false;
		this.exitHeldDir = new THREE.Vector3();
		this.exitJumpUpSpeed = 0;
		this.lastStickDir = new THREE.Vector3();
		this.lastStickTime = -999;
		this.jumpCharging = false;
		this.jumpChargeTime = 0;
		this.chargeReleased = false;
		this.actionHeldAtGrindStart = false;
		this.actionHeldPrev = false;
		this.velocityAuthored = false;
		this.grindVelocity = new THREE.Vector3();
		this.grindForward = new THREE.Vector3(0, 0, 1);
		this.attachBlend = 1;
		this.attachFrom = new THREE.Quaternion();
		this.exitBlend = 1;
		this.exitFrom = new THREE.Quaternion();
		this.exitTo = new THREE.Quaternion();
		this.poseForwardSign = 1;
		this.styleYawSign = 1;
		this.seconds = 0;
		// FEATHERLESS 2026-11-27: the jump assist's state (ActorVehicleGrindModule.JumpAssist.cs).
		this.assistRail = null; // "the rail the flight is bent onto"
		this.assistReachAtAim = 0; // "the reach it was aimed with, so letting go of the stick keeps the aim"
		this.assistDroppedRail = null; // "let go of this jump; not aimed at again until the landing"
		this.assistJump = false; // "an ollie's air is being watched"
		this.assistIncoming = false; // "an assisted touchdown is near: Grind Incoming holds the air pose for it"
		this.assistMissRail = null; // "for the log: the nearest rail that got no help this jump, and why"
		this.assistMissReason = 'None';
		this.assistMissDistance = 0;
	}

	// FEATHERLESS 2026-11-09: port gap, ChargePosed: "The charge pose waits for the ollie's tap threshold, so a tap
	// goes straight from Grind to Jump."
	get chargePosed() {
		return (this.jumpCharging || this.chargeReleased) && this.jumpChargeTime >= OLLIE.chargePoseDelay;
	}

	/** Per frame: the cooldowns and the jump-off input (Unity's OnUpdate). */
	update(dt) {
		const B = this.board, I = B.input, T = GRIND;
		if (this.cooldown > 0) this.cooldown -= dt;
		if (this.lastRailCooldown > 0) {
			this.lastRailCooldown -= dt;
			if (this.lastRailCooldown <= 0) this.lastRail = null;
		}
		const held = I.actionHeld;
		const pressedThisFrame = held && !this.actionHeldPrev;
		this.actionHeldPrev = held;
		if (!this.grinding) return;
		this.seconds += dt;
		if (!I.hasDriver) {
			this.exitRequested = true;
			this.exitIsJump = false;
			this.jumpCharging = false;
			return;
		}
		const stick = I.cameraAlignedInput.clone();
		stick.y = 0;
		if (stick.length() > T.directionDeadzone) {
			this.lastStickDir.copy(stick).normalize();
			this.lastStickTime = B.time;
		}
		let jump = false;
		if (T.chargeJump) {
			if (this.actionHeldAtGrindStart) {
				this.actionHeldAtGrindStart = false;
				if (held) {
					this.jumpCharging = true;
					this.jumpChargeTime = 0;
				} else {
					this.exitJumpUpSpeed = T.minJumpUpSpeed;
					jump = true;
				}
			} else if (!this.jumpCharging && pressedThisFrame) {
				this.jumpCharging = true;
				this.jumpChargeTime = 0;
			}
			if (this.jumpCharging) {
				if (held) this.jumpChargeTime = Math.min(this.jumpChargeTime + dt, T.maxChargeTime);
				else {
					this.jumpCharging = false;
					this.chargeReleased = true;
					const charge = T.maxChargeTime > 1e-4 ? Math.min(1, this.jumpChargeTime / T.maxChargeTime) : 1;
					this.exitJumpUpSpeed = T.minJumpUpSpeed + (T.jumpUpSpeed - T.minJumpUpSpeed) * charge;
					jump = true;
				}
			}
		} else {
			jump = pressedThisFrame;
			if (this.actionHeldAtGrindStart && !held) {
				this.actionHeldAtGrindStart = false;
				jump = true;
			}
			if (jump) this.exitJumpUpSpeed = T.jumpUpSpeed;
		}
		if (jump) {
			this.exitRequested = true;
			this.exitIsJump = true;
			this.exitHeldDir.copy(this.heldJumpStick());
		}
	}

	fixedStep(dt) {
		if (!this.grinding) {
			this.updateExitBlend(dt);
			// FEATHERLESS 2026-11-27: OnFixedUpdate calls UpdateJumpAssist between the exit blend and the rail sweep.
			this.updateJumpAssist(dt);
			this.tryDetectRail();
			if (!this.grinding) this.tryCarveGrind(dt); // PLANET: the carve grind
			return;
		}
		const B = this.board, ch = B.chassis, T = GRIND;
		const rail = this.rail;
		if (!rail) {
			this.endGrind(false, null);
			return;
		}
		if (this.exitRequested) {
			this.performExit();
			return;
		}
		// "Rail progress follows the chassis's real position, so a wall that stops the board also stops the grind."
		const anchorLocal = new THREE.Vector3(0, 0, this.style?.anchorZ ?? 0);
		const probe = ch.toWorld(anchorLocal, new THREE.Vector3()).add(new THREE.Vector3(0, -this.surfaceOffset(), 0));
		this.t = rail.closestT(probe);
		const reachedEnd = !rail.closed && (this.dir > 0 ? this.t >= this.endT : this.t <= this.startT);
		if (!rail.closed) this.t = Math.min(this.endT, Math.max(this.startT, this.t));
		const pos = new THREE.Vector3(), tangent = new THREE.Vector3();
		rail.sample(this.t, pos, tangent);
		let travel = safeNormalize(tangent.clone().multiplyScalar(this.dir), new THREE.Vector3(0, 0, 1));
		if (this.isBendAhead(rail, travel)) {
			this.exitIsJump = false;
			this.exitIsBend = true;
			this.performExit();
			return;
		}
		// "A wall shows up as physics removing the speed we set last tick. Then reverse and keep sliding."
		if (T.reverseOnObstruction && this.velocityAuthored && this.speed > T.obstructionMinSpeed && ch.linearVelocity.dot(travel) < this.speed * T.obstructionSpeedFraction) {
			this.dir = -this.dir;
			travel = safeNormalize(tangent.clone().multiplyScalar(this.dir), new THREE.Vector3(0, 0, 1));
			this.speed = Math.max(T.minSpeed, this.speed * T.reverseSpeedFraction);
			this.retainedSpeed = this.speed;
		}
		let targetSpeed = Math.max(T.minSpeed, T.targetSpeed + T.slopeSpeedInfluence * -travel.y);
		if (T.entrySpeedRetention) {
			this.retainedSpeed = Math.max(0, this.retainedSpeed - T.entrySpeedDecay * dt);
			targetSpeed = Math.max(targetSpeed, this.retainedSpeed);
		}
		this.speed += Math.sign(targetSpeed - this.speed) * Math.min(Math.abs(targetSpeed - this.speed), T.acceleration * dt);
		let grindRotation = this.computeGrindRotation(travel);
		if (this.attachBlend < 1) {
			this.attachBlend = T.attachBlendTime > 0 ? Math.min(1, this.attachBlend + dt / T.attachBlendTime) : 1;
			grindRotation = this.attachFrom.clone().slerp(grindRotation, smoothStep(this.attachBlend));
		}
		const ridePos = pos.clone().add(new THREE.Vector3(0, this.surfaceOffset(), 0));
		const toRide = ridePos.sub(ch.position.clone().add(anchorLocal.clone().applyQuaternion(grindRotation)));
		const perp = toRide.addScaledVector(travel, -toRide.dot(travel));
		ch.setLinearVelocity(travel.clone().multiplyScalar(this.speed).addScaledVector(perp, T.railSnapStiffness));
		ch.setAngularVelocity(new THREE.Vector3());
		ch.setRotation(grindRotation);
		this.velocityAuthored = true;
		if (reachedEnd) {
			this.exitIsJump = false;
			this.performExit();
		} else this.grindVelocity.copy(travel).multiplyScalar(this.speed);
		B.state.grindSpeed = this.speed;
		B.state.grindTravel.copy(travel);
	}

	surfaceOffset() {
		return this.rail?.surfaceOffset ?? GRIND.surfaceOffset;
	}

	performExit() {
		const launch = this.exitIsJump
			? this.jumpLaunchVelocity(this.exitHeldDir).add(new THREE.Vector3(0, this.exitJumpUpSpeed, 0))
			: this.grindVelocity.clone().add(new THREE.Vector3(0, this.exitIsBend ? GRIND.bendExitUpSpeed : GRIND.endExitUpSpeed, 0));
		this.exitIsBend = false;
		const jumped = this.exitIsJump;
		const tailFirst = this.poseForwardSign < 0;
		this.endGrind(true, launch);
		if (jumped) this.board.ollie.beginGrindJump(tailFirst);
	}

	/** "The slide velocity turned to the held stick, at most Max Jump Angle off the rail." */
	jumpLaunchVelocity(stick) {
		const launch = this.grindVelocity.clone();
		const s = stick.clone();
		s.y = 0;
		if (s.lengthSq() < 1e-6) return launch;
		const planar = new THREE.Vector3(launch.x, 0, launch.z);
		const heading = safeNormalize(planar, s.clone().normalize());
		const a = signedAngle(heading, s, UP);
		if (Math.abs(a) > 180 - BACK_STICK_DEAD_ANGLE) return launch;
		const lim = Math.min(Math.max(a, -GRIND.maxJumpAngle), GRIND.maxJumpAngle) * (Math.PI / 180);
		const direction = heading.clone().applyAxisAngle(UP, lim);
		return direction.multiplyScalar(planar.length() + GRIND.jumpDirectionSpeed).add(new THREE.Vector3(0, launch.y, 0));
	}

	heldJumpStick() {
		return this.board.time - this.lastStickTime <= JUMP_STICK_GRACE ? this.lastStickDir.clone() : new THREE.Vector3();
	}

	isBendAhead(rail, travel) {
		const T = GRIND;
		if (T.maxRailBendAngle >= 180 || rail.length <= 1e-3 || this.speed <= 0.01) return false;
		let tAhead = this.t + (this.dir * (this.speed * T.bendLookAheadTime)) / rail.length;
		if (rail.closed) tAhead = ((tAhead % 1) + 1) % 1;
		else if (tAhead < this.startT || tAhead > this.endT) return false;
		const tan = new THREE.Vector3();
		rail.sample(tAhead, null, tan);
		return angle(travel, safeNormalize(tan.multiplyScalar(this.dir), travel)) > T.maxRailBendAngle;
	}

	approachAngle(rail, t, velocity) {
		const tan = new THREE.Vector3();
		rail.sample(t, null, tan);
		const pv = new THREE.Vector3(velocity.x, 0, velocity.z), pt = new THREE.Vector3(tan.x, 0, tan.z);
		if (pv.lengthSq() < 1e-4 || pt.lengthSq() < 1e-6) return 90;
		const a = angle(pv, pt);
		return a > 90 ? 180 - a : a;
	}

	approachAllowed(rail, position, velocity) {
		return GRIND.maxApproachAngle >= 90 || this.approachAngle(rail, rail.closestT(position), velocity) <= GRIND.maxApproachAngle;
	}

	// PLANET: new method (the carve grind). Riding a transition's wall (marked, at least carveMinTilt steep), with a rail
	// just above the board (carveBelowMin..carveBelowMax up, within carveFlatReach out, flat), travelling within
	// carveMaxAngle of that rail at carveMinSpeed or more, at the top of the carve (rising or falling at most
	// carveMaxUpSpeed), for carveHoldTime: the grind begins on it, as a landing on it
	// would (the style from the unlocked ones, ComboTracker's grind). A pump goes up the wall, across the coping, so it
	// never locks on; nor a carve lower down the wall. Not a rail just left (the grind's cooldowns).
	tryCarveGrind(dt) {
		const B = this.board, S = B.state, ch = B.chassis, T = GRIND;
		this.carveProbe = null;
		const fail = () => {
			this.carveHeld = 0;
		};
		if (!T.carveGrind || !B.input.hasDriver || !S.anyProbeGrounded || !S.currentTransition || S.ballisticLaunchActive || S.ollieActive || this.cooldown > 0) return fail();
		if (angle(S.groundNormal, UP) < T.carveMinTilt) return fail();
		const v = ch.linearVelocity;
		const speed = v.length();
		if (speed < T.carveMinSpeed || Math.abs(v.y) > T.carveMaxUpSpeed) return fail();
		const p = ch.position;
		if (!this._carveBall) this._carveBall = new B.RAPIER.Ball(Math.max(T.carveFlatReach, T.carveBelowMax) + 0.2);
		let best = null;
		B.world.intersectionsWithShape({ x: p.x, y: p.y, z: p.z }, { x: 0, y: 0, z: 0, w: 1 }, this._carveBall, (collider) => {
			const rail = B.railOf(collider);
			if (!rail || (rail === this.lastRail && this.lastRailCooldown > 0)) return true;
			const q = new THREE.Vector3(), tan = new THREE.Vector3();
			const t = rail.closestT(p);
			rail.sample(t, q, tan);
			const up = q.y - p.y, flat = Math.hypot(q.x - p.x, q.z - p.z);
			const off = Math.acos(Math.min(1, Math.abs(v.dot(tan)) / Math.max(1e-6, speed))) / DEG;
			const probe = { rail: rail.name, up, flat, off, speed };
			if (!best || flat < best.flat) best = { ...probe, rail, collider, q };
			return true;
		}, B.RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, RAIL_QUERY_GROUPS, undefined, ch.body);
		this.carveProbe = best && { rail: best.rail.name, up: best.up, flat: best.flat, off: best.off, speed };
		if (!best || best.up < T.carveBelowMin || best.up > T.carveBelowMax || best.flat > T.carveFlatReach || best.off > T.carveMaxAngle) return fail();
		this.carveHeld = (this.carveHeld ?? 0) + dt;
		if (this.carveHeld + 1e-6 < T.carveHoldTime) return;
		this.carveHeld = 0;
		this.beginGrind(best.rail, { point: best.q, normal: UP.clone(), collider: best.collider }, p.clone(), v.clone());
		const started = B.events[B.events.length - 1];
		if (started?.type === 'grindStart') started.carve = true; // the grindStart, marked: it began from a carve
	}

	/** "Sweeps a deck-sized box down and grinds the nearest rail it lands on top of." */
	tryDetectRail() {
		const B = this.board, S = B.state, ch = B.chassis, T = GRIND;
		if (!B.input.hasDriver) {
			S.grindIncoming = false;
			return;
		}
		const airborne = !S.suspensionLoaded;
		const grabReach = T.castStartHeight + T.castDistance;
		const reach = airborne ? Math.max(grabReach, T.castStartHeight + T.incomingDistance) : grabReach;
		const origin = ch.position.clone().add(new THREE.Vector3(0, T.castStartHeight, 0));
		const key = `${T.deckHalfX},${T.deckHalfY},${T.deckHalfZ}`;
		if (this._boxKey !== key) {
			this._box = new B.RAPIER.Cuboid(T.deckHalfX, T.deckHalfY, T.deckHalfZ);
			this._boxKey = key;
		}
		const shape = this._box;
		const down = new THREE.Vector3(0, -1, 0);
		let best = null, incoming = false;
		const skip = new Set();
		for (let tries = 0; tries < 4; tries++) {
			const hit = shapeCast(B.RAPIER, B.world, shape, origin, ch.rotation, down, reach, {
				filterGroups: RAIL_QUERY_GROUPS, excludeBody: ch.body, predicate: (c) => !skip.has(c.handle),
			});
			if (!hit) break;
			skip.add(hit.collider.handle);
			if (hit.distance <= 0) continue;
			const rail = B.railOf(hit.collider);
			if (!rail || hit.normal.y < T.minTopNormalDot) continue;
			if (this.cooldown > 0 || hit.distance > grabReach || (rail === this.lastRail && this.lastRailCooldown > 0)) {
				incoming ||= airborne && this.approachAllowed(rail, ch.position, ch.linearVelocity);
				continue;
			}
			best = { rail, hit };
			break;
		}
		if (!best) {
			// FEATHERLESS 2026-11-27: "SetGrindIncoming(incoming || _assistIncoming)" (TryDetectRail).
			S.grindIncoming = incoming || this.assistIncoming;
			return;
		}
		const entryVelocity = ch.linearVelocity.clone();
		if (!this.approachAllowed(best.rail, ch.position, entryVelocity)) {
			S.grindIncoming = false;
			const planarSpeed = Math.hypot(entryVelocity.x, entryVelocity.z);
			if (T.crossHopUpSpeed > 0 && planarSpeed >= T.crossHopMinSpeed && entryVelocity.y < T.crossHopUpSpeed) {
				entryVelocity.y = T.crossHopUpSpeed;
				ch.setLinearVelocity(entryVelocity);
			}
			this.cooldown = T.reattachCooldown;
			return;
		}
		this.beginGrind(best.rail, best.hit, ch.position.clone(), entryVelocity);
	}

	beginGrind(rail, hit, entryPos, entryVelocity) {
		const B = this.board, S = B.state, ch = B.chassis, T = GRIND;
		this.onJumpAssistGrindStarted(rail); // FEATHERLESS 2026-11-27: BeginGrind -> OnJumpAssistGrindStarted
		this.grinding = true;
		this.seconds = 0;
		S.isGrinding = true;
		S.ballisticLaunchActive = false;
		this.rail = rail;
		[this.startT, this.endT] = rail.grindRange();
		this.t = Math.min(this.endT, Math.max(this.startT, rail.closestT(entryPos)));
		const tangent = new THREE.Vector3();
		rail.sample(this.t, null, tangent);
		const along = entryVelocity.dot(tangent);
		this.dir = along >= 0 ? 1 : -1;
		this.style = this.selectStyle(tangent.clone().multiplyScalar(this.dir), hit);
		const planarEntry = Math.hypot(entryVelocity.x, entryVelocity.z);
		this.speed = Math.max(T.minSpeed, Math.max(Math.abs(along), planarEntry));
		this.exitIsBend = false;
		this.retainedSpeed = this.speed;
		if (T.grindBoost > 0 && S.topSpeed > 0.01 && this.speed >= T.boostMinSpeedFraction * S.topSpeed) this.retainedSpeed *= 1 + T.grindBoost;
		this.grindVelocity.copy(safeNormalize(tangent.clone().multiplyScalar(this.dir), new THREE.Vector3(0, 0, 1))).multiplyScalar(this.speed);
		const heading = tangent.clone().multiplyScalar(this.dir);
		heading.y = 0;
		this.grindForward.copy(safeNormalize(heading, new THREE.Vector3(0, 0, 1)));
		this.exitRequested = this.exitIsJump = false;
		this.exitHeldDir.set(0, 0, 0);
		this.lastStickTime = -999;
		this.jumpCharging = false;
		this.jumpChargeTime = 0;
		this.chargeReleased = false;
		this.actionHeldAtGrindStart = B.input.actionHeld;
		this.velocityAuthored = false;
		B.drive.setActive(false);
		B.pump.setActive(false);
		this.attachFrom.copy(ch.rotation);
		this.attachBlend = T.attachBlendTime > 0 ? 0 : 1;
		this.exitBlend = 1;
		ch.freezeRotation(true);
		ch.ignoreRails(true);
		S.grindIncoming = false;
		S.grindStyle = this.style;
		S.grindForwardSign = this.poseForwardSign;
		S.grindYawSign = this.styleYawSign;
		B.events.push({ type: 'grindStart', style: this.style.name, rail: rail.name });
	}

	endGrind(applyLaunch, launchVelocity) {
		const B = this.board, S = B.state, ch = B.chassis, T = GRIND;
		if (!this.grinding) return;
		this.grinding = false;
		S.isGrinding = false;
		S.grindEndedTime = B.time;
		this.jumpCharging = false;
		this.chargeReleased = false;
		B.events.push({ type: 'grindEnd', style: this.style?.name, seconds: this.seconds, jumped: this.exitIsJump });
		this.lastRail = this.rail;
		const g = 9.81 * Math.max(0.01, S.airGravityScale);
		const arcTime = applyLaunch && launchVelocity ? (1.8 * Math.max(0, launchVelocity.y)) / g : 0;
		this.lastRailCooldown = Math.max(T.reattachCooldown, arcTime);
		this.rail = null;
		this.exitRequested = false;
		this.cooldown = T.reattachCooldown;
		ch.freezeRotation(false);
		if (applyLaunch && launchVelocity) {
			ch.setLinearVelocity(launchVelocity);
			ch.setAngularVelocity(new THREE.Vector3());
			const heading = new THREE.Vector3(launchVelocity.x, 0, launchVelocity.z);
			if (heading.lengthSq() > 1e-4) {
				// "Keep the entry stance: a fakie grind leaves tail first."
				const target = lookRotation(heading.normalize().multiplyScalar(this.poseForwardSign), UP);
				if (T.exitBlendTime > 0) {
					this.exitFrom.copy(ch.rotation);
					this.exitTo.copy(target);
					this.exitBlend = 0;
				} else ch.setRotation(target);
			}
		}
		ch.ignoreRails(false);
		B.drive.setActive(true);
		B.pump.setActive(true);
		S.grindStyle = null;
	}

	updateExitBlend(dt) {
		if (this.exitBlend >= 1) return;
		const ch = this.board.chassis;
		if (GRIND.exitBlendTime <= 0) {
			this.exitBlend = 1;
			return;
		}
		this.exitBlend = Math.min(1, this.exitBlend + dt / GRIND.exitBlendTime);
		ch.setRotation(this.exitFrom.clone().slerp(this.exitTo, smoothStep(this.exitBlend)));
		ch.setAngularVelocity(new THREE.Vector3());
	}

	/** "Faces the rail's flat heading, level with the world, then adds the style's turn" (animated styles: no tilt). */
	computeGrindRotation(travel) {
		const heading = safeNormalize(new THREE.Vector3(travel.x, 0, travel.z), this.grindForward);
		this.grindForward.copy(heading);
		const style = this.style ?? GRIND_STYLES[2];
		const base = lookRotation(heading.multiplyScalar(this.poseForwardSign), UP);
		const turn = new THREE.Quaternion().setFromEuler(new THREE.Euler(0, style.yawFromTravel * this.styleYawSign * (Math.PI / 180), 0, 'YXZ'));
		return base.multiply(turn);
	}

	/** "The style whose pose is nearest the board's at entry, at random among those within Pick Tolerance of it." */
	selectStyle(entryTravel, hit) {
		const ch = this.board.chassis;
		this.styleYawSign = 1;
		this.poseForwardSign = 1;
		let boardYaw = 0;
		const planarTravel = new THREE.Vector3(entryTravel.x, 0, entryTravel.z);
		const boardForward = new THREE.Vector3(ch.forward.x, 0, ch.forward.z);
		if (planarTravel.lengthSq() > 1e-6 && boardForward.lengthSq() > 1e-6) boardYaw = signedAngle(planarTravel, boardForward, UP);
		const contact = this.deckContact(hit);
		// PLANET: only the styles this rider has unlocked (board.unlocked; null = all): a locked nearest gives way to the
		// nearest unlocked one, and the tolerance and the random pick work among those (50-50 and Boardslide are always
		// unlocked in the game, so there is one).
		const open = (s) => !this.board.unlocked || this.board.unlocked.has(s.name);
		const scores = GRIND_STYLES.map((s) => (open(s) ? this.poseDistance(s, boardYaw, contact).score : Infinity));
		const nearest = Math.min(...scores);
		let picked = null, candidates = 0;
		GRIND_STYLES.forEach((s, i) => {
			if (!open(s) || scores[i] > nearest + GRIND.pickTolerance) return;
			candidates++;
			if (Math.floor(Math.random() * candidates) === 0) picked = s;
		});
		picked ??= GRIND_STYLES[2];
		const d = this.poseDistance(picked, boardYaw, contact);
		this.poseForwardSign = d.forwardSign;
		this.styleYawSign = d.yawSign;
		return picked;
	}

	/** Every style is animated on the skateboard: a clip can only turn round (fakie), never mirror sideways. */
	poseDistance(style, boardYaw, contact) {
		const delta = (a, b) => ((((b - a) % 360) + 540) % 360) - 180;
		const regular = Math.abs(delta(boardYaw, style.yawFromTravel));
		const fakie = Math.abs(delta(boardYaw, style.yawFromTravel + 180));
		const forwardSign = regular <= fakie ? 1 : -1;
		const turn = Math.min(regular, fakie);
		const reach = GRIND.deckHalfZ;
		return { score: turn + GRIND.contactWeight * Math.abs(contact - Math.min(reach, Math.max(-reach, style.anchorZ))), forwardSign, yawSign: 1 };
	}

	/** "Where along the deck (m from its middle, + = nose) the rail runs under it." */
	deckContact(hit) {
		const ch = this.board.chassis;
		const forward = safeNormalize(new THREE.Vector3(ch.forward.x, 0, ch.forward.z), new THREE.Vector3(0, 0, 1));
		const rail = this.board.railOf(hit.collider);
		let along = new THREE.Vector3().subVectors(hit.point, ch.position).dot(forward);
		if (rail) {
			// The middle of the stretch of rail under the deck, with the rail taken as straight across the deck.
			const t = rail.closestT(ch.position);
			const p = new THREE.Vector3(), tan = new THREE.Vector3();
			rail.sample(t, p, tan);
			tan.y = 0;
			if (tan.lengthSq() > 1e-6) {
				tan.normalize();
				const right = new THREE.Vector3().crossVectors(UP, forward);
				const off = p.sub(ch.position);
				const u = off.dot(right), s = off.dot(forward), du = tan.dot(right), ds = tan.dot(forward);
				// FEATHERLESS 2026-11-09: port gap, TryRailUnderDeck: "Metres of rail either side of railPoint: up to the
				// grindable ends, then only what lies within the deck." Unclipped, a landing near an end picked from rail
				// past the end.
				let min = rail.closed ? -Infinity : (this.startT - t) * rail.length;
				let max = rail.closed ? Infinity : (this.endT - t) * rail.length;
				const clip = (value, rate, limit) => {
					if (Math.abs(rate) < 1e-4) return Math.abs(value) <= limit;
					let a = (-limit - value) / rate, b = (limit - value) / rate;
					if (a > b) [a, b] = [b, a];
					min = Math.max(min, a);
					max = Math.min(max, b);
					return min <= max;
				};
				if (clip(u, du, GRIND.deckHalfX) && clip(s, ds, GRIND.deckHalfZ) && Number.isFinite(min) && Number.isFinite(max)) along = s + 0.5 * (min + max) * ds;
			}
		}
		return Math.min(GRIND.deckHalfZ, Math.max(-GRIND.deckHalfZ, along));
	}
	// FEATHERLESS 2026-11-27: ---- the grind jump assist (ActorVehicleGrindModule.JumpAssist.cs, 749847b74) --------------
	// "During an ollie's air it bends the flight onto a rail the rider is clearly going for, with a capped sideways push
	// and a little lift, so the rail sweep catches the board." The sweep (tryDetectRail) still does the grab. Ollies only:
	// a jump off a rail, a roll off a ledge and a vert air get no help. Rules and why: Featherless's
	// Documentation/Skateboard.md, "Grind jump assist". Every rule and constant is the original's.

	/** "Each physics tick off the rail, before the rail sweep: during an ollie's air, aims at a rail the rider is going for and steers the flight onto it." */
	updateJumpAssist(dt) {
		const B = this.board, S = B.state, ch = B.chassis, I = B.input, T = GRIND;
		this.assistIncoming = false;
		S.jumpAssistSteering = false;
		if (!T.jumpAssist || !I.hasDriver || !S.ollieActive || S.ballisticLaunchActive) {
			this.endAssistJump();
			return;
		}
		this.assistJump = true;

		const gravity = GRAVITY * Math.max(1, S.airGravityScale);
		if (gravity <= 0.01) return;
		const position = ch.position.clone();
		const velocity = ch.linearVelocity.clone();
		const stick = I.cameraAlignedInput.clone();
		stick.y = 0;
		const canLift = velocity.y > ASSIST_MIN_LIFT_UP_SPEED;

		// PLANET: nothing about a rail's place is kept across ticks (only the Rail object and the reach it was aimed
		// with): every tick plans again from rail.closestT / rail.sample, so a rail that moves in the frame (the planet
		// rolling under the board) is followed, not a point locked at takeoff.
		let plan;
		if (this.assistRail) {
			const r = this.planAssist(this.assistRail, position, velocity, gravity, stick, canLift, true, dt);
			if (!r.ok) {
				if (T.assistDebugLog) console.info(`[GrindJumpAssist] Let go of ${this.assistRail.name}: ${r.miss}`);
				this.assistDroppedRail = this.assistRail;
				this.assistRail = null;
				return;
			}
			plan = r.plan;
		} else {
			plan = this.tryAimAssist(position, velocity, gravity, stick, canLift, dt);
			if (!plan) return;
		}
		this.applyAssist(ch, plan, velocity.y, canLift, dt);
	}

	/** "The rail whose line the flight comes down nearest, among those the rider is going for that a gentle push reaches." */
	tryAimAssist(position, velocity, gravity, stick, canLift, dt) {
		let best = null;
		for (const rail of this.findAssistRails(position, velocity, gravity)) {
			// "Not a rail let go this jump, nor the one just left: the sweep won't take that one either."
			if (rail === this.assistDroppedRail || (rail === this.lastRail && this.lastRailCooldown > 0)) continue;
			const r = this.planAssist(rail, position, velocity, gravity, stick, canLift, false, dt);
			if (!r.ok) {
				this.noteAssistMiss(rail, r.miss, r.plan.miss);
				continue;
			}
			if (!best || r.plan.miss < best.miss) best = r.plan;
		}
		if (!best) return null;
		this.assistRail = best.rail;
		this.assistReachAtAim = best.reach;
		if (GRIND.assistDebugLog) {
			console.info(`[GrindJumpAssist] Aiming at ${best.rail.name}: ${best.miss.toFixed(2)} m to the side, down in ${best.time.toFixed(2)} s, by ${best.intent}, lift ${Math.max(0, best.liftSpeed - velocity.y).toFixed(2)} m/s`);
		}
		return best;
	}

	/**
	 * "Where the flight meets this rail, and the flat velocity change that puts the board over its line just before it
	 * comes down. Locked: the rail is already aimed at, so only steering away, falling past it, its end or a landing well
	 * beyond the aim's reach lets it go." Returns { ok, plan, miss } (miss: the reason, as Featherless's AssistMiss).
	 */
	planAssist(rail, position, velocity, gravity, stick, canLift, locked, dt) {
		const T = GRIND;
		const plan = { rail, time: 0, convergeTime: 0, correction: new THREE.Vector3(), miss: 0, liftSpeed: 0, reach: 0, intent: '', railPoint: new THREE.Vector3() };
		const no = (miss) => ({ ok: false, plan, miss });
		if (!rail || rail.length <= 1e-4) return no('NoRail');

		const flatVelocity = new THREE.Vector3(velocity.x, 0, velocity.z);
		if (!locked && flatVelocity.length() < T.assistMinSpeed) return no('TooSlow');

		// "The touchdown depends on the rail's height there, and that on where the touchdown is: a few rounds settle it."
		const railPoint = new THREE.Vector3(), tangent = new THREE.Vector3();
		rail.sample(rail.closestT(position), railPoint, tangent);
		plan.miss = flatDistance(railPoint, position);
		const clearance = locked ? 0 : ASSIST_CLEARANCE;
		const slack = locked ? ASSIST_KEEP_BELOW : 0;
		let railT = 0, time = 0, liftSpeed = 0;
		const landing = position.clone();
		for (let i = 0; i < ASSIST_SOLVE_ROUNDS; i++) {
			const height = railPoint.y + rail.surfaceOffset + ASSIST_CONTACT_MARGIN;
			const td = this.touchdownTime(position.y, velocity.y, height, gravity, clearance, slack, canLift);
			if (!td) return no(velocity.y <= 0 && position.y < height ? 'BelowRail' : 'TooHigh');
			({ time, liftSpeed } = td);
			landing.copy(position).addScaledVector(flatVelocity, time);
			landing.y = height;
			railT = rail.closestT(landing);
			rail.sample(railT, railPoint, tangent);
		}

		// "A unit tangent's flat length is the cosine of the rail's slope, and so is the facing of its top."
		const railDirection = new THREE.Vector3(tangent.x, 0, tangent.z);
		const level = railDirection.length();
		if (level < 0.01 || level < T.minTopNormalDot) return no('TooSteep');
		railDirection.divideScalar(level);

		// "Past an end, the nearest point is the end itself, off along the rail from the landing."
		if (Math.abs(new THREE.Vector3().subVectors(railPoint, landing).dot(railDirection)) > ASSIST_ALONG_TOLERANCE) return no('PastTheEnd');
		if (!rail.closed) {
			const [startT, endT] = rail.grindRange();
			const margin = T.assistEndMargin / Math.max(rail.length, 0.01);
			if (railT < startT + margin || railT > endT - margin) return no('NearTheEnd');
		}

		const alongSpeed = flatVelocity.dot(railDirection);
		if (!locked && foldedAngle(alongSpeed, acrossRail(flatVelocity, railDirection).length()) > T.assistMaxApproachAngle) return no('TooSquare');

		// "Across the rail: the gap from the board now, and the miss from where it would be at the converge time."
		const gapVector = acrossRail(new THREE.Vector3().subVectors(railPoint, position), railDirection);
		const gap = gapVector.length();
		const convergeTime = Math.max(time - ASSIST_CONVERGE_LEAD, dt);
		const missVector = acrossRail(new THREE.Vector3().subVectors(railPoint, position.clone().addScaledVector(flatVelocity, convergeTime)), railDirection);
		plan.miss = missVector.length();
		const onLine = gap <= ASSIST_ON_LINE_GAP;
		const towardRail = !onLine ? gapVector.clone().divideScalar(gap) : plan.miss > 1e-3 ? missVector.clone().divideScalar(plan.miss) : new THREE.Vector3();

		// "The stick says most; left alone, the heading decides. Leaving the rail always beats help."
		const stickAcross = stick.dot(towardRail);
		const heading = Math.atan2(flatVelocity.dot(towardRail), Math.abs(alongSpeed)) / DEG;
		if (stickAcross <= -T.assistStickThreshold && !(locked && onLine)) return no('SteeringAway');
		if (!locked && !onLine && heading <= -T.assistHeadingAngle) return no('HeadingAway');
		if (stickAcross >= T.assistStickThreshold) {
			plan.reach = T.assistReach;
			plan.intent = 'stick';
		} else if (heading >= T.assistHeadingAngle && plan.miss <= ASSIST_HEADING_COVER_SHARE * gap) {
			plan.reach = T.assistReach;
			plan.intent = 'heading';
		} else {
			plan.reach = T.assistNeutralReach;
			plan.intent = 'near miss';
		}
		if (locked) plan.reach = Math.max(plan.reach, this.assistReachAtAim * ASSIST_KEEP_REACH_SCALE);
		if (plan.miss > plan.reach) return no('TooFar');

		plan.correction.copy(missVector).divideScalar(convergeTime);
		if (!locked) {
			// "A new aim must be gentle: a late or big correction would read as a yank."
			if (time < ASSIST_MIN_AIM_TIME || 2 * plan.miss > T.assistAcceleration * ASSIST_AIM_PUSH_SHARE * convergeTime * convergeTime) return no('TooLate');
			// "The bent flight must still grind: a squarer one would cross the rail, which hops it."
			const bent = flatVelocity.clone().add(plan.correction);
			if (T.maxApproachAngle < 90 && foldedAngle(bent.dot(railDirection), acrossRail(bent, railDirection).length()) > T.maxApproachAngle - ASSIST_APPROACH_SAFETY) return no('WouldCross');
		}

		plan.time = time;
		plan.convergeTime = convergeTime;
		plan.liftSpeed = liftSpeed;
		plan.railPoint.copy(railPoint);
		return { ok: true, plan, miss: 'None' };
	}

	/**
	 * "Seconds until the chassis, at y and rising at upSpeed, is back down at height; 0 once there, down to slack below
	 * it. A rising jump must top out clearance above height. One short by at most Max Lift gets liftSpeed, the up speed
	 * that clears it." Null where Featherless's TryTouchdownTime returns false.
	 */
	touchdownTime(y, upSpeed, height, gravity, clearance, slack, canLift) {
		let speed = upSpeed, liftSpeed = 0;
		if (upSpeed > 0) {
			const shortfall = height + clearance - (y + (upSpeed * upSpeed) / (2 * gravity));
			if (shortfall > 0) {
				if (!canLift || shortfall > GRIND.assistMaxLift) return null;
				speed = Math.sqrt(2 * gravity * (height + clearance - y));
				liftSpeed = speed;
			}
		} else if (y < height) {
			return y >= height - slack ? { time: 0, liftSpeed: 0 } : null;
		}
		const discriminant = speed * speed - 2 * gravity * (height - y);
		if (discriminant < 0) return null;
		return { time: (speed + Math.sqrt(discriminant)) / gravity, liftSpeed };
	}

	/**
	 * "Rails near the flight: a box along the flat path, from Search Depth below the board to above the top of the jump."
	 * Unity's OverlapBoxNonAlloc on the detection mask is Rapier's intersectionsWithShape on the rail group.
	 */
	findAssistRails(position, velocity, gravity) {
		const B = this.board, T = GRIND, rails = [];
		const flat = new THREE.Vector3(velocity.x, 0, velocity.z);
		const speed = flat.length();
		if (speed < T.assistMinSpeed) return rails;
		const forward = flat.clone().divideScalar(speed);
		const upSpeed = Math.max(0, velocity.y);
		const top = position.y + (upSpeed * upSpeed) / (2 * gravity) + T.assistMaxLift + 0.5;
		const bottom = position.y - ASSIST_SEARCH_DEPTH;
		const airTime = (upSpeed + Math.sqrt(upSpeed * upSpeed + 2 * gravity * ASSIST_SEARCH_DEPTH)) / gravity;
		const halfWidth = Math.max(T.assistReach, T.assistNeutralReach) + T.deckHalfX + 0.5;
		const center = position.clone().addScaledVector(forward, 0.5 * speed * airTime);
		center.y = 0.5 * (top + bottom);
		const box = new B.RAPIER.Cuboid(halfWidth, 0.5 * (top - bottom), 0.5 * speed * airTime + halfWidth);
		const rot = lookRotation(forward, UP);
		B.world.intersectionsWithShape({ x: center.x, y: center.y, z: center.z }, { x: rot.x, y: rot.y, z: rot.z, w: rot.w }, box, (collider) => {
			const rail = B.railOf(collider);
			if (rail && !rails.includes(rail)) rails.push(rail);
			return true;
		}, B.RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, RAIL_QUERY_GROUPS, undefined, B.chassis.body);
		return rails;
	}

	/**
	 * "Lift while the jump still rises, and push sideways. Jump Assist Steering makes the drive treat the board as in the
	 * air from the next tick, so its grip doesn't cancel the push while the probes still reach the ground."
	 */
	applyAssist(ch, plan, upSpeed, canLift, dt) {
		const change = plan.correction.clone().clampLength(0, GRIND.assistAcceleration * dt);
		if (canLift && plan.liftSpeed > upSpeed) change.y = Math.min(plan.liftSpeed - upSpeed, ASSIST_LIFT_ACCELERATION * dt);
		if (change.lengthSq() > 1e-8) ch.addForce(change, 'velocityChange');
		this.board.state.jumpAssistSteering = true;
		this.assistIncoming = plan.time <= ASSIST_INCOMING_TIME;
	}

	/** "A grind began: the jump is over, assisted if it is on the rail the flight was bent onto." */
	onJumpAssistGrindStarted(rail) {
		if (this.assistRail && GRIND.assistDebugLog) console.info(`[GrindJumpAssist] Grinding ${rail.name}, ${rail === this.assistRail ? 'assisted' : 'not the rail aimed at'}`);
		this.resetJumpAssist();
	}

	/** "The jump ended without a grind: logs what happened near a rail, then forgets the jump." */
	endAssistJump() {
		if (!this.assistJump) return;
		if (GRIND.assistDebugLog) {
			if (this.assistRail) console.info(`[GrindJumpAssist] Aimed at ${this.assistRail.name}, but the jump ended off it`);
			else if (this.assistMissRail) console.info(`[GrindJumpAssist] No help onto ${this.assistMissRail.name}: ${this.assistMissReason} (${this.assistMissDistance.toFixed(2)} m)`);
		}
		this.resetJumpAssist();
	}

	resetJumpAssist() {
		this.assistJump = false;
		this.assistRail = null;
		this.assistDroppedRail = null;
		this.assistIncoming = false;
		this.assistMissRail = null;
		this.board.state.jumpAssistSteering = false;
	}

	/** "For the log: keeps the nearest rail that got no help this jump, with the first telling reason." */
	noteAssistMiss(rail, reason, distance) {
		if (!GRIND.assistDebugLog) return;
		if (this.assistMissRail && this.assistMissRail !== rail && distance >= this.assistMissDistance) return;
		if (this.assistMissRail === rail && missRank(reason) <= missRank(this.assistMissReason)) return;
		this.assistMissRail = rail;
		this.assistMissReason = reason;
		this.assistMissDistance = distance;
	}
}
