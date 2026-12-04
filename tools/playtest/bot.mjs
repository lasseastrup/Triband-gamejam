// The play-test bot, page side: window.__B. Hooks on the page's own room (solo) and on the combo tracker that record
// what the rules are checked against, and B.step(), which decides a quarter second of play and runs it on the page's
// fixed clock (window.__game.advance, one 0.02 s tick a frame). Its choices come from its own seeded generator, so a
// seed plays the same on the same build.
//
// cfg: { lotClear, grindMax, popAfter, wallAt, wallSeconds, bigWalker } (the rule numbers come from src/shared/rules).
export const installBot = (page, cfg) => page.evaluate((cfg) => {
  const G = window.__game, D = G.debug;
  if (window.__B) return 'already';
  const L = {
    tricks: [], banks: [], waves: [], hurts: [], blocked: {}, deaths: [], spawns: [], offers: [], picks: [], taps: [],
    orbDrops: 0, orbsDropped: 0, orbsTaken: 0, orbValueTaken: 0, orbsExpired: 0, orbsCapped: 0, orbBad: [],
    kills: 0, shots: 0, stills: [], enemyBad: [], grindTries: [], grindStarts: [], grindRuns: [], comboRuns: [],
    stuck: [], recover: [], bails: [], spawned: [], counts: [], flipLanded: [], impacts: 0, respawnChecks: [],
    popOffs: [], frameMs: [], wall: null, deadBails: [], shoreTurns: [],
  };
  const B = (window.__B = { L, picks: 0, offerN: null, offerSeenAt: 0, tapped: {}, comboLeft: 0, lastComboAt: -99, mode: null, k: 0,
    slowFor: 0, lastGrindTry: -99, grindPlan: null, still: new Map(), xpGained: 0, lastDealt: -99, wasAlive: false, trickI: 0,
    grindFrom: null, comboFrom: null, tickMs: 0, ticks: 0 });
  let seed = 777;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  const host = D.room();
  const room = host?.room ?? null;
  B.room = room;
  const R = () => room ? room.world.radius : D.skater().world.R;
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const arcM = (a, b) => Math.acos(Math.max(-1, Math.min(1, dot(a, b)))) * R();
  const roundT = () => room ? +(room.time - room.roundStart).toFixed(2) : +(300 - (G.state().round?.left ?? 300)).toFixed(2);
  const fix = (d) => d.map((x) => +x.toFixed(4));
  const where = (d) => window.__P?.place(d) ?? '';
  const rwhat = (d) => {
    const w = room.world;
    if (w.lotAt(d, 0)) return 'lot';
    if (!w.isLand(d)) return room.standable(d, 0) ? 'poured-over-sea' : 'sea';
    return 'ground';
  };

  // ---- Room hooks --------------------------------------------------------------------------------------------
  const wrap = (name, fn) => { if (!room) return; const o = room[name]; room[name] = function (...a) { return fn.call(this, o, ...a); }; };
  wrap('tick', function (o, dt) {
    const r = o.call(this, dt);
    B.k++;
    if (this.phaseName === 'playing' && B.k % 5 === 0) {
      const t = this.time;
      const skaters = [...this.players.values()].filter((p) => p.admitted && p.alive && p.pos);
      const ids = new Set();
      for (const e of this.enemies) {
        ids.add(e.id);
        if (!B.still.has(e.id)) L.spawned.push([roundT(), e.kind[0], skaters.length ? +Math.min(...skaters.map((p) => arcM(p.dir, e.dir))).toFixed(1) : null, window.__P?.place(e.dir)]);
        const wh = rwhat(e.dir);
        if (wh === 'lot' || wh === 'sea' || !this.standable(e.dir, 0)) {
          if (!L.enemyBad.find((x) => x.id === e.id)) L.enemyBad.push({ t: roundT(), id: e.id, kind: e.kind, where: wh, dir: fix(e.dir), place: where(e.dir) });
        }
        const a = B.still.get(e.id);
        if (!a) { B.still.set(e.id, { dir: e.dir.slice(), t, flagged: false }); continue; }
        if (arcM(a.dir, e.dir) > 0.15) { a.dir = e.dir.slice(); a.t = t; a.flagged = false; continue; }
        if (!a.flagged && t - a.t >= 5 && skaters.length) {
          const near = Math.min(...skaters.map((p) => arcM(p.dir, e.dir)));
          if (e.kind === 'spitter' && near > 8 && near < 16) continue; // holding its distance, by design
          if (near < 2.5) continue; // on the skater
          a.flagged = true;
          L.stills.push({ t: roundT(), id: e.id, kind: e.kind, near: +near.toFixed(1), stunned: t < e.stunUntil, where: wh, dir: fix(e.dir) });
        }
      }
      for (const id of [...B.still.keys()]) if (!ids.has(id)) B.still.delete(id);
      if (B.k % 20 === 0) {
        const by = { grub: 0, brute: 0, spitter: 0 };
        for (const e of this.enemies) by[e.kind]++;
        L.counts.push({ t: roundT(), minute: +((t - this.roundStart) / 60).toFixed(3), n: this.enemies.length, ...by, players: this.admitted().length, orbs: this.orbs.length });
      }
    }
    return r;
  });
  wrap('fireWave', function (o, by, at, wave, after) {
    const inside = this.enemies.filter((e) => this.dist(at, e.dir) <= wave.radius + e.def.radius).map((e) => {
      const d = this.dist(at, e.dir);
      const x = Math.max(0, d - e.def.radius) / wave.radius;
      return { kind: e.kind, dmg: wave.damage * (1 - 0.5 * Math.min(1, x)), shrug: e.def.shrugOff };
    });
    const h0 = this.hits.length;
    const res = o.call(this, by, at, wave, after);
    const hits = this.hits.slice(h0).filter((h) => h[0] === 0);
    L.waves.push({ t: roundT(), radius: +wave.radius.toFixed(2), damage: +wave.damage.toFixed(1), after, inside: inside.length, hit: hits.length, killed: hits.filter((h) => h[3]).length, shouldHit: inside.filter((x) => x.dmg >= x.shrug).length });
    return res;
  });
  wrap('hurtPlayer', function (o, p, amount, from) {
    const t = this.time;
    const why = !p.alive ? 'dead' : t < p.shieldUntil ? 'shield' : t < p.mercyUntil ? 'mercy' : p.offer ? 'offer' : null;
    const src = from.enemy ? from.enemy.kind + (from.touch ? '-touch' : '') : from.player ? 'player' : 'blob';
    const hp0 = p.hp;
    const dealt = o.call(this, p, amount, from);
    if (dealt > 0) {
      L.hurts.push({ t: roundT(), src, dealt: +dealt.toFixed(1), gap: +(t - B.lastDealt).toFixed(3), hp: +hp0.toFixed(1) });
      B.lastDealt = t;
    } else {
      const k = src + ':' + (why ?? 'zero');
      L.blocked[k] = (L.blocked[k] ?? 0) + 1;
    }
    return dealt;
  });
  wrap('spit', function (o, e, target, near) { L.shots++; return o.call(this, e, target, near); });
  wrap('dropOrbs', function (o, at, amount, reservedFor, until) {
    const before = new Set(this.orbs);
    const n0 = this.orbs.length;
    const res = o.call(this, at, amount, reservedFor, until);
    const added = this.orbs.filter((x) => !before.has(x));
    L.orbDrops++;
    L.orbsDropped += added.length;
    if (n0 + added.length > this.orbs.length) L.orbsCapped += n0 + added.length - this.orbs.length;
    const w = this.world;
    for (const x of added) {
      // Where a board can get it, a lot's clearance (ORBS.lotClear) from every lot; 1 cm of slack for rounding.
      const wh = rwhat(x.dir);
      const bad = wh === 'lot' ? 'on a lot' : wh === 'sea' ? 'in the sea' : !w.walkable(x.dir) ? 'not walkable'
        : w.lotAt(x.dir, cfg.lotClear - 0.01) ? `nearer a lot than ${cfg.lotClear} m` : null;
      if (bad) L.orbBad.push({ t: roundT(), bad, value: x.value, dir: fix(x.dir), place: where(x.dir), from: rwhat(at) });
    }
    return res;
  });
  wrap('stepOrbs', function (o) {
    L.orbsExpired += this.orbs.filter((x) => this.time >= x.expires).length;
    return o.call(this);
  });
  wrap('take', function (o, p, taken) {
    if (taken.length) { L.orbsTaken += taken.length; L.orbValueTaken += taken.reduce((s, x) => s + x.value, 0); }
    return o.call(this, p, taken);
  });
  wrap('killEnemy', function (o, e, by) { if (by) L.kills++; return o.call(this, e, by); });
  wrap('pay', function (o, p, points) { B.xpGained += points * p.stats.xpGain; return o.call(this, p, points); });
  wrap('offer', function (o, p) {
    const n0 = p.offers;
    const res = o.call(this, p);
    if (p.offers > n0 && p.offer) {
      const cards = p.offer.cards;
      L.offers.push({ t: roundT(), n: p.offer.n, level: p.level, cards, distinct: new Set(cards).size === cards.length, xp: +p.xp.toFixed(1), xpGained: +B.xpGained.toFixed(2) });
    }
    return res;
  });
  wrap('pick', function (o, p, card) {
    const before = { ...p.stats };
    const lv0 = p.upgrades[card] ?? 0;
    const auto = p.offer && this.time >= p.offer.until;
    const res = o.call(this, p, card);
    const changed = {};
    for (const k of Object.keys(p.stats)) if (JSON.stringify(p.stats[k]) !== JSON.stringify(before[k])) changed[k] = [before[k], p.stats[k]];
    L.picks.push({ t: roundT(), card, level: p.upgrades[card], rose: (p.upgrades[card] ?? 0) - lv0, auto, changed });
    return res;
  });
  wrap('die', function (o, p) {
    const score0 = p.score;
    const res = o.call(this, p);
    L.deaths.push({ t: roundT(), where: rwhat(p.dir), here: window.__P?.what(p.dir), place: where(p.dir), dropped: score0 - p.score, last: L.hurts.slice(-3), dir: fix(p.dir), enemiesNear: this.enemies.filter((e) => this.dist(p.dir, e.dir) < 10).length, wall: !!B.wallOn });
    return res;
  });
  wrap('spawnPlace', function (o, p) {
    const res = o.call(this, p);
    const near = this.enemies.length ? Math.min(...this.enemies.map((e) => this.dist(p.dir, e.dir))) : null;
    L.spawns.push({ t: roundT(), phase: this.phaseName, where: rwhat(p.dir), nearestEnemy: near == null ? null : +near.toFixed(1), shield: +(p.shieldUntil - this.time).toFixed(2), enemies: this.enemies.length, dir: fix(p.dir), place: where(p.dir) });
    return res;
  });
  wrap('resetProgress', function (o, p) { B.xpGained = 0; return o.call(this, p); });

  // ---- Tracker hooks (re-done when the match's tracker changes) ------------------------------------------------
  B.hookTracker = () => {
    const t = D.tracker();
    if (!t || t.__hooked) return;
    t.__hooked = true;
    const add = t.add;
    t.add = function (trick) { L.tricks.push({ t: roundT(), id: trick.id, spin: Math.round(trick.spin), s: +trick.seconds.toFixed(2) }); return add.call(this, trick); };
    const ev = t.event;
    t.event = function (e, board) {
      if (e.type === 'grindStart') L.grindStarts.push({ t: roundT(), style: e.style });
      if (e.type === 'flipLanded') L.flipLanded.push(+(e.completion ?? 1).toFixed(2));
      if (e.type === 'impact') L.impacts++;
      return ev.call(this, e, board);
    };
    const bank = t.bank;
    t.bank = function () { L.banks.push({ t: roundT(), tricks: this.list.map((x) => x.id), secs: this.list.filter((x) => x.seconds > 0).map((x) => [x.id, +x.seconds.toFixed(2)]) }); return bank.call(this); };
    const bail = t.bail;
    t.bail = function (reason) {
      let x = {};
      const st = G.state();
      try {
        const P = window.__P, d = D.dir(), h = D.heading();
        x = { here: P.what(d), ahead: [1, 2, 3].map((m) => P.what(P.move(d, h, m))).join(','), speed: st.speed, mode: B.mode, trick: B.lastTrick?.name, grinding: st.grinding, air: st.airborne, dir: fix(d), place: P.place(d) };
      } catch {}
      // A bail of a dead rider (the room's death is no bail): counted only if the Match counts it (alive), so log both.
      if (reason !== 'death' && !st.alive) L.deadBails.push({ t: roundT(), reason, ...x });
      if (reason !== 'death') L.bails.push({ t: roundT(), reason, alive: st.alive, ...x });
      return bail.call(this, reason);
    };
  };
  B.hookTracker();

  // ---- Moves ------------------------------------------------------------------------------------------------
  const TRICKS = {
    ollie: [{ at: 0, hold: ['action', 0.35] }],
    kickflip: [{ at: 0, hold: ['action', 0.6] }, { at: 0.5, stick: [-1, 0, 0.06] }],
    shoveit: [{ at: 0, hold: ['action', 0.6] }, { at: 0.5, stick: [0, -1, 0.06] }],
    spin: [{ at: 0, hold: ['action', 0.6] }, { at: 0.64, stick: [1, 0, 0.5] }],
    kickspin: [{ at: 0, hold: ['action', 0.6] }, { at: 0.5, stick: [-1, 0, 0.06] }, { at: 0.66, stick: [-1, 0, 0.45] }],
    heelflip: [{ at: 0, hold: ['action', 0.6] }, { at: 0.5, stick: [1, 0, 0.06] }],
    doubleKick: [{ at: 0, hold: ['action', 0.6] }, { at: 0.36, stick: [-1, 0, 0.06] }, { at: 0.5, stick: [-1, 0, 0.06] }],
  };
  const ORDER = ['kickflip', 'shoveit', 'ollie', 'spin', 'kickflip', 'shoveit', 'kickspin'];
  B.trick = (why) => {
    let name = ORDER[B.trickI++ % ORDER.length];
    if (B.trickI % 3 === 0 && (G.state().upgrades ?? []).some((u) => u[0] === 't-heelflip')) name = 'heelflip';
    if (B.trickI % 4 === 0 && (G.state().upgrades ?? []).some((u) => u[0] === 't-doubles')) name = 'doubleKick';
    D.script(TRICKS[name]);
    B.lastTrick = { name, why, t: roundT() };
    (L.tried ??= {})[name] = (L.tried[name] ?? 0) + 1;
  };

  /**
   * Is the way from the board to `d` clear of lots and sea, by 1 m steps, and `past` metres on beyond it (the board
   * carries on through an enemy or an orb at speed: one by the shore led it into the sea again and again)?
   */
  B.clear = (from, d, past = 0) => {
    const w = room ? room.world : window.__P.w;
    const m = arcM(from, d);
    const k = dot(from, d);
    let t = [d[0] - from[0] * k, d[1] - from[1] * k, d[2] - from[2] * k];
    const n = Math.hypot(...t);
    if (n < 1e-9) return true;
    t = t.map((x) => x / n);
    for (let x = 1; x < m + past; x += 1) {
      const a = x / R();
      const e = [from[0] * Math.cos(a) + t[0] * Math.sin(a), from[1] * Math.cos(a) + t[1] * Math.sin(a), from[2] * Math.cos(a) + t[2] * Math.sin(a)];
      if (w.lotAt(e, 0.3) || !w.isLand(e)) return false;
    }
    return true;
  };

  /** A lane hugging the right-hand kerb: per knot the offset right where the carriageway's field drops under 0.8 m. */
  B.grindLine = () => {
    const P = window.__P;
    const city = P.w.cityGround;
    const fl = D.followed();
    if (!city || !P.cur || !B.curLine || !fl) return null;
    const d = D.dir();
    let bi = 0, bd = -2;
    B.curLine.forEach((p, i) => { const x = dot(p, d); if (x > bd) { bd = x; bi = i; } });
    const line = B.curLine.slice(bi, bi + 12);
    if (line.length < 8) return null;
    const out = [];
    for (let i = 0; i < line.length; i++) {
      const p = line[i], q = line[Math.min(i + 1, line.length - 1)], r0 = line[Math.max(i - 1, 0)];
      const h = P.tangent(p, q.map((x, k) => x - r0[k] + p[k]));
      const right = P.norm([h[1] * p[2] - h[2] * p[1], h[2] * p[0] - h[0] * p[2], h[0] * p[1] - h[1] * p[0]]);
      let o = 0;
      for (; o < 8; o += 0.25) { const e = P.move(p, right, o + 0.25); if (!city.covers(e) || P.w.lotAt(e, 0) || city.field(e) < 0.8) break; }
      if (o >= 8) return null;
      out.push(P.move(p, right, o));
    }
    return out;
  };

  /**
   * Enemies near the board: from the solo room itself (what the session shows lags it by the interpolation delay, set
   * by a clock offset the page measured on real-time frames before the bot took over, so it differs run to run).
   */
  const enemies = () => {
    if (!room) return D.enemies();
    const here = D.dir();
    const w = room.world;
    return here ? room.enemies.map((e) => ({ id: e.id, kind: e.kind, dir: e.dir.slice(), land: w.isLand(e.dir), metres: arcM(here, e.dir) })) : [];
  };

  B.pick = () => {
    const P = window.__P;
    const c = P.pick(P.cur?.id);
    const f = D.game.steer.follower;
    B.curLine = f ? f.o.line : null;
    return c;
  };

  B.sample = (mode) => {
    const st = G.state();
    const sk = D.skater();
    const cam = st.camera;
    const out = { t: roundT(), ri: st.round?.index ?? null, phase: st.phase, mode, alive: st.alive, hp: st.hp == null ? null : +st.hp.toFixed(1), speed: st.speed, score: st.score, level: st.level,
      en: st.enemies, orbs: st.orbs, grind: st.grinding, air: st.airborne, stun: st.stunned, combo: st.combo?.tricks?.length ?? 0, offer: !!st.offer, left: st.round?.left, errors: st.errors.length,
      cam: cam ? [cam.pulled, cam.lifted, cam.swung, cam.pulledFrames, cam.swungFrames, cam.least] : null, bails: st.counts?.bails ?? 0 };
    if (sk && st.alive) {
      out.under = +(-sk.heightAboveGround).toFixed(2);
      out.here = window.__P?.what(sk.dir);
      out.dir = fix(sk.dir);
    }
    return out;
  };

  /** Runs `s` seconds in 0.02 s ticks, yielding between them (assets and promises go on); times each drawn tick. */
  B.adv = async (s) => {
    for (let i = 0; i < Math.round(s / 0.02); i++) {
      const t0 = performance.now();
      G.advance(0.02);
      B.tickMs += performance.now() - t0;
      if (++B.ticks % 100 === 0) { L.frameMs.push([roundT(), Math.round(B.tickMs)]); B.tickMs = 0; }
      // The solo room's messages travel on the browser's timers (LoopbackConnection pumps on a setTimeout): wait until
      // that pump has run, so every message lands on the same tick in every run of a seed.
      let n = 0;
      do await new Promise((r) => setTimeout(r, 0)); while (host?.pumpScheduled && ++n < 50);
    }
  };

  /** A level-up: pick half a second after it opens, rotating 1, 2, 3. */
  const takeOffer = (st, now) => {
    if (!st.offer) return;
    if (B.offerN !== st.offer.n) { B.offerN = st.offer.n; B.offerSeenAt = now; }
    else if (now - B.offerSeenAt >= 0.5 && !B.tapped[st.offer.n]) {
      const k = 1 + (B.picks++ % 3);
      B.tapped[st.offer.n] = true;
      G.input.tap('menu' + k);
      L.taps.push({ t: roundT(), n: st.offer.n, k, card: st.offer.cards[k - 1]?.[0] });
    }
  };

  /**
   * The wall test: a spot on the pavement whose ground is a lot within 0.3 m (a pavement by a wall), nearest the board,
   * preferring one where the largest enemy cannot stand (where bug A froze every enemy). Null when none within 80 m.
   */
  B.wallSpot = () => {
    const P = window.__P, w = P.w, d = D.dir();
    const t0 = P.tangent(d, Math.abs(d[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0]);
    const t1 = P.norm([d[1] * t0[2] - d[2] * t0[1], d[2] * t0[0] - d[0] * t0[2], d[0] * t0[1] - d[1] * t0[0]]);
    let fallback = null;
    for (let r = 2; r <= 80; r += 1) {
      for (let a = 0; a < 360; a += 10) {
        const c = Math.cos(a * Math.PI / 180), s = Math.sin(a * Math.PI / 180);
        const h = P.norm([t0[0] * c + t1[0] * s, t0[1] * c + t1[1] * s, t0[2] * c + t1[2] * s]);
        const p = P.move(d, h, r);
        if (!w.isLand(p) || w.lotAt(p, 0) || !w.lotAt(p, 0.3) || !w.walkable(p)) continue;
        // Level (under 3°): a board put down at rest on a tilt rolls off the spot (it rolled onto the carriageway once).
        if (w.slope(p) > 0.05) continue;
        const enemyCan = room ? room.standable(p, cfg.bigWalker) : null;
        if (enemyCan === false) return { p, metres: r, enemyCan };
        fallback ??= { p, metres: r, enemyCan };
      }
    }
    return fallback;
  };

  /** One 0.25 s of the wall test: stand still (only cards are picked), a row a second. */
  const wallStep = async (st, now) => {
    const W = L.wall;
    takeOffer(st, now);
    const t = roundT();
    if (!st.alive) { W.ended = { t, why: 'died' }; B.wallOn = false; }
    else if (t - W.t0 >= cfg.wallSeconds) { W.ended = { t, why: 'stood its time' }; B.wallOn = false; }
    if (room && (!W.rows.length || t - W.rows.at(-1).t >= 1 || !B.wallOn)) {
      const p = [...room.players.values()][0];
      const ens = room.enemies;
      const moved = ens.filter((e) => W.start.has(e.id) && arcM(W.start.get(e.id), e.dir) > 1).length;
      const old = ens.filter((e) => W.start.has(e.id)).length;
      const near = ens.length && p?.dir ? Math.min(...ens.map((e) => arcM(e.dir, p.dir))) : null;
      W.rows.push({ t, n: ens.length, minute: +((room.time - room.roundStart) / 60).toFixed(3), old, moved, near: near == null ? null : +near.toFixed(1), hp: st.hp == null ? null : +st.hp.toFixed(1), alive: st.alive, here: window.__P.what(D.dir()) });
    }
    if (!B.wallOn) { B.mode = null; window.__P.cur = null; }
    await B.adv(0.25);
    return B.sample('wall');
  };

  B.step = async () => {
    const st = G.state();
    if (st.phase !== 'playing' || !st.spawned) { await B.adv(0.25); return B.sample('wait'); }
    B.hookTracker();
    const P = window.__P;
    const sk = D.skater();
    if (sk && P && sk.world.world !== P.w) return { reinstall: true };
    const now = room ? room.time : st.roomTime;
    const t = roundT();
    // Grind and combo stretches, on the quarter seconds.
    if (st.grinding && st.alive) B.grindFrom ??= t;
    else if (B.grindFrom != null) { L.grindRuns.push([B.grindFrom, t]); B.grindFrom = null; }
    if (st.combo) B.comboFrom ??= t;
    else if (B.comboFrom != null) { L.comboRuns.push([B.comboFrom, t]); B.comboFrom = null; }
    // Where a water bail put the rider (the tracker hears of the bail once the board is back on the shore): what is
    // there, is there sea within 3 m all round (the rule's shore), and the steepest ground a metre out (degrees).
    const wb = L.bails.findLast((x) => x.reason === 'water');
    if (wb && !wb.after && st.alive && P && sk) {
      const d = D.dir();
      const t0 = P.tangent(d, Math.abs(d[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0]);
      const t1 = P.norm([d[1] * t0[2] - d[2] * t0[1], d[2] * t0[0] - d[0] * t0[2], d[0] * t0[1] - d[1] * t0[0]]);
      let sea = 0, slope = 0;
      const g0 = P.w.groundRadius(d);
      for (let a = 0; a < 360; a += 30) {
        const c = Math.cos(a * Math.PI / 180), s2 = Math.sin(a * Math.PI / 180);
        const h = P.norm([t0[0] * c + t1[0] * s2, t0[1] * c + t1[1] * s2, t0[2] * c + t1[2] * s2]);
        if (P.what(P.move(d, h, 2.9)) === 'sea') sea++;
        slope = Math.max(slope, Math.atan(Math.abs(P.w.groundRadius(P.move(d, h, 1)) - g0)) * 180 / Math.PI);
      }
      wb.after = { t, here: P.what(d), seaWithin3m: sea, slopeDeg: +slope.toFixed(1), metres: +arcM(d, wb.dir ?? d).toFixed(1), place: P.place(d) };
    }
    if (B.wallOn) return wallStep(st, now);
    takeOffer(st, now);
    const alive = st.alive && sk;
    if (alive && !B.wasAlive) {
      const d = D.dir(), h = D.heading();
      if (P && d && h) L.respawnChecks.push({ t, here: P.what(d), ahead: P.ahead(d, h, 20), shield: st.shield });
      B.slowFor = 0;
    }
    B.wasAlive = !!alive;
    if (!alive) {
      if (B.mode) { D.follow(null); D.drive(null); B.mode = null; P && (P.cur = null); }
      await B.adv(0.25);
      return B.sample('dead');
    }
    if (st.stunned || D.scriptBusy()) { await B.adv(0.25); return B.sample(st.stunned ? 'stunned' : 'trick'); }
    // The wall test, once, when the board is free (grounded, no combo, no card open).
    // It waits (up to cfg.wallWait s, 40 in a whole round) for the health to be at least 70 % and no enemy within 15 m, so it can stand its 20 s.
    const ready = () => (st.hp ?? 0) >= 0.7 * (st.maxHp ?? 100) && !enemies().some((e) => e.metres < 15);
    if (cfg.wallAt != null && !L.wall && t >= cfg.wallAt && st.grounded && !st.combo && !st.grinding && !st.offer && (t >= cfg.wallAt + cfg.wallWait || ready())) {
      const spot = B.wallSpot();
      if (!spot) L.wall = { t0: t, none: true, ended: { t, why: 'no pavement by a wall within 80 m' }, rows: [] };
      else {
        D.follow(null); D.drive(null);
        D.place(spot.p, null, 0);
        L.wall = { t0: t, dir: fix(spot.p), place: P.place(spot.p), metres: spot.metres, enemyCan: spot.enemyCan, here: P.what(spot.p), rows: [],
          start: null, startN: room ? room.enemies.length : null };
        L.wall.start = new Map(room ? room.enemies.map((e) => [e.id, e.dir.slice()]) : []);
        B.wallOn = true;
        B.mode = 'wall';
        return wallStep(st, now);
      }
    }
    // A grind that goes on past the rule's cap: the bot pops off itself (a backstop; the cap should come first).
    if (st.grinding) B.grindFor = (B.grindFor ?? 0) + 0.25; else B.grindFor = 0;
    if (B.grindFor > cfg.popAfter) {
      const side = (B.pops = (B.pops ?? 0) + 1) % 2 ? -1 : 1;
      D.script([{ at: 0, hold: ['action', 0.3] }, { at: 0.32, stick: [side, 0.5, 0.5] }]);
      L.popOffs.push({ t, side, grindFor: B.grindFor });
      B.grindFor = 0;
      await B.adv(0.25);
      return B.sample('popoff');
    }
    const d = D.dir();
    // The sea ahead along the board's heading, nearer than a second and a half's riding (6 m at least): turn back
    // inland before a trick or the fight's autopilot carries the board in (a trick lets go of the steering, so a board
    // at fight speed by the shore coasted into the sea, again and again from the same shore).
    const hd = D.heading();
    if (!st.grinding && hd) {
      // (Not P.ahead: that stops at the first kerb or pavement, and the shores the rider is put back on are often a
      // quay's pavement.)
      const look = Math.ceil(Math.max(6, st.speed * 1.5));
      // A fan of headings (a board turning toward a target sweeps its heading), and for 1.5 s after a water return
      // the bot rides on the way the game faced it (away from the sea) before it turns for a fight: from rest, a U-turn
      // toward an enemy inland took the board 5 m out into the sea again and again.
      const fresh = L.bails.findLast((x) => x.reason === 'water')?.after;
      if (fresh && t - fresh.t < 1.5) {
        D.follow(null);
        D.drive(P.move(d, hd, 15));
        B.mode = 'shore';
        await B.adv(0.25);
        return B.sample('shore');
      }
      let seaAt = -1;
      for (const turn of [0, -0.35, 0.35, -0.7, 0.7]) {
        const c = Math.cos(turn), s = Math.sin(turn);
        const x = [d[1] * hd[2] - d[2] * hd[1], d[2] * hd[0] - d[0] * hd[2], d[0] * hd[1] - d[1] * hd[0]];
        const h = P.norm([hd[0] * c + x[0] * s, hd[1] * c + x[1] * s, hd[2] * c + x[2] * s]);
        for (let m = 1; m <= look; m++) if (P.what(P.move(d, h, m)) === 'sea') { seaAt = seaAt < 0 ? m : Math.min(seaAt, m); break; }
      }
      const a = { metres: seaAt };
      if (seaAt > 0) {
        const back = P.move(d, [-hd[0], -hd[1], -hd[2]], 15);
        D.follow(null);
        D.drive(back);
        if (B.mode !== 'shore') L.shoreTurns.push({ t, metres: a.metres, speed: +st.speed.toFixed(2), place: P.place(d) });
        B.mode = 'shore';
        P.cur = null;
        await B.adv(0.25);
        return B.sample('shore');
      }
    }
    const en = enemies().filter((e) => e.land).sort((a, b) => a.metres - b.metres);
    const near = en[0];
    // A combo under way: add tricks while it is planned; otherwise wait for the bank near the enemy.
    if (st.combo && st.combo.linkLeft != null && B.comboLeft > 0 && !st.grinding) {
      B.comboLeft--;
      B.trick('combo');
      await B.adv(0.25);
      return B.sample('trick');
    }
    if (!st.combo && !st.grinding && st.grounded) {
      const sinceCombo = now - B.lastComboAt;
      if (near && near.metres < 6.5 && sinceCombo > 1) {
        B.comboLeft = 1 + Math.floor(rnd() * 2);
        B.lastComboAt = now;
        B.trick('fight');
        await B.adv(0.25);
        return B.sample('trick');
      }
      if (sinceCombo > 4 + rnd() * 3 && st.speed > 2 && B.mode === 'street') {
        B.comboLeft = Math.floor(rnd() * 3);
        B.lastComboAt = now;
        B.trick('flow');
        await B.adv(0.25);
        return B.sample('trick');
      }
    }
    // Where to go: the fight, an orb, a kerb to grind, the streets.
    const orbs = D.orbs().filter((o) => !o.reserved && o.metres < 25 && !P.w.lotAt(o.dir, 0) && P.w.isLand(o.dir)).sort((a, b) => a.metres - b.metres);
    let mode = 'street';
    if (near && near.metres < 30 && (!orbs[0] || near.metres < 10)) {
      if (B.clear(d, near.dir, 10)) { D.drive(near.dir); mode = 'fight'; B.waitFor = 0; }
      else if (near.metres < 12 && (B.waitFor = (B.waitFor ?? 0) + 0.25) < 3) { D.drive(null); mode = 'wait'; }
    } else if (orbs[0] && B.clear(d, orbs[0].dir, 10)) {
      D.drive(orbs[0].dir);
      mode = 'orb';
    }
    if (mode === 'street' && B.waitFor >= 3 && !(near && near.metres < 12)) B.waitFor = 0;
    if (mode === 'street') {
      const fl = D.followed();
      if (B.mode === 'grind' && B.grindPlan) {
        const g = B.grindPlan;
        if (!g.popped && fl && fl.metres > 4) {
          g.popped = true;
          D.script([{ at: 0, hold: ['action', 0.25] }, { at: 0.35, stick: [1, 0, 1.2] }]);
          L.grindTries.push({ t, speed: st.speed, starts: L.grindStarts.length });
        } else if (g.popped && (!fl || fl.metres > g.len - 2 || now - g.at > 5)) {
          B.grindPlan = null;
          L.grindTries.at(-1).after = L.grindStarts.length;
          B.mode = null;
        }
        if (B.grindPlan) mode = 'grind';
      }
      if (mode === 'street' && B.mode === 'street' && now - B.lastGrindTry > 15 && fl && !st.combo) {
        const line = B.grindLine();
        if (line) {
          B.lastGrindTry = now;
          D.follow({ line, closed: false, ahead: 4, speed: 8 });
          B.grindPlan = { at: now, popped: false, len: (line.length - 1) * 2 };
          mode = 'grind';
        }
      }
      if (mode === 'street' && (B.mode !== 'street' || !P.cur || !fl || fl.metres > P.cur.len - 5 || fl.off > 6)) {
        if (!B.pick()) D.drive(null);
      }
    }
    B.mode = mode;
    // Stuck: under 0.5 m/s for 3 s while pushing; after 8 s, put back on the nearest street knot.
    const pushing = mode === 'street' || mode === 'fight' || mode === 'orb' || mode === 'grind';
    if (pushing && st.speed < 0.5) B.slowFor += 0.25; else B.slowFor = 0;
    if (B.slowFor === 3) L.stuck.push({ t, mode, here: P.what(d), dir: fix(d), place: P.place(d), street: P.cur?.name, near: near ? +near.metres.toFixed(1) : null });
    if (B.slowFor === 3.5) { P.cur = null; B.mode = null; }
    if (B.slowFor >= 8) {
      let best = null, bd = -2;
      for (const s of P.streets) for (const p of s.pts) { const x = dot(p, d); if (x > bd && P.what(p) === 'carriageway' && x < Math.cos(3 / P.R)) { bd = x; best = p; } }
      if (best) { D.place(best, null, 0); L.recover.push({ t, from: P.what(d), place: P.place(d), metres: +(Math.acos(Math.min(1, bd)) * P.R).toFixed(1) }); }
      B.slowFor = 0; P.cur = null; B.mode = null;
    }
    await B.adv(0.25);
    return B.sample(mode);
  };
  return 'ok';
}, cfg);
