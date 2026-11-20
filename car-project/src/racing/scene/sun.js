import * as THREE from "three";

// Sun direction measured from the HDRI by scripts/fetch-assets.mjs (public/racing/env/sun.json).
export const SUN_DIR = new THREE.Vector3(0.553, 0.743, 0.377).normalize();
export const FOG_COLOR = "#a8b2c0";
export const SHADOW_EXTENT = 70;
export const SHADOW_SIZE = { high: 4096, medium: 2048, low: 1024 };

// Two times of day. Qualifying runs in the afternoon light the HDRI was shot in; the Grand Prix (and the projector
// watching it) races at sunset: the sun low on the same bearing (so shadows keep their direction, just long), warm
// light, a dusk gradient over the sky, warm haze and the floodlights on. Same lights at every quality level: Low
// still has no extra passes, the lamps just glow less without bloom.
const SUNSET_ELEVATION = (10 * Math.PI) / 180;
const SUNSET_DIR = new THREE.Vector3(SUN_DIR.x, 0, SUN_DIR.z)
  .normalize()
  .multiplyScalar(Math.cos(SUNSET_ELEVATION))
  .setY(Math.sin(SUNSET_ELEVATION));

export const LIGHTS = {
  day: {
    dir: SUN_DIR, sunColor: "#fff3df", sunIntensity: 3.4, envIntensity: 0.8, fog: FOG_COLOR, fogNear: 380,
    sky: { intensity: 1.15, dusk: 0 }, hemi: null, lamps: 0.6,
  },
  sunset: {
    dir: SUNSET_DIR, sunColor: "#ffb07a", sunIntensity: 2.9, envIntensity: 0.42, fog: "#c9a08f", fogNear: 300,
    sky: { intensity: 1.0, dusk: 0.62, zenith: "#2f3f73", horizon: "#ff9a5c", glow: "#ffc68a" },
    hemi: { sky: "#ffd2a8", ground: "#3d3350", intensity: 0.45 }, lamps: 3.4,
  },
};

/** Which light a session races in: the Grand Prix (and its projector view) at sunset, everything else by day. */
export function lightingFor(session) {
  return session?.mode === "grandprix" || session?.pvp ? "sunset" : "day";
}

const UP = new THREE.Vector3(0, 1, 0);
const lightDir = new THREE.Vector3();
const basisR = new THREE.Vector3();
const basisU = new THREE.Vector3();
const snapped = new THREE.Vector3();

/** Centre the sun's shadow frustum on (x, z), snapped to whole shadow-map texels to stop shimmer. dir = toward the sun. */
export function updateSun(light, x, y, z, dir = SUN_DIR) {
  const LIGHT_DIR = lightDir.copy(dir).negate();
  const BASIS_R = basisR.crossVectors(LIGHT_DIR, UP).normalize();
  const BASIS_U = basisU.crossVectors(BASIS_R, LIGHT_DIR).normalize();
  const texel = (2 * SHADOW_EXTENT) / light.shadow.mapSize.x;
  const a = Math.round((x * BASIS_R.x + y * BASIS_R.y + z * BASIS_R.z) / texel) * texel;
  const b = Math.round((x * BASIS_U.x + y * BASIS_U.y + z * BASIS_U.z) / texel) * texel;
  const c = x * LIGHT_DIR.x + y * LIGHT_DIR.y + z * LIGHT_DIR.z;
  snapped.set(0, 0, 0).addScaledVector(BASIS_R, a).addScaledVector(BASIS_U, b).addScaledVector(LIGHT_DIR, c);
  light.target.position.copy(snapped);
  light.position.copy(snapped).addScaledVector(dir, 160);
  light.target.updateMatrixWorld();
}
