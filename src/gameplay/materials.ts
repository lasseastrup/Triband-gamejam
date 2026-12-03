/**
 * The layer's materials. Bodies are ordinary flat-shaded Lambert materials lit by the scene's lights; glows are unlit.
 * Nothing here reads the planet renderer's uniforms (`src/render/**`), so the layer runs on any three.js scene.
 *
 * Two kinds of small additions to the stock materials, both self-contained:
 * - creatures carry a per-instance `aFx` (flash, frost, burn, stun), patched into Lambert's colour and emissive;
 * - glows, ribbons, health bars, shadows and shields are tiny ShaderMaterials that end in three's own tone-mapping and
 *   colour-space chunks, so they match whatever the renderer outputs to.
 */
import * as THREE from 'three';
import { ENEMY_LOOK, SHADOW_LOOK } from './looks';

const FROST = new THREE.Color(ENEMY_LOOK.frost);
const BURN = new THREE.Color(ENEMY_LOOK.burn);

/**
 * The creatures' material: vertex-coloured, flat-shaded Lambert, plus per instance `aFx` = (flash 0..1, frost 0..1,
 * burn 0..1, glow 0..1). Flash whitens (a hit), frost tints icy blue (slowed), burn adds a flickering orange glow,
 * glow brightens the parts painted brighter than 1 (eyes, sacs) a little more.
 */
export function creatureMaterial(): THREE.MeshLambertMaterial {
  const m = new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true });
  m.onBeforeCompile = (shader) => {
    shader.uniforms.uFrost = { value: FROST };
    shader.uniforms.uBurn = { value: BURN };
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec4 aFx;\nvarying vec4 vFx;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvFx = aFx;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec4 vFx;\nuniform vec3 uFrost;\nuniform vec3 uBurn;')
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        diffuseColor.rgb = mix(diffuseColor.rgb, uFrost * (0.55 + 0.45 * dot(diffuseColor.rgb, vec3(0.33))), vFx.y * 0.7);`,
      )
      .replace(
        '#include <emissivemap_fragment>',
        `#include <emissivemap_fragment>
        totalEmissiveRadiance += vec3(1.0) * vFx.x * 0.85 + uBurn * vFx.z * 0.75
          + max(diffuseColor.rgb - vec3(1.0), vec3(0.0)) * (0.25 + vFx.w);`,
      );
  };
  m.customProgramCacheKey = () => 'flamingo-creature-fx';
  return m;
}

/** Flat-shaded Lambert that also glows in its own (instance) colour: orbs, blobs, orbit boards, beacons. */
export function glowBodyMaterial(glow = 0.6): THREE.MeshLambertMaterial {
  const m = new THREE.MeshLambertMaterial({ flatShading: true });
  m.onBeforeCompile = (shader) => {
    shader.uniforms.uGlow = { value: glow };
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform float uGlow;')
      .replace(
        '#include <emissivemap_fragment>',
        `#include <emissivemap_fragment>
        #ifdef USE_COLOR
        totalEmissiveRadiance += vColor.rgb * uGlow;
        #endif`,
      );
  };
  m.customProgramCacheKey = () => `flamingo-glow-${glow}`;
  return m;
}

/** Vertex-coloured flat Lambert (stand-in skaters' boards and figures), with an instance colour on top. */
export function paintedMaterial(): THREE.MeshLambertMaterial {
  return new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true });
}

const OUTPUT = /* glsl */ `
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
`;

/**
 * Soft round point sprites with a size in metres (`aSize`) and an RGBA colour (`aColor`): sparks, embers, glows,
 * puffs. `uPx` (pixels per metre at one metre away) is set from the renderer and camera just before each draw.
 */
export function pointsMaterial(additive: boolean): THREE.ShaderMaterial {
  const m = new THREE.ShaderMaterial({
    uniforms: { uPx: { value: 600 } },
    vertexShader: /* glsl */ `
      attribute vec4 aColor;
      attribute float aSize;
      uniform float uPx;
      varying vec4 vColor;
      void main() {
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        float s = length(modelViewMatrix[0].xyz);
        gl_PointSize = clamp(aSize * s * uPx / max(-mv.z, 0.05), 0.0, 200.0);
        vColor = aColor;
        if (aColor.a <= 0.0) gl_PointSize = 0.0;
        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: /* glsl */ `
      varying vec4 vColor;
      void main() {
        vec2 p = gl_PointCoord * 2.0 - 1.0;
        float r = dot(p, p);
        if (r > 1.0) discard;
        float a = 1.0 - r;
        gl_FragColor = vec4(vColor.rgb, vColor.a * a * a);
        ${OUTPUT}
      }
    `,
    transparent: true,
    depthWrite: false,
    blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
  });
  return m;
}

/** Sets a points material's `uPx` for this draw (call from the Points' `onBeforeRender`). */
export function updatePointScale(m: THREE.ShaderMaterial, renderer: THREE.WebGLRenderer, camera: THREE.Camera): void {
  const h = renderer.getContext().drawingBufferHeight;
  const proj = (camera as THREE.PerspectiveCamera).projectionMatrix.elements[5];
  m.uniforms.uPx.value = 0.5 * h * proj;
}

/** Triangles with an RGBA colour per vertex: rings, walls, arcs, discs of fire. */
export function ribbonMaterial(additive: boolean): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    vertexShader: /* glsl */ `
      attribute vec4 aColor;
      varying vec4 vColor;
      void main() {
        vColor = aColor;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      varying vec4 vColor;
      void main() {
        gl_FragColor = vColor;
        ${OUTPUT}
      }
    `,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
    // Rings lie on the ground: pull them a little toward the camera so the terrain never cuts them up.
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -4,
  });
}

/**
 * Health bars: camera-facing quads per instance, `aCenter` (planet metres), `aBar` = (hp 0..1, alpha, width, height).
 * The fill runs from red to green with the health; the rest is a dark back.
 */
export function barMaterial(high: THREE.Color, low: THREE.Color, back: THREE.Color): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: { uHigh: { value: high }, uLow: { value: low }, uBack: { value: back } },
    vertexShader: /* glsl */ `
      attribute vec3 aCenter;
      attribute vec4 aBar;
      varying vec2 vUv;
      varying vec4 vBar;
      void main() {
        vec4 mv = modelViewMatrix * vec4(aCenter, 1.0);
        float s = length(modelViewMatrix[0].xyz);
        mv.xy += position.xy * aBar.zw * s;
        vUv = uv;
        vBar = aBar;
        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uHigh;
      uniform vec3 uLow;
      uniform vec3 uBack;
      varying vec2 vUv;
      varying vec4 vBar;
      void main() {
        // A one-pixel-ish border in uv terms, then the fill.
        vec2 e = vec2(0.03, 0.18);
        bool inside = vUv.x > e.x && vUv.x < 1.0 - e.x && vUv.y > e.y && vUv.y < 1.0 - e.y;
        float fx = (vUv.x - e.x) / (1.0 - 2.0 * e.x);
        vec3 c = uBack;
        if (inside && fx <= vBar.x) c = mix(uLow, uHigh, smoothstep(0.15, 0.75, vBar.x));
        gl_FragColor = vec4(c, vBar.y);
        ${OUTPUT}
      }
    `,
    transparent: true,
    depthWrite: false,
  });
}

/**
 * Soft round contact shadows on the ground: instanced unit quads (lying in their XZ plane), darkest in the middle.
 * The instance colour's red channel carries the opacity, so one buffer drives them all.
 */
export function shadowMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: { uOpacity: { value: SHADOW_LOOK.opacity } },
    vertexShader: /* glsl */ `
      attribute float aAlpha;
      varying vec2 vP;
      varying float vA;
      void main() {
        vP = position.xz * 2.0;
        vA = aAlpha;
        gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uOpacity;
      varying vec2 vP;
      varying float vA;
      void main() {
        float r = dot(vP, vP);
        if (r > 1.0) discard;
        float a = (1.0 - r) * uOpacity * vA;
        gl_FragColor = vec4(0.04, 0.03, 0.06, a);
        ${OUTPUT}
      }
    `,
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -2,
  });
}

/** A see-through bubble, bright at its rim: the shield. Instance colour tints it; `uTime` makes it shimmer. */
export function bubbleMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: { uTime: { value: 0 } },
    vertexShader: /* glsl */ `
      attribute float aAlpha;
      varying vec3 vN;
      varying vec3 vV;
      varying vec3 vC;
      varying float vA;
      varying float vY;
      void main() {
        vec4 wp = modelMatrix * instanceMatrix * vec4(position, 1.0);
        vN = normalize(mat3(modelMatrix) * mat3(instanceMatrix) * normal);
        vV = normalize(cameraPosition - wp.xyz);
        #ifdef USE_INSTANCING_COLOR
        vC = instanceColor;
        #else
        vC = vec3(1.0);
        #endif
        vA = aAlpha;
        vY = position.y;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      varying vec3 vN;
      varying vec3 vV;
      varying vec3 vC;
      varying float vA;
      varying float vY;
      void main() {
        float rim = 1.0 - abs(dot(normalize(vN), normalize(vV)));
        float bands = 0.5 + 0.5 * sin(vY * 14.0 - uTime * 5.0);
        float a = (pow(rim, 2.2) * 0.9 + 0.08 + bands * 0.06) * vA;
        gl_FragColor = vec4(vC * (0.7 + rim * 0.6), a);
        ${OUTPUT}
      }
    `,
    transparent: true,
    depthWrite: false,
    blending: THREE.NormalBlending,
  });
}
