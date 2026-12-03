/**
 * The game's on-screen interface: HUD, level-up cards, death, round flow, title and pause screens, and the
 * world-anchored labels. DOM and CSS only; it imports `src/shared/**` and the `MenuAction` type, nothing else.
 *
 *   const hud = new Hud(document.body, { callbacks: {
 *     play: ({ name, room, solo }) => connect(name, room, solo),
 *     pick: (card, n) => send({ t: 'pick', n, card }),
 *     leave: () => backToTitle(),
 *     pause: (open) => (paused = open),
 *   } });
 *   hud.showTitle(); hud.setConnection('online', '5 skaters online');
 *
 *   // Messages from the room:
 *   welcome: hud.setYou(m.you); hud.setPlayers(m.players); hud.setRound(m.round); hud.setMe(m.me);
 *            hud.setScores(m.scores); if (m.offer) hud.offer(m.offer);
 *   me / scores / phase: hud.setMe(m.me) / hud.setScores(m.rows) / hud.setRound(m.round, m.results)
 *   offer / picked / death / saved / banked / hits / join / leave: hud.offer(m) / hud.picked(m) / hud.death(m) /
 *            hud.saved(m.id) / hud.banked(m) / hud.hits(m.h) / hud.playerJoined(m.player) / hud.playerLeft(m.id)
 *   took (by you): hud.orbTaken(m.value)
 *
 *   // Every rendered frame:
 *   if (hud.wantsMenu()) for (const a of input.takeMenu()) hud.menu(a);   // riding with cards open: menu1..3 only
 *   if (lastDevice !== shownDevice) hud.setDevice(shownDevice = lastDevice);   // 'keyboard' | 'gamepad' | 'touch'
 *   input.enabled = !hud.wantsKeyboard();
 *   hud.setCombo(scorer.tricks.length ? { tricks, score: scoreCombo(tricks, stats.multGrowth), linkLeft, linkFull } : null);
 *   for (const p of others) hud.tag(p.id, p.name, p.hpShare, p.screenX, p.screenY, { level: p.level });
 *   for (const h of newHits) hud.damageNumber(h.x, h.y, h.amount, h.byMe ? 'mine' : 'other', h.killed);
 *   hud.update(roomTime);   // last: tags not given this frame hide
 *
 *   // When the scorer banks or bails: hud.comboBanked(total) / hud.comboBailed()
 */
export { Hud } from './Hud';
export type {
  ComboInput,
  ConnectionKind,
  DamageKind,
  Device,
  FeedKind,
  FeedPart,
  HudCallbacks,
  HudOptions,
  LinkState,
  NoticeKind,
  PlayRequest,
  TagOptions,
} from './Hud';
export { GRADES, gradeOf } from './comboModel';
export { FAMILY_NAMES, GESTURES, gestureText, trickRows } from './catalog';
