// Pushing: Featherless's ActorVehicleSkatePumpModule. "A forward push on the rider's SkatePump animation event": the
// rider's push loop (Push_Slow / Push_Fast, rider.js) calls handlePump() at its foot-down frame. A held stick keeps the
// loop playing (the Pump intent), its cadence follows speed (PumpSpeed), a kick start fakes the first push at once, and
// above the cap the speed decays while the stick is held.
import * as THREE from 'three';
import { PUMP } from './tuning.js';
import { angle, clamp01, lerp, projectOnPlane, slerpVec, UP } from './drive.js';

const DECAY_TILT_FADE_START = 20, DECAY_TILT_FADE_END = 45;

export class SkatePump {
	constructor(board) {
		this.board = board;
		this.active = true;
		this.intent = 0; // the Pump animator param
		this.pumpSpeed = PUMP.pumpSpeedAtStandstill; // the PumpSpeed param
		this.effort = 0; // MoveEffort: blends Push_Slow (0) to Push_Fast (1)
		this.pushTimeRemaining = 0;
		this.pushAcceleration = 0;
		this.pushStanceSign = 1;
		this.throttleWasActive = false;
		this.kickStartCooldownRemaining = 0;
	}

	setActive(on) {
		this.active = on;
		if (!on) {
			this.pushTimeRemaining = 0;
			this.effort = 0;
		}
	}

	/** Per frame (Unity's OnUpdate): the animator params and the kick start. */
	update(dt) {
		const S = this.board.state, T = PUMP;
		if (!this.active || !this.board.input.hasDriver) return;
		this.updateKickStart(dt);
		const grounded = S.anyProbeGrounded;
		const wantsPump = grounded && !S.isTucked && !this.onSteepTransition() && S.throttle > T.throttleDeadzone;
		this.intent = lerp(this.intent, wantsPump ? 1 : 0, 1 - Math.exp(-T.intentSmoothing * dt));
		const speedFraction = clamp01(Math.abs(S.forwardSpeed) / Math.max(0.01, S.topSpeed));
		this.pumpSpeed = lerp(this.pumpSpeed, lerp(T.pumpSpeedAtStandstill, T.pumpSpeedAtTopSpeed, speedFraction), 1 - Math.exp(-T.pumpSpeedSmoothing * dt));
		// "Full effort while pushing up to speed, fading out toward the cap."
		const cap = Math.max(0.01, S.topSpeed * T.topSpeedFraction);
		const speedRatio = (S.stanceSign * S.forwardSpeed) / cap;
		const fade = 1 - clamp01((speedRatio - T.effortFadeStart) / Math.max(0.01, 1 - T.effortFadeStart));
		const target = wantsPump ? clamp01(S.throttle) * fade : 0;
		this.effort = lerp(this.effort, target, 1 - Math.exp(-(target > this.effort ? T.effortRiseRate : T.effortFallRate) * dt));
	}

	updateKickStart(dt) {
		const S = this.board.state, T = PUMP;
		if (this.kickStartCooldownRemaining > 0) this.kickStartCooldownRemaining -= dt;
		const throttleActive = S.throttle > T.throttleDeadzone;
		const started = throttleActive && !this.throttleWasActive;
		this.throttleWasActive = throttleActive;
		if (!T.kickStart || !started || this.kickStartCooldownRemaining > 0) return;
		if (!S.anyProbeGrounded || S.ballisticLaunchActive || S.isReverting || S.isTucked || this.onSteepTransition()) return;
		if (Math.abs(S.stanceSign * S.forwardSpeed) >= T.kickStartMaxSpeed) return;
		this.applyPumpPush(T.kickStartImpulseScale);
		this.kickStartCooldownRemaining = T.kickStartCooldown;
		this.board.events.push({ type: 'push', kick: true });
	}

	/** The push clip's SkatePump event: "A committed push applies regardless of the current stick." */
	handlePump() {
		const S = this.board.state;
		if (!this.active || !S.anyProbeGrounded || S.ballisticLaunchActive || S.isReverting || S.isTucked || this.onSteepTransition()) return;
		this.applyPumpPush(1);
	}

	applyPumpPush(impulseScale) {
		const S = this.board.state, T = PUMP;
		const travelSpeed = S.stanceSign * S.forwardSpeed;
		const cap = S.topSpeed * T.topSpeedFraction;
		const impulse = T.pumpImpulse * impulseScale;
		if (T.softPush) {
			const headroom = clamp01(1 - travelSpeed / Math.max(0.01, cap));
			const floor = T.maxTransitionTilt > 0 && S.currentTransition ? 0 : T.minPushScale;
			const scale = lerp(floor, 1, headroom);
			if (scale <= 0) return;
			const duration = Math.max(0.02, T.pushDuration);
			this.pushAcceleration = (impulse * scale) / duration;
			this.pushTimeRemaining = duration;
			this.pushStanceSign = S.stanceSign;
			return;
		}
		if (travelSpeed >= cap) return;
		const dir = this.pushDirection();
		this.board.chassis.addForce(dir.multiplyScalar(impulse * this.uphillPushScale(dir)), 'velocityChange');
	}

	fixedStep(dt) {
		if (!this.active) {
			this.pushTimeRemaining = 0;
			return;
		}
		this.applyPushWindow(dt);
		this.applyOverspeedDecay();
	}

	applyPushWindow(dt) {
		const S = this.board.state;
		if (this.pushTimeRemaining <= 0) return;
		if (!S.anyProbeGrounded || S.ballisticLaunchActive || S.isReverting || S.isTucked || this.onSteepTransition() || S.stanceSign !== this.pushStanceSign) {
			this.pushTimeRemaining = 0;
			return;
		}
		this.pushTimeRemaining -= dt;
		const dir = this.pushDirection();
		this.board.chassis.addForce(dir.multiplyScalar(this.pushAcceleration * this.uphillPushScale(dir)), 'acceleration');
	}

	onSteepTransition() {
		const S = this.board.state;
		return PUMP.maxTransitionTilt > 0 && S.anyProbeGrounded && !!S.currentTransition && angle(S.groundNormal, UP) > PUMP.maxTransitionTilt;
	}

	uphillPushScale(dir) {
		const S = this.board.state;
		if (S.climbPushScale >= 1) return 1;
		return dir.dot(projectOnPlane(UP, S.groundNormal)) > 0 ? S.climbPushScale : 1;
	}

	/** "Bleeds speed above the cap while the stick is held." */
	applyOverspeedDecay() {
		const S = this.board.state, T = PUMP;
		if (!T.overspeedDecay || S.throttle <= T.throttleDeadzone) return;
		if (!S.anyProbeGrounded || S.ballisticLaunchActive || S.isReverting || S.isTucked) return;
		if (T.maxTransitionTilt > 0 && S.currentTransition) return;
		const overshoot = S.stanceSign * S.forwardSpeed - S.topSpeed * T.topSpeedFraction;
		if (overshoot <= 0) return;
		const tilt = angle(S.groundNormal, UP);
		const tiltScale = 1 - clamp01((tilt - DECAY_TILT_FADE_START) / (DECAY_TILT_FADE_END - DECAY_TILT_FADE_START));
		if (tiltScale <= 0) return;
		this.board.chassis.addForce(this.pushDirection().multiplyScalar(-overshoot * T.overspeedDecayRate * tiltScale), 'acceleration');
	}

	/** "Travel direction with fallbacks", leaning toward the heading assist's desired direction. */
	pushDirection() {
		const S = this.board.state;
		let forward = S.travelForward.clone();
		if (forward.lengthSq() < 1e-4) forward.copy(S.yawForward);
		if (forward.lengthSq() < 1e-4) forward.copy(this.board.chassis.forward);
		forward.normalize();
		if (S.headingAssistWeight > 0 && S.desiredTravelDirection.lengthSq() > 1e-4) {
			const blended = slerpVec(forward, S.desiredTravelDirection.clone().normalize(), S.headingAssistWeight);
			if (blended.lengthSq() > 1e-4) forward = blended.normalize();
		}
		return forward;
	}
}

export const _unused = THREE;
