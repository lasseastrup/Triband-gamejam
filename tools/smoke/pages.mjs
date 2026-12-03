// Every page the smoke test opens, in order. A page's checks live in a module of their own here (`export default
// { name, run({ browser, base }) }`, helpers in lib.mjs): add a page by adding its file and one line below.
import title from './title.mjs';
import yard from './yard.mjs';
import yardGhosts from './yardGhosts.mjs';
import yardPhone from './yardPhone.mjs';
import planet from './planet.mjs';
import actors from './actors.mjs';
import hud from './hud.mjs';

export const PAGES = [title, yard, yardPhone, yardGhosts, planet, actors, hud];
PAGES.push((await import('./dressing.mjs')).default);
