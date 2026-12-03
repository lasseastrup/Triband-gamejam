// The skate camera: Featherless's skateboard CarCamera (a Cinemachine follow camera, offset 2.2 m up and 5.5 m back,
// position damping 1, rotation damping 3, a composer holding the board a little above the middle, FOV 45) with its two
// extensions: SkateFramingExtension (the follow anchor faces travel, looks ahead, eases its height in the air and swings
// side-on in pipe airs) and VehicleCameraDynamicsExtension (the FOV widens with speed). It blends in from the diorama
// camera over 0.5 s when you hop on and back when you step off. The stick stays camera-relative (groundBasis).
//
// Like the car's follow camera, this is a step outside the fixed diorama, on purpose (Featherless's skating camera).
import * as THREE from 'three';
import { CAMERA } from './tuning.js';

const LOG_RESIDUAL = Math.log(100); // Cinemachine's damping: 99 % of the way in the damp time
const damp = (dampTime, dt) => (dampTime <= 0 ? 1 : 1 - Math.exp((-LOG_RESIDUAL * dt) / dampTime));
const rate = (smoothness, dt) => (dt <= 0 ? 1 : 1 - Math.exp(-smoothness * dt));
const smooth = (t) => t * t * (3 - 2 * t);
const UP = new THREE.Vector3(0, 1, 0);
const flat = (v) => {
	const f = new THREE.Vector3(v.x, 0, v.z);
	return f.lengthSq() > 1e-6 ? f.normalize() : null;
};
// FEATHERLESS 2026-11-09 (port gap; SkateFramingExtension.UpdateHeading): Unity's Vector3.Slerp between two flat unit
// headings is a turn about up by a share of the angle between them. A lerp then normalize barely turns at first when the
// two are nearly opposite (a rail reversing, a respawn facing back), and is not a share of the angle.
const slerpFlat = (from, to, t) => {
	const a = Math.atan2(from.z * to.x - from.x * to.z, from.dot(to));
	return from.applyAxisAngle(UP, a * t).normalize();
};

export class SkateCamera {
	constructor(cam, board) {
		this.cam = cam; // the game's DioramaCamera: its camera object is the one drawn
		this.board = board;
		this.on = false;
		this.w = 0; // blend weight 0..1 from the diorama
		this.heading = new THREE.Vector3(0, 0, 1);
		this.lookAhead = new THREE.Vector3();
		this.anchor = new THREE.Vector3();
		this.anchorY = 0;
		this.verticalFollow = CAMERA.groundVerticalFollow;
		this.followRot = new THREE.Quaternion();
		this.pos = new THREE.Vector3();
		this.look = new THREE.Vector3();
		this.fov = CAMERA.fov;
		this.speedFov = 0;
		this.extZ = 0;
		this.extFov = 0;
		this.inTransitionAir = false;
		this.airHeadingTarget = new THREE.Vector3(0, 0, 1);
		this.wasGrounded = true;
		this.airTime = 0;
		this.groundedTime = 0;
		this.takeoffNormal = new THREE.Vector3(0, 1, 0);
		this.takeoffUpSpeed = 0;
		this.recentGroundNormal = new THREE.Vector3(0, 1, 0);
		this.started = false;
		this._chassisPos = new THREE.Vector3();
		this._chassisRot = new THREE.Quaternion();
		this.diorama = { pos: new THREE.Vector3(), quat: new THREE.Quaternion(), fov: 40 };
		// The stick follows this camera while it is on (the engine reads groundBasis each step).
		const original = cam.groundBasis.bind(cam);
		cam.groundBasis = () => (this.w > 0.5 ? this.groundBasis() : original());
	}

	// FEATHERLESS 2026-11-30: new method (camera warp).
	/**
	 * FEATHERLESS 2026-11-30: SkateFramingExtension's WarpCount (e412c8f71/0a9fb5633) with ActorVehicleCameraModule's
	 * PreviousStateIsValid = false. "Picked up and put down (turned round at the hard border, placed on a start line):
	 * frame the new pose at once, as on a mount." Call it after a respawn or any teleport of the board.
	 */
	warp() {
		this.started = false;
	}

	/** On when riding, off when you step off; the blend follows. */
	set(on) {
		if (on && !this.on) this.started = false;
		this.on = on;
	}

	groundBasis() {
		const f = flat(this.cam.camera.getWorldDirection(new THREE.Vector3())) ?? this.heading.clone();
		return { f, r: new THREE.Vector3(-f.z, 0, f.x) };
	}

	_start() {
		const B = this.board;
		this.heading.copy(flat(B.chassis.forward) ?? new THREE.Vector3(0, 0, 1));
		this.lookAhead.set(0, 0, 0);
		this.anchorY = B.chassis.position.y;
		this.verticalFollow = CAMERA.groundVerticalFollow;
		this.inTransitionAir = false;
		this.airTime = this.groundedTime = 0;
		this.wasGrounded = true;
		// FEATHERLESS 2026-11-09 (port gap; SkateFramingExtension.HandleMountEdge, VehicleCameraDynamicsExtension's snap on
		// a fresh camera): the takeoff memory starts over and the speed FOV starts at its target, not where the last ride
		// left it.
		this.recentGroundNormal.set(0, 1, 0);
		this.takeoffNormal.set(0, 1, 0);
		this.takeoffUpSpeed = 0;
		this.snapSpeedFov = true;
		this.followRot.setFromUnitVectors(new THREE.Vector3(0, 0, 1), this.heading);
		this._anchorUpdate(0, true);
		this.pos.copy(this._desiredPos());
		this.look.copy(this.anchor);
		this.started = true;
	}

	/** SkateFramingExtension.DriveAnchor: the anchor the camera follows and looks at. */
	_anchorUpdate(dt, snap = false) {
		const B = this.board, S = B.state, C = CAMERA;
		const chassisPos = this._chassisPos;
		const onRail = S.isGrinding;
		const grounded = S.anyProbeGrounded || onRail;
		const airborne = !grounded;
		const planarSpeed = onRail ? S.grindSpeed : Math.abs(S.forwardSpeed);
		this._transitionState(grounded, onRail, dt);
		// External profile (grind pull-in, pipe-air pull back and FOV), eased.
		const zTarget = onRail && C.grindFraming ? C.grindPullIn : this.inTransitionAir ? -C.transitionPullBack : 0;
		const fovTarget = this.inTransitionAir ? C.transitionFovWiden : 0;
		const k = snap ? 1 : rate(C.externalSmoothness, dt);
		this.extZ += (zTarget - this.extZ) * k;
		this.extFov += (fovTarget - this.extFov) * k;
		// Heading: faces travel; side-on in pipe air.
		const travel = flat(onRail ? B.chassis.linearVelocity : S.travelForward);
		if (this.inTransitionAir) {
			slerpFlat(this.heading, this.airHeadingTarget, snap ? 1 : rate(C.sideOnSmoothness, dt)); // FEATHERLESS 2026-11-09: Vector3.Slerp
		} else if (planarSpeed >= C.minHeadingSpeed && travel) {
			slerpFlat(this.heading, travel, snap ? 1 : rate(C.headingSmoothness, dt)); // FEATHERLESS 2026-11-09: Vector3.Slerp
		}
		// Look ahead along the heading, more with speed.
		const lookTarget = new THREE.Vector3();
		if (C.lookAhead && !this.inTransitionAir) {
			let lead = Math.min(1, planarSpeed / Math.max(0.01, C.lookAheadSpeedReference)) * C.lookAheadDistance;
			if (airborne) lead *= C.airLookAheadFactor;
			lookTarget.copy(this.heading).multiplyScalar(lead);
		}
		this.lookAhead.lerp(lookTarget, snap ? 1 : rate(C.lookAheadSmoothness, dt));
		// Height: tight on the ground, loose in the air, tightening at once when falling.
		let targetVF = this.inTransitionAir ? C.transitionVerticalFollow : airborne ? C.airVerticalFollow : C.groundVerticalFollow;
		const falling = airborne && !this.inTransitionAir && chassisPos.y < this.anchorY;
		if (falling) targetVF = Math.max(targetVF, C.airDescendVerticalFollow);
		if (targetVF < this.verticalFollow || falling) this.verticalFollow = targetVF;
		else this.verticalFollow += (targetVF - this.verticalFollow) * rate(C.verticalFollowSettle, dt);
		this.anchorY += (chassisPos.y - this.anchorY) * (snap ? 1 : rate(this.verticalFollow, dt));
		if (C.maxVerticalLag > 0) this.anchorY = THREE.MathUtils.clamp(this.anchorY, chassisPos.y - C.maxVerticalLag, chassisPos.y + C.maxVerticalLag);
		this.anchor.set(chassisPos.x + this.lookAhead.x, this.anchorY, chassisPos.z + this.lookAhead.z);
	}

	_transitionState(grounded, onRail, dt) {
		const S = this.board.state, C = CAMERA, ch = this.board.chassis;
		if (grounded) {
			this.recentGroundNormal.copy(onRail ? UP : S.groundNormal);
			this.groundedTime += dt;
			this.airTime = 0;
		} else {
			this.groundedTime = 0;
			this.airTime += dt;
		}
		if (this.wasGrounded && !grounded) {
			this.takeoffNormal.copy(this.recentGroundNormal);
			this.takeoffUpSpeed = ch.linearVelocity.y;
		}
		this.wasGrounded = grounded;
		const launching = C.transitionCamera && S.ballisticLaunchActive;
		const tilt = Math.acos(THREE.MathUtils.clamp(this.takeoffNormal.y, -1, 1)) * (180 / Math.PI);
		const derivedRampAir = C.transitionCamera && !grounded && this.airTime >= C.transitionMinAirTime && tilt >= C.transitionMinTilt && this.takeoffUpSpeed >= C.transitionMinUpSpeed;
		let shouldBeOn;
		if (onRail) shouldBeOn = false;
		else if (launching) shouldBeOn = true;
		else if (grounded) shouldBeOn = this.inTransitionAir && this.groundedTime < C.landingGroundedTime;
		else shouldBeOn = this.inTransitionAir || derivedRampAir;
		if (shouldBeOn && !this.inTransitionAir) {
			const basis = this.heading.clone();
			const side = new THREE.Vector3().crossVectors(UP, basis).normalize();
			// FEATHERLESS 2026-11-09 (port gap): "Vector3.Slerp(basis, side, _sideOnAmount)", 0.7 of the 90 deg (63 deg), where
			// the lerp gave 66.8 deg.
			this.airHeadingTarget.copy(slerpFlat(basis.clone(), side, C.sideOnAmount));
		}
		this.inTransitionAir = shouldBeOn;
	}

	_desiredPos() {
		const offset = new THREE.Vector3(0, CAMERA.followUp, -CAMERA.followBack + this.extZ);
		return offset.applyQuaternion(this.followRot).add(this.anchor);
	}

	/** Per frame, after the diorama camera rendered: the skate camera's pose, blended over it. */
	render(alpha, frameDt) {
		frameDt = Math.max(0, frameDt); // the shell can hand a negative frame after advance() (tests)
		const C = CAMERA, B = this.board, camera = this.cam.camera;
		const target = this.on ? 1 : 0;
		const bs = Math.max(0.01, C.blendSeconds);
		this.w = THREE.MathUtils.clamp(this.w + ((this.on ? 1 : -1) * frameDt) / bs, 0, 1);
		if (this.w <= 0 && target === 0) return;
		B.chassis.interpolate(alpha, this._chassisPos, this._chassisRot);
		if (!this.started) this._start();
		this._anchorUpdate(frameDt);
		// Follow (LockToTarget): the offset turns with the anchor's facing, damped; the position damped behind it.
		const goalRot = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), this.heading);
		this.followRot.slerp(goalRot, damp(C.rotationDamping, frameDt));
		const desired = this._desiredPos();
		this.pos.lerp(desired, damp(C.positionDamping, frameDt));
		// Never more than a few metres behind (a teleport, a fast drop).
		if (this.pos.distanceTo(desired) > 6) this.pos.copy(desired).addScaledVector(this.pos.clone().sub(desired).normalize(), 6);
		// Composer: aim at the anchor, damped, holding it a little above the middle of the screen.
		this.look.lerp(this.anchor, damp(C.aimDamping, frameDt));
		const speed = Math.abs(B.state.forwardSpeed);
		const speedFov = C.speedFovWiden * Math.min(1, speed / Math.max(0.01, C.fovSpeedReference));
		this.speedFov += (speedFov - this.speedFov) * (this.snapSpeedFov ? 1 : rate(C.fovSmoothness, frameDt));
		this.snapSpeedFov = false;
		const fov = C.fov + this.speedFov + this.extFov;
		// The diorama's pose this frame, then the blend (ease in-out, as the mount's custom blend).
		this.diorama.pos.copy(camera.position);
		this.diorama.quat.copy(camera.quaternion);
		this.diorama.fov = camera.fov;
		const skate = new THREE.Object3D();
		skate.position.copy(this.pos);
		const dist = this.pos.distanceTo(this.look);
		const halfV = THREE.MathUtils.degToRad(fov / 2);
		const aimAt = this.look.clone().add(new THREE.Vector3(0, -C.screenY * Math.tan(halfV) * dist, 0));
		skate.lookAt(aimAt); // an Object3D's lookAt points +Z; the camera needs -Z: turn it round
		skate.rotateY(Math.PI);
		const w = smooth(this.w);
		camera.position.lerpVectors(this.diorama.pos, skate.position, w);
		camera.quaternion.slerpQuaternions(this.diorama.quat, skate.quaternion, w);
		const f = THREE.MathUtils.lerp(this.diorama.fov, fov, w);
		if (camera.fov !== f) {
			camera.fov = f;
			camera.updateProjectionMatrix();
		}
	}
}
