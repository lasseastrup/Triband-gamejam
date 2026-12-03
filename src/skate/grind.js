// Grinding: Featherless's ActorVehicleGrindModule. "A box swept down under the board finds a Rail, then the chassis
// slides along its spline until the rider jumps off, the rail ends or a sharp bend throws them off." The style (50-50,
// 5-0, nosegrind, crooked, smith, noseslide, tailslide, boardslide) is the one whose pose is nearest the board's at
// entry: its angle to the rail plus where along the deck the rail runs. Hold the action button to charge a jump off,
// the stick aims it. While grinding the drive and the pump are off and the board ignores the rail it is on.
import * as THREE from 'three';
import { RAIL_QUERY_GROUPS, shapeCast } from './chassis.js';
import { GRIND } from './tuning.js';
import { angle, signedAngle, UP } from './drive.js';

const JUMP_STICK_GRACE = 0.15;
const BACK_STICK_DEAD_ANGLE = 30;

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
	}

	get chargePosed() {
		return this.jumpCharging || this.chargeReleased;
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
			this.tryDetectRail();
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
			S.grindIncoming = incoming;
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
		const scores = GRIND_STYLES.map((s) => this.poseDistance(s, boardYaw, contact).score);
		const nearest = Math.min(...scores);
		let picked = null, candidates = 0;
		GRIND_STYLES.forEach((s, i) => {
			if (scores[i] > nearest + GRIND.pickTolerance) return;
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
				let min = -Infinity, max = Infinity;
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
}
