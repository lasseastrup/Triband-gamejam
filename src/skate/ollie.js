// The ollie (Featherless's ActorVehicleOllieModule) and the vert pop (ActorVehicleVertLaunchModule).
// Ollie: "hold Action to charge, release to pop". Takeoff and landing are read off the spring load, the air pose shows
// after a moment unloaded, the landing pose shows just before touchdown, and the landing clip is soft or hard from the
// predicted speed into the board. A flip trick drawn on the stick while charging (flips.js) rides on the pop.
// Vert pop: "riding up over the lip of a steep transition turns the climb into height, aimed to land back on the wall."
import * as THREE from 'three';
import { OLLIE } from './tuning.js';
import { angle, clamp01, GRAVITY, lerp, UP } from './drive.js';

const LOADED_GRACE_TIME = 0.08;
const UNLOADED_TICKS_FOR_AIR = 2;
const MIN_AIR_TIME_FOR_LANDING = 0.1;
const SAFETY_CLEAR_TIME = 2.5;
const LANDING_CLIP_HOLD_TIME = 0.2;

export class SkateOllie {
	constructor(board) {
		this.board = board;
		this.actionHeldPrev = false;
		this.lastJumpTime = -999;
		this.lastLoadedTime = -999;
		this.unloadedSeen = false;
		this.unloadedTicks = 0;
		this.airTime = 0;
		this.charging = false;
		this.chargeTime = 0;
		this.chargePoseAmount = 0;
		this.unloadedTime = 0;
		this.wasAirborne = false;
		this.jumpFakie = false;
		this.landingClip = 0;
		this.landingAirPhase = false;
		this.landingFallSpeed = 0;
		this.landedTime = -999;
	}

	get jumpActive() {
		const S = this.board.state;
		return S.ollieActive || S.grindJumpActive;
	}

	get airborne() {
		return this.unloadedTime >= OLLIE.airbornePoseDelay;
	}

	fixedStep(dt) {
		const S = this.board.state, now = this.board.time;
		if (S.suspensionLoaded) this.lastLoadedTime = now;
		if (S.suspensionLoaded || S.isGrinding) this.unloadedTime = 0;
		else this.unloadedTime += dt;
		if (this.airborne && !this.wasAirborne && !this.jumpActive) this.jumpFakie = S.isFakie;
		this.wasAirborne = this.airborne;
		this.updateCharge(dt);
		this.updateOllieState(dt);
		S.inAir = this.jumpActive || this.airborne;
		S.landingSoon = ((this.jumpActive && this.unloadedSeen) || this.airborne) && S.timeToTouchdown <= OLLIE.landingPoseLead;
		this.updateLandingClip();
		S.ollieCharging = this.charging;
		S.ollieChargePosed = this.charging && this.chargeTime >= OLLIE.chargePoseDelay;
		if (this.charging) {
			this.chargePoseAmount = OLLIE.maxChargeTime > OLLIE.chargePoseDelay ? clamp01((this.chargeTime - OLLIE.chargePoseDelay) / (OLLIE.maxChargeTime - OLLIE.chargePoseDelay)) : 1;
		}
		S.chargeAmount = this.chargePoseAmount;
		S.jumpFakie = this.jumpFakie;
		S.airborne = this.airborne;
	}

	/** Called by the grind on a jump off a rail: the jump pose until the landing, but not an ollie (no pop, no score). */
	beginGrindJump(tailFirst) {
		this.jumpFakie = tailFirst;
		this.board.state.grindJumpActive = true;
		this.beginAirPhase();
	}

	updateCharge(dt) {
		const B = this.board, S = B.state, I = B.input, T = OLLIE;
		const actionHeld = I.hasDriver && I.actionHeld;
		const pressed = actionHeld && !this.actionHeldPrev;
		const released = !actionHeld && this.actionHeldPrev;
		this.actionHeldPrev = actionHeld;
		if (this.charging) {
			if (released) {
				if (this.canLaunch()) this.launch();
				this.charging = false;
				B.flips?.cancelCharge();
			} else if (!this.canLaunch()) {
				this.charging = false;
				B.flips?.cancelCharge();
			} else this.chargeTime = Math.min(this.chargeTime + dt, T.maxChargeTime);
			return;
		}
		const startCharge = T.bufferHeldPress ? actionHeld : pressed;
		if (startCharge && this.canLaunch() && B.time - this.lastJumpTime >= T.jumpCooldown) {
			this.charging = true;
			this.chargeTime = 0;
			this.jumpFakie = S.isFakie;
			B.flips?.beginCharge();
		}
	}

	canLaunch() {
		const B = this.board, S = B.state, T = OLLIE;
		if (!S.anyProbeGrounded || S.ballisticLaunchActive || S.isGrinding || this.jumpActive) return false;
		if (B.time - this.lastLoadedTime > LOADED_GRACE_TIME) return false;
		if (B.time - S.grindEndedTime < T.postGrindLockout) return false;
		const n = S.groundNormal.lengthSq() > 1e-4 ? S.groundNormal.clone().normalize() : UP;
		return angle(n, UP) <= T.ollieMaxGroundAngle;
	}

	launch() {
		const B = this.board, S = B.state, T = OLLIE, ch = B.chassis;
		const charge = T.maxChargeTime > 1e-4 ? clamp01(this.chargeTime / T.maxChargeTime) : 1;
		const jumpUp = lerp(T.minJumpUp, T.maxJumpUp, charge);
		const n = S.groundNormal.lengthSq() > 1e-4 ? S.groundNormal.clone().normalize() : UP.clone();
		const forward = ch.forward.clone().multiplyScalar(S.stanceSign);
		ch.addForce(n.multiplyScalar(jumpUp).addScaledVector(forward, T.jumpForward), 'velocityChange');
		S.ollieActive = true;
		this.beginAirPhase();
		const trick = B.flips?.release(charge) ?? null;
		B.events.push({ type: 'ollie', charge, fakie: this.jumpFakie, trick });
	}

	beginAirPhase() {
		this.lastJumpTime = this.board.time;
		this.unloadedSeen = false;
		this.unloadedTicks = 0;
		this.airTime = 0;
	}

	updateOllieState(dt) {
		const S = this.board.state;
		if (!this.jumpActive) return;
		if (S.isGrinding) {
			this.endOllie();
			return;
		}
		if (!S.suspensionLoaded) {
			this.unloadedTicks++;
			this.airTime += dt;
			if (this.unloadedTicks >= UNLOADED_TICKS_FOR_AIR) this.unloadedSeen = true;
			return;
		}
		if (this.unloadedSeen && this.airTime >= MIN_AIR_TIME_FOR_LANDING) this.endOllie();
		else if (this.board.time - this.lastJumpTime >= SAFETY_CLEAR_TIME) this.endOllie();
		else this.unloadedTicks = 0;
	}

	endOllie() {
		const S = this.board.state;
		const wasOllie = S.ollieActive;
		S.ollieActive = false;
		S.grindJumpActive = false;
		this.unloadedSeen = false;
		this.unloadedTicks = 0;
		this.airTime = 0;
		if (wasOllie) this.board.events.push({ type: 'ollieLanded', onRail: S.isGrinding });
	}

	updateLandingClip() {
		const S = this.board.state, ch = this.board.chassis, T = OLLIE;
		if (S.isGrinding) {
			this.clearLandingClip();
			return;
		}
		const up = ch.up;
		const velocity = ch.linearVelocity;
		if (S.suspensionLoaded) {
			if (this.landingAirPhase) {
				if (this.landingClip === 0) this.landingClip = this.pick(Math.max(this.landingFallSpeed, -velocity.dot(up)));
				this.landingAirPhase = false;
				this.landedTime = this.board.time;
			}
			S.landingClip = this.landingClip;
			return;
		}
		if (!this.landingAirPhase && this.landingClip !== 0 && this.board.time - this.landedTime > LANDING_CLIP_HOLD_TIME) this.landingClip = 0;
		if ((this.jumpActive && this.unloadedSeen) || this.airborne) {
			if (!this.landingAirPhase) {
				this.landingAirPhase = true;
				this.landingClip = 0;
				this.landingFallSpeed = 0;
			}
			this.landingFallSpeed = Math.max(this.landingFallSpeed, -velocity.dot(up));
			const timeLeft = S.timeToTouchdown;
			if (S.grindIncoming || timeLeft > T.landingPoseLead) this.landingClip = 0;
			else if (this.landingClip === 0 && timeLeft <= T.landingClipLead) {
				const gs = S.ballisticLaunchActive && S.ballisticPlainGravity ? 1 : Math.max(1, S.airGravityScale);
				const touchdown = velocity.clone().add(new THREE.Vector3(0, -GRAVITY * gs * timeLeft, 0));
				this.landingClip = this.pick(-touchdown.dot(up));
			}
		}
		S.landingClip = this.landingClip;
	}

	pick(speedIntoBoard) {
		return speedIntoBoard >= OLLIE.hardLandingSpeed ? 2 : 1;
	}

	clearLandingClip() {
		this.landingClip = 0;
		this.landingAirPhase = false;
		this.landingFallSpeed = 0;
		this.board.state.landingClip = 0;
	}
}

// ---- Vert pop -----------------------------------------------------------------------------------------------------

const MIN_AIR_TIME_FOR_REENTRY_DRIFT = 0.2;
const MAX_REENTRY_DRIFT_SPEED = 8;
const REENTRY_INSET_INTO_PIPE = 0.3;
// PLANET: a lip curved in plan (a bowl's corner). The contacts along the lip give its plan curvature; an air off it is
// turned toward the bowl's centre by half the arc it flies, so it comes down on the lip's circle, not outside it.
const LIP_CURVE_MIN_ALONG = 0.6; // m of travel along the lip between curvature samples (a faceted wall: over a facet)
const LIP_CURVE_KEEP = 0.75; // m: a new climb keeps the last centre if its contact is this near the same circle
const LIP_CURVE_MAX_RADIUS = 40; // m: straighter than this counts as straight
const LIP_CURVE_MAX_TURN = 1.0; // rad: the most an air is turned
const VERT_AFTER_GRIND = 0.15; // PLANET: s after a grind ends with no vert pop (SkateVert.fixedStep)

export class SkateVert {
	constructor(board) {
		this.board = board;
		this.armedTransition = null;
		this.armed = false;
		this.lastSteepTime = -999;
		this.climbUpSpeedPeak = 0;
		this.climbStartY = 0;
		this.launchY = 0;
		this.wasGrounded = false;
		this.leftGround = false;
		this.rampOutDirH = new THREE.Vector3(0, 0, 1);
		this.lastSteepContact = new THREE.Vector3();
		this.launchVelocity = new THREE.Vector3();
		this.justLaunched = false;
		// PLANET: the plan curvature of the lip (see LIP_CURVE_*); followCurvedLip false is upstream's straight air.
		this.followCurvedLip = true;
		this.curveAnchorP = new THREE.Vector3();
		this.curveAnchorN = new THREE.Vector3();
		this.lipCentre = null;
		this.lipContactRadius = 0;
	}

	fixedStep(dt) {
		const B = this.board, S = B.state, ch = B.chassis, T = OLLIE;
		if (!T.vertEnabled) {
			S.ballisticLaunchActive = false;
			return;
		}
		S.ballisticPlainGravity = T.vertPlainGravityPop;
		// PLANET: no vert pop on or just off a rail: a grind on a coping (the carve grind, grind.js tryCarveGrind) leaves the
		// wall under its probes, and the pop would take over the grind's own exit (the jump turned to the stick, the end).
		if (S.isGrinding || B.time - S.grindEndedTime < VERT_AFTER_GRIND) {
			this.armed = false;
			this.climbUpSpeedPeak = 0;
			this.wasGrounded = S.anyProbeGrounded;
			return;
		}
		const grounded = S.anyProbeGrounded;
		const n = S.groundNormal;
		const now = B.time;
		let velocity = ch.linearVelocity.clone();
		const currentAngle = grounded ? angle(n, UP) : 0;
		const markedRidable = !T.requireMarkedTransition || !!S.currentTransition;
		const onSteep = grounded && currentAngle >= T.vertMinAngle && markedRidable;
		if (onSteep) {
			const wasArmed = this.armed; // PLANET: lip curvature
			if (!this.armed) {
				this.climbStartY = ch.position.y;
				this.armedTransition = S.currentTransition;
			}
			this.lastSteepTime = now;
			this.armed = true;
			this.climbUpSpeedPeak = Math.max(this.climbUpSpeedPeak, velocity.y);
			const nH = new THREE.Vector3(n.x, 0, n.z);
			if (nH.lengthSq() > 1e-4) this.rampOutDirH.copy(nH.normalize());
			this.lastSteepContact.copy(this.averageGroundedContact(ch.position));
			this.trackLipCurve(!wasArmed); // PLANET: lip curvature
		}
		const leftSurface = this.wasGrounded && !grounded;
		const onFlatTop = grounded && currentAngle <= T.vertFlatAngle;
		const recentlySteep = now - this.lastSteepTime <= T.vertGrace;
		this.wasGrounded = grounded;
		if (S.ballisticLaunchActive) {
			if (this.justLaunched) {
				// "Set the launch velocity again (plus one tick of gravity) to keep the arc exact."
				ch.setLinearVelocity(this.launchVelocity.clone().add(new THREE.Vector3(0, -GRAVITY * dt, 0)));
				this.justLaunched = false;
			}
			if (!grounded) this.leftGround = true;
			else if (this.leftGround || (velocity.y <= 0 && ch.position.y <= this.launchY + T.vertFizzleClearHeight)) {
				S.ballisticLaunchActive = false;
				if (T.vertZeroSpinOnLanding && this.leftGround) ch.setAngularVelocity(new THREE.Vector3());
				if (this.leftGround) B.events.push({ type: 'vertLanded', height: this.peakHeight - this.launchY });
				this.leftGround = false;
			}
			this.peakHeight = Math.max(this.peakHeight ?? 0, ch.position.y);
		}
		if (this.armed && grounded && !onSteep && !recentlySteep) {
			this.armed = false;
			this.climbUpSpeedPeak = 0;
		}
		if (!this.armed || (!leftSurface && !onFlatTop)) return;
		const upRamp = this.rampOutDirH.clone().negate();
		const intoRampSpeed = velocity.dot(upRamp);
		const climbHeight = ch.position.y - this.climbStartY;
		const climbedEnough = this.climbUpSpeedPeak >= T.vertMinUpSpeed && climbHeight >= T.vertMinClimb;
		const notDescending = velocity.y > -T.vertMinUpSpeed;
		const climbUpSpeed = Math.max(0, velocity.y);
		const attackSpeed = Math.hypot(intoRampSpeed, climbUpSpeed);
		if (!recentlySteep || !climbedEnough || !notDescending || attackSpeed < T.vertMinUpSpeed) return;
		const horizontal = new THREE.Vector3(velocity.x, 0, velocity.z);
		const alongLip = horizontal.addScaledVector(upRamp, -intoRampSpeed);
		const transitionBoost = this.armedTransition?.launchBoostScale ?? 1;
		let launchUpSpeed = attackSpeed * T.vertToVertical * T.vertBoost * transitionBoost;
		const gravityScale = T.vertPlainGravityPop ? 1 : Math.max(0.01, S.airGravityScale);
		const g = GRAVITY * gravityScale;
		if (T.vertMaxAirHeight > 0) launchUpSpeed = Math.min(launchUpSpeed, Math.sqrt(2 * g * T.vertMaxAirHeight) * transitionBoost);
		const airTime = (2 * launchUpSpeed) / g;
		const reentryTarget = this.lastSteepContact.clone().addScaledVector(this.rampOutDirH, REENTRY_INSET_INTO_PIPE);
		const overshoot = new THREE.Vector3().subVectors(ch.position, reentryTarget).dot(upRamp);
		const reentryDrift = airTime >= MIN_AIR_TIME_FOR_REENTRY_DRIFT ? Math.min(MAX_REENTRY_DRIFT_SPEED, Math.max(-MAX_REENTRY_DRIFT_SPEED, -overshoot / airTime)) : 0;
		velocity = alongLip.addScaledVector(upRamp, reentryDrift);
		this.turnAlongCurvedLip(velocity, alongLip, airTime); // PLANET: lip curvature
		velocity.add(new THREE.Vector3(0, launchUpSpeed, 0));
		ch.setLinearVelocity(velocity);
		this.armed = false;
		this.climbUpSpeedPeak = 0;
		const up = ch.up;
		ch.setAngularVelocity(up.clone().multiplyScalar(ch.angularVelocity.dot(up)));
		S.ballisticLaunchActive = true;
		this.launchY = ch.position.y;
		this.peakHeight = ch.position.y;
		this.leftGround = false;
		this.launchVelocity.copy(velocity);
		this.justLaunched = true;
		B.events.push({ type: 'vertPop', upSpeed: launchUpSpeed, airTime });
	}

	// PLANET: lip curvature. Each LIP_CURVE_MIN_ALONG along the lip, the turn of the wall's flat normal over the distance
	// gives the plan curvature; a concave lip (a bowl, the normal turning against the travel) gives the centre it curves
	// round. A new climb of the same wall (its contact as far from that centre as before) keeps it.
	trackLipCurve(reset) {
		const p = this.lastSteepContact, nH = this.rampOutDirH;
		if (reset) {
			this.curveAnchorP.set(p.x, 0, p.z);
			this.curveAnchorN.copy(nH);
			if (this.lipCentre && Math.abs(Math.hypot(p.x - this.lipCentre.x, p.z - this.lipCentre.z) - this.lipContactRadius) > LIP_CURVE_KEEP) this.lipCentre = null;
			return;
		}
		const t = new THREE.Vector3(-nH.z, 0, nH.x);
		const along = (p.x - this.curveAnchorP.x) * t.x + (p.z - this.curveAnchorP.z) * t.z;
		if (Math.abs(along) < LIP_CURVE_MIN_ALONG) return;
		const kappa = -((nH.x - this.curveAnchorN.x) * t.x + (nH.z - this.curveAnchorN.z) * t.z) / along;
		this.lipCentre = kappa > 1 / LIP_CURVE_MAX_RADIUS ? new THREE.Vector3(p.x + nH.x / kappa, 0, p.z + nH.z / kappa) : null;
		this.lipContactRadius = kappa > 0 ? 1 / kappa : 0;
		this.curveAnchorP.set(p.x, 0, p.z);
		this.curveAnchorN.copy(nH);
	}

	// PLANET: lip curvature. Turns the air's flat velocity toward the lip's centre by half the angle the flight covers
	// round it (the chord of the arc), so the board comes down where the lip has curved to.
	turnAlongCurvedLip(horizontal, alongLip, airTime) {
		if (!this.followCurvedLip || !this.lipCentre) return;
		const ch = this.board.chassis;
		const rx = ch.position.x - this.lipCentre.x, rz = ch.position.z - this.lipCentre.z;
		const radius = Math.hypot(rx, rz);
		if (radius < 1 || rx * this.rampOutDirH.x + rz * this.rampOutDirH.z > 0) return;
		const turn = Math.min(LIP_CURVE_MAX_TURN, (alongLip.length() * airTime) / radius / 2);
		const side = alongLip.z * this.rampOutDirH.x - alongLip.x * this.rampOutDirH.z; // (v × n).y
		if (Math.abs(side) < 1e-6) return;
		horizontal.applyAxisAngle(UP, Math.sign(side) * turn);
	}

	averageGroundedContact(fallback) {
		const sum = new THREE.Vector3();
		let count = 0;
		for (const p of this.board.state.probes) if (p.isGrounded) {
			sum.add(p.contactPoint);
			count++;
		}
		return count ? sum.divideScalar(count) : fallback.clone();
	}
}
