// TV-style cameras for the projector's Watch view (SpectatorScene + director.js).
//   chase / far / tcam   the game's own rigs (camera.js), following one car
//   trackside            fixed spots just outside the barrier before the big corners; the camera stays put, pans to
//                        follow the car and zooms in (narrow field of view) while it's far, out as it comes past
//   heli                 high and behind, slowly following the car (the opening shot and quiet moments)
//   pit                  fixed on the pit wall, looking at the car's box
//   gantry               above the start line looking back at the grid (the start)
// A new shot is a hard cut (like TV): cutTo() puts the camera straight in place; updates after that are smooth.
import * as THREE from "three";
import { BANKED_CORNERS, BARRIER_OFFSET, CIRCUIT_CURVE, CURVATURE, SAMPLE_COUNT, SAMPLE_SPACING, START_CONFIG, projectToTrack } from "../circuitDefinition.js";
import { updateCamera } from "./camera.js";

const BANKING_SHOT_OFFSET = 34; // metres from the centreline, on the inside of a banked corner

// Trackside spots: one before each corner that's tight enough to brake for, on its outside, ~60 m before the turn-in
// so the car drives toward the camera, brakes and turns past it.
export const TRACKSIDE = (() => {
  const spots = [];
  const k = Array.from(CURVATURE, Math.abs);
  const p = new THREE.Vector3();
  const t = new THREE.Vector3();
  for (let i = 0; i < SAMPLE_COUNT; i++) {
    const prev = k[(i - 1 + SAMPLE_COUNT) % SAMPLE_COUNT];
    if (!(k[i] > 1 / 90 && prev <= 1 / 90)) continue;
    const at = (i - Math.round(60 / SAMPLE_SPACING) + SAMPLE_COUNT) % SAMPLE_COUNT;
    const u = at / SAMPLE_COUNT;
    CIRCUIT_CURVE.getPointAt(u, p);
    CIRCUIT_CURVE.getTangentAt(u, t).normalize();
    const outside = -Math.sign(CURVATURE[i]) || 1; // left normal is (tz, -tx); outside of the coming corner
    const off = (BARRIER_OFFSET + 7) * outside;
    const x = p.x + t.z * off;
    const z = p.z - t.x * off;
    const ground = projectToTrack(x, z).height;
    spots.push({ index: at, u, x, y: ground + 4.5, z });
  }
  // Corners close together share one spot.
  const regular = spots.filter((s, n) => n === 0 || (s.index - spots[n - 1].index) * SAMPLE_SPACING > 150);
  // The banked corners: the classic banking shot instead, low on the infield in the middle of the corner, looking
  // across at the cars leaning into the banking with the raised outside behind them. (They're too open to get a
  // spot above: the rule wants a tight corner.)
  const banking = BANKED_CORNERS.map((c) => {
    const index = Math.round((c.from + c.to) / 2 / SAMPLE_SPACING) % SAMPLE_COUNT;
    const u = index / SAMPLE_COUNT;
    CIRCUIT_CURVE.getPointAt(u, p);
    CIRCUIT_CURVE.getTangentAt(u, t).normalize();
    const inside = Math.sign(CURVATURE[index]) || 1; // + = the corner turns left: the infield is on the left
    const off = BANKING_SHOT_OFFSET * inside;
    const x = p.x + t.z * off;
    const z = p.z - t.x * off;
    return { index, u, x, y: projectToTrack(x, z).height + 5, z, banking: true }; // high enough to see over the inside barrier
  });
  const near = (a, b) => Math.abs(((a.index - b.index + SAMPLE_COUNT * 1.5) % SAMPLE_COUNT) - SAMPLE_COUNT / 2) * SAMPLE_SPACING < 100;
  return [...regular.filter((s) => !banking.some((b) => near(s, b))), ...banking].sort((a, b) => a.index - b.index);
})();

/** The trackside spot a car at track sample `index` reaches next, within `range` metres (or null). */
export function nextTrackside(index, range = 380) {
  let best = null;
  let bestAhead = Infinity;
  for (const s of TRACKSIDE) {
    const ahead = (((s.index - index) % SAMPLE_COUNT) + SAMPLE_COUNT) % SAMPLE_COUNT * SAMPLE_SPACING;
    // A little behind the spot still works (the car is going past it).
    const d = ahead > SAMPLE_COUNT * SAMPLE_SPACING - 40 ? 0 : ahead;
    if (d < range && d < bestAhead) {
      best = s;
      bestAhead = d;
    }
  }
  return best;
}

const look = new THREE.Vector3();
const want = new THREE.Vector3();

function setFov(camera, fov) {
  if (Math.abs(camera.fov - fov) > 0.01) {
    camera.fov = fov;
    camera.updateProjectionMatrix();
  }
}

/**
 * Moves the camera for a shot. shot = { kind, spot?, box? }, car = { x, y, z, h (yaw), v } (the target, drawn pose),
 * rig = state kept by the caller per shot (reset on a cut), dt in seconds, cut = true on the first frame of a shot.
 */
export function updateBroadcastCamera(camera, rig, shot, car, dt, time, cut) {
  const step = cut ? 10 : dt; // a cut settles everything in one go
  if (shot.kind === "chase" || shot.kind === "far" || shot.kind === "tcam") {
    updateCamera(camera, rig, { x: car.x, y: car.y, z: car.z, yaw: car.h, pitch: car.pitch, roll: car.roll, speed: car.v, rough: false, dt: step, time, mode: shot.kind });
    return;
  }
  camera.up.set(0, 1, 0); // the fixed cameras keep a level horizon (an onboard shot before may have leaned it)
  if (shot.kind === "trackside" && shot.spot) {
    camera.position.set(shot.spot.x, shot.spot.y, shot.spot.z);
    look.set(car.x, car.y + 0.6, car.z);
    rig.look = cut || !rig.look ? look.clone() : rig.look.lerp(look, 1 - Math.exp(-9 * dt));
    camera.lookAt(rig.look);
    // Zoom: keep the car about the same size on screen, between a long lens and a wide one.
    const dist = Math.max(1, camera.position.distanceTo(look));
    const fov = THREE.MathUtils.clamp((2 * Math.atan(9 / dist) * 180) / Math.PI, 9, 55);
    rig.fov = cut || rig.fov == null ? fov : THREE.MathUtils.damp(rig.fov, fov, 4, dt);
    setFov(camera, rig.fov);
    return;
  }
  if (shot.kind === "heli") {
    // High, behind and to the side; slow to follow, like a helicopter keeping up.
    want.set(car.x + Math.sin(car.h) * 55 + Math.cos(car.h) * 30, car.y + 48, car.z + Math.cos(car.h) * 55 - Math.sin(car.h) * 30);
    if (cut) camera.position.copy(want);
    else camera.position.lerp(want, 1 - Math.exp(-0.9 * dt));
    look.set(car.x - Math.sin(car.h) * 12, car.y, car.z - Math.cos(car.h) * 12);
    rig.look = cut || !rig.look ? look.clone() : rig.look.lerp(look, 1 - Math.exp(-2.5 * dt));
    camera.lookAt(rig.look);
    setFov(camera, 38);
    return;
  }
  if (shot.kind === "pit" && shot.box) {
    // On the pit wall a little past the box, looking back at it and the cars coming in.
    camera.position.set(shot.box.x + 22, 3.2, 86.2);
    look.set(car.x, car.y + 0.5, car.z);
    rig.look = cut || !rig.look ? look.clone() : rig.look.lerp(look, 1 - Math.exp(-6 * dt));
    camera.lookAt(rig.look);
    setFov(camera, 34);
    return;
  }
  if (shot.kind === "gantry") {
    camera.position.set(START_CONFIG.x + 14, 11, START_CONFIG.z + 6);
    look.set(START_CONFIG.x - 28, 0, START_CONFIG.z);
    camera.lookAt(look);
    setFov(camera, 46);
  }
}
