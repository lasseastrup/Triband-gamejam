# src/net

The client's side of multiplayer. The game holds one `Session`; the session talks to a room through a
`Connection`, which is a WebSocket to `server/` or a `Room` running in the page (loopback). The game never needs to
know which. The protocol itself is in `src/shared/README.md`.

## Example

```ts
import { Session, chooseTarget, connectorFor, memoWorlds } from '../net';
import { spawnFrame } from '../shared/frame';
import { buildGameWorld } from '../shared/world';

const worlds = memoWorlds(buildGameWorld);              // one builder for the game AND a loopback room
const target = await chooseTarget();                     // ?server=, this origin's /health, or loopback
const session = new Session({ name: 'Skater', connect: connectorFor(target, { buildWorld: worlds }) });

session.on('welcome', (w) => startRound(worlds(w.round.seed)));   // also after a reconnect: start over
session.on('spawn', (s) => {
  if (s.id === session.you) placeSkater(spawnFrame(s.dir, s.heading, worlds(session.round!.seed).radius));
});
session.on('phase', (p) => { if (p.round.phase === 'countdown') startRound(worlds(p.round.seed)); });
session.on('wave', (w) => effects.shockwave(w.at, w.radius));
session.on('offer', (o) => hud.showCards(o.cards, (i) => session.pick(i)));

function frame(dt: number) {                             // every animation frame
  session.report(skater.report(), packBoard(skater.board));
  session.update(dt);                                    // sends at 15 Hz, pings, ticks a loopback room
  const view = session.sample();                         // others, enemies, blobs ~0.15 s ago; valid this frame only
  for (const p of view.players) if (p.id !== session.you) remotes.draw(p);
  for (const e of view.enemies) enemies.draw(e.id, e.kind, e.dir, e.hp, e.status);
  hud.draw(session.me, session.scores, session.roomTime());
}
skater.onComboBanked = (tricks) => session.combo(tricks);   // false (not sent) when dead or between rounds
skater.onBail = (water) => session.bail(water);
```

## Choosing where to play: `chooseTarget(options?) => Promise<Target>`

`?solo` forces loopback; `?server=<ws or http url>` names a server; otherwise the page's own origin is used if its
`/health` answers `{ game: 'shred-planet', protocol: PROTOCOL_VERSION }` (that is `npm run server` serving the build,
or Vite's dev proxy in front of it); otherwise loopback (GitHub Pages, file://, a server that is down or speaks
another protocol version). `?room=<code>` picks a room on a server (a-z, 0-9, `-`, `_`; up to 24). The result has a
`why` for the HUD or the console. `connectorFor(target, loopbackOptions)` turns it into a `connect` function.

## Session

| | |
|---|---|
| `new Session({ name, connect, reconnect = true, interpDelay = 0.15, now? })` | opens at once |
| `status` | `'connecting' \| 'joining' \| 'ready' \| 'reconnecting' \| 'refused' \| 'closed'` |
| `you`, `round`, `players` (Map), `me`, `scores`, `orbs` (Map), `fires` (Map), `offer`, `spawn` | the room's state as last told; replaced on every `welcome` |
| `on(event, fn)` | `status`, `welcome`, `refused`, `join`, `leave`, `me`, `snap`, `banked`, `wave`, `hits`, `arcs`, `orbs`, `took`, `fire`, `death`, `saved`, `spawn`, `offer`, `picked`, `phase`, `scores`, `close`; returns an unsubscribe function |
| `update(dt?)` | once per frame |
| `report(d, pack)` | the newest skater state; sent at `REPORT_HZ` by `update`, never twice |
| `combo(tricks)`, `bail(water?)`, `pick(card)` | `ComboTrick[]` or `WireTrick[]`; `combo` and `pick` return false when the room would refuse |
| `roomTime()` | the room's clock now (pings plus every stamped message) |
| `sample(time?)` | `{ players, enemies, shots, alpha, time }` at `roomTime() - interpDelay`; reused, valid until the next `sample()` |
| `close()` | leave for good |

**`sample()` allocates nothing once warm, so what it returns is valid until the next `sample()` call (one frame).**
The session hands out the same `Sample`, the same arrays and the same row objects every time, rewritten in place;
a row's `pos` / `dir` arrays are rewritten too. Copy anything you keep longer (an enemy's id is fine, its `dir` is
not). `from` / `to` / `packFrom` / `packTo` are the snapshots' own arrays: read them, never write them. You may change
the rows you are handed, or swap or extend the arrays for one frame: the next call writes everything again.

`sample()`: enemies and blobs travel as unit directions and are slerped. A player's `pos` is slerped by direction and
lerped by radius; their reports and board packs come as `from` / `to` / `packFrom` / `packTo` with `alpha`, so the
rider code can blend a frame or a pose its own way. It holds at the ends (no extrapolation), drops what is gone,
draws what just appeared where it is, and does not slide a player that jumped more than 15 m (a respawn). A player
whose pack is `[]` sends no board (the bots of `server/bots.ts`): draw a marker. On `phase` to `results` or
`countdown` the session clears orbs, fires and snapshots itself.

**Reconnecting.** When a socket drops (anything but `refused` or your own `close()`), the session waits 0.5 s, then
1, 2, 4, up to 8 s between tries, and opens a new connection. The room cannot tell a reconnect from a newcomer: it
is a new player with a new id, level 1 and no score (the server keeps an empty room for 30 s, so a quick reconnect
usually lands on the same planet). Watch `status`, and treat every `welcome` as a fresh start. `close` events carry
`retryIn` (seconds, or null when it gives up), for a "reconnecting..." line or a switch to solo.

## Connections

`Connection`: `kind`, `state` (`connecting`, `open`, `closed`), `backlog` (bytes queued), `send(msg)` (queued until
open), `close(reason?)`, `on('open' | 'message' | 'close', fn)`, and on an owning loopback `advance(dt)`. Close codes
are in `CLOSE`; 4001 (`refused`) means do not retry.

- `new WebSocketConnection(url, { create? })`: `create` makes the socket (default: the global `WebSocket`; Node 22+
  has one).
- `loopback({ seed?, buildWorld?, ticking? })`: a room of its own in the page. Messages cross as JSON text, are
  delivered on a later macrotask and in order, and go through the real `Room`'s validation. It is ticked by its
  owner: `Session.update(dt)` calls `advance(dt)`, so solo play stops when the game loop stops (a hidden tab), and
  a long frame runs at most five ticks. `ticking: 'timer'` gives it its own 20 Hz timer instead.
- `new LoopbackRoom(options).connect()`: several connections on one in-page room (tests, split screen); tick it
  with `room.advance(dt)`.
- `memoWorlds(build?, keep = 2)`: a remembering world builder, so the room and the game share one `GameWorld`.

## Tests

`npx vitest run src/net` (loopback sessions, snapshot maths, the clock, the chooser) and `npx vitest run server`
(the real server with real sockets, reconnection, and a 16-bot soak that prints the bandwidth).
