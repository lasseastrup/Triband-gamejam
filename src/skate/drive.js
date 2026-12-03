// The skate drive: Featherless's ActorVehicleSkateDriveModule, ported function by function (comments in quotes are the
// original's). A hovering, self-righting chassis: one spring probe per wheel pair corner, a hard floor against
// clipping, a pitch+roll upright PD toward the ground's normal, braking and coasting along the heading (pushes come from
// the pump), carve steering, lateral grip, ramp momentum, a transition pump up pipes, air spin, the landing resolve onto
// regular or fakie, the low-speed heading assist, wall glances and the tuck while charging an ollie. It publishes what
// it measured on board.state for the pump, ollie, vert pop, grind, rider, camera and sounds, as the original does on
// ActorVehicleData.
//
// Handedness: three.js is right-handed and Unity left-handed. Every formula is the original's, so the simulation is the
// mirror image of Featherless's and behaves the same; only the raw stick's x (air spin) changes sign.
import * as THREE from 'three';
import { raycast, shapeCast } from './chassis.js';
import { DRIVE, TRICKS } from './tuning.js';

export const GRAVITY = 9.81;
const UP = new THREE.Vector3(0, 1, 0);
const DEG = Math.PI / 180;
const clamp01 = (v) => Math.min(1, Math.max(0, v));
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const lerp = (a, b, t) => a + (b - a) * t;
const angle = (a, b) => {
	const d = a.length() * b.length();
	return d < 1e-9 ? 0 : Math.acos(clamp(a.dot(b) / d, -1, 1)) / DEG;
};
const signedAngle = (from, to, axis) => {
	const a = angle(from, to);
	const c = new THREE.Vector3().crossVectors(from, to);
	return c.dot(axis) < 0 ? -a : a;
};
const projectOnPlane = (v, n, out = new THREE.Vector3()) => out.copy(v).addScaledVector(n, -v.dot(n) / Math.max(1e-9, n.lengthSq()));
const slerpVec = (a, b, t) => {
	// Vector3.Slerp for directions (unit-ish vectors), as Unity does: rotate a toward b by t of the angle between.
	const la = a.length(), lb = b.length();
	if (la < 1e-9 || lb < 1e-9) return a.clone().lerp(b, t);
	const na = a.clone().divideScalar(la), nb = b.clone().divideScalar(lb);
	const dot = clamp(na.dot(nb), -1, 1);
	const theta = Math.acos(dot) * t;
	let rel = nb.clone().addScaledVector(na, -dot);
	if (rel.lengthSq() < 1e-12) rel = new THREE.Vector3(1, 0, 0).cross(na).lengthSq() > 1e-6 ? new THREE.Vector3(1, 0, 0).cross(na) : new THREE.Vector3(0, 0, 1).cross(na);
	rel.normalize();
	return na.multiplyScalar(Math.cos(theta)).addScaledVector(rel, Math.sin(theta)).multiplyScalar(lerp(la, lb, t));
};
const rotateTowards = (from, to, maxRad) => {
	const a = angle(from, to) * DEG;
	if (a <= maxRad || a < 1e-6) return to.clone().normalize();
	return slerpVec(from.clone().normalize(), to.clone().normalize(), maxRad / a).normalize();
};

// "Rolling-drag fade band (deg of surface tilt): full drag at/below the start angle, zero at/above the end."
const DRAG_FADE_START = 20, DRAG_FADE_END = 45;
const MAX_CONTROL_NORMAL_JUMP = 30;
const STEADY_TICKS_FOR_CORRECTIONS = 3;
const ROLL_SPLIT_ANGLE = 40;
const MINORITY_SURFACE_ANGLE = 45;
const LOADED_BACKER_SHARE = 0.15;
const UNLOADED_TICKS_FOR_AIR_GRAVITY = 2;
const STEEP_RIDE_CONTACT_TOLERANCE = 0.1;
const LANDING_STOP_MIN_SPEED = 0.5;
const TOUCHDOWN_PROBE_DISTANCE = 12;
const WALL_GLANCE_MIN_SPEED = 1;
const WALL_ALIGN_MAX_DURATION = 0.75;
const ASSIST_INPUT_DEADZONE = 0.2;

export class SkateDrive {
	constructor(board) {
		this.board = board;
		this.active = true;
		this.alignTargetUp = new THREE.Vector3(0, 1, 0);
		this.unloadedTicks = 0;
		this.hover = board.state.probes.map(() => ({ active: false, minority: false, compression: 0, direction: new THREE.Vector3(), point: new THREE.Vector3() }));
		this.tuckAmount = 0;
		this.stanceSign = 1;
		this.currentLeanAngle = 0;
		this.previousForwardSpeed = 0;
		this.forwardSpeedInitialized = false;
		this.wasControlGrounded = false;
		this.airborneTime = 0;
		this.resolving = false;
		this.resolveToFakie = false;
		this.resolveElapsed = 0;
		this.rideSurfaceTopY = 0;
		this.hasRideSurfaceTop = false;
		this.previousControlNormal = new THREE.Vector3(0, 1, 0);
		this.hasPreviousControlNormal = false;
		this.assistWeight = 0;
		this.assistGripScale = 1;
		this.assistFlipCooldown = 0;
		this.steadyTiltedTicks = 0;
		this.lastSupportNormal = new THREE.Vector3(0, 1, 0);
		this.creaseSplit = false;
		this.totalSupportLoad = 0;
		this.closestProbeDistance = Infinity;
		this.pendingWallNormal = new THREE.Vector3();
		this.wallTouchPending = false;
		this.wallTouched = false;
		this.wallNormal = new THREE.Vector3();
		this.wallAligning = false;
		this.wallAlignElapsed = 0;
		this.wallHugging = false;
		this.brakeIntensityTarget = 0;
	}

	/** "The grind turns this module off on a rail: clear the brake pose and the tuck." */
	setActive(on) {
		if (this.active === on) return;
		this.active = on;
		if (!on) {
			this.brakeIntensityTarget = 0;
			this.tuckAmount = 0;
			this.unloadedTicks = 0;
			this.board.state.isTucked = false;
			this.wallAligning = this.wallHugging = this.wallTouchPending = false;
			this.pendingWallNormal.set(0, 0, 0);
		}
	}

	fixedStep(dt) {
		if (!this.active || dt <= 0) return;
		const B = this.board, ch = B.chassis, S = B.state, I = B.input, T = DRIVE;
		if (this.assistFlipCooldown > 0) this.assistFlipCooldown -= dt;
		this.updateWallContact();

		const velocity = ch.linearVelocity.clone();
		// "Yaw frame: heading flattened to horizontal — a stable measurement frame while pitching/banking."
		const yawForward = new THREE.Vector3(ch.forward.x, 0, ch.forward.z);
		if (yawForward.lengthSq() < 1e-4) yawForward.set(0, 0, 1);
		else yawForward.normalize();
		const yawRight = new THREE.Vector3().crossVectors(UP, yawForward);
		const hasDriver = I.hasDriver;
		const forwardSpeed = velocity.dot(yawForward);
		const lateralSpeed = velocity.dot(yawRight);

		// "Stance (fakie): travel sign along the heading axis, with a hysteresis deadband."
		if (T.allowFakie) {
			if (forwardSpeed > T.fakieFlipSpeed) this.stanceSign = 1;
			else if (forwardSpeed < -T.fakieFlipSpeed) this.stanceSign = -1;
		} else this.stanceSign = 1;
		let travelAxis = this.stanceSign >= 0 ? yawForward.clone() : yawForward.clone().negate();

		// Camera-relative: the stick points where to go; throttle along travel, steer toward travel-right.
		let throttle = 0, steer = 0;
		if (hasDriver) {
			const camInput = this.cameraStick(travelAxis);
			const travelRight = new THREE.Vector3().crossVectors(UP, travelAxis);
			throttle = clamp(camInput.dot(travelAxis), -1, 1);
			steer = clamp(camInput.dot(travelRight), -1, 1);
		}

		const hover = this.applyHover(forwardSpeed, lateralSpeed, dt);
		const grounded = hover.grounded;
		let groundNormal = hover.groundNormal;
		const groundedCount = hover.groundedCount;

		// "Control normal source: a center ray (one real surface point, never the phantom average at a lip)."
		let atEdge = false;
		if (T.centerControlNormal) {
			if (grounded) {
				const centerNormal = this.trySampleCenterNormal();
				if (centerNormal) {
					if (T.loadWeightedNormal && this.creaseSplit) {
						if (angle(centerNormal, groundNormal) <= 35) groundNormal = centerNormal;
					} else {
						const corroborated = T.loadWeightedNormal ? this.anyLoadedProbeAgrees(centerNormal, 35) : this.anyProbeAgrees(centerNormal, 35);
						atEdge = T.centerNormalEdgeGuard && !corroborated;
						if (!atEdge) groundNormal = centerNormal;
					}
				}
			}
		} else atEdge = this.probesStraddleEdge(35);

		// "Edge guard test 2 — persistence: corrections also require the normal tilted AND stable for a few ticks."
		if (T.centerNormalEdgeGuard && grounded) {
			const tilt = angle(groundNormal, UP);
			const jumped = this.hasPreviousControlNormal && angle(this.previousControlNormal, groundNormal) > MAX_CONTROL_NORMAL_JUMP;
			if (jumped || tilt < T.slopeMomentumMinAngle) this.steadyTiltedTicks = 0;
			else this.steadyTiltedTicks++;
			if (this.steadyTiltedTicks < STEADY_TICKS_FOR_CORRECTIONS) atEdge = true;
			this.previousControlNormal.copy(groundNormal);
			this.hasPreviousControlNormal = true;
		}

		S.groundNormal.copy(groundNormal);
		S.climbPushScale = this.climbPushScale(grounded, groundNormal);
		if (T.steepRideCountsAsLoaded && grounded && !S.suspensionLoaded && this.isHeldToSteepSurface(groundNormal)) S.suspensionLoaded = true;

		const ballistic = S.ballisticLaunchActive;
		if (!ballistic && !atEdge) {
			this.applySlopeMomentum(grounded, groundNormal);
			this.applySurfaceStick(grounded, groundNormal);
			this.applyTransitionPump(grounded, groundNormal, throttle);
		}

		// "A jump off a rail is air from the start: the probes still reach the rail, and grip would cancel a sideways jump."
		// FEATHERLESS 2026-11-27: "So is an ollie the grind's jump assist is steering onto a rail" (OnFixedUpdate): while
		// the probes still reach the ground, grip would eat the assist's sideways push.
		const controlGrounded = grounded && !ballistic && !S.grindJumpActive && !S.jumpAssistSteering;
		const authority = controlGrounded ? 1 : T.airControl;

		// "Holding the ollie charge on the ground is the tuck. Handling eases in; pumping stops at once."
		const tucked = T.tuckWhileCharging && hasDriver && controlGrounded && S.ollieCharging;
		this.tuckAmount = lerp(this.tuckAmount, tucked ? 1 : 0, 1 - Math.exp(-T.tuckBlendRate * dt));
		S.isTucked = tucked;
		this.applyTuckDownhillBoost(controlGrounded, groundNormal);

		this.applyAirGravity(ballistic);
		S.timeToTouchdown = this.estimateTimeToTouchdown();

		this.updateLandingResolve(controlGrounded, velocity, groundNormal, dt);
		this.updateWallGlance(controlGrounded, travelAxis, velocity);
		({ travelAxis, throttle, steer } = this.applyLowSpeedHeadingAssist(controlGrounded, travelAxis, forwardSpeed, throttle, steer));

		// Flip-trick input (new, for the stick motions before the pop): while the ollie charges, the stick is drawing a
		// trick, so it steers less and never brakes.
		let trickInput = false;
		if (S.ollieCharging && TRICKS.flipTricks) {
			trickInput = true;
			steer *= TRICKS.chargeSteerScale;
			if (TRICKS.chargeNoBrake && throttle * forwardSpeed * this.stanceSign < 0) throttle = 0;
		}

		const airAngularOnly = !controlGrounded && T.maintainAirSpin;
		// "Air spin from the raw stick" (hold left = spin left): its x changes sign in three.js's handedness.
		if (airAngularOnly && hasDriver) steer = clamp(-I.absoluteInput.x, -1, 1);
		if (!airAngularOnly && !this.resolving) this.applyThrottle(travelAxis, throttle, steer, this.stanceSign * forwardSpeed, authority, controlGrounded, tucked);
		else this.brakeIntensityTarget = 0;

		// "Grip: cancel sideways velocity at the CoM (no tip torque) so the skates carve instead of sliding."
		if (T.grip > 0 && controlGrounded && !this.resolving && !this.wallAligning && Math.abs(lateralSpeed) > 0.001) {
			ch.addForce(yawRight.clone().multiplyScalar(-lateralSpeed * T.grip * this.assistGripScale), 'acceleration');
		}

		if (this.resolving) this.applyResolveYaw(velocity, groundNormal, dt);
		else if (this.wallAligning) this.applyWallAlignYaw(travelAxis, dt);
		else this.applySteering(steer, forwardSpeed, authority, controlGrounded);
		this.applyUpright(forwardSpeed, grounded, groundNormal, dt);

		// Publish (PublishCarData).
		S.yawForward.copy(yawForward);
		S.yawRight.copy(yawRight);
		S.stanceSign = this.stanceSign;
		S.travelForward.copy(this.stanceSign >= 0 ? yawForward : yawForward.clone().negate());
		S.isFakie = this.stanceSign < 0;
		S.isReverting = this.resolving;
		S.forwardSpeed = forwardSpeed;
		S.lateralSpeed = lateralSpeed;
		S.longitudinalAcceleration = this.forwardSpeedInitialized ? (forwardSpeed - this.previousForwardSpeed) / Math.max(1e-4, dt) : 0;
		this.previousForwardSpeed = forwardSpeed;
		this.forwardSpeedInitialized = true;
		S.topSpeed = T.topSpeed;
		S.throttle = throttle;
		S.steer = steer;
		S.groundedProbeCount = groundedCount;
		S.anyProbeGrounded = S.isGrounded = groundedCount > 0;
		S.brakeIntensityTarget = this.brakeIntensityTarget;
		S.trickInput = trickInput;

		this.applyBodySweepBackstop(dt);
	}

	// ---- Hover -------------------------------------------------------------------------------------------------------

	/** "One downward spring probe per skate. Only pushes up, never pulls down, so the skates can leave the ground." */
	applyHover(forwardSpeed, lateralSpeed, dt) {
		const B = this.board, ch = B.chassis, S = B.state, T = DRIVE;
		let groundedCount = 0;
		this.closestProbeDistance = Infinity;
		const normalSum = new THREE.Vector3();
		let anyLoaded = false;
		const rayLength = T.castStartHeight + T.rideHeight + T.groundSnap;
		const probeUp = this.probeUp();
		const probeDown = probeUp.clone().negate();
		let deepestPredicted = Infinity;
		const deepestNormal = new THREE.Vector3(0, 1, 0);
		let rideSurfaceTop = -Infinity;
		let surfaceCollider = null;
		let maxCompression = -Infinity;
		let reachesRideHeight = false;
		const states = S.probes;
		for (let i = 0; i < states.length; i++) {
			const state = states[i];
			const h = this.hover[i];
			h.active = false;
			const anchorPos = ch.toWorld(state.anchorLocal, state.anchorWorld);
			const rayOrigin = anchorPos.clone().addScaledVector(probeUp, T.castStartHeight);
			const pointVel = ch.getPointVelocity(anchorPos);
			// "Layer A: extend the probe by this tick's travel INTO the surface so a fast descent can't tunnel past."
			let castLength = rayLength;
			if (T.hardFloor) castLength += Math.max(0, -pointVel.dot(probeUp)) * dt;
			let hit = raycast(B.RAPIER, B.world, rayOrigin, probeDown, castLength, { excludeBody: ch.body });
			if (hit && hit.distance <= 0) hit = null;
			if (hit) {
				const groundDistance = hit.distance - T.castStartHeight;
				this.closestProbeDistance = Math.min(this.closestProbeDistance, groundDistance);
				// "Bottom-out clamp: compression never exceeds the ride height."
				const compression = Math.min(T.rideHeight - groundDistance, T.rideHeight);
				const inContact = !T.contactOnlySprings || compression > 0;
				maxCompression = Math.max(maxCompression, compression);
				if (compression - pointVel.dot(probeUp) * dt > 0) reachesRideHeight = true;
				const active = inContact && !S.ballisticLaunchActive;
				const appliedForce = active ? this.hoverForce(compression, pointVel, probeUp) : 0;
				// "Minority contact (a curb face the board presses against): push along ITS OWN normal."
				const minority = T.loadWeightedNormal && angle(hit.normal, this.lastSupportNormal) > MINORITY_SURFACE_ANGLE;
				h.active = active;
				h.minority = minority;
				h.compression = compression;
				h.direction.copy(minority ? hit.normal : probeUp);
				h.point.copy(anchorPos);
				if (T.hardFloor) {
					const predicted = groundDistance + pointVel.dot(probeUp) * dt;
					if (predicted < deepestPredicted) {
						deepestPredicted = predicted;
						deepestNormal.copy(hit.normal);
					}
				}
				state.isGrounded = true;
				state.currentLength = groundDistance;
				state.contactPoint.copy(hit.point);
				state.contactNormal.copy(hit.normal);
				state.appliedSpringForce = appliedForce;
				state.collider = hit.collider;
				normalSum.add(hit.normal);
				const surf = B.surfaceOf(hit.collider);
				// PLANET: a surface may give its top per point (a bowl on a planet: the lip the board heads for).
				if (surf) rideSurfaceTop = Math.max(rideSurfaceTop, surf.topYAt ? surf.topYAt(hit.point) : surf.topY);
				if (groundedCount === 0) surfaceCollider = hit.collider;
				groundedCount++;
			} else {
				state.isGrounded = false;
				state.currentLength = T.rideHeight;
				state.contactNormal.set(0, 1, 0);
				state.appliedSpringForce = 0;
				state.collider = null;
			}
		}

		let groundNormal = new THREE.Vector3(0, 1, 0);
		if (groundedCount > 0) {
			if (T.loadWeightedNormal) groundNormal = this.resolveSupportNormal(states);
			else if (normalSum.lengthSq() > 1e-4) groundNormal = normalSum.normalize();
		}

		// "Contact-only landing: after real air, a board reaching ride height stops there, like wheels hitting the
		// ground. Not on slopes: ramp momentum turns the fall into speed along the surface there."
		let landingStopped = false;
		if (T.contactOnlySprings && reachesRideHeight && this.unloadedTicks >= UNLOADED_TICKS_FOR_AIR_GRAVITY && !S.ballisticLaunchActive && angle(groundNormal, UP) < T.slopeMomentumMinAngle) {
			const velocity = ch.linearVelocity;
			const into = velocity.dot(probeUp);
			const target = maxCompression >= 0 ? 0 : maxCompression / dt;
			if (into < -LANDING_STOP_MIN_SPEED && into < target) {
				ch.setLinearVelocity(velocity.clone().addScaledVector(probeUp, target - into));
				landingStopped = true;
			}
		}

		// "Layer B — hard non-penetration."
		let floorFired = false;
		if (T.hardFloor && !landingStopped && groundedCount > 0 && !S.ballisticLaunchActive && deepestPredicted < T.penetrationSkin) {
			floorFired = true;
			const velocity = ch.linearVelocity.clone();
			const into = velocity.dot(deepestNormal);
			if (into < 0) velocity.addScaledVector(deepestNormal, -(1 + T.restitution) * into);
			if (!T.loadWeightedNormal || angle(deepestNormal, groundNormal) <= 35) {
				const pushOut = Math.min((T.baumgarte / dt) * (T.penetrationSkin - deepestPredicted), T.maxDepenetrationSpeed);
				if (pushOut > 0) velocity.addScaledVector(deepestNormal, pushOut);
			}
			ch.setLinearVelocity(velocity);
		}

		// "Hover forces go on last ... the dampers are recomputed from what is left."
		const yawFreeSprings = T.surfaceRelativeProbe && T.probeAlongUprightTarget;
		const com = ch.worldCenterOfMass.clone();
		const springForce = new THREE.Vector3();
		const springTorque = new THREE.Vector3();
		for (let i = 0; i < states.length; i++) {
			const h = this.hover[i];
			if (!h.active) continue;
			let force = states[i].appliedSpringForce;
			if (floorFired || landingStopped) {
				force = this.hoverForce(h.compression, ch.getPointVelocity(h.point), probeUp);
				states[i].appliedSpringForce = force;
			}
			if (force <= 0) continue;
			anyLoaded = true;
			const forceVector = h.direction.clone().multiplyScalar(force);
			if (!yawFreeSprings || h.minority) {
				ch.addForceAtPosition(forceVector, h.point);
				continue;
			}
			springForce.add(forceVector);
			springTorque.add(new THREE.Vector3().subVectors(h.point, com).cross(forceVector));
		}
		if (yawFreeSprings) {
			ch.addForce(springForce, 'force');
			ch.addTorque(projectOnPlane(springTorque, ch.up), 'force');
		}

		this.hasRideSurfaceTop = rideSurfaceTop > -Infinity;
		if (this.hasRideSurfaceTop) this.rideSurfaceTopY = rideSurfaceTop;
		S.currentTransition = groundedCount > 0 ? B.surfaceOf(surfaceCollider)?.transition ?? null : null;
		S.suspensionLoaded = anyLoaded;
		return { grounded: groundedCount > 0, groundNormal, groundedCount };
	}

	hoverForce(compression, pointVelocity, probeUp) {
		return Math.max(0, DRIVE.hoverSpring * compression - DRIVE.hoverDamper * pointVelocity.dot(probeUp));
	}

	probeUp() {
		if (!DRIVE.surfaceRelativeProbe) return UP.clone();
		return DRIVE.probeAlongUprightTarget ? this.alignTargetUp.clone() : this.board.chassis.up.clone();
	}

	canRideSteep(tiltDeg) {
		return !DRIVE.unmarkedSurfaceLimits || this.board.state.currentTransition !== null || tiltDeg <= DRIVE.maxClimbAngle;
	}

	isHeldToSteepSurface(groundNormal) {
		if (this.board.state.ballisticLaunchActive || this.closestProbeDistance > DRIVE.rideHeight + STEEP_RIDE_CONTACT_TOLERANCE) return false;
		const tilt = angle(groundNormal, UP);
		return tilt >= DRIVE.slopeMomentumMinAngle && this.canRideSteep(tilt);
	}

	climbPushScale(grounded, groundNormal) {
		const T = DRIVE;
		if (!T.unmarkedSurfaceLimits || !grounded || this.board.state.currentTransition !== null) return 1;
		const tilt = angle(groundNormal, UP);
		if (tilt <= T.climbFadeStartAngle) return 1;
		return 1 - clamp01((tilt - T.climbFadeStartAngle) / Math.max(0.01, T.maxClimbAngle - T.climbFadeStartAngle));
	}

	/** "Extra gravity in the air. Spring load, not the probes' grounded flag, decides, so even small hops count." */
	applyAirGravity(ballistic) {
		const S = this.board.state, T = DRIVE;
		S.airGravityScale = T.airGravityScale;
		if (S.suspensionLoaded && !ballistic) {
			this.unloadedTicks = 0;
			return;
		}
		this.unloadedTicks++;
		if (T.airGravityScale <= 1 || (!ballistic && this.unloadedTicks < UNLOADED_TICKS_FOR_AIR_GRAVITY)) return;
		if (ballistic && S.ballisticPlainGravity) return;
		this.board.chassis.addForce(new THREE.Vector3(0, -GRAVITY * (T.airGravityScale - 1), 0), 'acceleration');
	}

	/** "Seconds until the probes reach ride height under air gravity, from one ray straight down below the anchors." */
	estimateTimeToTouchdown() {
		const B = this.board, S = B.state, T = DRIVE;
		if (S.suspensionLoaded) return 0;
		const center = this.anchorCenter();
		const origin = center.clone().add(new THREE.Vector3(0, T.castStartHeight, 0));
		const hit = raycast(B.RAPIER, B.world, origin, new THREE.Vector3(0, -1, 0), T.castStartHeight + TOUCHDOWN_PROBE_DISTANCE, { excludeBody: B.chassis.body });
		if (!hit) return Infinity;
		const height = hit.distance - T.castStartHeight - T.rideHeight;
		if (height <= 0) return 0;
		const gravityScale = S.ballisticLaunchActive && S.ballisticPlainGravity ? 1 : Math.max(1, T.airGravityScale);
		const g = GRAVITY * gravityScale;
		const downSpeed = -B.chassis.linearVelocity.y;
		return (-downSpeed + Math.sqrt(Math.max(0, downSpeed * downSpeed + 2 * g * height))) / g;
	}

	anchorCenter() {
		const c = new THREE.Vector3();
		const probes = this.board.state.probes;
		for (const p of probes) c.add(this.board.chassis.toWorld(p.anchorLocal, new THREE.Vector3()));
		return c.divideScalar(probes.length);
	}

	applyTuckDownhillBoost(controlGrounded, groundNormal) {
		const T = DRIVE, ch = this.board.chassis;
		if (T.tuckDownhillBoost <= 0 || this.tuckAmount <= 0.001 || !controlGrounded) return;
		const travel = projectOnPlane(ch.linearVelocity, groundNormal);
		const speed = travel.length();
		if (speed < 0.05) return;
		travel.divideScalar(speed);
		const slopePull = -GRAVITY * travel.y; // "> 0 only while rolling downhill"
		if (slopePull <= 0) return;
		ch.addForce(travel.multiplyScalar(slopePull * T.tuckDownhillBoost * this.tuckAmount), 'acceleration');
	}

	/** "Layer E — whole-body backstop: sweep the chassis along this tick's travel; cancel the into-surface velocity." */
	applyBodySweepBackstop(dt) {
		const B = this.board, ch = B.chassis, T = DRIVE;
		if (!T.hardFloor || !T.bodySweepBackstop || B.state.ballisticLaunchActive) return;
		const velocity = ch.linearVelocity;
		const speed = velocity.length();
		const travel = speed * dt;
		if (travel < 1e-4) return;
		const dir = velocity.clone().divideScalar(speed);
		const deckPos = ch.toWorld(ch.deckCenter, new THREE.Vector3());
		const hit = shapeCast(B.RAPIER, B.world, ch.deckShape, deckPos, ch.rotation, dir, travel, { excludeBody: ch.body });
		if (!hit || hit.distance <= 0) return;
		this.noteWallContact(hit.normal, hit.point, hit.collider);
		const into = velocity.dot(hit.normal);
		if (into < 0) {
			const going = velocity.clone(); // PLANET: the velocity going in, for the impact event below
			ch.setLinearVelocity(velocity.clone().addScaledVector(hit.normal, -into));
			// FEATHERLESS 2026-11-06: "_carData.NotifyBodyBlocked(-into, hit.point, hit.normal)" (ApplyBodySweepBackstop):
			// the backstop stops the board short of the wall, so the impact sound needs the speed it took away.
			// PLANET: and the velocity going in (board.js decides from it whether a rail's top was a hit or a landing).
			B.events.push({ type: 'impact', speed: -into, point: hit.point.clone(), normal: hit.normal.clone(), velocity: going });
		}
	}

	// ---- Ramps -------------------------------------------------------------------------------------------------------

	/** "Momentum-preserving slopes: redirect velocity heading into a tilted surface back along the surface." */
	applySlopeMomentum(grounded, groundNormal) {
		const T = DRIVE, ch = this.board.chassis;
		if (T.slopeMomentumRetention <= 0 || !grounded || groundNormal.lengthSq() < 1e-6) return;
		const normal = groundNormal.clone().normalize();
		const tilt = angle(normal, UP);
		if (tilt < T.slopeMomentumMinAngle || !this.canRideSteep(tilt)) return;
		const velocity = ch.linearVelocity;
		const speed = velocity.length();
		if (speed < 0.05) return;
		const into = velocity.dot(normal);
		if (into >= 0) return;
		const tangential = velocity.clone().addScaledVector(normal, -into);
		const tangentialSpeed = tangential.length();
		if (tangentialSpeed < 0.001) return;
		const preserved = lerp(tangentialSpeed, speed, T.slopeMomentumRetention);
		ch.setLinearVelocity(tangential.multiplyScalar(preserved / tangentialSpeed));
	}

	/** "Surface-stick / anti-eject: on a steep surface, remove away-from-surface velocity." */
	applySurfaceStick(grounded, groundNormal) {
		const T = DRIVE, ch = this.board.chassis;
		if (T.surfaceStick <= 0 || !grounded || groundNormal.lengthSq() < 1e-6) return;
		const normal = groundNormal.clone().normalize();
		const tilt = angle(normal, UP);
		if (tilt < T.surfaceStickMinAngle || !this.canRideSteep(tilt)) return;
		const velocity = ch.linearVelocity;
		const away = velocity.dot(normal);
		if (away <= 0) return;
		ch.setLinearVelocity(velocity.clone().addScaledVector(normal, -away * T.surfaceStick));
	}

	/** "Transition pump: inject energy along travel until the board can just clear the lip plus a margin." */
	applyTransitionPump(grounded, groundNormal, throttle) {
		const T = DRIVE, ch = this.board.chassis, S = this.board.state;
		if (!T.transitionPump || !grounded || T.pumpAccel <= 0 || !this.hasRideSurfaceTop) return;
		const pumpScale = T.transitionPumpNeedsInput ? clamp01(throttle) : 1;
		if (pumpScale <= 0) return;
		if (T.unmarkedSurfaceLimits && S.currentTransition === null) return;
		if (angle(groundNormal, UP) < T.pumpMinAngle) return;
		const velocity = ch.linearVelocity;
		const speed = velocity.length();
		if (speed < T.pumpMinSpeed || speed >= T.pumpMaxSpeed) return;
		const energyHeight = ch.position.y + (speed * speed) / (2 * GRAVITY);
		if (energyHeight >= this.rideSurfaceTopY + T.pumpApexMargin) return;
		const tangential = projectOnPlane(velocity, groundNormal);
		if (tangential.lengthSq() < 1e-6) return;
		ch.addForce(tangential.normalize().multiplyScalar(T.pumpAccel * pumpScale), 'acceleration');
	}

	// ---- Control normal ----------------------------------------------------------------------------------------------

	/** "Load-weighted control normal: left/right pair disagreement = two distinct surfaces — stand on the more upright." */
	resolveSupportNormal(states) {
		const ch = this.board.chassis;
		this.creaseSplit = false;
		const chassisRight = ch.right;
		const center = ch.worldCenterOfMass.clone();
		this.totalSupportLoad = 0;
		for (const s of states) if (s.isGrounded) this.totalSupportLoad += s.appliedSpringForce;
		const useLoads = this.totalSupportLoad > 0.01;
		const totalSum = new THREE.Vector3(), leftSum = new THREE.Vector3(), rightSum = new THREE.Vector3();
		let leftWeight = 0, rightWeight = 0;
		for (const s of states) {
			if (!s.isGrounded) continue;
			const weight = useLoads ? s.appliedSpringForce : 1;
			if (weight <= 0) continue;
			const weighted = s.contactNormal.clone().multiplyScalar(weight);
			totalSum.add(weighted);
			if (new THREE.Vector3().subVectors(s.anchorWorld, center).dot(chassisRight) >= 0) {
				rightSum.add(weighted);
				rightWeight += weight;
			} else {
				leftSum.add(weighted);
				leftWeight += weight;
			}
		}
		if (totalSum.lengthSq() < 1e-4) return this.lastSupportNormal.clone();
		let normal = totalSum.normalize();
		if (leftWeight > 0 && rightWeight > 0) {
			const l = leftSum.normalize(), r = rightSum.normalize();
			if (angle(l, r) > ROLL_SPLIT_ANGLE) {
				this.creaseSplit = true;
				normal = l.y >= r.y ? l : r;
			}
		}
		this.lastSupportNormal.copy(normal);
		return normal.clone();
	}

	anyLoadedProbeAgrees(normal, tol) {
		const minLoad = this.totalSupportLoad > 0.01 ? this.totalSupportLoad * LOADED_BACKER_SHARE : 0;
		return this.board.state.probes.some((s) => s.isGrounded && s.appliedSpringForce >= minLoad && angle(s.contactNormal, normal) <= tol);
	}

	anyProbeAgrees(normal, tol) {
		return this.board.state.probes.some((s) => s.isGrounded && angle(s.contactNormal, normal) <= tol);
	}

	probesStraddleEdge(threshold) {
		let ref = null;
		for (const s of this.board.state.probes) {
			if (!s.isGrounded) continue;
			if (!ref) ref = s.contactNormal;
			else if (angle(ref, s.contactNormal) > threshold) return true;
		}
		return false;
	}

	/** "Sample the control normal from a single thin ray down the board's center." */
	trySampleCenterNormal() {
		const B = this.board, T = DRIVE;
		const center = this.anchorCenter();
		const probeUp = this.probeUp();
		const origin = center.addScaledVector(probeUp, T.castStartHeight);
		const hit = raycast(B.RAPIER, B.world, origin, probeUp.clone().negate(), T.castStartHeight + T.rideHeight + T.groundSnap, { excludeBody: B.chassis.body });
		return hit ? hit.normal.clone() : null;
	}

	// ---- Throttle, brake, drag ---------------------------------------------------------------------------------------

	applyThrottle(yawForward, throttle, steer, forwardSpeed, authority, controlGrounded, tucked) {
		const T = DRIVE, ch = this.board.chassis;
		const coasting = Math.abs(throttle) < 0.01 || (tucked && throttle > 0);
		if (controlGrounded && (coasting || T.continuousThrottleFallback)) this.applyOverspeedDrag(yawForward, forwardSpeed);
		if (coasting) {
			this.brakeIntensityTarget = 0;
			this.applyRollingDrag(yawForward, steer, forwardSpeed, authority);
			return;
		}
		// "Opposite to travel while still rolling → brake to a stop before any reverse builds."
		if (throttle * forwardSpeed < 0 && Math.abs(forwardSpeed) > 0.1) {
			let brakeScale = 1;
			if (T.brakeOnlyStraightBack) {
				const angleOff = Math.atan2(Math.abs(steer), Math.abs(throttle)) / DEG;
				brakeScale = 1 - clamp01((angleOff - T.brakeFullAngle) / Math.max(1, T.brakeFadeAngle - T.brakeFullAngle));
			}
			if (brakeScale > 0) ch.addForce(yawForward.clone().multiplyScalar(-Math.sign(forwardSpeed) * T.brakeForce * brakeScale * authority), 'acceleration');
			this.brakeIntensityTarget = controlGrounded ? brakeScale * Math.abs(throttle) * clamp01(Math.abs(forwardSpeed) / 4) : 0;
			return;
		}
		this.brakeIntensityTarget = 0;
		// "Skateboard: forward propulsion comes from pump animation events, so the continuous acceleration is gated off."
		if (!T.continuousThrottleFallback) return;
		const directionScale = throttle < 0 ? T.reverseFactor : 1;
		const speedFalloff = clamp01(1 - Math.abs(forwardSpeed) / Math.max(0.01, T.topSpeed));
		const push = yawForward.clone().multiplyScalar(Math.sign(throttle));
		const accel = throttle * T.accelerateForce * directionScale * speedFalloff * authority * this.uphillPushScale(push);
		ch.addForce(yawForward.clone().multiplyScalar(accel), 'acceleration');
	}

	applyRollingDrag(yawForward, steer, forwardSpeed, authority) {
		const T = DRIVE;
		if (Math.abs(forwardSpeed) <= 0.05) return;
		const dragScale = (1 - Math.abs(steer) * T.carveMomentumPreservation) * lerp(1, T.tuckRollingDragScale, this.tuckAmount) * this.transitionDragFade();
		if (dragScale > 0) this.board.chassis.addForce(yawForward.clone().multiplyScalar(-Math.sign(forwardSpeed) * T.rollingDrag * dragScale * authority), 'acceleration');
	}

	applyOverspeedDrag(yawForward, forwardSpeed) {
		const T = DRIVE;
		const overspeed = Math.abs(forwardSpeed) - T.topSpeed;
		if (T.overspeedDrag <= 0 || overspeed <= 0 || this.board.state.currentTransition !== null) return;
		const scale = lerp(1, T.tuckOverspeedDragScale, this.tuckAmount) * this.transitionDragFade();
		if (scale > 0) this.board.chassis.addForce(yawForward.clone().multiplyScalar(-Math.sign(forwardSpeed) * overspeed * T.overspeedDrag * scale), 'acceleration');
	}

	transitionDragFade() {
		if (!DRIVE.dragFreeOnTransitions) return 1;
		const tilt = angle(this.board.state.groundNormal, UP);
		return 1 - clamp01((tilt - DRAG_FADE_START) / (DRAG_FADE_END - DRAG_FADE_START));
	}

	uphillPushScale(pushDirection) {
		const S = this.board.state;
		if (S.climbPushScale >= 1) return 1;
		const upSlope = projectOnPlane(UP, S.groundNormal);
		return pushDirection.dot(upSlope) > 0 ? S.climbPushScale : 1;
	}

	// ---- Low-speed heading assist ------------------------------------------------------------------------------------

	applyLowSpeedHeadingAssist(controlGrounded, travelAxis, forwardSpeed, throttle, steer) {
		const T = DRIVE, S = this.board.state;
		this.assistWeight = 0;
		this.assistGripScale = 1;
		S.desiredTravelDirection.set(0, 0, 0);
		S.headingAssistWeight = 0;
		const out = { travelAxis, throttle, steer };
		if (!T.lowSpeedHeadingAssist || !controlGrounded || this.resolving || this.wallAligning || !this.board.input.hasDriver) return out;
		const camInput = this.cameraStick(travelAxis);
		let pushMag = camInput.length();
		if (pushMag < ASSIST_INPUT_DEADZONE) return out;
		const weight = clamp01(1 - Math.abs(forwardSpeed) / Math.max(0.01, T.assistMaxSpeed));
		if (weight <= 0) return out;
		const desiredDir = camInput.clone().divideScalar(pushMag);
		pushMag = Math.min(pushMag, 1);
		let travelRight = new THREE.Vector3().crossVectors(UP, travelAxis);
		let aligned = desiredDir.dot(travelAxis);
		let side = desiredDir.dot(travelRight);
		if (aligned < 0 && Math.abs(side) < 1e-3) side = 1e-3;
		let headingErrorDeg = Math.atan2(side, aligned) / DEG;
		// "Near-180° push: switch stance instead of slowly turning the board round."
		if (T.assistFakieFlip && T.allowFakie && this.assistFlipCooldown <= 0 && Math.abs(forwardSpeed) <= T.fakieFlipSpeed && Math.abs(headingErrorDeg) >= T.assistFakieFlipAngle) {
			this.stanceSign = -this.stanceSign;
			this.assistFlipCooldown = T.assistFakieFlipCooldown;
			travelAxis = travelAxis.clone().negate();
			travelRight = new THREE.Vector3().crossVectors(UP, travelAxis);
			aligned = desiredDir.dot(travelAxis);
			side = desiredDir.dot(travelRight);
			if (aligned < 0 && Math.abs(side) < 1e-3) side = 1e-3;
			headingErrorDeg = Math.atan2(side, aligned) / DEG;
		}
		const steerAssist = clamp(headingErrorDeg / Math.max(1, T.assistTurnErrorAngle), -1, 1);
		steer = lerp(steer, steerAssist, weight);
		throttle = lerp(throttle, pushMag, weight);
		const misalign = clamp01(Math.abs(headingErrorDeg) / 90);
		this.assistGripScale = 1 - T.assistGripRelease * weight * misalign;
		this.assistWeight = weight;
		S.desiredTravelDirection.copy(desiredDir);
		S.headingAssistWeight = weight;
		return { travelAxis, throttle, steer };
	}

	// ---- Steering ----------------------------------------------------------------------------------------------------

	applySteering(steer, forwardSpeed, authority, grounded) {
		const T = DRIVE, ch = this.board.chassis, S = this.board.state;
		if (!grounded && T.maintainAirSpin) {
			// "Spin about the board's OWN up-axis (deck normal), not world up."
			const spinAxis = ch.up.clone();
			const current = ch.angularVelocity.dot(spinAxis);
			const accel = Math.abs(steer) > 0.01 ? (steer * T.airYawRate * DEG - current) * T.airYawResponsiveness : -current * T.airYawSettle;
			ch.addTorque(spinAxis.multiplyScalar(accel), 'acceleration');
			S.effectiveSteer = steer;
			return;
		}
		const speed = Math.abs(forwardSpeed);
		const carve = speed < 1 ? 0 : clamp01(speed / Math.max(0.01, T.carveReferenceSpeed));
		const directionSign = T.allowFakie || forwardSpeed >= 0 ? 1 : -1;
		let baseRateDeg;
		if (T.continuousTurnCurve) baseRateDeg = directionSign * lerp(T.standingTurnRate, T.turnRate, clamp01(speed / Math.max(0.01, T.carveReferenceSpeed)));
		else if (speed < 1) baseRateDeg = T.standingTurnRate;
		else baseRateDeg = directionSign * T.turnRate * carve;
		if (T.highSpeedReference > T.carveReferenceSpeed) {
			const fast = clamp01((speed - T.carveReferenceSpeed) / (T.highSpeedReference - T.carveReferenceSpeed));
			baseRateDeg = lerp(baseRateDeg, directionSign * T.highSpeedTurnRate, fast);
		}
		baseRateDeg *= lerp(1, T.tuckTurnRateScale, this.tuckAmount);
		const targetYawRate = steer * lerp(baseRateDeg, T.assistTurnRate, this.assistWeight) * DEG;
		const currentYawRate = ch.angularVelocity.y;
		const yawAccel = (targetYawRate - currentYawRate) * T.yawResponsiveness * lerp(1, T.tuckYawResponsivenessScale, this.tuckAmount) * authority;
		ch.addTorque(new THREE.Vector3(0, yawAccel, 0), 'acceleration');
		S.effectiveSteer = steer * Math.max(carve, this.assistWeight);
	}

	// ---- Upright -----------------------------------------------------------------------------------------------------

	/** "Upright + lean: a full-up PD aligns the body to the (slope-blended, carve-banked) up." */
	applyUpright(forwardSpeed, grounded, groundNormal, dt) {
		const T = DRIVE, B = this.board, ch = B.chassis, S = B.state;
		if (S.ballisticLaunchActive) {
			// "Strip pitch/roll tumble outright, keeping only spin about board-up."
			const up = ch.up;
			ch.setAngularVelocity(up.clone().multiplyScalar(ch.angularVelocity.dot(up)));
			if (T.probeAlongUprightTarget) {
				const hit = raycast(B.RAPIER, B.world, ch.worldCenterOfMass.clone(), new THREE.Vector3(0, -1, 0), T.landingProbeDistance, { excludeBody: ch.body });
				this.alignTargetUp.copy(hit && hit.normal.y > 0.1 ? hit.normal : UP);
			}
			return;
		}
		let targetUp;
		let airborneSpring = T.uprightSpring * T.airborneUprightFactor;
		if (grounded) {
			let alignNormal = groundNormal;
			if (T.unmarkedSurfaceLimits && S.currentTransition === null && angle(groundNormal, UP) > T.groundAlignMaxAngle) {
				alignNormal = rotateTowards(UP, groundNormal, T.groundAlignMaxAngle * DEG);
			}
			targetUp = T.groundAlign > 0 ? slerpVec(UP, alignNormal, T.groundAlign) : UP.clone();
		} else {
			targetUp = UP.clone();
			if (T.landingAnticipation && ch.linearVelocity.y < 0) {
				const hit = raycast(B.RAPIER, B.world, ch.worldCenterOfMass.clone(), new THREE.Vector3(0, -1, 0), T.landingProbeDistance, { excludeBody: ch.body });
				if (hit && this.isLandable(hit)) {
					const proximity = 1 - clamp01(hit.distance / Math.max(0.01, T.landingProbeDistance));
					targetUp = slerpVec(UP, hit.normal, T.landingAlign);
					airborneSpring = T.uprightSpring * lerp(T.airborneUprightFactor, 1, proximity);
				}
			}
		}
		this.alignTargetUp.copy(targetUp).normalize();
		let targetLean = 0;
		if (grounded) {
			const lateralAccel = forwardSpeed * ch.angularVelocity.y;
			targetLean = clamp(T.leanIntensity * (Math.atan2(lateralAccel, GRAVITY) / DEG), -T.maxLeanAngle, T.maxLeanAngle);
		}
		this.currentLeanAngle = lerp(this.currentLeanAngle, targetLean, 1 - Math.exp(-T.leanSmoothness * dt));
		targetUp.applyAxisAngle(ch.forward, -this.currentLeanAngle * DEG);
		const up = ch.up;
		const cross = new THREE.Vector3().crossVectors(up, targetUp);
		const sinAngle = cross.length();
		const ang = Math.atan2(sinAngle, up.dot(targetUp));
		const alignError = sinAngle > 1e-4 ? cross.divideScalar(sinAngle).multiplyScalar(ang) : new THREE.Vector3();
		const spring = grounded ? T.uprightSpring : airborneSpring;
		const w = ch.angularVelocity;
		const tiltVelocity = w.clone().addScaledVector(up, -w.dot(up));
		ch.addTorque(alignError.multiplyScalar(spring).addScaledVector(tiltVelocity, -T.uprightDamper), 'acceleration');
		S.currentTilt = this.currentLeanAngle;
	}

	isLandable(hit) {
		return !DRIVE.unmarkedSurfaceLimits || angle(hit.normal, UP) <= DRIVE.landingAlignMaxAngle || !!this.board.surfaceOf(hit.collider)?.transition;
	}

	// ---- Landing resolve (fakie auto-revert) -------------------------------------------------------------------------

	updateLandingResolve(controlGrounded, velocity, groundNormal, dt) {
		const T = DRIVE;
		if (!controlGrounded) {
			this.airborneTime += dt;
			this.resolving = false;
			this.wasControlGrounded = false;
			return;
		}
		const justLanded = !this.wasControlGrounded;
		this.wasControlGrounded = true;
		if (this.resolving || !justLanded) {
			this.airborneTime = 0;
			return;
		}
		const airTime = this.airborneTime;
		this.airborneTime = 0;
		this.board.events.push({ type: 'land', airTime });
		if (!T.allowFakie || !T.resolveLandingHeading || airTime < T.resolveMinAirTime) return;
		const axis = groundNormal.lengthSq() > 1e-6 ? groundNormal.clone().normalize() : UP.clone();
		const planar = projectOnPlane(velocity, axis);
		const speed = planar.length();
		if (speed < T.resolveMinSpeed) return;
		this.beginResolve(axis, planar.divideScalar(speed));
	}

	beginResolve(axis, travel) {
		const T = DRIVE, ch = this.board.chassis;
		const nose = projectOnPlane(ch.forward, axis);
		if (nose.lengthSq() < 1e-6) return;
		const regular = travel, fakie = travel.clone().negate();
		const toRegular = Math.abs(signedAngle(nose, regular, axis));
		const toFakie = Math.abs(signedAngle(nose, fakie, axis));
		if (Math.min(toRegular, toFakie) <= T.resolveAlignTolerance) return;
		const spin = ch.angularVelocity.dot(axis) / DEG;
		if (Math.abs(spin) >= T.resolveSpinThreshold) {
			const dir = spin >= 0 ? 1 : -1;
			this.resolveToFakie = rotationInDirection(nose, fakie, dir, axis) < rotationInDirection(nose, regular, dir, axis);
		} else this.resolveToFakie = toFakie < toRegular;
		this.resolving = true;
		this.resolveElapsed = 0;
		this.board.events.push({ type: 'resolve', toFakie: this.resolveToFakie, angle: Math.min(toRegular, toFakie) });
	}

	applyResolveYaw(velocity, groundNormal, dt) {
		const T = DRIVE, ch = this.board.chassis;
		this.resolveElapsed += dt;
		const axis = groundNormal.lengthSq() > 1e-6 ? groundNormal.clone().normalize() : UP.clone();
		const planar = projectOnPlane(velocity, axis);
		const speed = planar.length();
		const nose = projectOnPlane(ch.forward, axis);
		if (this.resolveElapsed >= T.resolveMaxDuration || speed < 1e-3 || nose.lengthSq() < 1e-6) {
			this.resolving = false;
			return;
		}
		const travel = planar.divideScalar(speed);
		const target = this.resolveToFakie ? travel.clone().negate() : travel;
		const err = signedAngle(nose, target, axis);
		if (Math.abs(err) <= T.resolveAlignTolerance) {
			this.resolving = false;
			return;
		}
		const targetRate = Math.sign(err) * Math.min(T.resolveMaxRate, Math.abs(err) * T.resolveGain) * DEG;
		const currentRate = ch.angularVelocity.dot(axis);
		ch.addTorque(axis.multiplyScalar((targetRate - currentRate) * T.resolveResponsiveness), 'acceleration');
	}

	// ---- Walls -------------------------------------------------------------------------------------------------------

	updateWallContact() {
		const T = DRIVE;
		this.wallTouched = this.wallTouchPending && this.pendingWallNormal.lengthSq() > 1e-6;
		if (this.wallTouched) this.wallNormal.copy(this.pendingWallNormal).normalize();
		this.wallTouchPending = false;
		this.pendingWallNormal.set(0, 0, 0);
		if (!T.wallGlance) {
			this.wallAligning = this.wallHugging = false;
			return;
		}
		if (T.wallHugDistance <= 0) this.wallHugging = false;
		else if (this.wallHugging && !this.wallTouched) this.wallHugging = this.wallWithin(T.wallHugDistance);
	}

	wallWithin(distance) {
		const B = this.board, ch = B.chassis;
		const deckPos = ch.toWorld(ch.deckCenter, new THREE.Vector3());
		const hit = shapeCast(B.RAPIER, B.world, ch.deckShape, deckPos, ch.rotation, this.wallNormal.clone().negate(), distance, { excludeBody: ch.body });
		if (!hit) return false;
		if (hit.distance <= 0) return true;
		if (!this.isWall(hit.normal, hit.collider)) return false;
		this.wallNormal.set(hit.normal.x, 0, hit.normal.z).normalize();
		return true;
	}

	updateWallGlance(controlGrounded, travelAxis, velocity) {
		const T = DRIVE, S = this.board.state;
		if (!T.wallGlance) return;
		if (!controlGrounded || S.ballisticLaunchActive) {
			this.wallAligning = this.wallHugging = false;
			return;
		}
		if (this.wallTouched) {
			const into = Math.asin(clamp(travelAxis.dot(this.wallNormal.clone().negate()), -1, 1)) / DEG;
			if (into >= T.wallGlanceMaxAngle) {
				this.wallAligning = this.wallHugging = false;
				return;
			}
			this.wallHugging = T.wallHugDistance > 0;
			if (!this.wallAligning && into > T.wallAlignTolerance) {
				this.wallAligning = true;
				this.wallAlignElapsed = 0;
			}
		}
		const planarSpeed = Math.hypot(velocity.x, velocity.z);
		if (this.resolving || planarSpeed < WALL_GLANCE_MIN_SPEED) this.wallAligning = false;
	}

	applyWallAlignYaw(travelAxis, dt) {
		const T = DRIVE, ch = this.board.chassis;
		this.wallAlignElapsed += dt;
		const along = projectOnPlane(travelAxis, this.wallNormal);
		if (this.wallAlignElapsed >= WALL_ALIGN_MAX_DURATION || along.lengthSq() < 1e-4) {
			this.wallAligning = false;
			return;
		}
		const err = signedAngle(travelAxis, along, UP);
		if (Math.abs(err) <= T.wallAlignTolerance) {
			this.wallAligning = false;
			return;
		}
		const targetRate = Math.sign(err) * Math.min(T.wallAlignMaxRate, Math.abs(err) * T.wallAlignGain) * DEG;
		ch.addTorque(new THREE.Vector3(0, (targetRate - ch.angularVelocity.y) * T.yawResponsiveness, 0), 'acceleration');
		this.board.state.effectiveSteer = 0;
	}

	/** "The camera-relative stick, flat. Beside a hugged wall the part pushing into it is dropped." */
	cameraStick(travelAxis) {
		const stick = this.board.input.cameraAlignedInput.clone();
		stick.y = 0;
		if (!this.wallHugging) return stick;
		const into = stick.dot(this.wallNormal.clone().negate());
		if (into <= 0) return stick;
		const strength = stick.length();
		const along = stick.clone().addScaledVector(this.wallNormal, into);
		if (along.lengthSq() < 0.01 * strength * strength) along.copy(projectOnPlane(travelAxis, this.wallNormal));
		return along.lengthSq() > 1e-6 ? along.normalize().multiplyScalar(strength) : stick;
	}

	/** Contacts the world reported on the chassis since the last tick (Board reads them after each world step). */
	noteWallContact(normal, point, collider) {
		if (!DRIVE.wallGlance || !this.isWall(normal, collider)) return;
		const flat = new THREE.Vector3(normal.x, 0, normal.z).normalize();
		if (flat.dot(new THREE.Vector3().subVectors(this.board.chassis.worldCenterOfMass, point)) < 0) flat.negate();
		this.pendingWallNormal.add(flat);
		this.wallTouchPending = true;
	}

	/** "A wall can't be ridden: steeper than Max Climb Angle (but not a ceiling), unmarked, and static." */
	isWall(normal, collider) {
		if (!collider) return false;
		// FEATHERLESS 2026-11-09: port gap, IsWall: "if (body != null && !body.isKinematic) return false"
		// -- a loose prop (or another rider's board) is pushed, not glanced off.
		const body = collider.parent?.();
		if (body && body.isDynamic?.()) return false;
		const tilt = angle(normal, UP);
		if (tilt <= DRIVE.maxClimbAngle || tilt >= 180 - DRIVE.maxClimbAngle) return false;
		return !this.board.surfaceOf(collider)?.transition;
	}
}

function rotationInDirection(from, to, dir, axis) {
	const s = signedAngle(from, to, axis);
	const ccw = s >= 0 ? s : s + 360;
	if (dir >= 0) return ccw;
	const cw = 360 - ccw;
	return cw >= 360 ? cw - 360 : cw;
}

export { angle, signedAngle, projectOnPlane, slerpVec, clamp, clamp01, lerp, DEG, UP };
