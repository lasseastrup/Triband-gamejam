// Animation clips baked into their own files by scripts/bake-clips.mjs, fetched on demand and cached.
import * as THREE from 'three';
import { assetUrl } from './look.js';

const pending = new Map();

/** File name for a clip: '@' and other odd characters become '-' (static servers choke on '@'). Same rule in the baker. */
export const clipFile = (name) => `${name.replace(/[^\w-]/g, '-')}.json`;

/** The clip `name` from `models/clips/`; resolves to null if the game did not bake it. */
export function loadClip(name) {
	if (!pending.has(name)) {
		pending.set(name, fetch(assetUrl(`models/clips/${clipFile(name)}`))
			.then((r) => (r.ok && !(r.headers.get('content-type') ?? '').includes('text/html') ? r.json() : null))
			.then((json) => (json ? THREE.AnimationClip.parse(json) : null))
			.catch(() => null));
	}
	return pending.get(name);
}

export async function loadClips(names) {
	return (await Promise.all([...new Set(names)].map(loadClip))).filter(Boolean);
}
