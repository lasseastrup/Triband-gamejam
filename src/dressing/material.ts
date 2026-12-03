import * as THREE from 'three';
import { MOON_GLSL } from '../render/shaders/common';
import { LAMP_LIGHT } from './palette';

/**
 * The dressing's three materials: the solid models, the cloth (flags, pennants: moved by a wave in the vertex shader)
 * and the lamps' light (halos and pools on the ground, added on top). They light the way the props shader does
 * (src/render/materials/props.ts): sun by N·L faded over the terminator, sky light from above, a little ambient, all
 * from the planet's own uniforms when the game hands them over, so a mast and a house sit in the same light.
 *
 * Night is wherever the sun is under the local horizon: the vertex's up is its direction from the planet's centre
 * (`uCentre`, in the mesh's own coordinates: the origin of planet metres), so the lamps light on the night side seen
 * from orbit and stay dark in the skater's always-day neighbourhood.
 */

/** The planet uniforms the dressing shares when it can (PlanetView's `uniforms` has them all). */
export interface DressingLight {
  uSunColor: THREE.IUniform<THREE.Color>;
  uSkyLight: THREE.IUniform<THREE.Color>;
  uAmbient: THREE.IUniform<THREE.Color>;
  /** The full moon on the night side (MOON_GLSL); without them, the planet's defaults. */
  uMoonlight?: THREE.IUniform<THREE.Color>;
  uMoonlightStrength?: THREE.IUniform<number>;
}

export interface DressingUniforms extends DressingLight {
  [name: string]: THREE.IUniform;
  uMoonlight: THREE.IUniform<THREE.Color>;
  uMoonlightStrength: THREE.IUniform<number>;
  uTime: THREE.IUniform<number>;
  /** The sun's direction in world (scene) space: PlanetView's `uSunDir`. */
  uSunDir: THREE.IUniform<THREE.Vector3>;
  /** The planet's centre in the meshes' own coordinates (planet metres: the origin). */
  uCentre: THREE.IUniform<THREE.Vector3>;
  /** How bright lamp lenses and neon are at night. */
  uLampGlow: THREE.IUniform<number>;
  uLampColor: THREE.IUniform<THREE.Color>;
  /** Strength of the halos and the pools of light. */
  uHalo: THREE.IUniform<number>;
  uPool: THREE.IUniform<number>;
  /** Drawing buffer height in pixels and the halos' smallest size on screen (so masts show from orbit). */
  uViewportH: THREE.IUniform<number>;
  uMinPx: THREE.IUniform<number>;
}

export const LIGHT_GLSL = /* glsl */ `
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec3 uSkyLight;
uniform vec3 uAmbient;
uniform float uLampGlow;
${MOON_GLSL}

vec3 shade(vec3 base, vec3 N, vec3 up, float emit) {
  float sunDot = dot(up, uSunDir);
  float day = smoothstep(-0.07, 0.12, sunDot);
  float skyDay = smoothstep(-0.18, 0.3, sunDot);
  float night = 1.0 - smoothstep(-0.18, 0.04, sunDot);
  float diff = max(dot(N, uSunDir), 0.0);
  vec3 sky = uSkyLight * skyDay * (0.55 + 0.45 * dot(N, up));
  vec3 ambient = uAmbient * (0.15 + 0.85 * smoothstep(-0.25, 0.5, sunDot));
  // The full moon lights the night side as it lights the planet's own materials.
  vec3 col = base * (uSunColor * day * diff + sky + ambient + moonLight(N, up));
  return col + base * emit * night * uLampGlow;
}
`;

const SOLID_VERT = /* glsl */ `
attribute vec4 aColor;
#ifdef CLOTH
attribute vec4 aWave;
uniform float uTime;
#endif
uniform vec3 uCentre;
varying vec3 vNormal;
varying vec3 vUp;
varying vec4 vColor;

void main() {
  vec3 p = position;
#ifdef CLOTH
  // Each vertex flutters with its own phase; the wave grows toward a flag's free end (aWave's length).
  float gust = 0.75 + 0.25 * sin(uTime * 0.7 + aWave.w * 0.31);
  p += aWave.xyz * (sin(uTime * 3.4 - aWave.w) + 0.35 * sin(uTime * 6.1 - aWave.w * 1.9)) * gust;
#endif
  vec4 wp = modelMatrix * vec4(p, 1.0);
  vec3 centre = (modelMatrix * vec4(uCentre, 1.0)).xyz;
  vUp = normalize(wp.xyz - centre);
  vNormal = normalize(mat3(modelMatrix) * normal);
  vColor = aColor;
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

const SOLID_FRAG = /* glsl */ `
${LIGHT_GLSL}
varying vec3 vNormal;
varying vec3 vUp;
varying vec4 vColor;

void main() {
  vec3 N = normalize(vNormal);
#ifdef CLOTH
  if (!gl_FrontFacing) N = -N;
#endif
  // Colours are stored gamma-encoded in bytes (dark paint keeps its steps): back to linear here.
  vec3 base = pow(vColor.rgb, vec3(2.2));
  gl_FragColor = vec4(shade(base, N, normalize(vUp), vColor.a), 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

const GLOW_VERT = /* glsl */ `
attribute vec4 aGlow;
uniform vec3 uSunDir;
uniform vec3 uCentre;
uniform float uViewportH;
uniform float uMinPx;
varying vec2 vUv;
varying float vKind;
varying float vShade;
varying float vNight;
varying float vFade;

void main() {
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vec3 centre = (modelMatrix * vec4(uCentre, 1.0)).xyz;
  vNight = 1.0 - smoothstep(-0.18, 0.04, dot(normalize(wp.xyz - centre), uSunDir));
  vKind = aGlow.z;
  vUv = aGlow.xy;
  vShade = aGlow.w;
  vec4 mv = viewMatrix * wp;
  vFade = 1.0;
  if (aGlow.z > 0.5) {
    // A halo: a quad facing the camera, its size in metres but never under uMinPx pixels, pulled toward the camera
    // so the lamp's own head and the hill behind it do not cut it.
    float perMetre = length(modelMatrix[0].xyz);
    // Beside a lamp its halo would fill the view with glare: closer than ~40 m it shrinks and dims, as the eye
    // looks past a lamp it stands under.
    float close = smoothstep(6.0, 40.0, -mv.z / perMetre);
    vFade = mix(0.1, 1.0, close);
    float size = aGlow.w * perMetre * mix(0.3, 1.0, close);
    float px = -mv.z * 2.0 / (projectionMatrix[1][1] * uViewportH);
    size = max(size, px * uMinPx);
    mv.xy += aGlow.xy * size;
    mv.z += size * 0.8;
  }
  gl_Position = projectionMatrix * mv;
  // By day nothing of it is drawn.
  if (vNight < 0.002) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
}
`;

const GLOW_FRAG = /* glsl */ `
uniform vec3 uLampColor;
uniform float uHalo;
uniform float uPool;
varying vec2 vUv;
varying float vKind;
varying float vShade;
varying float vNight;
varying float vFade;

void main() {
  float a = vKind > 0.5 ? exp(-dot(vUv, vUv) * 3.5) * uHalo * vFade : vShade * vShade * uPool;
  gl_FragColor = vec4(uLampColor * a * vNight, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

export interface DressingMaterials {
  solid: THREE.ShaderMaterial;
  cloth: THREE.ShaderMaterial;
  glow: THREE.ShaderMaterial;
  uniforms: DressingUniforms;
}

/** The three materials, sharing one set of uniforms (and the planet's light when given). */
export function createDressingMaterials(light?: DressingLight): DressingMaterials {
  const uniforms: DressingUniforms = {
    uTime: { value: 0 },
    uSunDir: { value: new THREE.Vector3(0, 1, 0) },
    uCentre: { value: new THREE.Vector3() },
    // The planet's defaults (PlanetView's shared uniforms at a Pocket world's sun) when no planet is handed over.
    uSunColor: light?.uSunColor ?? { value: new THREE.Color(1.0, 0.96, 0.9).multiplyScalar(2.0) },
    uSkyLight: light?.uSkyLight ?? { value: new THREE.Color(0.32, 0.4, 0.55) },
    uAmbient: light?.uAmbient ?? { value: new THREE.Color(0.02, 0.03, 0.05) },
    uMoonlight: light?.uMoonlight ?? { value: new THREE.Color(0.5, 0.64, 1.0) },
    uMoonlightStrength: light?.uMoonlightStrength ?? { value: 0.4 },
    uLampGlow: { value: 3.2 },
    uLampColor: { value: new THREE.Color(LAMP_LIGHT) },
    uHalo: { value: 1.6 },
    uPool: { value: 0.32 },
    uViewportH: { value: 1080 },
    uMinPx: { value: 3.5 },
  };
  const solid = new THREE.ShaderMaterial({ name: 'DressingMaterial', uniforms, vertexShader: SOLID_VERT, fragmentShader: SOLID_FRAG });
  const cloth = new THREE.ShaderMaterial({
    name: 'DressingClothMaterial',
    uniforms,
    defines: { CLOTH: '' },
    vertexShader: SOLID_VERT,
    fragmentShader: SOLID_FRAG,
    // One sheet of cloth, both sides lit (the fragment shader turns the normal round on the back).
    side: THREE.DoubleSide,
  });
  const glow = new THREE.ShaderMaterial({
    name: 'DressingGlowMaterial',
    uniforms,
    vertexShader: GLOW_VERT,
    fragmentShader: GLOW_FRAG,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    // The pools lie on the ground: drawn over it, not into it.
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -4,
  });
  return { solid, cloth, glow, uniforms };
}
