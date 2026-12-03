// Checks public/models/bear.glb against the Sasquatch it was retargeted from, the way the game will see both: three.js
// loaders, the clips posed bone by bone. Run from the repo root (the Sasquatch files are not in this repo):
//
//   node art/bear/verify.mjs <Sasquatch_Rig.fbx> <dir of Sasquatch_Skating-*.json clips> [public/models/bear.glb]
//
// Prints one table and exits non-zero if any check fails. What is measured is in README.md.
import fs from 'node:fs';
import path from 'node:path';
import * as THREE from 'three';
import { FBXLoader } from 'three/addons/loaders/FBXLoader.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

const [rigPath, clipDir, glbPath = 'public/models/bear.glb'] = process.argv.slice(2);
if (!rigPath || !clipDir) {
	console.error('usage: node art/bear/verify.mjs <Sasquatch_Rig.fbx> <clips dir> [bear.glb]');
	process.exit(2);
}

const FPS = 30;
const BONES = ['Root', 'Skateboard', 'Spine_01', 'Spine_02', 'Spine_03', 'Neck', 'Head', 'Shoulder_L', 'Elbow_L', 'Hand_L',
	'Shoulder_R', 'Elbow_R', 'Hand_R', 'Thigh_L', 'Shin_L', 'Foot_L', 'Thigh_R', 'Shin_R', 'Foot_R'];
const PLAIN = ['Idle', 'Push_Slow', 'Push_Fast', 'Charge', 'Ollie', 'Airborne', 'Landing_Low', 'Landing_High', 'Kickflip',
	'Fakie_Frontside_180', 'Break_Powerslide', 'Grind_5050', 'Grind_50', 'Grind_Boardslide', 'Grind_Crooked', 'Grind_Nosegrind',
	'Grind_NoseSlide', 'Grind_Smith', 'Grind_TailSlide'];
const MIRRORED = ['Idle', 'Push_Slow', 'Push_Fast', 'Charge', 'Ollie', 'Airborne', 'Landing_Low', 'Landing_High', 'Kickflip'];
const CLIPS = [...PLAIN, ...MIRRORED.map((n) => n + '_Mirror')];
const LIMIT = { sizeKB: 1536, durMs: 1, boardMm: 1, boardDeg: 0.2, ankleCm: 2, soleCm: 1, heightMin: 1.35, heightMax: 1.75, feetCm: 0.5, faceDeg: 6, restPitchMin: -8, restPitchMax: 2 };
const TINT = ['00958C', '00625C'];

const failures = [];
const fail = (msg) => failures.push(msg);
const silence = (fn) => { const w = console.warn; console.warn = () => {}; try { return fn(); } finally { console.warn = w; } };
const arrayBuffer = (p) => { const b = fs.readFileSync(p); return b.buffer.slice(b.byteOffset, b.byteOffset + b.length); };

// ---- Load both, each under its own avatar root, as upstream's Avatar does (the model added with no transform) ----
const sasModel = silence(() => new FBXLoader().parse(arrayBuffer(rigPath), ''));
const sasRoot = new THREE.Group().add(sasModel);
const gltf = await new Promise((res, rej) => new GLTFLoader().parse(arrayBuffer(glbPath), '', res, rej));
const bearModel = gltf.scene;
const bearRoot = new THREE.Group().add(bearModel);
sasRoot.updateMatrixWorld(true);
bearRoot.updateMatrixWorld(true);

function rig(model) {
	const bones = [];
	model.traverse((o) => o.isBone && bones.push(o));
	const rest = new Map(bones.map((b) => [b, { p: b.position.clone(), q: b.quaternion.clone(), s: b.scale.clone() }]));
	return {
		model, bones,
		/** Every bone back to rest, then each track's value set straight on its bone (no mixer: see bake-skate.mjs). */
		poser(clip) {
			const parts = clip.tracks.map((t) => {
				const { nodeName, propertyName } = THREE.PropertyBinding.parseTrackName(t.name);
				const node = model.getObjectByName(nodeName);
				return node && node[propertyName]?.fromArray ? { target: node[propertyName], interp: t.createInterpolant() } : null;
			}).filter(Boolean);
			return (t) => {
				for (const [b, r] of rest) { b.position.copy(r.p); b.quaternion.copy(r.q); b.scale.copy(r.s); }
				for (const p of parts) p.target.fromArray(p.interp.evaluate(t));
				model.parent.updateMatrixWorld(true);
			};
		},
	};
}
const sas = rig(sasModel);
const bear = rig(bearModel);
const rel = (root, obj) => new THREE.Matrix4().copy(root.matrixWorld).invert().multiply(obj.matrixWorld);
const posOf = (m) => new THREE.Vector3().setFromMatrixPosition(m);
const quatOf = (m) => { const p = new THREE.Vector3(), q = new THREE.Quaternion(), s = new THREE.Vector3(); m.decompose(p, q, s); return { p, q, s }; };
const angleDeg = (a, b) => (2 * Math.acos(Math.min(1, Math.abs(a.dot(b)))) * 180) / Math.PI;

// ---- a. The file ----------------------------------------------------------------------------------------------
const rows = [];
const sizeKB = fs.statSync(glbPath).size / 1024;
const skinned = [];
bearModel.traverse((o) => o.isSkinnedMesh && skinned.push(o));
const mesh = skinned[0];
const json = gltf.parser.json;
const boneNames = bear.bones.map((b) => b.name).sort();
const missing = BONES.filter((n) => !bear.bones.some((b) => b.name === n));
const extra = boneNames.filter((n) => !BONES.includes(n));
if (skinned.length !== 1) fail(`a: ${skinned.length} skinned meshes, want 1`);
if (mesh && mesh.name !== 'Bear') fail(`a: the skinned mesh is named ${mesh.name}, want Bear`);
if (missing.length || extra.length) fail(`a: bones missing [${missing}] extra [${extra}]`);
if (sizeKB > LIMIT.sizeKB) fail(`a: ${sizeKB.toFixed(0)} KB, want under ${LIMIT.sizeKB}`);
if ((json.images?.length ?? 0) + (json.textures?.length ?? 0) > 0) fail('a: the file has textures');
const mats = new Set();
bearModel.traverse((o) => o.isMesh && [].concat(o.material).forEach((m) => mats.add(m)));
if (mats.size !== 1 || [...mats][0].name !== 'Bear') fail(`a: materials [${[...mats].map((m) => m.name)}], want one named Bear`);
const geo = mesh.geometry;
const color = geo.attributes.color;
const sw = geo.attributes.skinWeight;
let maxInf = 0, worstSum = 0;
for (let i = 0; i < sw.count; i++) {
	let n = 0, sum = 0;
	for (let k = 0; k < 4; k++) { const w = sw.getComponent(i, k); if (w > 1e-4) n++; sum += w; }
	maxInf = Math.max(maxInf, n);
	worstSum = Math.max(worstSum, Math.abs(sum - 1));
}
if (worstSum > 0.01) fail(`a: skin weights off normalised by ${worstSum.toFixed(3)}`);
const lin = (hex) => [0, 2, 4].map((i) => { const c = parseInt(hex.slice(i, i + 2), 16) / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; });
const tintRGB = TINT.map(lin);
let alphaZero = 0, alphaBad = 0, tintOpaque = 0;
if (!color || color.itemSize !== 4) fail('a: no RGBA COLOR_0');
else {
	for (let i = 0; i < color.count; i++) {
		const rgb = [color.getX(i), color.getY(i), color.getZ(i)], a = color.getW(i);
		const isTint = tintRGB.some((t) => t.every((c, k) => Math.abs(c - rgb[k]) < 0.004));
		if (a < 0.5) { alphaZero++; if (!isTint) alphaBad++; } else if (isTint) tintOpaque++;
		if (a > 0.001 && a < 0.999) alphaBad++;
	}
	if (alphaBad || tintOpaque || !alphaZero) fail(`a: alpha mask: ${alphaZero} at 0, ${alphaBad} wrong, ${tintOpaque} shell vertices opaque`);
}
console.log(`a. file: ${sizeKB.toFixed(0)} KB, ${skinned.length} skinned mesh "${mesh?.name}", ${bear.bones.length} bones, ${geo.attributes.position.count} vertices, ` +
	`max ${maxInf} influences, COLOR_0 ${color ? `RGBA (${alphaZero} helmet-shell vertices at alpha 0, ${alphaBad} wrong)` : 'missing'}, ` +
	`${json.images?.length ?? 0} images, material ${[...mats].map((m) => m.name)}`);

// ---- e. Rest pose -----------------------------------------------------------------------------------------------
bearRoot.updateMatrixWorld(true);
const box = new THREE.Box3();
const v = new THREE.Vector3();
const head = bearModel.getObjectByName('Head').getWorldPosition(new THREE.Vector3());
const neckY = bearModel.getObjectByName('Neck').getWorldPosition(new THREE.Vector3()).y;
let faceZ = 0, faceN = 0;
for (let i = 0; i < geo.attributes.position.count; i++) {
	v.fromBufferAttribute(geo.attributes.position, i);
	mesh.applyBoneTransform(i, v);
	v.applyMatrix4(mesh.matrixWorld);
	box.expandByPoint(v);
	// The head without the helmet shell (which sits back on it): the muzzle sticks out the front.
	if (v.y > neckY && color.getW(i) > 0.5) { faceZ += v.z - head.z; faceN++; }
}
const height = box.max.y;
faceZ /= Math.max(1, faceN);
const facesZ = faceZ > 0.03;
if (!facesZ) fail(`e: the head (helmet aside) is centred ${faceZ.toFixed(3)} m along +Z of the head joint: not facing +Z`);
if (Math.abs(box.min.y) > LIMIT.feetCm / 100) fail(`e: feet at y = ${box.min.y.toFixed(4)}`);
if (height < LIMIT.heightMin || height > LIMIT.heightMax) fail(`e: ${height.toFixed(3)} m tall`);
console.log(`e. rest: ${height.toFixed(3)} m tall, soles at y = ${box.min.y.toFixed(4)}, ` +
	`the head (helmet aside) centred ${faceZ.toFixed(3)} m to +Z of the head joint: ${facesZ ? 'faces +Z' : 'DOES NOT FACE +Z'}`);

// ---- Feet: which vertices are a sole, the deck, the ankle lift ---------------------------------------------------
function soleVerts(m, names) {
	const idx = names.map((n) => m.skeleton.bones.findIndex((b) => b.name === n));
	const out = [];
	const si = m.geometry.attributes.skinIndex, ws = m.geometry.attributes.skinWeight;
	for (let i = 0; i < si.count; i++) {
		let w = 0;
		for (let k = 0; k < 4; k++) if (idx.includes(si.getComponent(i, k))) w += ws.getComponent(i, k);
		if (w > 0.5) out.push(i);
	}
	return out;
}
let sasMesh;
sasModel.traverse((o) => o.isSkinnedMesh && (sasMesh = o));
const feet = {
	sas: { L: soleVerts(sasMesh, ['Foot_L', 'Toe_L']), R: soleVerts(sasMesh, ['Foot_R', 'Toe_R']) },
	bear: { L: soleVerts(mesh, ['Foot_L']), R: soleVerts(mesh, ['Foot_R']) },
};
/** Whether the board bone's up (its local +z) is within 30 degrees of the Root's. */
function boardLevel(root, model) {
	const up = (n) => new THREE.Vector3(0, 0, 1).applyQuaternion(quatOf(rel(root, model.getObjectByName(n))).q);
	return up('Skateboard').dot(up('Root')) > Math.cos(Math.PI / 6);
}
/** The lowest point of a foot along the board's up, measured from the Skateboard bone (m). */
function soleHeight(m, verts, root, board) {
	const b = rel(root, board);
	const { p, q } = quatOf(b);
	const up = new THREE.Vector3(0, 0, 1).applyQuaternion(q); // the board bone's local +z is its deck normal
	const inv = new THREE.Matrix4().copy(root.matrixWorld).invert();
	let lo = Infinity;
	for (const i of verts) {
		v.fromBufferAttribute(m.geometry.attributes.position, i);
		m.applyBoneTransform(i, v);
		v.applyMatrix4(m.matrixWorld).applyMatrix4(inv);
		lo = Math.min(lo, v.sub(p).dot(up));
	}
	return lo;
}
// T-pose ankle heights above the soles: the bear's ankle target is the Sasquatch's lifted by the difference, along
// the foot's own up (the same turn as the Sasquatch's foot from its T-pose).
const restFootQ = new Map();
let sasSole = Infinity;
for (const s of ['L', 'R']) {
	const f = sasModel.getObjectByName('Foot_' + s);
	restFootQ.set(s, f.getWorldQuaternion(new THREE.Quaternion()));
	for (const i of feet.sas[s]) { v.fromBufferAttribute(sasMesh.geometry.attributes.position, i); sasMesh.applyBoneTransform(i, v); v.applyMatrix4(sasMesh.matrixWorld); sasSole = Math.min(sasSole, v.y); }
}
const sasAnkle = sasModel.getObjectByName('Foot_L').getWorldPosition(new THREE.Vector3()).y - sasSole;
const bearAnkle = bearModel.getObjectByName('Foot_L').getWorldPosition(new THREE.Vector3()).y - box.min.y;
const lift = bearAnkle - sasAnkle;
// The deck: the Sasquatch's soles in Idle, from the board bone.
sas.poser(THREE.AnimationClip.parse(JSON.parse(fs.readFileSync(path.join(clipDir, 'Sasquatch_Skating-Idle.json'), 'utf8'))))(0);
const deck = Math.min(...['L', 'R'].map((s) => soleHeight(sasMesh, feet.sas[s], sasRoot, sasModel.getObjectByName('Skateboard'))));
console.log(`   ankles: bear ${bearAnkle.toFixed(4)} m above its soles, Sasquatch ${sasAnkle.toFixed(4)}: lift ${lift.toFixed(4)} m; ` +
	`deck ${deck.toFixed(4)} m above the board bone (the Sasquatch's soles in Idle)`);

// ---- The face ------------------------------------------------------------------------------------------------
// The bear's face: from the Head joint to the centre of its muzzle (the A4847D vertices of the head). The Sasquatch's:
// its T-pose forward (+Z, looking level) carried by its Head bone's turn from the T-pose. Both as a pitch (above the
// Root's horizontal) and a yaw (about its up).
const muzzleRGB = lin('A4847D');
const muzzle = [];
for (let i = 0; i < color.count; i++) {
	if (geo.attributes.position.getY(i) > neckY && [color.getX(i), color.getY(i), color.getZ(i)].every((c, k) => Math.abs(c - muzzleRGB[k]) < 0.004)) muzzle.push(i);
}
if (muzzle.length < 10) fail(`face: only ${muzzle.length} muzzle vertices found`);
sasRoot.updateMatrixWorld(true);
const restHeadQ = new THREE.Quaternion();
{ // the Sasquatch at rest (no clip posed yet: the loader leaves it in its T-pose)
	const st = sas.poser(new THREE.AnimationClip('rest', 0, []));
	st(0);
	sasModel.getObjectByName('Head').getWorldQuaternion(restHeadQ);
}
function bearFace() {
	const c = new THREE.Vector3();
	for (const i of muzzle) { v.fromBufferAttribute(geo.attributes.position, i); mesh.applyBoneTransform(i, v); v.applyMatrix4(mesh.matrixWorld); c.add(v); }
	c.divideScalar(muzzle.length);
	return c.sub(bearModel.getObjectByName('Head').getWorldPosition(new THREE.Vector3())).normalize();
}
function sasFace() {
	const q = sasModel.getObjectByName('Head').getWorldQuaternion(new THREE.Quaternion()).multiply(restHeadQ.clone().invert());
	return new THREE.Vector3(0, 0, 1).applyQuaternion(q);
}
const pitchOf = (d) => (Math.asin(THREE.MathUtils.clamp(d.y, -1, 1)) * 180) / Math.PI;
const yawOf = (d) => (Math.atan2(d.x, d.z) * 180) / Math.PI;
const wrap = (a) => ((((a + 180) % 360) + 360) % 360) - 180;
bear.poser(new THREE.AnimationClip('rest', 0, []))(0);
const restPitch = pitchOf(bearFace());
if (restPitch < LIMIT.restPitchMin || restPitch > LIMIT.restPitchMax) fail(`e: at rest the muzzle points ${restPitch.toFixed(1)} deg above level`);
console.log(`   face: at rest the muzzle points ${restPitch.toFixed(1)} deg above level (${muzzle.length} muzzle vertices)`);

// ---- b, c, d, f. Every clip, every frame --------------------------------------------------------------------------
const byName = new Map(gltf.animations.map((a) => [a.name, a]));
const names = [...byName.keys()];
const missingClips = CLIPS.filter((n) => !byName.has(n));
const extraClips = names.filter((n) => !CLIPS.includes(n));
if (gltf.animations.length !== 28 || missingClips.length || extraClips.length) fail(`b: ${gltf.animations.length} animations, missing [${missingClips}] extra [${extraClips}]`);
const table = [];
for (const name of CLIPS) {
	const clip = byName.get(name);
	const refFile = path.join(clipDir, `Sasquatch_Skating-${name}.json`);
	const ref = THREE.AnimationClip.parse(JSON.parse(fs.readFileSync(refFile, 'utf8')));
	if (!clip) continue;
	const durMs = Math.abs(clip.duration - ref.duration) * 1000;
	if (durMs > LIMIT.durMs) fail(`b: ${name} lasts ${clip.duration.toFixed(4)} s, upstream ${ref.duration.toFixed(4)} s`);
	const poseSas = sas.poser(ref), poseBear = bear.poser(clip);
	const frames = Math.round(ref.duration * FPS) + 1;
	const w = { board: 0, boardDeg: 0, boardScale: 0, root: 0, rootDeg: 0, ankle: 0, sole: Infinity, soleVsSas: Infinity, onDeck: 0, pitch: 0, yaw: 0, pitch0: 0, sasPitch0: 0 };
	for (let f = 0; f < frames; f++) {
		const t = Math.min(ref.duration, f / FPS);
		poseSas(t);
		poseBear(t);
		for (const bone of ['Skateboard', 'Root']) {
			const a = quatOf(rel(sasRoot, sasModel.getObjectByName(bone))), b = quatOf(rel(bearRoot, bearModel.getObjectByName(bone)));
			const key = bone === 'Root' ? 'root' : 'board';
			w[key] = Math.max(w[key], a.p.distanceTo(b.p) * 1000);
			w[key + 'Deg'] = Math.max(w[key + 'Deg'], angleDeg(a.q, b.q));
			if (bone === 'Skateboard') w.boardScale = Math.max(w.boardScale, a.s.distanceTo(b.s));
		}
		{
			const bf = bearFace(), sf = sasFace();
			const dp = pitchOf(bf) - pitchOf(sf);
			if (Math.abs(dp) > Math.abs(w.pitch)) w.pitch = dp;
			// Yaw only means something while neither face looks nearly straight up or down.
			const dy = Math.abs(pitchOf(sf)) < 70 && Math.abs(pitchOf(bf)) < 70 ? wrap(yawOf(bf) - yawOf(sf)) : 0;
			if (Math.abs(dy) > Math.abs(w.yaw)) w.yaw = dy;
			if (f === 0) { w.pitch0 = pitchOf(bf); w.sasPitch0 = pitchOf(sf); }
		}
		for (const s of ['L', 'R']) {
			const sf = sasModel.getObjectByName('Foot_' + s);
			const turn = sf.getWorldQuaternion(new THREE.Quaternion()).multiply(restFootQ.get(s).clone().invert());
			const target = sf.getWorldPosition(new THREE.Vector3()).add(new THREE.Vector3(0, lift, 0).applyQuaternion(turn));
			const got = bearModel.getObjectByName('Foot_' + s).getWorldPosition(new THREE.Vector3());
			w.ankle = Math.max(w.ankle, got.distanceTo(target) * 100);
			const sasSoleH = soleHeight(sasMesh, feet.sas[s], sasRoot, sasModel.getObjectByName('Skateboard'));
			const bearSoleH = soleHeight(mesh, feet.bear[s], bearRoot, bearModel.getObjectByName('Skateboard'));
			w.soleVsSas = Math.min(w.soleVsSas, (bearSoleH - sasSoleH) * 100);
			// A foot standing on the deck (the Sasquatch's sole within 2 cm of it, the board within 30 degrees of level with
			// the Root, not mid flip): the bear's sole must not sink in.
			if (Math.abs(sasSoleH - deck) < 0.02 && boardLevel(bearRoot, bearModel)) { w.onDeck++; w.sole = Math.min(w.sole, (bearSoleH - deck) * 100); }
		}
	}
	const check = name.endsWith('_Mirror') ? 'f' : 'c';
	if (w.board > LIMIT.boardMm || w.boardDeg > LIMIT.boardDeg || w.boardScale > 1e-3) fail(`${check}: ${name} Skateboard off by ${w.board.toFixed(3)} mm / ${w.boardDeg.toFixed(3)} deg / scale ${w.boardScale.toFixed(4)}`);
	if (w.root > LIMIT.boardMm || w.rootDeg > LIMIT.boardDeg) fail(`${check}: ${name} Root off by ${w.root.toFixed(3)} mm / ${w.rootDeg.toFixed(3)} deg`);
	if (w.ankle > LIMIT.ankleCm) fail(`${name.endsWith('_Mirror') ? 'f' : 'd'}: ${name} ankle off by ${w.ankle.toFixed(2)} cm`);
	if (w.onDeck && w.sole < -LIMIT.soleCm) fail(`${name.endsWith('_Mirror') ? 'f' : 'd'}: ${name} a sole ${(-w.sole).toFixed(2)} cm into the deck`);
	if (Math.abs(w.pitch) > LIMIT.faceDeg || Math.abs(w.yaw) > LIMIT.faceDeg) fail(`face: ${name} face off the Sasquatch's by ${w.pitch.toFixed(1)} deg pitch / ${w.yaw.toFixed(1)} deg yaw`);
	table.push({ name, frames, dur: clip.duration, ref: ref.duration, durMs, ...w });
}

// ---- The table ----------------------------------------------------------------------------------------------------
const pad = (s, n) => String(s).padStart(n);
console.log('\nb-d, f: per clip, worst over every 30 fps frame (board/root against the Sasquatch under the same avatar root;');
console.log('        ankle against the Sasquatch\'s ankle + lift; sole = bear sole above the deck where the Sasquatch stands on it,');
console.log('        face dP / dY = worst bear face pitch / yaw minus the Sasquatch\x27s (deg); f0 = face pitch above level at frame 0;');
console.log('        vs Sas = bear sole minus the Sasquatch\'s, from the board, any frame)');
console.log(['clip'.padEnd(20), pad('frames', 6), pad('dur s', 7), pad('dur ms', 7), pad('board mm', 9), pad('deg', 6), pad('root mm', 8), pad('deg', 6), pad('ankle cm', 9), pad('sole cm', 8), pad('vs Sas', 7), pad('face dP', 8), pad('dY', 6), pad('f0 bear', 8), pad('f0 Sas', 7)].join(' '));
for (const r of table) {
	console.log([r.name.padEnd(20), pad(r.frames, 6), pad(r.dur.toFixed(4), 7), pad(r.durMs.toFixed(3), 7), pad(r.board.toFixed(3), 9), pad(r.boardDeg.toFixed(3), 6),
		pad(r.root.toFixed(3), 8), pad(r.rootDeg.toFixed(3), 6), pad(r.ankle.toFixed(3), 9), pad(r.onDeck ? r.sole.toFixed(2) : '-', 8), pad(r.soleVsSas.toFixed(2), 7), pad(r.pitch.toFixed(1), 8), pad(r.yaw.toFixed(1), 6), pad(r.pitch0.toFixed(1), 8), pad(r.sasPitch0.toFixed(1), 7)].join(' '));
}
const worst = (k, f = Math.max) => f(...table.map((r) => r[k]).filter(Number.isFinite));
console.log(`\nworst: duration ${worst('durMs').toFixed(3)} ms, board ${worst('board').toFixed(3)} mm / ${worst('boardDeg').toFixed(3)} deg, ` +
	`root ${worst('root').toFixed(3)} mm / ${worst('rootDeg').toFixed(3)} deg, ankle ${worst('ankle').toFixed(3)} cm, ` +
	`sole above deck ${worst('sole', Math.min).toFixed(2)} cm, sole vs Sasquatch ${worst('soleVsSas', Math.min).toFixed(2)} cm, ` +
	`face pitch ${Math.max(...table.map((r) => Math.abs(r.pitch))).toFixed(1)} deg, yaw ${Math.max(...table.map((r) => Math.abs(r.yaw))).toFixed(1)} deg`);
if (failures.length) {
	console.log(`\nFAILED (${failures.length}):`);
	for (const f of failures) console.log('  ' + f);
	process.exit(1);
}
console.log('\nall checks passed');
