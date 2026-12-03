// A grindable rail (Featherless's Rail): a spline centre line through its knots, sampled by arc length, plus where on it
// you can grind. The park's rails come from Skatepark.fbx: each SPGRIND_<name> mesh is the rail's collider and its
// SPRAILPT_<name>_NN points are the spline's knots, in order. The board rides `surfaceOffset` over the centre line.
import * as THREE from 'three';

const SAMPLES_PER_SEGMENT = 24;

export class Rail {
	/** knots: Vector3s in order; closed: a loop. The rail's colliders are given by the park (rail.colliders). */
	constructor(name, knots, { closed = false, surfaceOffset = 0.1, startOffset = 0, endOffset = 0 } = {}) {
		this.name = name;
		this.closed = closed;
		this.surfaceOffset = surfaceOffset;
		this.startOffset = startOffset;
		this.endOffset = endOffset;
		this.colliders = [];
		// A centripetal Catmull-Rom through the knots (Unity's auto-smooth knots pass through them the same way); a
		// straight run of knots stays straight. Sampled densely into a polyline with arc lengths.
		const curve = new THREE.CatmullRomCurve3(knots.map((k) => k.clone()), closed, 'centripetal');
		const n = Math.max(2, (knots.length - (closed ? 0 : 1)) * SAMPLES_PER_SEGMENT + 1);
		this.points = curve.getSpacedPoints(n - 1);
		this.lengths = [0];
		for (let i = 1; i < this.points.length; i++) this.lengths.push(this.lengths[i - 1] + this.points[i].distanceTo(this.points[i - 1]));
		this.length = this.lengths[this.lengths.length - 1];
	}

	/** The grindable range [startT, endT] (the board auto-launches at the bounds). */
	grindRange() {
		if (this.closed || this.length <= 1e-4) return [0, 1];
		let s = THREE.MathUtils.clamp(this.startOffset / this.length, 0, 1);
		let e = THREE.MathUtils.clamp(1 - this.endOffset / this.length, 0, 1);
		if (s > e) s = e = (s + e) / 2;
		return [s, e];
	}

	/** Nearest normalized t (0..1, by arc length) to a world point. */
	closestT(p) {
		let best = Infinity, bestT = 0;
		const P = this.points;
		for (let i = 0; i < P.length - 1; i++) {
			const a = P[i], b = P[i + 1];
			const abx = b.x - a.x, aby = b.y - a.y, abz = b.z - a.z;
			const len2 = abx * abx + aby * aby + abz * abz || 1e-9;
			let u = ((p.x - a.x) * abx + (p.y - a.y) * aby + (p.z - a.z) * abz) / len2;
			u = Math.min(1, Math.max(0, u));
			const dx = a.x + abx * u - p.x, dy = a.y + aby * u - p.y, dz = a.z + abz * u - p.z;
			const d = dx * dx + dy * dy + dz * dz;
			if (d < best) {
				best = d;
				bestT = (this.lengths[i] + (this.lengths[i + 1] - this.lengths[i]) * u) / this.length;
			}
		}
		return bestT;
	}

	/** World position and unit tangent (toward higher t) at normalized t. */
	sample(t, outPos, outTangent) {
		t = this.closed ? ((t % 1) + 1) % 1 : Math.min(1, Math.max(0, t));
		const s = t * this.length;
		const L = this.lengths;
		let lo = 0, hi = L.length - 1;
		while (hi - lo > 1) {
			const mid = (lo + hi) >> 1;
			if (L[mid] <= s) lo = mid;
			else hi = mid;
		}
		const a = this.points[lo], b = this.points[hi];
		const u = (s - L[lo]) / Math.max(1e-9, L[hi] - L[lo]);
		if (outPos) outPos.lerpVectors(a, b, u);
		if (outTangent) {
			outTangent.subVectors(b, a);
			if (outTangent.lengthSq() < 1e-12) outTangent.set(0, 0, 1);
			outTangent.normalize();
		}
	}
}
