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
	}

	fixedStep(dt) {
		const B = this.board, S = B.state, ch = B.chassis, T = OLLIE;
		if (!T.vertEnabled) {
			S.ballisticLaunchActive = false;
			return;
		}
		S.ballisticPlainGravity = T.vertPlainGravityPop;
		const grounded = S.anyProbeGrounded;
		const n = S.groundNormal;
		const now = B.time;
		let velocity = ch.linearVelocity.clone();
		const currentAngle = grounded ? angle(n, UP) : 0;
		const markedRidable = !T.requireMarkedTransition || !!S.currentTransition;
		const onSteep = grounded && currentAngle >= T.vertMinAngle && markedRidable;
		if (onSteep) {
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
		velocity = alongLip.addScaledVector(upRamp, reentryDrift).add(new THREE.Vector3(0, launchUpSpeed, 0));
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
