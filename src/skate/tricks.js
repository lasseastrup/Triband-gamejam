// Tricks, combos and points, the way skate games do it (Lasse, 2026-11-09: "Show combos and trick names with points,
// like most skateboard games does it"). Read off the board's events: an ollie or a flip on the pop, spins measured in
// the air, a vert air, each grind (and how long it lasts). Each trick adds its points and one to the multiplier; land
// on your wheels and you have a moment (the link window) to start the next trick and keep the combo going, else it is
// banked: points x multiplier. Land a flip before the board has come round and it's a bail: the combo is lost.
// Featherless prices every trick at 0 and only counts first-timers; the points here are new (TRICKS knobs).
import { GRIND_NAMES } from './grind.js'; // PLANET: vendored next to the board (upstream: ../../skateshop/src/skate/grind.js)
import { GRIND, TRICKS } from './tuning.js'; // PLANET: vendored next to the board (upstream: ../../skateshop/src/skate/tuning.js)

const fmt = (n) => Math.round(n).toLocaleString('en-US');

export class TrickScorer {
	constructor(board) {
		this.board = board;
		this.combo = null; // { tricks: [{ name, points }], base, mult, linkLeft, open }
		this.session = 0;
		this.best = 0;
		this.air = null; // { yaw, lastHeading, trick } while in the air
		this.listeners = new Set();
		this.seen = new Map(); // trick name -> times used in this combo (repeats are worth less)
		// FEATHERLESS 2026-11-09: port gap, ActorSkateTrickScoringModule.StepGrind: "a grind only counts once it has lasted
		// _minGrindSeconds" (0.15 s, GRIND.minGrindSeconds). A clip of a rail on the way past is not a trick. The grind waits
		// here until it has lasted that long.
		this.pendingGrind = null; // { name, seconds }
	}

	on(fn) {
		this.listeners.add(fn);
		return () => this.listeners.delete(fn);
	}

	emit(type, data) {
		for (const f of this.listeners) f(type, data);
	}

	_points(name, base) {
		const n = this.seen.get(name) ?? 0;
		this.seen.set(name, n + 1);
		return base * Math.pow(TRICKS.repeatDecay, n);
	}

	add(name, base) {
		if (!this.combo) {
			this.combo = { tricks: [], base: 0, mult: 0, linkLeft: Infinity };
			this.seen.clear();
		}
		const points = this._points(name, base);
		this.combo.tricks.push({ name, points });
		this.combo.base += points;
		this.combo.mult += 1;
		this.combo.linkLeft = Infinity; // in a trick: the window waits for the landing
		this.emit('trick', { name, points, combo: this.combo });
		return points;
	}

	/** Extra points on the last trick (a long grind, a high air). */
	bonus(points) {
		if (!this.combo || points <= 0) return;
		this.combo.base += points;
		this.combo.tricks[this.combo.tricks.length - 1].points += points;
		this.emit('update', { combo: this.combo });
	}

	bank() {
		const c = this.combo;
		if (!c) return;
		const total = Math.round(c.base * Math.max(1, c.mult));
		this.session += total;
		this.best = Math.max(this.best, total);
		this.combo = null;
		this.emit('banked', { total, tricks: c.tricks, mult: c.mult, session: this.session });
	}

	bail(why = 'Bail!') {
		const c = this.combo;
		this.combo = null;
		this.pendingGrind = null; // FEATHERLESS 2026-11-09
		this.air = null;
		this.emit('bail', { why, lost: c ? Math.round(c.base * Math.max(1, c.mult)) : 0 });
	}

	reset() {
		this.combo = null;
		this.pendingGrind = null; // FEATHERLESS 2026-11-09
		this.session = 0;
		this.best = 0;
		this.air = null;
		this.emit('reset', {});
	}

	/** A board event (ride.onEvent). */
	event(e) {
		const B = this.board, T = TRICKS;
		switch (e.type) {
			case 'ollie': {
				this._beginAir();
				const flip = e.trick;
				this.air.trick = flip ? flip.name : 'Ollie';
				this.air.tier = flip ? flip.tier : 'ollie';
				this.air.fakie = e.fakie;
				break;
			}
			case 'vertPop':
				this._beginAir();
				this.air.trick = this.air.trick ?? 'Air';
				this.air.vert = true;
				break;
			case 'flipLanded':
				if (e.completion < 0.82 && !e.onRail) {
					this.bail('Bail!');
					return;
				}
				break;
			case 'grindStart':
				this._endAir(true);
				// FEATHERLESS 2026-11-09: port gap (StepGrind's minimum): named now, counted once it has lasted (step).
				this.pendingGrind = { name: GRIND_NAMES[e.style] ?? e.style, seconds: 0 };
				break;
			case 'grindEnd': {
				// FEATHERLESS 2026-11-09: port gap: a grind that ends before GRIND.minGrindSeconds earns nothing, no bonus either.
				const counted = this._countGrind(e.seconds);
				if (counted && e.seconds >= GRIND.minGrindSeconds) this.bonus(T.grindPerSecond * e.seconds);
				if (e.jumped || !B.state.anyProbeGrounded) this._beginAir();
				else this._landed();
				break;
			}
			case 'land':
				this._endAir(false);
				this._landed();
				break;
			case 'vertLanded':
				if (this.combo && e.height > 0.5) this.bonus(T.airPerMetre * e.height);
				break;
			default:
		}
	}

	_beginAir() {
		if (this.air) return;
		this.air = { yaw: 0, lastHeading: this.board.heading, trick: null, tier: null, vert: false };
	}

	/** Lands the air's trick (on the ground or a rail): the flip or ollie, a vert air, and its spin. */
	_endAir(onRail) {
		const a = this.air;
		if (!a) return;
		this.air = null;
		const T = TRICKS;
		const deg = Math.abs(a.yaw) * (180 / Math.PI);
		const spins = Math.floor((deg + 50) / 180);
		const spinName = spins > 0 ? `${spins * 180}` : '';
		if (a.vert) {
			this.add(spinName ? `${spinName} Air` : (a.trick && a.trick !== 'Air' ? a.trick : 'Air'), T.air + spins * T.spin180);
			return;
		}
		if (!a.trick) {
			if (spins > 0) this.add(`${spinName}`, spins * T.spin180);
			return;
		}
		const base = a.tier === 'big' ? T.bigFlip : a.tier === 'varial' ? T.varial : a.tier === 'flip' ? T.flip : T.ollie;
		const name = spinName ? `${spinName} ${a.trick === 'Ollie' ? '' : a.trick}`.trim() : a.trick;
		if (a.trick === 'Ollie' && !spins && !onRail && !this.combo) {
			// A plain ollie on its own is worth a little.
			this.add('Ollie', base);
			return;
		}
		this.add(a.trick === 'Ollie' && spins ? `${spinName}` : name, base + spins * T.spin180);
	}

	// FEATHERLESS 2026-11-09: new method (minimum grind length).
	/**
	 * FEATHERLESS 2026-11-09: port gap, StepGrind. Adds the waiting grind if it has lasted GRIND.minGrindSeconds (by the
	 * board's own count when it reports one, else by the scorer's). True when this grind is (or already was) a trick.
	 */
	_countGrind(seconds) {
		const p = this.pendingGrind;
		if (!p) return true; // already counted in step
		this.pendingGrind = null;
		if (Math.max(p.seconds, seconds ?? 0) < GRIND.minGrindSeconds) return false;
		this.add(p.name, TRICKS.grind);
		return true;
	}

	_landed() {
		if (this.combo) this.combo.linkLeft = TRICKS.linkWindow;
	}

	/** Per fixed tick: the air's spin, the link window running down. */
	step(dt) {
		const B = this.board;
		if (this.air) {
			const h = B.heading;
			let d = h - this.air.lastHeading;
			d = Math.atan2(Math.sin(d), Math.cos(d));
			this.air.yaw += d;
			this.air.lastHeading = h;
		}
		// FEATHERLESS 2026-11-09: port gap, StepGrind: the grind is a trick once it has lasted long enough.
		if (this.pendingGrind && B.state.isGrinding) {
			this.pendingGrind.seconds += dt;
			if (this.pendingGrind.seconds >= GRIND.minGrindSeconds) this._countGrind(this.pendingGrind.seconds);
		}
		const c = this.combo;
		if (c && c.linkLeft !== Infinity && !this.air && !B.state.isGrinding) {
			c.linkLeft -= dt;
			if (c.linkLeft <= 0) this.bank();
		}
	}
}

/** The combo on screen: the trick names joined up, the points times the multiplier, the banked total popping. */
export class TrickHud {
	constructor(scorer) {
		this.scorer = scorer;
		const el = document.createElement('div');
		el.id = 'tricks';
		el.innerHTML = '<div class="combo-names"></div><div class="combo-score"><span class="base"></span><span class="x"></span></div><div class="combo-bar"><i></i></div><div class="combo-pop"></div>';
		document.body.appendChild(el);
		this.el = el;
		this.names = el.querySelector('.combo-names');
		this.base = el.querySelector('.base');
		this.mult = el.querySelector('.x');
		this.bar = el.querySelector('.combo-bar i');
		this.pop = el.querySelector('.combo-pop');
		this.hideAt = 0;
		this.visible = true;
		scorer.on((type, d) => this._on(type, d));
	}

	_on(type, d) {
		if (type === 'trick' || type === 'update') this._show(d.combo, type === 'trick');
		else if (type === 'banked') {
			this._popText(`+${fmt(d.total)}`, d.total >= 5000 ? 'big' : '');
			this.names.classList.add('done');
			this.hideAt = performance.now() + 1300;
		} else if (type === 'bail') {
			this._popText(d.why, 'bail');
			this.names.classList.add('bailed');
			this.hideAt = performance.now() + 1100;
		}
	}

	_show(c, bump) {
		this.el.classList.add('on');
		this.names.classList.remove('done', 'bailed');
		this.names.textContent = c.tricks.map((t) => t.name).join(' + ');
		this.base.textContent = fmt(c.base);
		this.mult.textContent = c.mult > 1 ? ` × ${c.mult}` : '';
		if (bump) {
			this.names.classList.remove('bump');
			void this.names.offsetWidth;
			this.names.classList.add('bump');
		}
		this.hideAt = 0;
	}

	_popText(text, cls) {
		this.pop.className = `combo-pop ${cls}`;
		this.pop.textContent = text;
		void this.pop.offsetWidth;
		this.pop.classList.add('go');
	}

	render(show = true) {
		const c = this.scorer.combo;
		this.el.style.visibility = show ? '' : 'hidden';
		if (c && c.linkLeft !== Infinity) this.bar.style.transform = `scaleX(${Math.max(0, c.linkLeft / TRICKS.linkWindow)})`;
		else this.bar.style.transform = c ? 'scaleX(1)' : 'scaleX(0)';
		if (this.hideAt && performance.now() > this.hideAt) {
			this.el.classList.remove('on');
			this.hideAt = 0;
		}
	}
}

export { fmt };
