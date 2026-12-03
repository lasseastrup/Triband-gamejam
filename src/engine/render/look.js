// Flamingo's look, approximately: flat palette colours, light stepped into lit and shadow, hard shadows.
// FBX materials from the game are named after their palette colour (e.g. "6E4A31" or "MAT_63706E"), so the
// colour comes from the name, in sRGB, not from the loader's converted value.
import * as THREE from 'three';
import { FBXLoader } from 'three/addons/loaders/FBXLoader.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import * as SkeletonUtils from 'three/addons/utils/SkeletonUtils.js';

let gradient;
export function toonGradient() {
	if (gradient) return gradient;
	// Two bands: shadow side and lit side. The shadow band is not black; the hemisphere light fills it.
	const data = new Uint8Array([90, 90, 90, 255, 255, 255, 255, 255]);
	gradient = new THREE.DataTexture(data, 2, 1, THREE.RGBAFormat);
	gradient.minFilter = gradient.magFilter = THREE.NearestFilter;
	gradient.needsUpdate = true;
	return gradient;
}

/** A material with the palette look for things that need more than a flat colour (vertex colours, a shader tweak). */
export function toonMaterial({ color = '#ffffff', ...rest } = {}) {
	return new THREE.MeshToonMaterial({ color: new THREE.Color(color), gradientMap: toonGradient(), ...rest });
}

const cache = new Map();
export function paletteMaterial(hex) {
	const key = hex.toLowerCase();
	if (!cache.has(key)) cache.set(key, new THREE.MeshToonMaterial({ color: new THREE.Color(`#${key}`), gradientMap: toonGradient() }));
	return cache.get(key);
}

function hexFromName(name, fallback) {
	const m = /([0-9a-fA-F]{6})\s*$/.exec(name || '');
	return m ? m[1] : fallback.getHexString(THREE.SRGBColorSpace);
}

export function applyPaletteLook(root, { castShadow = true, receiveShadow = true } = {}) {
	root.traverse((o) => {
		if (!o.isMesh) return;
		const swap = (m) => paletteMaterial(hexFromName(m.name, m.color ?? new THREE.Color(0xcccccc)));
		if (Array.isArray(o.material)) {
			const swapped = o.material.map(swap);
			// Same colour twice -> one material; then one draw group per material.
			const unique = [...new Set(swapped)];
			const remap = swapped.map((m) => unique.indexOf(m));
			consolidateGroups(o.geometry, remap);
			o.material = unique.length === 1 ? unique[0] : unique;
		} else {
			o.material = swap(o.material);
		}
		o.castShadow = castShadow;
		o.receiveShadow = receiveShadow;
	});
	return root;
}

// Featherless's foliage (ColorPalette_Foilage): leaf skirts whose lower edge is cut into teeth by the foliage trimsheet
// (an alpha clip), in the game's greens, lighter towards the top, with red berries. Keyed by prop name, then by the FBX's
// material names; the colours are read off the game's render (Lukas, 2026-11-11: "Improve the look of the bushes so
// they better match this image (which shows how they render in featherless)").
const FOLIAGE = {
	// SasBush: three skirts (bottom Mat_0, middle Mat, top Mat_3), each with its berries (Mat_1, Mat_1_0, Mat_1_1).
	SasBush: { Mat_0: '445e30', Mat: '52713a', Mat_3: '628544', Mat_1: 'b44640', Mat_1_0: 'ca5246', Mat_1_1: 'dc5e52' },
};

// The teeth: the trimsheet's (FoilageTrimsheet.png) jagged band, as the uv v of its edge at 256 steps across u
// (two digits each, v = 0.75 + d / 1000); opaque above the edge. The game's skirts use v 0.76..1 of the sheet.
const LEAF_EDGE =
	'46576880766656466177938167534025374962748679716257657483887664524155688271604938273247627774655545465563738170594736304559747669' +
	'62554744577081726354453738455361696558494234404959687782767165605549526476878476686051424047556270787365564840384757667584756453' +
	'42314866766963575145393644526068686255484240485664686460565247434035405062737971645750433638455360655647393745546268635751464035' +
	'41475359564841342720263543536271706253443531364145505559636156524742383846556362514028172240586865625956524946434068646056524743';

let leafAlpha;
/** The foliage trimsheet's cut-out, made from LEAF_EDGE: an alphaMap for v 0.75..1 (its repeat and offset map it). */
export function leafAlphaMap() {
	if (leafAlpha) return leafAlpha;
	const W = 256, H = 64, data = new Uint8Array(W * H * 4).fill(255);
	for (let x = 0; x < W; x++) {
		const edge = 0.75 + Number(LEAF_EDGE.slice(x * 2, x * 2 + 2)) / 1000;
		for (let y = 0; y < H; y++) {
			const v = 0.75 + ((y + 0.5) / H) * 0.25; // row 0 is the texture's bottom
			data[(y * W + x) * 4 + 1] = v >= edge ? 255 : 0; // alphaMap reads green
		}
	}
	leafAlpha = new THREE.DataTexture(data, W, H, THREE.RGBAFormat);
	leafAlpha.wrapS = THREE.RepeatWrapping;
	leafAlpha.wrapT = THREE.ClampToEdgeWrapping;
	leafAlpha.magFilter = THREE.LinearFilter;
	leafAlpha.minFilter = THREE.LinearMipmapLinearFilter;
	leafAlpha.generateMipmaps = true;
	leafAlpha.repeat.set(1, 4); // v 0.75..1 onto the texture's 0..1
	leafAlpha.offset.set(0, -3);
	leafAlpha.needsUpdate = true;
	return leafAlpha;
}

const foliageCache = new Map();
function foliageMaterial(hex) {
	const key = hex.toLowerCase();
	if (!foliageCache.has(key)) {
		foliageCache.set(key, new THREE.MeshToonMaterial({
			color: new THREE.Color(`#${key}`), gradientMap: toonGradient(),
			alphaMap: leafAlphaMap(), alphaTest: 0.5, alphaToCoverage: true, // the game's alpha clip and AlphaToMask
		}));
	}
	return foliageCache.get(key);
}

function applyFoliageLook(root, colours) {
	root.traverse((o) => {
		if (!o.isMesh) return;
		const swap = (m) => (colours[m.name] ? foliageMaterial(colours[m.name]) : paletteMaterial(hexFromName(m.name, m.color ?? new THREE.Color(0xcccccc))));
		if (Array.isArray(o.material)) {
			const swapped = o.material.map(swap);
			const unique = [...new Set(swapped)];
			consolidateGroups(o.geometry, swapped.map((m) => unique.indexOf(m)));
			o.material = unique.length === 1 ? unique[0] : unique;
		} else {
			o.material = swap(o.material);
		}
		o.castShadow = o.receiveShadow = true;
	});
	return root;
}

// The FBX loader emits one draw group per run of faces, often many more than there are materials (the Sasquatch
// has 154 groups for 10 colours). Re-index the triangles so each material is one contiguous group.
const consolidated = new WeakSet();
function consolidateGroups(g, remap) {
	if (consolidated.has(g) || g.groups.length === 0) return;
	consolidated.add(g);
	const index = g.index ? g.index.array : null;
	const byMat = new Map();
	for (const grp of g.groups) {
		const mat = remap[grp.materialIndex] ?? 0;
		if (!byMat.has(mat)) byMat.set(mat, []);
		const list = byMat.get(mat);
		for (let i = grp.start; i < grp.start + grp.count; i++) list.push(index ? index[i] : i);
	}
	const order = [...byMat.keys()].sort((a, b) => a - b);
	const total = order.reduce((n, m) => n + byMat.get(m).length, 0);
	const out = new Uint32Array(total);
	g.clearGroups();
	let at = 0;
	for (const m of order) {
		const list = byMat.get(m);
		out.set(list, at);
		g.addGroup(at, list.length, m);
		at += list.length;
	}
	g.setIndex(new THREE.BufferAttribute(out, 1));
}

const loader = new FBXLoader();
const pending = new Map();
// `path` is relative to the game's public folder ('models/x.fbx') and resolves against the build's base, so a build
// runs from any folder.
export function loadFBX(path) {
	if (!pending.has(path)) pending.set(path, loader.loadAsync(assetUrl(path)));
	return pending.get(path);
}

// PLANET: a relative base ('./') makes BASE_URL resolve against the page, and our pages sit at different depths
// (index.html, dev/yard.html): resolve public files against the site's root instead. In a build every chunk is
// emitted into assets/, one folder under the root (the variable keeps Vite from treating the URL as an asset import).
const PLANET_UP = '../';
const PLANET_ROOT = import.meta.env?.DEV ? (import.meta.env.BASE_URL ?? '/') : new URL(PLANET_UP, import.meta.url).href; // PLANET: see above
export function assetUrl(path) {
	return PLANET_ROOT + path.replace(/^\//, ''); // PLANET: was (import.meta.env?.BASE_URL ?? '/') + ...
}

// Furniture FBX files are in centimetres; characters and the prototype book are in metres.
// `rotation` (Euler, radians) is applied before re-centring, so the prop still sits on the floor at its origin.
export async function loadProp(name, { scale = 0.01, rotation = null } = {}) {
	const src = await loadFBX(`models/${name}.fbx`);
	const root = new THREE.Group();
	const inner = SkeletonUtils.clone(src); // skinned props (the book) need their own skeleton
	if (FOLIAGE[name]) applyFoliageLook(inner, FOLIAGE[name]);
	else applyPaletteLook(inner);
	inner.scale.multiplyScalar(scale);
	if (rotation) inner.rotation.copy(rotation);
	root.add(inner);
	root.updateMatrixWorld(true);
	const box = new THREE.Box3().setFromObject(root, true);
	inner.position.x -= (box.min.x + box.max.x) / 2;
	inner.position.z -= (box.min.z + box.max.z) / 2;
	inner.position.y -= box.min.y;
	root.userData.size = box.getSize(new THREE.Vector3());
	return root;
}

export function box(w, h, d, hex) {
	const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), paletteMaterial(hex));
	m.castShadow = m.receiveShadow = true;
	return m;
}

// Bakes a loaded prop (skinned or not) into plain geometry in the prop root's space, one part per mesh, so it can
// be drawn as an InstancedMesh. Skinned meshes are evaluated in their current (bind) pose.
export function bakeParts(root) {
	root.updateMatrixWorld(true);
	const toRoot = new THREE.Matrix4().copy(root.matrixWorld).invert();
	const parts = [];
	const v = new THREE.Vector3();
	root.traverse((o) => {
		if (!o.isMesh) return;
		const src = o.geometry;
		const pos = src.attributes.position;
		const out = new Float32Array(pos.count * 3);
		const m = new THREE.Matrix4().multiplyMatrices(toRoot, o.matrixWorld);
		for (let i = 0; i < pos.count; i++) {
			v.fromBufferAttribute(pos, i);
			if (o.isSkinnedMesh) o.applyBoneTransform(i, v);
			v.applyMatrix4(m);
			out.set([v.x, v.y, v.z], i * 3);
		}
		const g = new THREE.BufferGeometry();
		g.setAttribute('position', new THREE.BufferAttribute(out, 3));
		if (src.attributes.uv) g.setAttribute('uv', src.attributes.uv.clone()); // a cut-out (foliage) needs them
		if (src.index) g.setIndex(src.index.clone());
		for (const grp of src.groups) g.addGroup(grp.start, grp.count, grp.materialIndex);
		g.computeVertexNormals();
		parts.push({ geometry: g, material: o.material });
	});
	return parts;
}

export function instanced(parts, matrices) {
	const group = new THREE.Group();
	for (const { geometry, material } of parts) {
		const im = new THREE.InstancedMesh(geometry, material, matrices.length);
		matrices.forEach((mat, i) => im.setMatrixAt(i, mat));
		im.castShadow = im.receiveShadow = true;
		im.computeBoundingSphere();
		group.add(im);
	}
	return group;
}

/**
 * A prop built from many small palette meshes (a fence, a feeder, a sign) as one mesh per material: fewer draw calls
 * on the phone. Every part is baked into the group's own space; returns a new group at the same place. Uvs are kept
 * only for materials with a texture (a map or an alphaMap). A mesh with several materials (a game model: a car body's paint, glass and trim
 * in one mesh, with geometry groups) is split by its groups first, and each part goes in with its own material.
 */
export function mergeByMaterial(group) {
	group.updateMatrixWorld(true);
	const inv = new THREE.Matrix4().copy(group.matrixWorld).invert();
	const byMat = new Map();
	const add = (mat, g) => {
		if (!byMat.has(mat)) byMat.set(mat, []);
		byMat.get(mat).push(g);
	};
	const keep = (k, mat) => k === 'position' || k === 'normal' || (k === 'uv' && (mat.map || mat.alphaMap));
	group.traverse((o) => {
		if (!o.isMesh) return;
		const g = (o.geometry.index ? o.geometry.toNonIndexed() : o.geometry.clone()).applyMatrix4(new THREE.Matrix4().multiplyMatrices(inv, o.matrixWorld));
		if (!Array.isArray(o.material)) {
			for (const k of Object.keys(g.attributes)) if (!keep(k, o.material)) g.deleteAttribute(k);
			return add(o.material, g);
		}
		// Several materials: one part per geometry group (start and count are vertices, now it is not indexed); with no
		// groups the whole mesh is drawn with the first material, as three draws it
		const groups = g.groups.length ? g.groups : [{ start: 0, count: g.attributes.position.count, materialIndex: 0 }];
		for (const { start, count, materialIndex } of groups) {
			const mat = o.material[materialIndex];
			if (!mat || count <= 0) continue;
			const part = new THREE.BufferGeometry();
			for (const [k, attr] of Object.entries(g.attributes)) {
				if (!keep(k, mat)) continue;
				part.setAttribute(k, new THREE.BufferAttribute(attr.array.slice(start * attr.itemSize, (start + count) * attr.itemSize), attr.itemSize, attr.normalized));
			}
			add(mat, part);
		}
	});
	const out = new THREE.Group();
	out.position.copy(group.position);
	out.quaternion.copy(group.quaternion);
	out.scale.copy(group.scale);
	for (const [mat, list] of byMat) {
		const m = new THREE.Mesh(mergeGeometries(list), mat);
		m.castShadow = m.receiveShadow = !mat.isMeshBasicMaterial;
		out.add(m);
	}
	return out;
}
