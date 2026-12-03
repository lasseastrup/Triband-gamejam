// The one Web Audio context every game's synthesized sounds play through, and the small helpers they all had a copy
// of (a noise buffer, a gain envelope, a filtered noise burst, a plain tone). Before, each game's sound module and the
// backpack's opened a context of their own; iOS allows only a few, and each needed its own unlock. The context starts
// on the first touch or key (browsers' rule) and resumes after the page was in the background.
//
//   onAudio((ctx) => ...)  runs once the context exists (at once if it already does): build loops and gains there
//   audioContext()         the context, or null before the first touch
let ctx = null;
const waiting = [];
const noiseCache = new Map();

function unlock() {
	if (ctx) {
		if (ctx.state === 'suspended') ctx.resume();
		return;
	}
	const AC = window.AudioContext || window.webkitAudioContext;
	if (!AC) return;
	ctx = new AC();
	ctx.resume?.();
	for (const fn of waiting.splice(0)) fn(ctx);
}
addEventListener('pointerdown', unlock, { capture: true });
addEventListener('keydown', unlock, { capture: true });

export function audioContext() {
	return ctx;
}

export function onAudio(fn) {
	if (ctx) fn(ctx);
	else waiting.push(fn);
	return () => { const i = waiting.indexOf(fn); if (i >= 0) waiting.splice(i, 1); }; // PLANET: a disposed owner leaves the queue (else it stays alive until the first touch)
}

/** White noise, `seconds` long (a few lengths are kept and reused). */
export function noiseBuffer(seconds) {
	const len = Math.ceil(ctx.sampleRate * seconds);
	let buf = noiseCache.get(len);
	if (!buf) {
		buf = ctx.createBuffer(1, len, ctx.sampleRate);
		const d = buf.getChannelData(0);
		for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
		if (noiseCache.size < 32) noiseCache.set(len, buf);
	}
	return buf;
}

/** A gain from silence up to `peak` in `attack` seconds, back down over `decay`. */
export function env(g, t, attack, decay, peak) {
	g.gain.setValueAtTime(0.0001, t);
	g.gain.exponentialRampToValueAtTime(peak, t + attack);
	g.gain.exponentialRampToValueAtTime(0.0001, t + attack + decay);
}

/** A burst of filtered noise at `t`: a click, a rustle, a thump (`type` the filter's, bandpass by default). */
export function burst(t, seconds, freq, q, peak, dest = ctx.destination, type = 'bandpass') {
	const n = ctx.createBufferSource();
	n.buffer = noiseBuffer(seconds + 0.05);
	const f = ctx.createBiquadFilter();
	f.type = type;
	f.frequency.value = freq;
	f.Q.value = q;
	const g = ctx.createGain();
	env(g, t, 0.004, seconds, peak);
	n.connect(f).connect(g).connect(dest);
	n.start(t);
	n.stop(t + seconds + 0.06);
}

/** A plain tone at `t` that dies away over `decay`; `slideTo` glides the pitch there meanwhile. */
export function tone(type, freq, t, decay, peak, slideTo = null, dest = ctx.destination) {
	const o = ctx.createOscillator();
	const g = ctx.createGain();
	o.type = type;
	o.frequency.setValueAtTime(freq, t);
	if (slideTo) o.frequency.exponentialRampToValueAtTime(slideTo, t + decay);
	env(g, t, 0.003, decay, peak);
	o.connect(g).connect(dest);
	o.start(t);
	o.stop(t + decay + 0.05);
}
