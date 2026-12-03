// Tuning knobs a game shows in its Debug panel (Tim, 2026-11-02: "balancing tuning variables. bools, sliders, drop
// downs", the code in the engine, the knobs in the games). A game lists its knobs once with defineTuning() and reads
// the returned object where it uses a value, so a change shows on the next frame. The defaults stay in the game's
// code: only what differs from them is saved (per browser), and Copy changes hands those back to be written in.
//
//   export const GARDEN = defineTuning('garden', {
//   	leafEvery: { label: 'Seconds between leaves', type: 'slider', min: 0.5, max: 10, step: 0.1, value: 2.2, unit: 's' },
//   	traffic:   { label: 'Traffic', type: 'bool', value: true },
//   	car:       { label: 'Next car', type: 'choice', options: ['random', 'mud', 'moss'], value: 'random' },
//   	start:     { label: 'Leaves at start', type: 'slider', min: 0, max: 1600, step: 50, value: 985, reload: true },
//   	reset:     { label: 'Reset progress', type: 'action', run: () => ... },
//   });
//   ... if (t > GARDEN.leafEvery) ...
//
// `reload`: read only when the scene is built; the panel says so and offers a restart. `onChange(value, values)`: for
// a value something was built from. A choice's options are values, or { value, label }.
//
// `category` (opt-in): a name such as 'People' or 'Police'. When any knob has one, the panel opens on the list of
// categories and a tap opens that category's knobs; a knob without one goes under its game's name. Categories list in
// the order their first knob was defined, or as the game lists them with tuningCategoryOrder(['People', 'Police', ...])
// (the ones it leaves out follow); they can span games. With no categories the panel is one list, as before.
//
// Features (opt-in): a category named 'Feature/Section', such as 'Art/Painting', puts the knob in the feature 'Art'
// under the heading 'Painting'. The panel lists the features; a tap opens one, its sections one after another
// (tuningFeatures()). A category with no '/' is a feature of its own with one untitled section.
//
// Debug shortcuts (opt-in; lau, 2026-11-12: "Split tuning (changing numbers to get them right) and debug (ease of
// testing). Debug should have a few convenient buttons"): `debug: true` on an action or a bool ('Add 10 coins',
// 'Ignore police') puts it on the panel's first page as a button, with a Tuning button there opening the knobs. A
// shortcut is not tuning: it is in no category, Reset all and Copy changes leave it alone, and it does not mark the
// Debug card as tuned. A bool shortcut is still kept per browser.

const groups = [];
const listeners = new Set();
let categoryOrder = [];

/** Registers a game's knobs and returns their live values (saved changes applied). */
export function defineTuning(game, schema) {
	const saved = load(game);
	const values = {};
	const knobs = [];
	for (const [key, def] of Object.entries(schema)) {
		const knob = { key, ...def, options: def.options?.map((o) => (typeof o === 'object' ? o : { value: o, label: String(o) })) };
		knobs.push(knob);
		if (knob.type === 'action') continue;
		values[key] = key in saved && valid(knob, saved[key]) ? saved[key] : knob.value;
		knob.atLoad = values[key];
	}
	groups.push({ game, knobs, values });
	return values;
}

/** Sets a knob, saves the change, tells the knob and the panel. */
export function setTuning(group, knob, value) {
	if (!valid(knob, value) || group.values[knob.key] === value) return;
	group.values[knob.key] = value;
	save(group);
	knob.onChange?.(value, group.values);
	for (const f of listeners) f();
}

/** Every knob back to the game's default. */
export function resetTuning() {
	for (const group of groups) for (const knob of group.knobs) if (tunes(knob)) setTuning(group, knob, knob.value);
}

export function tuningGroups() {
	return groups;
}

/** The order the panel lists categories in (names it leaves out follow, in the order they were defined). */
export function tuningCategoryOrder(names) {
	categoryOrder = [...names];
}

/** The knobs by category ([{ name, rows: [{ group, knob }] }], in order), or null when no knob has a category. */
export function tuningCategories() {
	if (!groups.some((g) => g.knobs.some((k) => k.category && !k.debug))) return null;
	const byName = new Map();
	for (const group of groups) {
		for (const knob of group.knobs) {
			if (knob.debug) continue;
			const name = knob.category ?? group.game;
			if (!byName.has(name)) byName.set(name, { name, rows: [] });
			byName.get(name).rows.push({ group, knob });
		}
	}
	const rank = (c) => {
		const i = categoryOrder.indexOf(c.name);
		return i < 0 ? categoryOrder.length : i;
	};
	return [...byName.values()].sort((a, b) => rank(a) - rank(b)); // stable: the rest keep their defined order
}

/**
 * The categories as features ([{ name, sections: [{ name, rows }] }]): 'Art/Painting' is the section 'Painting' of
 * the feature 'Art' (a category with no '/': its own feature, one section named ''). In the categories' order: a
 * feature where its first category is, its sections in theirs. Null when no knob has a category.
 */
export function tuningFeatures() {
	const cats = tuningCategories();
	if (!cats) return null;
	const byName = new Map();
	for (const c of cats) {
		const i = c.name.indexOf('/');
		const feature = i < 0 ? c.name : c.name.slice(0, i).trim();
		const section = i < 0 ? '' : c.name.slice(i + 1).trim();
		if (!byName.has(feature)) byName.set(feature, { name: feature, sections: [] });
		byName.get(feature).sections.push({ name: section, rows: c.rows });
	}
	return [...byName.values()];
}

/** The debug shortcuts ([{ group, knob }]: knobs with `debug: true`), in the order defined. */
export function debugShortcuts() {
	return groups.flatMap((group) => group.knobs.filter((k) => k.debug).map((knob) => ({ group, knob })));
}

const tunes = (k) => k.type !== 'action' && !k.debug; // a knob Reset all, Copy changes and the card's dot count

/** True when any knob is off its default (the Debug card's dot). */
export function isTuned() {
	return groups.some((g) => g.knobs.some((k) => tunes(k) && g.values[k.key] !== k.value));
}

/** True when a `reload` knob changed since the page loaded. */
export function needsRestart() {
	return groups.some((g) => g.knobs.some((k) => k.reload && g.values[k.key] !== k.atLoad));
}

/** The knobs off their defaults, as JSON to paste back into the code. */
export function tuningChanges() {
	const out = {};
	for (const g of groups) {
		const diff = changes(g);
		if (Object.keys(diff).length) out[g.game] = diff;
	}
	return JSON.stringify(out, null, 1);
}

export function onTuningChange(f) {
	listeners.add(f);
	return () => listeners.delete(f);
}

function changes(group) {
	const diff = {};
	for (const k of group.knobs) if (tunes(k) && group.values[k.key] !== k.value) diff[k.key] = group.values[k.key];
	return diff;
}

function valid(knob, v) {
	if (knob.type === 'bool') return typeof v === 'boolean';
	if (knob.type === 'slider') return typeof v === 'number' && Number.isFinite(v);
	if (knob.type === 'choice') return knob.options.some((o) => o.value === v);
	return false;
}

const storageKey = (game) => `flamingo-jobs.${game}.tuning`;

function load(game) {
	try {
		return JSON.parse(localStorage.getItem(storageKey(game))) ?? {};
	} catch {
		return {};
	}
}

function save(group) {
	try {
		const diff = changes(group);
		if (Object.keys(diff).length) localStorage.setItem(storageKey(group.game), JSON.stringify(diff));
		else localStorage.removeItem(storageKey(group.game));
	} catch {
		// private window or blocked storage: the change still holds until the page reloads
	}
}
