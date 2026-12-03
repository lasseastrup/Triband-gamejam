// Every page the smoke test opens, in order. A page's checks live in a module of their own here (`export default
// { name, run({ browser, base }) }`, helpers in lib.mjs): add a page by adding its file and one line below.
import title from './title.mjs';
import game from './game.mjs';
import yard from './yard.mjs';
import yardGhosts from './yardGhosts.mjs';
import yardPhone from './yardPhone.mjs';
import planet from './planet.mjs';
import actors from './actors.mjs';
import hud from './hud.mjs';
import dressing from './dressing.mjs';
import multiplayer from './multiplayer.mjs';
import buildings from './buildings.mjs';

export const PAGES = [title, game, yard, yardPhone, yardGhosts, planet, actors, hud, dressing, buildings, multiplayer];
