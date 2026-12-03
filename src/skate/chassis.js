// The board's physics body: a Rapier dynamic rigid body with Unity's Rigidbody semantics on top, so Featherless's
// skate modules port line by line. Reads (position, rotation, velocities) are the live values; AddForce and AddTorque
// queue accelerations that apply when the tick ends (flush), as in PhysX; setting a velocity applies at once. The body
// itself (gravity, collisions with walls, CCD) is Rapier's. Featherless's chassis: 75 kg, centre of mass 0.25 m under
// the origin, a hand-set inertia (104.85, 0.906, 104.85), frictionless colliders (NoFrictionNoBounce).
import * as THREE from 'three';

// Collision groups (Rapier: membership << 16 | filter). The park's surfaces are GROUND (the hover probes see them),
// rails and ledges are RAIL (only the grind's sweep and the deck see them), the board is BOARD, the walking player keeps
// Rapier's default (member of everything), and WALK_ONLY walls stop the walker but not the board (the bowl's rim).
export const G = { GROUND: 0x0001, RAIL: 0x0002, BOARD: 0x0004, PROP: 0x0010, WALK_ONLY: 0x0020, BOARD_ONLY: 0x0040 };
export const groups = (member, filter) => ((member & 0xffff) << 16) | (filter & 0xffff);
export const GROUND_GROUPS = groups(G.GROUND, 0xffff);
export const RAIL_GROUPS = groups(G.RAIL, 0xffff & ~G.GROUND);
const BOARD_GROUPS = groups(G.BOARD, G.GROUND | G.RAIL | G.PROP | G.BOARD_ONLY);
const BOARD_GRINDING_GROUPS = groups(G.BOARD, G.GROUND | G.PROP | G.BOARD_ONLY);
export const PROBE_GROUPS = groups(0xffff, G.GROUND | G.PROP);
export const RAIL_QUERY_GROUPS = groups(0xffff, G.RAIL);
export const SOLID_QUERY_GROUPS = groups(0xffff, G.GROUND | G.RAIL | G.PROP);

const _v = new THREE.Vector3();
const _m = new THREE.Matrix3();
const _q = new THREE.Quaternion();

export class Chassis {
	/**
	 * at: the origin's world position; yaw: heading (rad, 0 = +Z). Colliders in the chassis' local frame, as on the
	 * prefab's Container: the deck box, the nose and tail capsules, the rider's body capsule and the reach band.
	 */
	constructor(RAPIER, world, { at, yaw = 0, mass = 75, comY = -0.25, inertia = [104.850494, 0.9056283, 104.850494], gravity = 9.81 }) {
		this.RAPIER = RAPIER;
		this.world = world;
		this.mass = mass;
		this.comLocal = new THREE.Vector3(0, comY, 0);
		this.inertia = new THREE.Vector3(...inertia);
		const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw);
		const desc = RAPIER.RigidBodyDesc.dynamic()
			.setTranslation(at.x, at.y, at.z)
			.setRotation({ x: q.x, y: q.y, z: q.z, w: q.w })
			.setLinearDamping(0)
			.setAngularDamping(0)
			.setCcdEnabled(true)
			.setCanSleep(false)
			.setAdditionalMassProperties(mass, { x: 0, y: comY, z: 0 }, { x: inertia[0], y: inertia[1], z: inertia[2] }, { x: 0, y: 0, z: 0, w: 1 });
		this.body = world.createRigidBody(desc);
		// The world's gravity is the walker's (2 g, the game's character feel); the board falls at Unity's 9.81.
		this.body.setGravityScale(gravity / Math.abs(world.gravity.y || 9.81), true);
		const add = (shapeDesc, x, y, z, rot) => {
			shapeDesc.setTranslation(x, y, z).setDensity(0).setFriction(0).setRestitution(0)
				.setFrictionCombineRule(RAPIER.CoefficientCombineRule.Multiply)
				.setRestitutionCombineRule(RAPIER.CoefficientCombineRule.Multiply)
				.setCollisionGroups(BOARD_GROUPS)
				.setActiveEvents(RAPIER.ActiveEvents.COLLISION_EVENTS);
			if (rot) shapeDesc.setRotation(rot);
			return world.createCollider(shapeDesc, this.body);
		};
		const across = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), -Math.PI / 2); // capsule along x
		this.colliders = [
			this.deck = add(RAPIER.ColliderDesc.cuboid(0.155, 0.0386, 0.441), 0, 0.15836, -0.0002),
			add(RAPIER.ColliderDesc.capsule(0.1149, 0.0426), 0, 0.159, 0.45, across),
			add(RAPIER.ColliderDesc.capsule(0.1149, 0.0426), 0, 0.159, -0.45, across),
			this.bodyCollider = add(RAPIER.ColliderDesc.capsule(0.27, 0.16), 0, 0.909, 0),
			add(RAPIER.ColliderDesc.cuboid(0.156, 0.055, 0.6), 0, 0.425, 0),
		];
		this.deckHalf = new THREE.Vector3(0.155, 0.0386, 0.441);
		this.deckCenter = new THREE.Vector3(0, 0.15836, -0.0002);
		this.deckShape = new RAPIER.Cuboid(0.155, 0.0386, 0.441);
		// Live state (Unity's reads) and the queues that apply when the tick ends.
		this.position = new THREE.Vector3(at.x, at.y, at.z);
		this.rotation = q.clone();
		this.linearVelocity = new THREE.Vector3();
		this.angularVelocity = new THREE.Vector3();
		this.accLinear = new THREE.Vector3();
		this.accAngular = new THREE.Vector3();
		this.deltaV = new THREE.Vector3();
		this.prev = { position: this.position.clone(), rotation: this.rotation.clone() };
		this.rotationFrozen = false;
		this._dirty = false;
		this.forward = new THREE.Vector3();
		this.up = new THREE.Vector3();
		this.right = new THREE.Vector3();
		this._axes();
	}

	_axes() {
		this.forward.set(0, 0, 1).applyQuaternion(this.rotation);
		this.up.set(0, 1, 0).applyQuaternion(this.rotation);
		this.right.set(1, 0, 0).applyQuaternion(this.rotation);
	}

	/** Reads the body back after the world stepped (and keeps the last pose for interpolation). */
	sync() {
		this.prev.position.copy(this.position);
		this.prev.rotation.copy(this.rotation);
		const t = this.body.translation(), r = this.body.rotation(), v = this.body.linvel(), w = this.body.angvel();
		this.position.set(t.x, t.y, t.z);
		this.rotation.set(r.x, r.y, r.z, r.w);
		this.linearVelocity.set(v.x, v.y, v.z);
		this.angularVelocity.set(w.x, w.y, w.z);
		this._axes();
	}

	/** Puts the body somewhere at once, still (a mount, a reset). Both interpolation ends, so nothing streaks. */
	teleport(pos, rot) {
		this.position.copy(pos);
		if (rot) this.rotation.copy(rot);
		this.prev.position.copy(this.position);
		this.prev.rotation.copy(this.rotation);
		this.linearVelocity.set(0, 0, 0);
		this.angularVelocity.set(0, 0, 0);
		this.accLinear.set(0, 0, 0);
		this.accAngular.set(0, 0, 0);
		this.deltaV.set(0, 0, 0);
		this.body.setTranslation({ x: pos.x, y: pos.y, z: pos.z }, true);
		this.body.setRotation({ x: this.rotation.x, y: this.rotation.y, z: this.rotation.z, w: this.rotation.w }, true);
		this.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
		this.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
		this._axes();
	}

	get worldCenterOfMass() {
		return _v.copy(this.comLocal).applyQuaternion(this.rotation).add(this.position);
	}

	/** World point from a local one. */
	toWorld(local, out = new THREE.Vector3()) {
		return out.copy(local).applyQuaternion(this.rotation).add(this.position);
	}

	/** Velocity of a world point on the body (the live values). */
	getPointVelocity(p, out = new THREE.Vector3()) {
		const com = this.worldCenterOfMass;
		const rx = p.x - com.x, ry = p.y - com.y, rz = p.z - com.z;
		const w = this.angularVelocity;
		return out.set(this.linearVelocity.x + (w.y * rz - w.z * ry), this.linearVelocity.y + (w.z * rx - w.x * rz), this.linearVelocity.z + (w.x * ry - w.y * rx));
	}

	/** Unity's AddForce: 'force' (N), 'acceleration', 'velocityChange' (applied at the end of the tick, like PhysX). */
	addForce(f, mode = 'force') {
		if (mode === 'acceleration') this.accLinear.add(f);
		else if (mode === 'velocityChange') this.deltaV.add(f);
		else this.accLinear.addScaledVector(f, 1 / this.mass);
	}

	/** A force (N) at a world point: its share on the centre of mass and its turn through the inertia. */
	addForceAtPosition(f, p) {
		this.accLinear.addScaledVector(f, 1 / this.mass);
		const com = this.worldCenterOfMass;
		const r = new THREE.Vector3(p.x - com.x, p.y - com.y, p.z - com.z);
		this.addTorque(r.cross(f), 'force');
	}

	/** Unity's AddTorque: 'force' (N m, through the inertia) or 'acceleration' (rad/s², mass and inertia ignored). */
	addTorque(t, mode = 'force') {
		if (mode === 'acceleration') {
			this.accAngular.add(t);
			return;
		}
		// α = R I^-1 R^T τ, the inertia diagonal in the body's frame.
		_q.copy(this.rotation).invert();
		const local = _v.copy(t).applyQuaternion(_q);
		local.set(local.x / this.inertia.x, local.y / this.inertia.y, local.z / this.inertia.z).applyQuaternion(this.rotation);
		this.accAngular.add(local);
	}

	setLinearVelocity(v) {
		this.linearVelocity.copy(v);
		this._dirty = true;
	}

	setAngularVelocity(w) {
		this.angularVelocity.copy(w);
		this._dirty = true;
	}

	/** Sets the rotation at once (the grind poses the board on the rail every tick). */
	setRotation(q) {
		this.rotation.copy(q);
		this.body.setRotation({ x: q.x, y: q.y, z: q.z, w: q.w }, true);
		this._axes();
	}

	/** The grind freezes rotation: physics stops turning the board, the grind turns it itself. */
	freezeRotation(on) {
		this.rotationFrozen = on;
		this.body.lockRotations(on, true);
		if (!on) this.body.setAdditionalMassProperties(this.mass, { x: 0, y: this.comLocal.y, z: 0 }, { x: this.inertia.x, y: this.inertia.y, z: this.inertia.z }, { x: 0, y: 0, z: 0, w: 1 }, true);
	}

	/** Grinding, the deck slides through the rail it is on (Featherless ignores the chassis-rail contacts). */
	ignoreRails(on) {
		for (const c of this.colliders) c.setCollisionGroups(on ? BOARD_GRINDING_GROUPS : BOARD_GROUPS);
	}

	/** The rider is off: the board rolls as a plain body, but the rider's body capsule goes. */
	setRiderCollider(on) {
		this.bodyCollider.setEnabled(on);
	}

	/** Ends the tick: the queued accelerations and velocity changes go into the body, then the world steps it. */
	flush(dt) {
		const v = _v.copy(this.linearVelocity).addScaledVector(this.accLinear, dt).add(this.deltaV);
		this.body.setLinvel({ x: v.x, y: v.y, z: v.z }, true);
		if (!this.rotationFrozen) {
			const w = this.angularVelocity.clone().addScaledVector(this.accAngular, dt);
			this.body.setAngvel({ x: w.x, y: w.y, z: w.z }, true);
		} else this.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
		this.accLinear.set(0, 0, 0);
		this.accAngular.set(0, 0, 0);
		this.deltaV.set(0, 0, 0);
		this._dirty = false;
	}

	/** The pose between the last two ticks, for drawing. */
	interpolate(alpha, outPos, outRot) {
		outPos.lerpVectors(this.prev.position, this.position, alpha);
		outRot.slerpQuaternions(this.prev.rotation, this.rotation, alpha);
	}

	dispose() {
		this.world.removeRigidBody(this.body);
	}
}

// ---- Queries, in Unity's shape: { distance, point, normal, collider } or null --------------------------------------

/** A ray against the surfaces in `filterGroups` (default: the ground the probes stand on). */
export function raycast(RAPIER, world, origin, dir, maxDistance, { filterGroups = PROBE_GROUPS, excludeBody, out } = {}) {
	const ray = new RAPIER.Ray({ x: origin.x, y: origin.y, z: origin.z }, { x: dir.x, y: dir.y, z: dir.z });
	const hit = world.castRayAndGetNormal(ray, maxDistance, true, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, filterGroups, undefined, excludeBody);
	if (!hit) return null;
	const toi = hit.timeOfImpact ?? hit.toi ?? hit.time_of_impact;
	const o = out ?? { point: new THREE.Vector3(), normal: new THREE.Vector3(), distance: 0, collider: null };
	o.distance = toi;
	o.point.set(origin.x + dir.x * toi, origin.y + dir.y * toi, origin.z + dir.z * toi);
	o.normal.set(hit.normal.x, hit.normal.y, hit.normal.z);
	o.collider = hit.collider;
	return o;
}

/** Sweeps a shape along `dir` up to `maxDistance`: the first hit, or null. A hit at distance 0 started inside. */
export function shapeCast(RAPIER, world, shape, pos, rot, dir, maxDistance, { filterGroups = SOLID_QUERY_GROUPS, excludeBody, predicate } = {}) {
	const hit = world.castShape({ x: pos.x, y: pos.y, z: pos.z }, { x: rot.x, y: rot.y, z: rot.z, w: rot.w }, { x: dir.x, y: dir.y, z: dir.z }, shape, 0, maxDistance, true,
		RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, filterGroups, undefined, excludeBody, predicate);
	if (!hit) return null;
	const toi = hit.time_of_impact ?? hit.timeOfImpact ?? hit.toi;
	// rapier3d-compat 0.21 (measured): witness1/normal1 are the hit collider's contact point and outward normal in world
	// space; witness2/normal2 are the cast shape's, in its own local frame.
	const n = hit.normal1, w = hit.witness1;
	return { distance: toi, point: new THREE.Vector3(w.x, w.y, w.z), normal: new THREE.Vector3(n.x, n.y, n.z).normalize(), collider: hit.collider };
}
