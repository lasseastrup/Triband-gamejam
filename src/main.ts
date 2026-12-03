import './game/game.css';
import { App } from './app/App';
import { randomSeed } from './core/rng';
import { detectDefaultQuality, type QualityLevel } from './render/quality';
import { Game } from './game/Game';
import { GameInput } from './game/input/Input';
import { collectErrors, scriptedInput } from './game/testing';
import { temporaryWorld } from './game/worldParams';

// The game's page. ?seed=<n> fixes the world, ?quality=low|medium|high the shading.
const errors = collectErrors();
const search = new URLSearchParams(location.search);
const status = document.getElementById('status')!;

function webgl2(): boolean {
  try {
    return !!document.createElement('canvas').getContext('webgl2');
  } catch {
    return false;
  }
}

function seedFrom(text: string | null): number {
  const n = Number(text);
  return text !== null && text !== '' && Number.isInteger(n) && n >= 0 ? n >>> 0 : randomSeed();
}

function qualityFrom(text: string | null): QualityLevel {
  return text === 'low' || text === 'medium' || text === 'high' ? text : detectDefaultQuality();
}

if (!webgl2()) {
  status.textContent = 'Shred Planet needs WebGL 2, which this browser does not have.';
  throw new Error('WebGL2 not supported');
}

const world = temporaryWorld(seedFrom(search.get('seed')));
const app = new App(document.getElementById('viewport')!, world.params, qualityFrom(search.get('quality')));
// No touch controls yet: the title has nothing to steer. Later phases read this input (and its menu presses).
const input = new GameInput(window, { touch: false });
const game = new Game(
  app,
  world,
  input,
  {
    setStatus: (text) => (status.textContent = text),
    setReady: () => document.body.classList.add('ready'),
  },
  errors,
);
// iOS: no pinch-zoom of the page itself.
document.addEventListener('gesturestart', (e) => e.preventDefault());
app.start();

window.__game = {
  state: () => game.state(),
  input: scriptedInput(input),
  game,
};
