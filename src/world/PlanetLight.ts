import * as THREE from 'three';
import type { PlanetView } from '../render/PlanetView';
import { SHADOW_LAYER } from '../render/SunShadow';

/**
 * Light for the things that are not the planet (the board, the bear, the spots' pieces, later enemies), which use
 * ordinary three.js materials (the toon look). The planet's own shaders take their light from its uniforms and set up
 * no three.js lights, so these follow the planet's sun: a directional sun along `uSunDir` in the colour the planet's
 * shaders give sunlight at the ground (uSunColor through the atmosphere), and a sky / ground fill from `uSkyLight`.
 *
 * three.js divides diffuse light by π (its physically based Lambert), the planet's shaders do not: hence the π. MATCH
 * then brings the toon look to the yard's colours (dev/yard.html, the reference): the toon gradient lights every face
 * that faces the sun at full strength (the planet's shaders by N·L), and the planet renders through ACES tone mapping
 * (the yard through none, at lower light), so at 1 the park's beige concrete came out white. Tuned by eye on the same
 * pieces in both pages, in sun and in shade.
 *
 * At night the full moon (MOON_GLSL in render/shaders/common.ts, opposite the sun) lights them as it lights the planet:
 * a second directional light along -uSunDir, without shadows, for its wrapped N·L part, and its fill from above added
 * to the hemisphere light, both by the same `uMoonlight` × `uMoonlightStrength` and the same rise over the terminator.
 */
const MATCH = { sun: 0.4, sky: 0.45 };

const _p = new THREE.Vector3();
const _c = new THREE.Color();

export class PlanetLight {
  readonly sun = new THREE.DirectionalLight(0xffffff, 1);
  readonly sky = new THREE.HemisphereLight(0xffffff, 0x000000, 1);
  readonly moon = new THREE.DirectionalLight(0xffffff, 0);
  /** Scales on MATCH for tuning at the console (1, 1: the tuned light). */
  readonly match = { sun: 1, sky: 1 };
  /** The sunlight reaching the ground at the last point lit (linear RGB, the planet shaders' units). */
  readonly sunAtGround = new THREE.Color();

  constructor(private readonly planet: PlanetView, scene: THREE.Object3D) {
    this.sun.name = 'PlanetSun';
    this.sky.name = 'PlanetSky';
    this.moon.name = 'PlanetMoon';
    this.moon.castShadow = false;
    scene.add(this.sun, this.sun.target, this.sky, this.moon, this.moon.target);
  }

  /**
   * Lights a neighbourhood around `at` (world space) whose ground faces `up` (world space). Call every frame after the
   * planet's sun direction is set.
   */
  update(at: THREE.Vector3, up: THREE.Vector3): void {
    const u = this.planet.uniforms;
    const sunDir = u.uSunDir.value;
    sunTransmittance(this.planet, at, sunDir, this.sunAtGround).multiply(u.uSunColor.value);
    // The planet fades the sun out over the terminator; so does this, by the sun's height over the local horizon.
    const sunDot = sunDir.dot(up);
    const day = THREE.MathUtils.smoothstep(sunDot, -0.07, 0.12);
    this.sun.color.copy(this.sunAtGround).multiplyScalar(Math.PI * MATCH.sun * this.match.sun * day);
    this.sun.intensity = 1;
    this.sun.target.position.copy(at);
    this.sun.position.copy(at).addScaledVector(sunDir, 0.1);
    this.sun.target.updateMatrixWorld();

    // skyLight(N, up) = uSkyLight · day · (0.55 + 0.45 N·up), plus the ambient term, as the props shader lights.
    const skyDay = THREE.MathUtils.smoothstep(sunDot, -0.18, 0.3);
    const ambient = u.uAmbient.value;
    this.sky.color.copy(u.uSkyLight.value).multiplyScalar(skyDay).add(ambient).multiplyScalar(Math.PI * MATCH.sky * this.match.sky);
    this.sky.groundColor.copy(_c.copy(u.uSkyLight.value).multiplyScalar(0.1 * skyDay)).add(ambient).multiplyScalar(Math.PI * MATCH.sky * this.match.sky);
    this.sky.intensity = 1;
    this.sky.position.copy(up);

    // moonLight(N, up) = moon · moonUp · (0.6 wrap(N·M) + 0.4 (0.6 + 0.4 N·up)), M = -uSunDir.
    const moonUp = THREE.MathUtils.smoothstep(-sunDot, -0.2, 0.2);
    _c.copy(u.uMoonlight.value).multiplyScalar(u.uMoonlightStrength.value * moonUp);
    this.moon.color.copy(_c).multiplyScalar(0.6 * Math.PI * MATCH.sun * this.match.sun);
    this.moon.intensity = 1;
    this.moon.target.position.copy(at);
    this.moon.position.copy(at).addScaledVector(sunDir, -0.1);
    this.moon.target.updateMatrixWorld();
    const fill = Math.PI * MATCH.sky * this.match.sky * 0.4;
    this.sky.color.r += _c.r * fill;
    this.sky.color.g += _c.g * fill;
    this.sky.color.b += _c.b * fill;
    this.sky.groundColor.r += _c.r * fill * 0.2;
    this.sky.groundColor.g += _c.g * fill * 0.2;
    this.sky.groundColor.b += _c.b * fill * 0.2;
  }

  dispose(): void {
    this.sun.removeFromParent();
    this.sun.target.removeFromParent();
    this.sky.removeFromParent();
    this.moon.removeFromParent();
    this.moon.target.removeFromParent();
    this.sun.dispose();
    this.sky.dispose();
    this.moon.dispose();
  }
}

/**
 * The planet shaders' `sunTransmittance(p)` (render/shaders/common.ts) on the CPU: the sun's colour filter after the
 * atmosphere, at world point `p`.
 */
export function sunTransmittance(planet: PlanetView, p: THREE.Vector3, sunDir: THREE.Vector3, out: THREE.Color): THREE.Color {
  const u = planet.uniforms;
  out.setRGB(1, 1, 1);
  if (u.uAtmoOn.value < 0.5) return out;
  const centre = u.uPlanetCenter.value;
  const outer = u.uAtmoOuter.value;
  // Ray p + t·sunDir against the atmosphere's outer sphere.
  const ocx = p.x - centre.x;
  const ocy = p.y - centre.y;
  const ocz = p.z - centre.z;
  const b = ocx * sunDir.x + ocy * sunDir.y + ocz * sunDir.z;
  const cc = ocx * ocx + ocy * ocy + ocz * ocz - outer * outer;
  const h = b * b - cc;
  if (h < 0) return out;
  const t0 = Math.max(-b - Math.sqrt(h), 0);
  const t1 = -b + Math.sqrt(h);
  if (t1 <= t0) return out;
  const steps = 8;
  const len = (t1 - t0) / steps;
  let odR = 0;
  let odM = 0;
  for (let i = 0; i < steps; i++) {
    _p.copy(p).addScaledVector(sunDir, t0 + len * (i + 0.5));
    const hgt = Math.max(_p.distanceTo(centre) - u.uAtmoInner.value, 0);
    odR += Math.exp(-hgt / u.uScaleR.value);
    odM += Math.exp(-hgt / u.uScaleM.value);
  }
  const bR = u.uBetaR.value;
  const bM = u.uBetaM.value;
  return out.setRGB(
    Math.exp(-(bR.x * odR + bM.x * 1.1 * odM) * len),
    Math.exp(-(bR.y * odR + bM.y * 1.1 * odM) * len),
    Math.exp(-(bR.z * odR + bM.z * 1.1 * odM) * len),
  );
}

/** Makes every mesh under `root` cast sun shadows onto the planet (the planet's own shadow pass). */
export function castPlanetShadows(root: THREE.Object3D): void {
  root.traverse((o) => {
    if ((o as THREE.Mesh).isMesh) o.layers.enable(SHADOW_LAYER);
  });
}
