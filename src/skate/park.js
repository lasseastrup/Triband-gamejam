// Skate surfaces from Featherless's Skatepark.fbx (Assets/Art/Models/Environment/Skatepark), built the way the game's
// Prop_Skatepark prefab marks them: every SPVERT_<name>_<n> mesh is a ridable Transition whose launch boost is n/100
// (QuarterPipeBig_120 throws you 1.2x, Rollers_45 0.45x), every SPGRIND_<name> mesh is a Rail whose spline runs through
// its SPRAILPT_<name>_NN points (surface offset 0.1 m, as on the prefab), and the rest is ground and walls. Each mesh
// is its own trimesh collider, so a transition's top (the pump's lip target) is its own.
//
//   const park = new SkatePark(RAPIER, world);
//   park.add(fbx, { keep: (name) => true, offset, yaw });   // any number of pieces, from any model
//   board = new Skateboard({ ..., park });
import * as THREE from 'three';
import { GROUND_GROUPS, RAIL_GROUPS, groups, G } from './chassis.js';
import { Rail } from './rail.js';

const DECOR = /^(SP_Trees|SP_Floodlights|SP_Graffiti|SP_GroundPaint)$/; // drawn, never collided with (paint, poles, crowns)

export class SkatePark {
	constructor(RAPIER, world) {
		this.RAPIER = RAPIER;
		this.world = world;
		this.surfaces = new Map(); // collider handle -> { name, transition, topY }
		this.rails = new Map(); // collider handle -> Rail
		this.railList = [];
		this.transitions = [];
		this.colliders = [];
	}

	surfaceOf(collider) {
		return this.surfaces.get(collider.handle) ?? null;
	}

	railOf(collider) {
		return this.rails.get(collider.handle) ?? null;
	}

	/**
	 * Adds the meshes of a park model (already scaled to metres and placed in the scene: the colliders are built from
	 * each mesh's world matrix). keep(name) picks the pieces; walkOnly: extra boxes that stop the walker, not the board.
	 */
	add(root, { keep = () => true } = {}) {
		root.updateMatrixWorld(true);
		const points = new Map();
		const meshes = [];
		root.traverse((o) => {
			if (!o.isMesh) return;
			const m = /^SPRAILPT_(.+)_(\d+)$/.exec(o.name);
			if (m) {
				if (!keep(`SPGRIND_${m[1]}`)) return;
				const c = new THREE.Box3().setFromObject(o).getCenter(new THREE.Vector3());
				if (!points.has(m[1])) points.set(m[1], []);
				points.get(m[1]).push([+m[2], c]);
				o.visible = false;
				return;
			}
			if (keep(o.name)) meshes.push(o);
		});
		for (const mesh of meshes) {
			if (DECOR.test(mesh.name)) continue;
			const vert = /^SPVERT_(.+)_(\d+)$/.exec(mesh.name);
			const grind = /^SPGRIND_(.+)$/.exec(mesh.name);
			const collider = this._trimesh(mesh, grind ? RAIL_GROUPS : GROUND_GROUPS);
			if (!collider) continue;
			const box = new THREE.Box3().setFromObject(mesh);
			const info = { name: mesh.name, transition: vert ? { launchBoostScale: +vert[2] / 100, name: vert[1] } : null, topY: box.max.y, box };
			this.surfaces.set(collider.handle, info);
			if (info.transition) this.transitions.push(info);
			if (grind) {
				const pts = (points.get(grind[1]) ?? []).sort((a, b) => a[0] - b[0]).map((p) => p[1]);
				if (pts.length >= 2) {
					const rail = new Rail(grind[1], pts, { surfaceOffset: 0.1 });
					rail.colliders.push(collider);
					rail.box = box;
					this.rails.set(collider.handle, rail);
					this.railList.push(rail);
				}
			}
		}
	}

	_trimesh(mesh, collisionGroups) {
		const g = mesh.geometry;
		const pos = g.attributes.position;
		if (!pos || pos.count < 3) return null;
		const v = new Float32Array(pos.count * 3);
		const p = new THREE.Vector3();
		for (let i = 0; i < pos.count; i++) {
			p.fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld);
			v[i * 3] = p.x;
			v[i * 3 + 1] = p.y;
			v[i * 3 + 2] = p.z;
		}
		let idx;
		if (g.index) idx = new Uint32Array(g.index.array);
		else {
			idx = new Uint32Array(pos.count);
			for (let i = 0; i < pos.count; i++) idx[i] = i;
		}
		// A mirrored world matrix flips the winding; Rapier's trimesh queries are two-sided, so it doesn't matter.
		const desc = this.RAPIER.ColliderDesc.trimesh(v, idx).setCollisionGroups(collisionGroups).setFriction(0.6);
		const c = this.world.createCollider(desc);
		this.colliders.push(c);
		return c;
	}

	/** A plain box of ground (a floor, a wall, a step) for things that aren't from the park model. */
	box(center, half, { yaw = 0, rail = false, walkOnly = false, boardOnly = false } = {}) {
		const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw);
		const groupsFor = walkOnly ? groups(G.WALK_ONLY, 0xffff & ~(G.BOARD | G.GROUND | G.RAIL)) : boardOnly ? groups(G.BOARD_ONLY, G.BOARD) : rail ? RAIL_GROUPS : GROUND_GROUPS;
		const c = this.world.createCollider(this.RAPIER.ColliderDesc.cuboid(half.x, half.y, half.z).setTranslation(center.x, center.y, center.z)
			.setRotation({ x: q.x, y: q.y, z: q.z, w: q.w }).setCollisionGroups(groupsFor));
		if (!walkOnly && !boardOnly) this.surfaces.set(c.handle, { name: 'box', transition: null, topY: center.y + half.y });
		this.colliders.push(c);
		return c;
	}
}
