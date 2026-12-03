// The board on screen: Featherless's skateboard (Assets/Art/Models/Vehicles/Skateboard.fbx) with the skate shop's
// customization on it. The deck is rebuilt in code to the model's measurements (1.2 m popsicle, 2.5 cm thick, the grip
// at 15 cm, the kicks rising 3 cm over the last 15 cm) so its grip and its bottom can carry pictures; the trucks, wheels,
// bolts and baseplates are the game's own meshes, recoloured. The default design is Featherless's board: black grip,
// a plain brown deck, black trucks, red wheels.
//
// A design (saved per browser, shared by the shop and the park on one host):
//   { shape, plies, paint: { base, stencil, stencilColor, art (data URL of the spray layer) }, stickers: [...],
//     grip: { color, cut, cutColor }, trucks, wheels: { color, size }, name }
import * as THREE from 'three';
import { loadFBX, toonMaterial } from '@engine/render/look.js';
import { drawSticker } from './stickers.js';

export const DESIGN_KEY = 'flamingo.skate.design';
export const DEFAULT_DESIGN = {
	shape: 'popsicle',
	plies: ['#7a4a35', '#7a4a35', '#7a4a35'],
	paint: { base: '#5f3a2c', stencil: 'none', stencilColor: '#f2c14e', art: null },
	stickers: [],
	grip: { color: '#151515', cut: 'none', cutColor: '#7a4a35' },
	trucks: '#26292b',
	wheels: { color: '#a3232c', size: 1 },
	name: '',
};

export function loadDesign() {
	try {
		const raw = localStorage.getItem(DESIGN_KEY);
		if (raw) return { ...structuredClone(DEFAULT_DESIGN), ...JSON.parse(raw) };
	} catch { /* storage blocked: the default board */ }
	return structuredClone(DEFAULT_DESIGN);
}

export function saveDesign(design) {
	try {
		localStorage.setItem(DESIGN_KEY, JSON.stringify(design));
	} catch { /* storage full or blocked: the board just isn't remembered */ }
}

// ---- The deck's shape ---------------------------------------------------------------------------------------------

const TOP_Y = 0.15, THICK = 0.025;
/** Each shape: its half width along the board (z, metres from the middle, + = nose) and how far the kicks rise. */
export const SHAPES = {
	popsicle: { label: 'Popsicle', len: 0.62, hw: (z) => cap(z, 0.47, 0.62, 0.156), kick: (z) => kick(z, 0.45, 0.62, 0.031, 0.031) },
	oldschool: { label: 'Old School', len: 0.62, hw: (z) => (z > 0 ? cap(z, 0.36, 0.62, 0.19 - 0.03 * Math.max(0, z - 0.1) / 0.3) : fish(z)), kick: (z) => kick(z, 0.42, 0.62, 0.012, 0.034) },
	cruiser: { label: 'Cruiser', len: 0.5, hw: (z) => cap(z, 0.3, 0.5, 0.15), kick: (z) => kick(z, 0.38, 0.5, 0, 0.03) },
	wide: { label: 'Wide Boy', len: 0.6, hw: (z) => cap(z, 0.42, 0.6, 0.18), kick: (z) => kick(z, 0.44, 0.6, 0.03, 0.03) },
};
function cap(z, start, end, w) {
	const a = Math.abs(z);
	if (a <= start) return w;
	const t = Math.min(1, (a - start) / (end - start));
	return w * Math.sqrt(Math.max(0, 1 - t * t)) * 0.94 + w * 0.06 * (1 - t);
}
function fish(z) {
	// The old school tail: wide, with a fishtail notch.
	const a = -z;
	if (a < 0.4) return 0.17;
	const t = (a - 0.4) / 0.22;
	return 0.17 - 0.05 * t + 0.03 * Math.sin(t * Math.PI);
}
function kick(z, start, end, nose, tail) {
	const a = Math.abs(z);
	if (a <= start) return 0;
	const t = Math.min(1, (a - start) / (end - start));
	return (z > 0 ? nose : tail) * Math.pow(t, 1.3);
}

/** The deck as three meshes sharing one outline: grip (top), graphic (bottom) and the ply edge. UVs 0..1 over the deck. */
export function deckGeometry(shapeName) {
	const S = SHAPES[shapeName] ?? SHAPES.popsicle;
	const L = S.len;
	const NZ = 64, NX = 10;
	const top = [], bottom = [], uvs = [], edge = [], edgeUv = [];
	const outline = [];
	for (let i = 0; i <= NZ; i++) {
		const z = -L + (2 * L * i) / NZ;
		outline.push({ z, hw: Math.max(0.004, S.hw(z)), y: TOP_Y + S.kick(z) });
	}
	const idxTop = [], idxBottom = [];
	for (let i = 0; i <= NZ; i++) {
		const o = outline[i];
		for (let j = 0; j <= NX; j++) {
			const u = j / NX;
			const x = (u - 0.5) * 2 * o.hw;
			top.push(x, o.y, o.z);
			bottom.push(x, o.y - THICK, o.z);
			// One picture scale for every shape (0.4 m across, 1.28 m along, the canvas's own 256 x 820), so a sticker
			// is round and the art doesn't stretch on a shorter deck.
			uvs.push(0.5 + x / 0.4, (o.z + 0.64) / 1.28);
		}
	}
	for (let i = 0; i < NZ; i++) for (let j = 0; j < NX; j++) {
		const a = i * (NX + 1) + j, b = a + 1, c = a + NX + 1, d = c + 1;
		idxTop.push(a, c, b, b, c, d);
		idxBottom.push(a, b, c, b, d, c);
	}
	// Seen from below, the bottom's picture would read mirrored: its u runs the other way.
	const uvsBottom = uvs.map((v, i) => (i % 2 === 0 ? 1 - v : v));
	const make = (pos, idx, uv = uvs) => {
		const g = new THREE.BufferGeometry();
		g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
		g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
		g.setIndex(idx);
		g.computeVertexNormals();
		return g;
	};
	// The edge: a strip round the outline, its v across the thickness (the plies are drawn across it).
	const ring = [];
	for (let i = 0; i <= NZ; i++) ring.push({ x: outline[i].hw, y: outline[i].y, z: outline[i].z });
	for (let i = NZ; i >= 0; i--) ring.push({ x: -outline[i].hw, y: outline[i].y, z: outline[i].z });
	const eIdx = [];
	for (let k = 0; k < ring.length; k++) {
		const p = ring[k];
		edge.push(p.x, p.y, p.z, p.x, p.y - THICK, p.z);
		edgeUv.push(k / ring.length, 1, k / ring.length, 0);
		if (k < ring.length - 1) {
			const a = k * 2;
			eIdx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
		}
	}
	const eg = new THREE.BufferGeometry();
	eg.setAttribute('position', new THREE.Float32BufferAttribute(edge, 3));
	eg.setAttribute('uv', new THREE.Float32BufferAttribute(edgeUv, 2));
	eg.setIndex(eIdx);
	eg.computeVertexNormals();
	return { top: make(top, idxTop), bottom: make(bottom, idxBottom, uvsBottom), edge: eg };
}

// ---- Textures -----------------------------------------------------------------------------------------------------

export const TEX_W = 256, TEX_H = 820; // the deck's pictures: across x along the board (v = 0 tail, 1 nose)
const STENCILS = {
	none: null,
	stripes: (g, W, H) => { for (let i = 0; i < 9; i++) g.fillRect(0, H * (0.1 + i * 0.09), W, H * 0.035); },
	checker: (g, W, H) => { const s = W / 4; for (let y = 0; y < H; y += s) for (let x = 0; x < W; x += s) if (((x + y) / s) % 2 === 0) g.fillRect(x, y, s, s); },
	flames: (g, W, H) => flames(g, W, H),
	stars: (g, W, H) => { for (let i = 0; i < 7; i++) star(g, W * (i % 2 ? 0.32 : 0.68), H * (0.12 + i * 0.12), W * 0.17); },
	lightning: (g, W, H) => { g.beginPath(); g.moveTo(W * 0.62, H * 0.08); g.lineTo(W * 0.22, H * 0.5); g.lineTo(W * 0.52, H * 0.5); g.lineTo(W * 0.3, H * 0.92); g.lineTo(W * 0.82, H * 0.42); g.lineTo(W * 0.52, H * 0.42); g.lineTo(W * 0.8, H * 0.08); g.closePath(); g.fill(); },
	dots: (g, W, H) => { for (let y = 20; y < H; y += 44) for (let x = (y / 44) % 2 ? 22 : 44; x < W; x += 44) { g.beginPath(); g.arc(x, y, 12, 0, Math.PI * 2); g.fill(); } },
	tiger: (g, W, H) => { for (let i = 0; i < 14; i++) { const y = H * (0.05 + i * 0.066); g.beginPath(); g.moveTo(0, y); g.quadraticCurveTo(W * 0.35, y + 26, W * 0.5, y + 4); g.quadraticCurveTo(W * 0.3, y + 14, 0, y + 22); g.fill(); g.beginPath(); g.moveTo(W, y + 18); g.quadraticCurveTo(W * 0.62, y + 40, W * 0.48, y + 20); g.quadraticCurveTo(W * 0.7, y + 32, W, y + 40); g.fill(); } },
	split: (g, W, H) => g.fillRect(W / 2, 0, W / 2, H),
	fade: (g, W, H) => { for (let i = 0; i < 24; i++) g.fillRect(0, H * (i / 24), W, (H / 24) * (i / 24)); },
};
export const STENCIL_NAMES = Object.keys(STENCILS);

function star(g, cx, cy, r) {
	g.beginPath();
	for (let i = 0; i < 10; i++) {
		const a = -Math.PI / 2 + (i * Math.PI) / 5;
		const rr = i % 2 ? r * 0.45 : r;
		g.lineTo(cx + Math.cos(a) * rr, cy + Math.sin(a) * rr);
	}
	g.closePath();
	g.fill();
}

function flames(g, W, H) {
	// Hot-rod flames licking up from the tail.
	g.beginPath();
	g.moveTo(0, 0);
	g.lineTo(W, 0);
	const tongues = 5;
	for (let i = tongues; i >= 0; i--) {
		const x = (W * i) / tongues;
		const h = H * (0.32 + 0.22 * Math.sin(i * 1.7 + 0.5) ** 2);
		g.quadraticCurveTo(x + W * 0.08, h * 0.6, x + (i === tongues ? 0 : W * 0.02), h);
		if (i > 0) g.quadraticCurveTo(x - W * 0.05, h * 0.55, x - W * 0.1, h * 0.35);
	}
	g.closePath();
	g.fill();
}

/** Draws the deck's bottom: base coat, stencil, the spray layer, then the stickers on that side. */
export function drawBottom(canvas, design, sprayImage) {
	const g = canvas.getContext('2d');
	const W = canvas.width, H = canvas.height;
	g.fillStyle = design.paint.base;
	g.fillRect(0, 0, W, H);
	const st = STENCILS[design.paint.stencil];
	if (st) {
		g.fillStyle = design.paint.stencilColor;
		st(g, W, H);
	}
	if (sprayImage) g.drawImage(sprayImage, 0, 0, W, H);
	drawStickers(g, design.stickers.filter((s) => s.side !== 'top'), W, H);
}

const CUTS = {
	none: null,
	stripe: (g, W, H) => { g.fillRect(W * 0.42, 0, W * 0.16, H); },
	checker: (g, W, H) => { const s = W / 4; for (let y = H * 0.35; y < H * 0.65; y += s) for (let x = 0; x < W; x += s) if (((x + Math.round(y)) / s) % 2 < 1) g.fillRect(x, y, s, s); },
	flames: (g, W, H) => { g.save(); g.translate(0, H); g.scale(1, -1); flames(g, W, H * 0.6); g.restore(); },
	bolt: (g, W, H) => STENCILS.lightning(g, W, H),
	window: (g, W, H) => { g.beginPath(); g.ellipse(W / 2, H / 2, W * 0.32, H * 0.2, 0, 0, Math.PI * 2); g.fill(); },
	split: (g, W, H) => g.fillRect(0, 0, W / 2, H),
};
export const CUT_NAMES = Object.keys(CUTS);

/** Draws the grip: its colour, a cut-out showing the wood (or another grip) through, and the stickers on top. */
export function drawTop(canvas, design) {
	const g = canvas.getContext('2d');
	const W = canvas.width, H = canvas.height;
	g.fillStyle = design.grip.color;
	g.fillRect(0, 0, W, H);
	const cut = CUTS[design.grip.cut];
	if (cut) {
		g.fillStyle = design.grip.cutColor;
		cut(g, W, H);
	}
	// Grip grit: a speckle so it reads as sandpaper, not paint.
	const rnd = mulberry(7);
	g.fillStyle = 'rgba(255,255,255,0.06)';
	for (let i = 0; i < 1400; i++) g.fillRect(rnd() * W, rnd() * H, 1.5, 1.5);
	g.fillStyle = 'rgba(0,0,0,0.12)';
	for (let i = 0; i < 1400; i++) g.fillRect(rnd() * W, rnd() * H, 1.5, 1.5);
	drawStickers(g, design.stickers.filter((s) => s.side === 'top'), W, H);
}

function drawStickers(g, stickers, W, H) {
	for (const s of stickers) {
		g.save();
		g.translate(s.x * W, s.y * H);
		g.rotate(s.rot ?? 0);
		const size = W * 0.42 * (s.scale ?? 1);
		drawSticker(g, s.id, size);
		g.restore();
	}
}

function mulberry(a) {
	return () => {
		a |= 0;
		a = (a + 0x6d2b79f5) | 0;
		let t = Math.imul(a ^ (a >>> 15), 1 | a);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

/** The plies across the edge: three layers, top to bottom. */
function drawPlies(canvas, plies) {
	const g = canvas.getContext('2d');
	const W = canvas.width, H = canvas.height;
	plies.forEach((c, i) => {
		g.fillStyle = c;
		g.fillRect(0, (H * i) / plies.length, W, H / plies.length + 1);
	});
}

// ---- The board ----------------------------------------------------------------------------------------------------

let template = null;

/** Loads the board model once (models/Skateboard.fbx, in centimetres). */
export async function loadBoardModel() {
	template ??= loadFBX('models/Skateboard.fbx').then((src) => {
		// The default board is the game's: its own grip, wood, truck and wheel colours.
		const col = {};
		src.traverse((o) => {
			if (!o.isMesh) return;
			for (const m of Array.isArray(o.material) ? o.material : [o.material]) col[`${o.name}:${m.name}`] = '#' + m.color.getHexString(THREE.SRGBColorSpace);
		});
		const D = DEFAULT_DESIGN;
		D.grip.color = col['Board:Warm Grey 10'] ?? D.grip.color;
		D.paint.base = col['Board:Cool Brown 05'] ?? D.paint.base;
		D.plies = [0, 1, 2].map(() => col['Board:Cool Brown 06'] ?? D.plies[0]);
		D.grip.cutColor = D.plies[0];
		D.trucks = col['Trucks:Cool Grey 08'] ?? D.trucks;
		D.wheels.color = col['Trucks:Red 06'] ?? D.wheels.color;
		return src;
	});
	return template;
}

const tex = (canvas) => {
	const t = new THREE.CanvasTexture(canvas);
	t.colorSpace = THREE.SRGBColorSpace;
	t.anisotropy = 4;
	return t;
};

/**
 * A board for the scene: root (posed per frame) > roll (the deck roll about its length) > the deck and the game's
 * trucks. userData.applyDesign(design) repaints it; userData.deck has the meshes the shop paints on.
 */
export function makeBoard(src, design = DEFAULT_DESIGN) {
	const root = new THREE.Group();
	root.name = 'Skateboard';
	const roll = new THREE.Group();
	root.add(roll);
	const model = src.clone(true);
	model.scale.setScalar(0.01);
	roll.add(model);
	const recolor = {};
	model.traverse((o) => {
		if (!o.isMesh) return;
		o.castShadow = true;
		o.receiveShadow = false;
		const mats = Array.isArray(o.material) ? o.material : [o.material];
		const swapped = mats.map((m) => {
			const t = toonMaterial({ color: '#' + (m.color?.getHexString(THREE.SRGBColorSpace) ?? 'cccccc') });
			t.name = m.name;
			// The game's own deck (grip, wood) gives way to the drawn one; its bolts and baseplates stay.
			if (o.name === 'Board' && /Warm Grey 10|Cool Brown/.test(m.name)) t.visible = false;
			(recolor[`${o.name}:${m.name}`] ??= []).push(t);
			return t;
		});
		o.material = Array.isArray(o.material) ? swapped : swapped[0];
	});
	// The drawn deck, its pictures on canvases.
	const canvases = { top: document.createElement('canvas'), bottom: document.createElement('canvas'), edge: document.createElement('canvas') };
	canvases.top.width = canvases.bottom.width = TEX_W;
	canvases.top.height = canvases.bottom.height = TEX_H;
	canvases.edge.width = 4;
	canvases.edge.height = 12;
	const mats = {
		top: toonMaterial({ map: tex(canvases.top) }),
		bottom: toonMaterial({ map: tex(canvases.bottom) }),
		edge: toonMaterial({ map: tex(canvases.edge) }),
	};
	mats.edge.map.magFilter = THREE.NearestFilter;
	const deck = new THREE.Group();
	deck.name = 'Deck';
	roll.add(deck);
	const wheelParts = model.getObjectByName('Trucks');
	// FEATHERLESS 2026-11-09 (port gap; ActorVehicleSkateboardDeckRollModule on the prefab's Board): only the deck rolls
	// into a carve; the trucks and wheels stay on the ground. They move to a twin of the model's node outside the roll,
	// with the same transform (attach keeps the world pose), so they sit where they were.
	if (wheelParts) {
		const fixed = new THREE.Group();
		fixed.name = 'TrucksFrame';
		fixed.position.copy(model.position);
		fixed.quaternion.copy(model.quaternion);
		fixed.scale.copy(model.scale);
		root.add(fixed);
		root.updateMatrixWorld(true);
		fixed.attach(wheelParts); // keeps its world transform, wherever it sits under the model
	}
	const state = { shape: null, meshes: null, sprayImage: null, sprayUrl: null };
	function build(shape) {
		if (state.shape === shape) return;
		state.shape = shape;
		deck.clear();
		const geo = deckGeometry(shape);
		state.meshes = {
			top: new THREE.Mesh(geo.top, mats.top),
			bottom: new THREE.Mesh(geo.bottom, mats.bottom),
			edge: new THREE.Mesh(geo.edge, mats.edge),
		};
		for (const [k, m] of Object.entries(state.meshes)) {
			m.name = `Deck_${k}`;
			m.castShadow = true;
			deck.add(m);
		}
	}
	function applyDesign(d) {
		build(d.shape);
		const paint = () => {
			drawBottom(canvases.bottom, d, state.sprayImage);
			mats.bottom.map.needsUpdate = true;
		};
		if (d.paint.art !== state.sprayUrl) {
			state.sprayUrl = d.paint.art;
			state.sprayImage = null;
			if (d.paint.art) {
				const img = new Image();
				img.onload = () => {
					if (state.sprayUrl === d.paint.art) {
						state.sprayImage = img;
						paint();
					}
				};
				img.src = d.paint.art;
			}
		}
		paint();
		drawTop(canvases.top, d);
		mats.top.map.needsUpdate = true;
		drawPlies(canvases.edge, d.plies);
		mats.edge.map.needsUpdate = true;
		for (const m of recolor['Trucks:Cool Grey 08'] ?? []) m.color.set(d.trucks);
		for (const m of recolor['Board:Cool Grey 09'] ?? []) m.color.set(d.trucks);
		const wheel = new THREE.Color(d.wheels.color);
		for (const m of recolor['Trucks:Red 06'] ?? []) m.color.copy(wheel);
		for (const m of recolor['Trucks:Red 07'] ?? []) m.color.copy(wheel).multiplyScalar(0.78);
		// Bigger wheels: the trucks' mesh grows from the ground up, a cruiser's soft wheels.
		if (wheelParts) {
			wheelParts.userData.baseScale ??= wheelParts.scale.clone();
			wheelParts.scale.copy(wheelParts.userData.baseScale).multiplyScalar(d.wheels.size);
		}
	}
	applyDesign(design);
	root.userData = { rollNode: roll, model, deck, canvases, mats, applyDesign, get meshes() { return state.meshes; }, setSprayImage(img) { state.sprayImage = img; } };
	return root;
}
