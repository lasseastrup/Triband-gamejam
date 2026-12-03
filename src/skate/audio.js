// The skateboard's sounds: Featherless's ActorSkateboardAudioModule with the game's own recordings (SkateboardAudioData:
// the rolling loop, four pushes, four ollie pops, five landings, the metal grind loop and its start). The roll's volume
// and pitch follow speed with a boost on each push and a louder level while charging; landings are as loud as the impact;
// pops and grinds play as they happen. Through the engine's one audio context (onAudio).
import { onAudio } from '@engine/audio/synth.js';
import { assetUrl } from '@engine/render/look.js';
import { AUDIO } from './tuning.js';

const FILES = {
	roll: ['Skateboard_Loop'],
	push: ['Skateboard_Push_0', 'Skateboard_Push_1', 'Skateboard_Push_2', 'Skateboard_Push_3'],
	ollie: ['Skateboard_Ollie_0', 'Skateboard_Ollie_1', 'Skateboard_Ollie_2', 'Skateboard_Ollie_3'],
	land: ['Skateboard_Land_0', 'Skateboard_Land_1', 'Skateboard_Land_2', 'Skateboard_Land_3', 'Skateboard_Land_4'],
	grind: ['Skateboard_Grind_Metal'],
	grindStart: ['Skateboard_Grind_Metal_Start'],
	impact: ['Land_Default_0', 'Land_Default_1', 'Land_Default_2', 'Land_Default_3'],
};
// Each event's level and pitch from its Sfx asset (volume, pitch, ±% variance).
const SFX = {
	roll: { volume: 0.505, pitch: 1, vv: 0, pv: 0 },
	push: { volume: 0.872, pitch: 0.725, vv: 5, pv: 5 },
	ollie: { volume: 0.846, pitch: 1, vv: 5, pv: 5 },
	land: { volume: 0.686, pitch: 1, vv: 5, pv: 5 },
	grind: { volume: 0.6, pitch: 1, vv: 0, pv: 0 },
	grindStart: { volume: 0.7, pitch: 1, vv: 5, pv: 5 },
	impact: { volume: 0.75, pitch: 1, vv: 1, pv: 4 },
};
const buffers = {};
let loading = null;

// FEATHERLESS 2026-11-25: VehicleAudibleRange. "Checked a few times a second and staggered per vehicle, with hysteresis so
// a vehicle at the edge does not flick its loops on and off."
const AUDIBLE_CHECK_INTERVAL = 0.33;
const AUDIBLE_STOP_RADIUS_SCALE = 1.15; // "Comes audible at the max distance, drops out only past this much further."
let audibleSeed = 0;
// FEATHERLESS 2026-11-06: ActorSkateboardAudioModule.MaxImpactNormalY: "contacts steeper than this count as floor, not an impact."
const MAX_IMPACT_NORMAL_Y = 0.5;
const smoothStep01 = (t) => t * t * (3 - 2 * t);

/** The decoded sounds by kind (roll, push, ollie, land, grind, grindStart, impact), for rendering a clip's sound. */
export function skateSoundBuffers() {
	return buffers;
}

/** Each sound's level and pitch (from its Featherless Sfx asset). */
export const SKATE_SFX = SFX;

/** Fetches and decodes every sound once the audio context exists. Resolves when all are in. */
export function loadSkateSounds() {
	return (loading ??= new Promise((resolve) => {
		onAudio(async (ctx) => {
			const jobs = [];
			for (const [k, names] of Object.entries(FILES)) {
				buffers[k] = [];
				for (const n of names) {
					jobs.push(fetch(assetUrl(`models/sfx/${n}.mp3`)).then((r) => r.arrayBuffer()).then((b) => ctx.decodeAudioData(b)).then((buf) => buffers[k].push(buf)).catch(() => {}));
				}
			}
			await Promise.all(jobs);
			resolve();
		});
	}));
}

export class SkateAudio {
	/** board: the Skateboard; listener: () => world position of the ears (the camera), for distance falloff. */
	constructor(board, { maxDistance = 10, listener = null } = {}) {
		this.board = board;
		this.maxDistance = maxDistance;
		this.listener = listener;
		this.ctx = null;
		this.out = null;
		this.roll = null; // { src, gain }
		this.grind = null;
		this.rollParam = 0;
		this.rollLevel = AUDIO.rollLevel;
		this.pushBoostRaw = 0;
		this.pushBoost = 0;
		this.landCooldown = 0;
		this.impactCooldown = 0; // FEATHERLESS 2026-11-06: _impactCooldownTimer
		// FEATHERLESS 2026-11-25: VehicleAudibleRange (the first check is not waited for, then staggered per board).
		this.audible = true;
		this.audibleChecked = false;
		this.audibleTimer = ((audibleSeed++ * 37) % 100) / 100 * AUDIBLE_CHECK_INTERVAL;
		this.grindParam = 0;
		this.probePrev = null;
		this.muted = false;
		this.onPlay = null; // (kind, index, rate, level): each one-shot as it plays, before the distance falloff
		this._cancelAudio = onAudio((ctx) => { // PLANET: kept, so dispose() leaves the unlock queue
			this.ctx = ctx;
			this.out = ctx.createGain();
			this.out.connect(ctx.destination);
			loadSkateSounds();
		});
	}

	_play(kind, effect = 1, gainMul = 1) {
		const ctx = this.ctx, list = buffers[kind];
		const s = SFX[kind];
		const index = Math.floor(Math.random() * FILES[kind].length);
		const rate = s.pitch * (1 + ((Math.random() * 2 - 1) * s.pv) / 100);
		const level = s.volume * (1 + ((Math.random() * 2 - 1) * s.vv) / 100) * effect * gainMul * AUDIO.volume;
		if (!this.muted) this.onPlay?.(kind, index, rate, level); // a camcorder's mic hears it from where it stands
		if (!ctx || !list?.length || this.muted || !this.audible) return null; // FEATHERLESS 2026-11-25: no one-shots out of earshot
		const src = ctx.createBufferSource();
		src.buffer = list[index % list.length];
		src.playbackRate.value = rate;
		const g = ctx.createGain();
		g.gain.value = level * this._distanceGain();
		src.connect(g).connect(this.out);
		src.start();
		return { src, gain: g };
	}

	_loop(kind) {
		const ctx = this.ctx, list = buffers[kind];
		if (!ctx || !list?.length) return null;
		const src = ctx.createBufferSource();
		src.buffer = list[0];
		src.loop = true;
		// mp3 pads a few milliseconds at both ends: loop inside them so the seam doesn't click.
		src.loopStart = 0.03;
		src.loopEnd = Math.max(0.1, src.buffer.duration - 0.03);
		const g = ctx.createGain();
		g.gain.value = 0;
		src.connect(g).connect(this.out);
		src.start(0, 0.03);
		return { src, gain: g };
	}

	_stop(h, fade = 0.15) {
		if (!h || !this.ctx) return;
		const t = this.ctx.currentTime;
		h.gain.gain.cancelScheduledValues(t);
		h.gain.gain.setTargetAtTime(0, t, fade / 3);
		h.src.stop(t + fade + 0.05);
	}

	// FEATHERLESS 2026-11-25: new method (audible-range culling).
	/**
	 * FEATHERLESS 2026-11-25: VehicleAudibleRange.Tick. Whether this board is near enough to be heard, measured ~3x a
	 * second. Featherless cuts at AudioData.MaxAudibleDistance (10 m) under Unity's own 3D roll-off; here it cuts where
	 * _distanceGain reaches silence (2 m + 2.5 x maxDistance), so nothing audible is lost. No listener: audible.
	 */
	_tickAudible(dt) {
		if (!AUDIO.cullAudio || !this.listener) {
			this.audible = true;
			return;
		}
		this.audibleTimer -= dt;
		if (this.audibleChecked && this.audibleTimer > 0) return;
		this.audibleTimer = AUDIBLE_CHECK_INTERVAL;
		this.audibleChecked = true;
		const ear = this.listener();
		if (!ear) {
			this.audible = true;
			return;
		}
		const cut = 2 + Math.max(1, this.maxDistance * 2.5);
		const radius = this.audible ? cut * AUDIBLE_STOP_RADIUS_SCALE : cut;
		this.audible = ear.distanceToSquared(this.board.chassis.position) <= radius * radius;
	}

	_distanceGain() {
		if (!this.listener) return 1;
		const ear = this.listener();
		if (!ear) return 1;
		const d = ear.distanceTo(this.board.chassis.position);
		return Math.max(0, 1 - Math.max(0, d - 2) / Math.max(1, this.maxDistance * 2.5));
	}

	/** Board events (ollie, push, grindStart/End) as they happen. */
	event(e) {
		if (e.type === 'ollie') this._play('ollie');
		// FEATHERLESS 2026-11-09: ActorVehicleSkatePumpModule.UpdateKickStart is "an immediate physics push (no
		// animation)" and silent: the push sound comes only from the SkatePump clip's event, when the foot is down.
		else if (e.type === 'push' && !e.kick) this._onPush();
		else if (e.type === 'grindStart') {
			this._play('grindStart');
			this.grindParam = 0;
			if (this.audible) this.grind = this._loop('grind'); // FEATHERLESS 2026-11-25: UpdateGrindLoop(audible)
		} else if (e.type === 'impact') this._impact(e.speed, e.normal); // FEATHERLESS 2026-11-06: HandleBodyBlocked
		else if (e.type === 'grindEnd') {
			this._stop(this.grind, 0.15);
			this.grind = null;
		}
	}

	// FEATHERLESS 2026-11-06: new method (impact sounds).
	/**
	 * FEATHERLESS 2026-11-06: ActorSkateboardAudioModule.TryPlayImpact, a bump into a wall or a prop (the drive's backstop
	 * reports the speed it took away). "Floor and ceiling hits are landings (which have their own sound), not bumps into
	 * walls or props." "Light bump -> soft/low effectParam, hard crash -> full." The effect scales the level here, as for
	 * the pushes and landings (the Sfx asset's own effect-to-volume/pitch curve is not ported).
	 */
	_impact(speed, normal) {
		if (speed < AUDIO.impactMinSpeed) return;
		if (normal && Math.abs(normal.y) > MAX_IMPACT_NORMAL_Y) return;
		if (this.impactCooldown > 0) return;
		this.impactCooldown = AUDIO.impactCooldown;
		const intensity = Math.min(1, Math.max(0, (speed - AUDIO.impactMinSpeed) / Math.max(0.01, AUDIO.impactMaxSpeed - AUDIO.impactMinSpeed)));
		this._play('impact', 0.3 + 0.7 * intensity);
	}

	_onPush() {
		this.pushBoostRaw = Math.max(this.pushBoostRaw, AUDIO.pushBoostAmount);
		const hardness = 1 - Math.min(1, Math.abs(this.board.state.forwardSpeed) / Math.max(0.01, AUDIO.pushSoftSpeed));
		this._play('push', 0.4 + 0.6 * hardness);
	}

	/** Per frame. */
	update(dt) {
		dt = Math.max(0, dt);
		const B = this.board, S = B.state, ctx = this.ctx;
		if (this.landCooldown > 0) this.landCooldown -= dt;
		if (this.impactCooldown > 0) this.impactCooldown -= dt; // FEATHERLESS 2026-11-06
		this._tickAudible(dt); // FEATHERLESS 2026-11-25
		this._landings(); // heard (onPlay) even before the audio has started
		if (!ctx) return;
		// FEATHERLESS 2026-11-25: "var rolling = _inputData.HasDriver && !_vehicleData.RiderDown && audible;" and the grind
		// loop stops out of earshot too (UpdateGrindLoop).
		if (!this.audible && this.grind) {
			this._stop(this.grind, 0.15);
			this.grind = null;
		} else if (this.audible && !this.grind && S.isGrinding) {
			this.grindParam = 0;
			this.grind = this._loop('grind');
		}
		const riding = B.riding && !this.muted && this.audible;
		if (riding && !this.roll) {
			this.roll = this._loop('roll');
			this.rollParam = 0;
			this.rollLevel = AUDIO.rollLevel;
		} else if (!riding && this.roll) {
			this._stop(this.roll, 0.2);
			this.roll = null;
		}
		const k = 1 - Math.exp(-AUDIO.effectSmoothing * dt);
		this.pushBoostRaw += (0 - this.pushBoostRaw) * (1 - Math.exp(-AUDIO.pushBoostDecay * dt));
		this.pushBoost += (this.pushBoostRaw - this.pushBoost) * (1 - Math.exp(-AUDIO.pushBoostAttack * dt));
		if (this.roll) {
			const speed01 = Math.min(1, Math.abs(S.forwardSpeed) / Math.max(0.01, S.topSpeed));
			const grounded = S.anyProbeGrounded && !S.isGrinding;
			const duck = grounded ? 1 : 0;
			this.rollParam += (speed01 * duck - this.rollParam) * k;
			const applied = Math.min(1, this.rollParam + this.pushBoost * duck);
			const levelTarget = S.ollieCharging && grounded ? AUDIO.chargeRollLevel : AUDIO.rollLevel;
			this.rollLevel += (levelTarget - this.rollLevel) * (1 - Math.exp(-AUDIO.rollLevelSmoothing * dt));
			// FEATHERLESS 2026-11-06: no x2 below any more: the skateboard's roll levels are 1 (tuning.js), not the blades' 0.55.
			// Featherless's loop maps the parameter to volume (0..1) and pitch; here pitch eases from 0.8 to 1.15.
			this.roll.gain.gain.setTargetAtTime(SFX.roll.volume * applied * this.rollLevel * this._distanceGain() * AUDIO.volume, ctx.currentTime, 0.03);
			this.roll.src.playbackRate.setTargetAtTime(0.8 + 0.35 * applied, ctx.currentTime, 0.05);
		}
		if (this.grind) {
			const sp = Math.min(1, B.chassis.linearVelocity.length() / Math.max(0.01, S.topSpeed));
			// FEATHERLESS 2026-11-09: port gap, SkateboardAudioData._grindBySpeed (set 2026-06-25): the curve is (0, 0.4) to (1, 1) with flat ends, an
			// ease in and out, not a straight line.
			this.grindParam += (0.4 + 0.6 * smoothStep01(sp) - this.grindParam) * k;
			this.grind.gain.gain.setTargetAtTime(SFX.grind.volume * this.grindParam * this._distanceGain() * AUDIO.volume, ctx.currentTime, 0.03);
		}
	}

	/** A wheel touching down: as loud as the speed into the ground (StepLanding). */
	_landings() {
		const probes = this.board.state.probes;
		if (!this.probePrev) {
			this.probePrev = probes.map((p) => p.isGrounded);
			return;
		}
		for (let i = 0; i < probes.length; i++) {
			const g = probes[i].isGrounded;
			if (g && !this.probePrev[i] && this.landCooldown <= 0) {
				const v = this.board.chassis.getPointVelocity(probes[i].contactPoint);
				const impact = Math.max(0, -v.dot(probes[i].contactNormal));
				if (impact >= AUDIO.landMinSpeed) {
					this.landCooldown = AUDIO.landCooldown;
					this._play('land', Math.min(1, (impact - AUDIO.landMinSpeed) / Math.max(0.01, AUDIO.landMaxSpeed - AUDIO.landMinSpeed)) * 0.7 + 0.3);
				}
			}
			this.probePrev[i] = g;
		}
	}

	/**
	 * What the loops play now before the distance falloff: the roll's level and rate, the grind's level (a camcorder
	 * records them each frame and plays them back as its mic heard them).
	 */
	loopLevels() {
		const S = this.board.state;
		const grounded = S.anyProbeGrounded && !S.isGrinding;
		const applied = Math.min(1, this.rollParam + this.pushBoost * (grounded ? 1 : 0));
		return {
			roll: this.roll ? SFX.roll.volume * applied * this.rollLevel * AUDIO.volume : 0,
			rollRate: 0.8 + 0.35 * applied,
			grind: this.grind ? SFX.grind.volume * this.grindParam * AUDIO.volume : 0,
		};
	}

	dispose() {
		this._cancelAudio?.(); // PLANET: a board disposed before the first touch no longer waits for the audio context
		this._stop(this.roll);
		this._stop(this.grind);
	}
}
