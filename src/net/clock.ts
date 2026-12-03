/**
 * The room's clock as seen from here: `roomTime = localTime + offset`. Pings give the offset (the reply's time
 * plus half the round trip); the sample with the shortest round trip among the recent ones wins, since a short trip
 * leaves the least room for error. Every message that carries the room's time is also a hard bound: the room can
 * not be behind a time it already sent, so a snapshot newer than the estimate pulls the clock forward at once.
 * When the estimate runs far ahead of what arrives (a paused loopback, a server that dropped time after a stall),
 * it starts over from what arrives.
 */
export class ClockSync {
  /** Round-trip samples kept. */
  static readonly KEEP = 8;
  /** An estimate this far ahead of an arriving room time is wrong, not latency. */
  static readonly RESYNC_SECONDS = 1;

  private samples: Array<{ offset: number; rtt: number }> = [];
  private _offset = 0;
  private known = false;
  private _rtt = 0;

  /** True once any room time has been seen. */
  get synced(): boolean {
    return this.known;
  }

  /** Seconds to add to local time to get room time. */
  get offset(): number {
    return this._offset;
  }

  /** The best round trip seen recently, seconds. */
  get rtt(): number {
    return this._rtt;
  }

  /** How many ping samples the estimate rests on. */
  get count(): number {
    return this.samples.length;
  }

  roomTime(local: number): number {
    return local + this._offset;
  }

  /** A pong: sent at local `sentAt`, answered with room time `roomTime`, received at local `now`. */
  pong(sentAt: number, roomTime: number, now: number): void {
    const rtt = Math.max(0, now - sentAt);
    this.samples.push({ offset: roomTime + rtt / 2 - now, rtt });
    if (this.samples.length > ClockSync.KEEP) this.samples.shift();
    let best = this.samples[0];
    for (const s of this.samples) if (s.rtt < best.rtt) best = s;
    this._offset = best.offset;
    this._rtt = best.rtt;
    this.known = true;
  }

  /** A message stamped with room time `roomTime` arrived at local `now`. */
  observe(roomTime: number, now: number): void {
    const bound = roomTime - now;
    if (!this.known || bound > this._offset || this._offset - bound > ClockSync.RESYNC_SECONDS) {
      if (this.known && this._offset - bound > ClockSync.RESYNC_SECONDS) this.samples = [];
      this._offset = bound;
      this.known = true;
    }
  }

  reset(): void {
    this.samples = [];
    this._offset = 0;
    this._rtt = 0;
    this.known = false;
  }
}
