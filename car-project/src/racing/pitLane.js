// =============================================================================
// PIT LANE (single source of truth for the pit road)
// =============================================================================
// The pit lane leaves the circuit on the left after the last corner, runs along
// the pit apron in front of the garages (the start straight's left barrier is the
// pit wall), and rejoins the circuit before turn 1. Pure JS: the sim, the scene,
// the HUD and the tests all read it from here.
//
// Collision is the union of two corridors: the circuit (|d| < BARRIER_OFFSET)
// and the pit lane (|d_pit| < half width). Along the garages the two are split by
// the pit wall, so a car only ever "sees" the corridor it is in (vehicle.zone).
// At the entry and exit the corridors overlap and both count, so the car can
// drive from one into the other.
//
// Heading convention matches circuitDefinition.js: positive lateral = left of travel.
// The pit lane runs along +X, so its left (+d) is -Z (the garages) and its right
// (-d) is +Z (the pit wall / track side).

import * as THREE from "three";
import { BARRIER_OFFSET, BARRIER_THICKNESS, CIRCUIT_CURVE, SAMPLE_COUNT, projectToTrack } from "./circuitDefinition.js";
import { autopilot } from "./sim/autopilot.js";

// Control points [x, z, half width]. x only increases along the lane.
// The garages start at x -62 so five of them (one box per grid slot, PIT_BOXES) sit before the start line.
const CONTROL = [
  [-150, 96.5, 4.0], // entry: peels off the left edge of the track
  [-128, 94.2, 4.0],
  [-110, 90.6, 4.3],
  [-95, 86.4, 5.0],
  [-82, 82.6, 5.9],
  [-72, 80.9, 6.5],
  [-68, 80.65, 6.65], // pit apron in front of the garages: barrier back face (z 87.3) to building front (z 74)
  [92, 80.65, 6.65],
  [96, 80.8, 6.4],
  [112, 82.5, 5.2],
  [132, 86.5, 4.6],
  [155, 91.0, 4.2],
  [180, 94.5, 4.0],
  [205, 96.5, 4.0], // exit: back on the left edge of the track before turn 1
];

const STEP = 1; // metres between samples
const curve = new THREE.CatmullRomCurve3(CONTROL.map(([x, z]) => new THREE.Vector3(x, 0, z)), false, "centripetal");
export const PIT_LENGTH = curve.getLength();
const N = Math.max(2, Math.round(PIT_LENGTH / STEP));
const SPACING = PIT_LENGTH / N;

// Half width as a function of x (x is monotonic along the lane).
function halfWidthAtX(x) {
  if (x <= CONTROL[0][0]) return CONTROL[0][2];
  for (let i = 1; i < CONTROL.length; i++) {
    const [x1, , w1] = CONTROL[i];
    if (x <= x1) {
      const [x0, , w0] = CONTROL[i - 1];
      const t = (x - x0) / (x1 - x0 || 1);
      return w0 + (w1 - w0) * t;
    }
  }
  return CONTROL[CONTROL.length - 1][2];
}

// Samples: centre, tangent, left normal, half width.
export const PIT_X = new Float32Array(N + 1);
export const PIT_Z = new Float32Array(N + 1);
export const PIT_TX = new Float32Array(N + 1);
export const PIT_TZ = new Float32Array(N + 1);
export const PIT_NX = new Float32Array(N + 1);
export const PIT_NZ = new Float32Array(N + 1);
export const PIT_HW = new Float32Array(N + 1);
for (let i = 0; i <= N; i++) {
  const u = i / N;
  const p = curve.getPointAt(u);
  const t = curve.getTangentAt(u).normalize();
  PIT_X[i] = p.x;
  PIT_Z[i] = p.z;
  PIT_TX[i] = t.x;
  PIT_TZ[i] = t.z;
  // Left normal (same as the circuit): (tz, -tx).
  PIT_NX[i] = t.z;
  PIT_NZ[i] = -t.x;
  PIT_HW[i] = halfWidthAtX(p.x);
}
export const PIT_SAMPLES = N + 1;
export const PIT_SPACING = SPACING;

// Bounding box (with margin) for a cheap "nowhere near the pit lane" reject.
const BOX = (() => {
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (let i = 0; i <= N; i++) {
    minX = Math.min(minX, PIT_X[i]);
    maxX = Math.max(maxX, PIT_X[i]);
    minZ = Math.min(minZ, PIT_Z[i]);
    maxZ = Math.max(maxZ, PIT_Z[i]);
  }
  const m = 30;
  return { minX: minX - m, maxX: maxX + m, minZ: minZ - m, maxZ: maxZ + m };
})();

/**
 * Project a point onto the pit lane centreline.
 * Returns null when the point is nowhere near the pit lane (unless `force`), else
 * { index, s, d, hw, within (0 <= s <= length), inside (within and |d| <= hw), nx, nz }.
 */
export function projectToPitLane(x, z, force = false) {
  if (!force && (x < BOX.minX || x > BOX.maxX || z < BOX.minZ || z > BOX.maxZ)) return null;
  // Coarse scan, then refine around the best sample.
  let best = 0;
  let bestSq = Infinity;
  for (let i = 0; i <= N; i += 8) {
    const d = (x - PIT_X[i]) ** 2 + (z - PIT_Z[i]) ** 2;
    if (d < bestSq) {
      bestSq = d;
      best = i;
    }
  }
  const from = Math.max(0, best - 8), to = Math.min(N, best + 8);
  for (let i = from; i <= to; i++) {
    const d = (x - PIT_X[i]) ** 2 + (z - PIT_Z[i]) ** 2;
    if (d < bestSq) {
      bestSq = d;
      best = i;
    }
  }
  const rx = x - PIT_X[best], rz = z - PIT_Z[best];
  const along = rx * PIT_TX[best] + rz * PIT_TZ[best];
  const d = rx * PIT_NX[best] + rz * PIT_NZ[best];
  const s = best * SPACING + along;
  const hw = PIT_HW[best];
  const within = s >= 0 && s <= PIT_LENGTH;
  return { index: best, s, d, hw, within, inside: within && Math.abs(d) <= hw, nx: PIT_NX[best], nz: PIT_NZ[best] };
}

/** Point on the centreline at distance s (clamped), plus its tangent. */
export function pitPointAt(s) {
  const f = Math.min(N, Math.max(0, s / SPACING));
  const i = Math.min(N - 1, Math.floor(f));
  const k = f - i;
  return {
    x: PIT_X[i] + (PIT_X[i + 1] - PIT_X[i]) * k,
    z: PIT_Z[i] + (PIT_Z[i + 1] - PIT_Z[i]) * k,
    tx: PIT_TX[i],
    tz: PIT_TZ[i],
  };
}

const sAtX = (x) => {
  for (let i = 0; i <= N; i++) if (PIT_X[i] >= x) return i * SPACING;
  return PIT_LENGTH;
};

// Where the pit wall (the start straight's left barrier) separates the lane from
// the circuit: the lane's track-side edge is outside the circuit's corridor.
// Outside [WALL_START, WALL_END] the two corridors overlap (entry / exit).
const trackSideOutside = (i) => {
  const ex = PIT_X[i] - PIT_NX[i] * PIT_HW[i];
  const ez = PIT_Z[i] - PIT_NZ[i] * PIT_HW[i];
  return projectToTrack(ex, ez).absDistance >= BARRIER_OFFSET - 0.05;
};
export const PIT_WALL = (() => {
  let start = null, end = null;
  for (let i = 0; i <= N; i++) {
    if (trackSideOutside(i)) {
      if (start == null) start = i * SPACING;
      end = i * SPACING;
    }
  }
  return { start, end };
})();

/** True when (x, z) is on the pit road or within `pad` metres of its edges (scenery keeps clear). */
export function nearPitRoad(x, z, pad = 2) {
  const pp = projectToPitLane(x, z);
  return Boolean(pp && pp.within && Math.abs(pp.d) < pp.hw + pad);
}

// Circuit samples where the left barrier (and any fence or hoarding on it) is left
// out, because the pit entry / exit road runs through that spot.
export const PIT_BARRIER_GAP = (() => {
  const gap = new Uint8Array(SAMPLE_COUNT);
  const p = new THREE.Vector3();
  const t = new THREE.Vector3();
  for (let i = 0; i < SAMPLE_COUNT; i++) {
    const u = i / SAMPLE_COUNT;
    // The pit road is only near the start straight: skip the rest of the lap cheaply.
    if (u > 0.08 && u < 0.9) continue;
    CIRCUIT_CURVE.getPointAt(u, p);
    CIRCUIT_CURVE.getTangentAt(u, t).normalize();
    const nx = t.z, nz = -t.x; // left normal
    for (const off of [BARRIER_OFFSET, BARRIER_OFFSET + BARRIER_THICKNESS / 2, BARRIER_OFFSET + BARRIER_THICKNESS]) {
      const pp = projectToPitLane(p.x + nx * off, p.z + nz * off);
      if (pp && pp.inside) gap[i] = 1;
    }
  }
  return gap;
})();

// Pit entry / exit lines (the speed limiter runs between them). The entry leaves room to stop in the first box.
export const PIT_ENTRY_S = sAtX(-112);
export const PIT_EXIT_S = sAtX(132);

// One box per grid slot, in front of the five garages before the start line (so a stop on the last lap still
// happens before the chequered flag). Slot 0 (pole) has the box nearest the line. The solo finale uses slot 1's
// box (x -20), the same spot as before the lobby finale.
const BOX_Z = 77.0;
export const PIT_BOX_X = [-8, -20, -32, -44, -56];
export const PIT_BOXES = PIT_BOX_X.map((x) => ({ x, z: BOX_Z, yaw: -Math.PI / 2, s: sAtX(x) }));
export const PIT_BOX = PIT_BOXES[1];
/** The box for grid slot k (solo: the default box). */
export const boxForSlot = (k) => PIT_BOXES[k] ?? PIT_BOX;
/** The player's own box for a game session: their grid slot's in the lobby finale, the default one otherwise. */
export const sessionBox = (session) => (session?.pvp && session.pvp.you >= 0 ? boxForSlot(session.pvp.you) : PIT_BOX);
// How close (centre of the car) counts as "in the box".
export const BOX_ZONE = { before: 7, after: 6, zMin: 74, zMax: 83.5, maxSpeed: 2.5 };

export function inBoxZone(x, z, box = PIT_BOX) {
  return x >= box.x - BOX_ZONE.before && x <= box.x + BOX_ZONE.after && z >= BOX_ZONE.zMin && z <= BOX_ZONE.zMax;
}

/** A box in front of another garage (the NPC cars use these). x = the garage's centre. */
export function pitBoxAt(x) {
  return { x, z: BOX_Z, yaw: -Math.PI / 2, s: sAtX(x) };
}

// ---- collision ---------------------------------------------------------------

/**
 * Wall contact for one probe point. trackProj = projectToTrack at that point;
 * zone = "track" | "pit" (where the car's centre is).
 * Returns { pen, nx, nz } (n points back into the drivable area) or null.
 */
export function wallContact(x, z, trackProj, zone = "track") {
  const penT = trackProj.absDistance - BARRIER_OFFSET;
  const pp = projectToPitLane(x, z);
  const penP = pp && pp.within ? Math.abs(pp.d) - pp.hw : Infinity;
  const open = pp && pp.within && (pp.s < PIT_WALL.start || pp.s > PIT_WALL.end);

  let use;
  if (open) {
    if (penT <= 0 || penP <= 0) return null; // inside either corridor
    use = penP < penT ? "pit" : "track";
  } else if (zone === "pit" && pp && pp.within) {
    if (penP <= 0) return null;
    use = "pit";
  } else {
    if (penT <= 0) return null;
    use = "track";
  }

  if (use === "pit") {
    const side = Math.sign(pp.d) || 1;
    return { pen: penP, nx: -side * pp.nx, nz: -side * pp.nz };
  }
  const side = Math.sign(trackProj.distance) || 1;
  return { pen: penT, nx: -side * trackProj.normal.x, nz: -side * trackProj.normal.z };
}

/** Update vehicle.zone from its centre: switches only where one corridor is left. */
export function updateZone(vehicle, trackProj) {
  const pp = projectToPitLane(vehicle.x, vehicle.z);
  const inPit = Boolean(pp && pp.inside);
  const inTrack = trackProj.absDistance < BARRIER_OFFSET;
  if (inPit && !inTrack) vehicle.zone = "pit";
  else if (inTrack && !inPit) vehicle.zone = "track";
  else if (!vehicle.zone) vehicle.zone = inPit ? "pit" : "track";
  vehicle.pit = pp && pp.inside ? pp : null;
  return vehicle.zone;
}

/**
 * The circuit's projection, made pit-aware: on the pit lane the surface is asphalt
 * (not the runoff/grass the circuit would report), with `pit` set.
 */
export function projectWithPit(x, z, hint = -1) {
  const p = projectToTrack(x, z, hint);
  const pp = projectToPitLane(x, z);
  if (pp && pp.inside) {
    p.pit = pp;
    if (!p.onTrack) {
      p.surface = "asphalt";
      p.onRunoff = false;
      p.barrierHit = false;
    }
  }
  return p;
}

/** Track adapter for stepVehicle (sim/vehicleSim.js). */
export const PIT_AWARE_TRACK = {
  barrier: BARRIER_OFFSET,
  project: projectWithPit,
  contact: (x, z, p, vehicle) => wallContact(x, z, p, vehicle?.zone ?? "track"),
  updateZone,
};

// ---- speed limiter -------------------------------------------------------------

/** True when the car is between the pit entry and exit lines, in the pit lane. */
export function inLimiterZone(vehicle) {
  const pp = vehicle.pit ?? (vehicle.zone === "pit" ? projectToPitLane(vehicle.x, vehicle.z) : null);
  if (!pp || !pp.within) return false;
  return pp.s >= PIT_ENTRY_S && pp.s <= PIT_EXIT_S;
}

/** Apply the pit limiter to the driver's controls (speed in m/s, limit in m/s). */
export function limitControls(controls, speed, limit) {
  if (speed > limit + 0.6) {
    return { ...controls, throttle: 0, boost: false, brake: Math.max(controls.brake, Math.min(1, 0.25 + (speed - limit) / 8)) };
  }
  if (speed > limit - 0.4) return { ...controls, throttle: Math.min(controls.throttle, 0.18), boost: false };
  return { ...controls, boost: false };
}

// ---- forced pit stop (autopilot into the box) ------------------------------------

const DECEL = 7; // m/s², comfortable braking for the pit pilot
// Where the pit pilot moves across from the lane centre to the box line (metres before the box),
// and the straight run-in it leaves for the last part.
const BOX_SWING = 50;
const BOX_STRAIGHT = 18;

/**
 * The pit pilot's line at distance s: the pit lane centre, easing (smoothstep) across to the
 * box's line between BOX_SWING and BOX_STRAIGHT metres before the box, then on that line.
 */
export function boxLinePoint(s, box = PIT_BOX) {
  const c = pitPointAt(s);
  const lat = projectToPitLane(box.x, box.z, true).d; // the box line, left of the lane centre
  const t = Math.min(1, Math.max(0, (s - (box.s - BOX_SWING)) / (BOX_SWING - BOX_STRAIGHT)));
  const d = lat * t * t * (3 - 2 * t);
  // Left normal of the lane: (tz, -tx).
  return { x: c.x + c.tz * d, z: c.z - c.tx * d };
}

/**
 * Drives the car down the pit lane into the box. limit = pit speed in m/s,
 * planSpeed = the speed plan's target on the circuit at the car's position.
 */
export function pitPilot(v, { limit, planSpeed = 80, box = PIT_BOX }) {
  const pp = projectToPitLane(v.x, v.z, true);
  const s = Math.max(0, pp.s);
  const lookahead = 6 + Math.max(0, v.vx) * 0.45;
  let steer;
  const start = pitPointAt(0);
  if (pp.s <= 0 && Math.hypot(v.x - start.x, v.z - start.z) > 20) {
    // Still on the circuit before the pit road: drive the racing line through the last corner.
    steer = autopilot(v).steer;
  } else {
    // Like an F1 stop: down the fast lane, across to the box line in one smooth S, then the
    // last stretch dead straight into the box. The aim point runs on past the box along that
    // line, so the car stays square to it right up to the stop.
    const target = boxLinePoint(Math.min(box.s + 10, s + lookahead), box);
    const dx = target.x - v.x, dz = target.z - v.z;
    const fwd = dx * -Math.sin(v.yaw) + dz * -Math.cos(v.yaw);
    const left = dx * -Math.cos(v.yaw) + dz * Math.sin(v.yaw);
    steer = Math.max(-1, Math.min(1, Math.atan2(left, fwd) * 2.4));
  }

  const toEntry = PIT_ENTRY_S - s;
  const toBox = Math.max(0, box.s - s);
  let want = Math.min(planSpeed, Math.sqrt(2 * DECEL * toBox));
  if (toEntry > 0) want = Math.min(want, Math.sqrt(limit * limit + 2 * DECEL * toEntry));
  else want = Math.min(want, limit);
  if (toBox < 0.8) want = 0;
  const err = want - v.vx;
  return {
    throttle: err > 0 ? Math.min(1, err * 0.35) : 0,
    brake: err < -0.3 ? Math.min(1, -err * 0.35) : toBox < 0.8 ? 1 : 0,
    steer,
    boost: false,
  };
}

/**
 * Drives out of a pit box, down the pit lane and back onto the circuit (the NPC cars use it;
 * the player drives out themselves). Returns null once the car is back on the circuit past
 * the end of the pit road, so the caller can hand over to the normal autopilot.
 */
export function pitExitPilot(v, { limit }) {
  const pp = projectToPitLane(v.x, v.z, true);
  if (v.zone !== "pit" && pp.s > PIT_LENGTH - 5) return null;
  const target = pitPointAt(Math.min(PIT_LENGTH, Math.max(0, pp.s) + 8 + Math.max(0, v.vx) * 0.4));
  const dx = target.x - v.x, dz = target.z - v.z;
  const fwd = dx * -Math.sin(v.yaw) + dz * -Math.cos(v.yaw);
  const left = dx * -Math.cos(v.yaw) + dz * Math.sin(v.yaw);
  const steer = Math.max(-1, Math.min(1, Math.atan2(left, fwd) * 2.4));
  const want = pp.s < PIT_EXIT_S ? limit : 70;
  const err = want - v.vx;
  return { throttle: err > 0 ? Math.min(1, err * 0.35) : 0, brake: err < -0.5 ? Math.min(1, -err * 0.3) : 0, steer, boost: false };
}

// Where the forced stop (and the NPCs' planned stops) take over: from the exit of the
// bus-stop chicane to the pit entry.
export const PIT_APPROACH_U = [projectToTrack(-300, 168).u, projectToTrack(-150, 100).u];
