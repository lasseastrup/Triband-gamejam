import * as THREE from 'three';
import { LIGHT_GLSL, type DressingLight } from '../dressing/material';

/**
 * The buildings' one material. Plain faces are lit as the dressing's are (sun over the terminator, sky, ambient, the
 * full moon: the planet's own uniforms when handed over). Facades draw their windows here, from the wall coordinates
 * each vertex carries: the bay, the window style (punched, tall, ribbon, curtain wall, industrial strip), floor bands,
 * frames and the reveal's shadow; on the night side some windows light up warm (which ones: a hash of the window and
 * the building), shop glass glows, and signs and lamps glow by their colour's alpha. Where a window is smaller than a
 * pixel (from orbit) the facade turns into its average, so a town reads at night by its windows and does not shimmer.
 */

export interface BuildingUniforms {
  [name: string]: THREE.IUniform;
  uSunDir: THREE.IUniform<THREE.Vector3>;
  uCentre: THREE.IUniform<THREE.Vector3>;
  uSunColor: THREE.IUniform<THREE.Color>;
  uSkyLight: THREE.IUniform<THREE.Color>;
  uAmbient: THREE.IUniform<THREE.Color>;
  uMoonlight: THREE.IUniform<THREE.Color>;
  uMoonlightStrength: THREE.IUniform<number>;
  /** How bright signs and lamps glow at night (the dressing's lamp glow). */
  uLampGlow: THREE.IUniform<number>;
  /** Lit windows: their colour, brightness, and the share of them lit. */
  uWindowColor: THREE.IUniform<THREE.Color>;
  uWindowGlow: THREE.IUniform<number>;
  uLit: THREE.IUniform<number>;
}

const VERT = /* glsl */ `
attribute vec4 aColor;
attribute vec4 aWall;
attribute vec4 aStyle;
uniform vec3 uCentre;
varying vec3 vNormal;
varying vec3 vUp;
varying vec4 vColor;
varying vec4 vWall;
varying vec4 vStyle;

void main() {
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vec3 centre = (modelMatrix * vec4(uCentre, 1.0)).xyz;
  vUp = normalize(wp.xyz - centre);
  vNormal = normalize(mat3(modelMatrix) * normal);
  vColor = aColor;
  vWall = aWall;
  vStyle = aStyle;
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

const FRAG = /* glsl */ `
${LIGHT_GLSL}
uniform vec3 uWindowColor;
uniform float uWindowGlow;
uniform float uLit;
varying vec3 vNormal;
varying vec3 vUp;
varying vec4 vColor;
varying vec4 vWall;
varying vec4 vStyle;

float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

// A box mask with its edges smoothed over a pixel: |d| under half-size h, with aa the pixel's size.
float boxMask(float d, float h, float aa) {
  return 1.0 - smoothstep(h - aa, h + aa, d);
}

// Glass by day: dark, with the sky in it toward grazing angles.
vec3 glassDay(vec3 N, vec3 up) {
  vec3 g = shade(vec3(0.035, 0.05, 0.07), N, up, 0.0);
  float sky = smoothstep(-0.18, 0.3, dot(up, uSunDir));
  return g + uSkyLight * sky * 0.18;
}

void main() {
  vec3 N = normalize(vNormal);
  vec3 up = normalize(vUp);
  // Colours are stored gamma-encoded in bytes: back to linear here.
  vec3 base = pow(vColor.rgb, vec3(2.2));
  float code = floor(vStyle.x + 0.5);
  float kind = mod(code, 16.0);
  float night = 1.0 - smoothstep(-0.18, 0.04, dot(up, uSunDir));
  vec3 col;
  if (kind < 0.5) {
    col = shade(base, N, up, vColor.a);
  } else {
    float u = vWall.x;
    float v = vWall.y;
    float bay = max(vWall.z, 0.05);
    // Rounded back to the steps they were packed in (see mesher.ts).
    float winTop = floor(vWall.w + 0.0005) / 8.0;
    float bh = floor(fract(vWall.w + 0.0005) * 1000.0) / 1000.0;
    float winW = vStyle.y / 40.0;
    float storeyH = max(vStyle.z / 40.0, 1.0);
    float groundH = max(vStyle.w / 40.0, 1.0);
    bool groundWin = mod(floor(code / 16.0), 2.0) > 0.5;
    bool twoLeaves = mod(floor(code / 32.0), 2.0) > 0.5;
    float aa = max(max(fwidth(u), fwidth(v)), 1e-4);
    vec3 wallLit = shade(base, N, up, 0.0);
    if (kind > 8.5) {
      // Railings: bars and rails, open between (until the bars are under a pixel: then a dark veil).
      float bar = boxMask(abs(fract(u / bay) - 0.5) * bay, 0.018, aa * 0.5);
      float rail = max(step(winTop - 0.06, v), step(v, winTop - 0.92));
      float m = max(bar, rail);
      float far = smoothstep(0.02, 0.06, aa);
      if (m < 0.5 && far < 0.5) discard;
      col = wallLit * mix(1.0, 0.8, far);
    } else if (kind > 7.5) {
      // A door leaf: a frame, a glazed panel up top (lit at night in some), a kick plate.
      float w = winW;
      float frame = 1.0 - boxMask(abs(u - w * 0.5), w * 0.5 - 0.06, aa) * boxMask(abs(v - winTop * 0.5), winTop * 0.5 - 0.06, aa);
      float seam = twoLeaves ? boxMask(abs(u - w * 0.5), 0.02, aa) : 0.0;
      float glass = boxMask(abs(u - w * 0.5), w * 0.5 - 0.2, aa) * boxMask(abs(v - (winTop - 0.25 + 1.4) * 0.5), (winTop - 0.25 - 1.4) * 0.5, aa);
      glass *= 1.0 - seam;
      vec3 leaf = wallLit * (1.0 - 0.35 * max(frame, seam)) * (v < 0.25 ? 0.7 : 1.0);
      float lit = step(hash12(vec2(bh * 91.0, 3.7)), 0.6);
      vec3 g = glassDay(N, up) + uWindowColor * uWindowGlow * 0.8 * lit * night;
      col = mix(leaf, g, glass);
    } else if (kind > 6.5) {
      // A roller door: ribbed steel.
      float rib = smoothstep(0.35, 0.5, fract(v / 0.11)) * (1.0 - smoothstep(0.02, 0.05, aa));
      col = wallLit * (0.82 + 0.18 * rib);
    } else if (kind > 5.5) {
      // Shop glass: panes between mullions and a transom; most shops are lit at night.
      float mull = boxMask(abs(fract(u / bay + 0.5) - 0.5) * bay, 0.04, aa);
      float tr = boxMask(abs(v - (winTop - 0.45)), 0.035, aa);
      float frame = max(mull, tr);
      float lit = step(hash12(vec2(bh * 57.0, 11.0)), 0.85);
      float inset = 1.0 - 0.45 * smoothstep(winTop - 0.35, winTop, v);
      vec3 g = glassDay(N, up) * inset + uWindowColor * uWindowGlow * 1.3 * lit * night * (0.8 + 0.2 * inset);
      col = mix(g, shade(vec3(0.03), N, up, 0.0), frame);
    } else {
      // Windows over a facade.
      float fl;
      float vv;
      float fh;
      if (v < groundH) {
        fl = 0.0;
        vv = v;
        fh = groundH;
      } else {
        fl = 1.0 + floor((v - groundH) / storeyH);
        vv = v - groundH - (fl - 1.0) * storeyH;
        fh = storeyH;
      }
      float floorTop = v - vv + fh;
      float has = ((fl > 0.5 || groundWin) && floorTop < winTop + 0.2 && v > 0.0) ? 1.0 : 0.0;
      float sill;
      float h;
      float w;
      if (kind < 1.5) {
        sill = 0.9;
        h = max(fh - 1.6, 0.9);
        w = winW;
      } else if (kind < 2.5) {
        sill = 0.4;
        h = fh - 0.95;
        w = winW * 0.85;
      } else if (kind < 3.5) {
        sill = 0.9;
        h = 1.15;
        w = bay - 0.28;
      } else if (kind < 4.5) {
        sill = 0.08;
        h = fh - 0.3;
        w = bay - 0.1;
      } else {
        sill = fh - 1.45;
        h = 0.95;
        w = bay - 0.45;
      }
      if (fl < 0.5 && kind < 2.5) {
        sill = 0.8;
        h = fh - 1.45;
      }
      w = min(w, bay - 0.1);
      float du = abs(fract(u / bay) - 0.5) * bay;
      float dv = abs(vv - (sill + h * 0.5));
      float win = boxMask(du, w * 0.5, aa) * boxMask(dv, h * 0.5, aa) * has;
      float glass = boxMask(du, w * 0.5 - 0.07, aa) * boxMask(dv, h * 0.5 - 0.07, aa) * has;
      // Floor bands on masonry fronts.
      float band = kind < 2.5 && fl > 0.5 ? boxMask(vv, 0.13, aa) : 0.0;
      vec3 wall = wallLit * (1.0 + 0.22 * band);
      vec3 frame = shade(base * 0.45 + 0.12, N, up, 0.0);
      float id = hash12(vec2(floor(u / bay) + bh * 413.0, fl + bh * 157.0));
      float lit = step(id, uLit);
      vec3 warm = mix(uWindowColor, vec3(1.0, 0.86, 0.62), fract(id * 7.3));
      // The reveal's shadow along the top of the pane.
      float reveal = 1.0 - 0.5 * smoothstep(sill + h - 0.3, sill + h - 0.07, vv);
      vec3 g = glassDay(N, up) * reveal + warm * uWindowGlow * lit * night * (0.75 + 0.25 * reveal);
      vec3 near = mix(mix(wall, frame, win), g, glass);
      // Far away: the facade's average, windows and all, so it neither shimmers nor goes dark.
      float cover = has * clamp(w / bay, 0.0, 1.0) * clamp(h / fh, 0.0, 1.0);
      vec3 avg = mix(wallLit, glassDay(N, up), cover) + uWindowColor * uWindowGlow * uLit * night * cover;
      float far = smoothstep(0.25, 0.7, aa / max(min(w, h), 0.3));
      col = mix(near, avg, far);
    }
  }
  gl_FragColor = vec4(col, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

export interface BuildingMaterial {
  material: THREE.ShaderMaterial;
  uniforms: BuildingUniforms;
}

export const WINDOW_LIGHT = 0xffb468;

/** The buildings' material, sharing the planet's light uniforms when given. */
export function createBuildingMaterial(light?: DressingLight): BuildingMaterial {
  const uniforms: BuildingUniforms = {
    uSunDir: { value: new THREE.Vector3(0, 1, 0) },
    uCentre: { value: new THREE.Vector3() },
    uSunColor: light?.uSunColor ?? { value: new THREE.Color(1.0, 0.96, 0.9).multiplyScalar(2.0) },
    uSkyLight: light?.uSkyLight ?? { value: new THREE.Color(0.32, 0.4, 0.55) },
    uAmbient: light?.uAmbient ?? { value: new THREE.Color(0.02, 0.03, 0.05) },
    uMoonlight: light?.uMoonlight ?? { value: new THREE.Color(0.5, 0.64, 1.0) },
    uMoonlightStrength: light?.uMoonlightStrength ?? { value: 0.4 },
    uLampGlow: { value: 3.2 },
    uWindowColor: { value: new THREE.Color(WINDOW_LIGHT) },
    uWindowGlow: { value: 1.6 },
    uLit: { value: 0.45 },
  };
  const material = new THREE.ShaderMaterial({ name: 'BuildingMaterial', uniforms, vertexShader: VERT, fragmentShader: FRAG });
  return { material, uniforms };
}
