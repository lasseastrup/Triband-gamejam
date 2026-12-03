import { describe, expect, it } from 'vitest';
import { SnapshotBuffer } from './SnapshotBuffer';

/** Feeds `x = t` at `hz` with a fixed latency, sampling every `frame` seconds; returns the drawn x per frame. */
function run(opts: { hz: number; latency: number; seconds: number; frame?: number; jitter?: (i: number) => number; stopAt?: number }) {
  const buf = new SnapshotBuffer<number>();
  const frame = opts.frame ?? 1 / 60;
  const pending: { at: number; t: number }[] = [];
  let nextSend = 0;
  let i = 0;
  const out: { now: number; x: number | null; playT: number | null }[] = [];
  for (let now = 0; now < opts.seconds; now += frame) {
    while (nextSend <= now && nextSend < (opts.stopAt ?? Infinity)) {
      pending.push({ at: nextSend + opts.latency + (opts.jitter?.(i++) ?? 0), t: nextSend });
      nextSend += 1 / opts.hz;
    }
    for (let j = 0; j < pending.length; ) {
      if (pending[j].at <= now) {
        buf.push(pending[j].t, pending[j].t, now);
        pending.splice(j, 1);
      } else j++;
    }
    const s = buf.sample(now, frame);
    out.push({ now, x: s ? s.a + (s.b - s.a) * s.k : null, playT: buf.playT });
  }
  return { buf, out };
}

describe('SnapshotBuffer', () => {
  it('plays smoothly behind the newest at 15 Hz, whatever the latency', () => {
    for (const latency of [0.02, 0.3, 5]) {
      const { out } = run({ hz: 15, latency, seconds: latency + 6 });
      const late = out.filter((o) => o.now > latency + 2);
      // x is the stamp, so drawn x against now shows how far behind it plays: latency, a gap and a margin, steadily.
      for (const o of late) expect(o.now - (o.x as number)).toBeGreaterThan(latency + 0.06);
      for (const o of late) expect(o.now - (o.x as number)).toBeLessThan(latency + 0.25);
      // Smooth: every frame moves forward by about a frame's time (no holds, no jumps).
      for (let i = 1; i < late.length; i++) {
        const step = (late[i].x as number) - (late[i - 1].x as number);
        expect(step).toBeGreaterThan(0.6 / 60);
        expect(step).toBeLessThan(1.6 / 60);
      }
    }
  });

  it('rides out jitter without holding', () => {
    // A deterministic jitter of up to 40 ms either way.
    const { out } = run({ hz: 15, latency: 0.1, seconds: 6, jitter: (i) => 0.04 * Math.sin(i * 2.3) });
    const late = out.filter((o) => o.now > 2);
    for (let i = 1; i < late.length; i++) expect((late[i].x as number) - (late[i - 1].x as number)).toBeGreaterThan(0);
  });

  it('holds the newest when the packs stop, and jumps after a long gap', () => {
    const { buf, out } = run({ hz: 15, latency: 0.1, seconds: 4, stopAt: 2 });
    const last = out[out.length - 1];
    expect(last.x).toBeCloseTo(buf.latest, 6);
    expect(buf.starved).toBeGreaterThan(1.5);
    buf.push(10, 10, 12);
    const s = buf.sample(12.02, 0.02)!;
    expect(s.a + (s.b - s.a) * s.k).toBe(10);
  });

  it('drops packs that arrive out of order', () => {
    const buf = new SnapshotBuffer<number>();
    expect(buf.push(1, 1, 1)).toBe(true);
    expect(buf.push(0.9, 0.9, 1.01)).toBe(false);
    expect(buf.push(1, 1, 1.02)).toBe(false);
    expect(buf.size).toBe(1);
  });
});
