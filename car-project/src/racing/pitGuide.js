// =============================================================================
// PIT GUIDE (Grand Prix): the blue path into the pit lane
// =============================================================================
// When a stop makes sense (in the pit window, tyres going off, or "Box, box"), a blue
// chevron strip leads off the racing line into the pit entry, the way the racing-line
// assist shows the way through a corner. It starts at the exit of the bus-stop chicane,
// moves across from the racing line to the left edge where the pit road peels off, and
// runs down the pit road to the pit entry line. Past that line the car drives itself to
// the box (GameScene), so the guide ends there.
//
// Like the racing line, it turns yellow then red where you need to brake: here for the
// pit speed limit at the entry line. Pure JS: PitGuide.jsx draws it, GameScene places
// the car on it, the tests check it.

import {
  CIRCUIT_CURVE,
  LINE_POINTS,
  SAMPLE_COUNT,
  SAMPLE_SPACING,
  projectToTrack,
} from "./circuitDefinition.js";
import { PIT_X, PIT_Z, PIT_SAMPLES, PIT_SPACING, PIT_ENTRY_S, PIT_APPROACH_U, projectToPitLane } from "./pitLane.js";
import { PLAN, brakingDecel } from "./sim/speedPlan.js";

const N = SAMPLE_COUNT;
const wrap = (i) => ((i % N) + N) % N;
const smoothstep = (a, b, x) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

// Metres over which the strip moves from the racing line to the pit road, before the entry.
const BLEND = 110;
// Share of the speed plan's braking used for the red section: a little gentler than the
// racing line's, so the red starts in good time.
const BRAKE_SHARE = 0.8;
// The guide runs this far past the entry line, then fades out.
const PAST_LINE = 12;
// Height above the road surface.
const LIFT = 0.04;

function build(limitMs) {
  const startIdx = wrap(Math.round(PIT_APPROACH_U[0] * N));
  const entryIdx = projectToTrack(PIT_X[0], PIT_Z[0]).index;
  const trackCount = wrap(entryIdx - startIdx); // track samples from the chicane exit to the pit road
  const blendSamples = Math.min(trackCount, Math.round(BLEND / SAMPLE_SPACING));

  const xs = [], zs = [], ys = [], trackIdx = [];
  // Lateral offset (left of the centreline) of the pit road's first point.
  const entryProj = projectToTrack(PIT_X[0], PIT_Z[0], entryIdx);
  const entryLat = entryProj.distance;
  for (let k = 0; k <= trackCount; k++) {
    const i = wrap(startIdx + k);
    const u = i / N;
    const c = CIRCUIT_CURVE.getPointAt(u);
    const t = CIRCUIT_CURVE.getTangentAt(u).normalize();
    const nx = t.z, nz = -t.x; // left normal
    // Racing line as a lateral offset from the centre.
    const lx = LINE_POINTS[i * 2], lz = LINE_POINTS[i * 2 + 1];
    const lineLat = (lx - c.x) * nx + (lz - c.z) * nz;
    const b = smoothstep(trackCount - blendSamples, trackCount, k);
    const lat = lineLat + (entryLat - lineLat) * b;
    const x = c.x + nx * lat, z = c.z + nz * lat;
    xs.push(x);
    zs.push(z);
    ys.push(projectToTrack(x, z, i).height + LIFT);
    trackIdx.push(i);
  }
  // Down the pit road to just past the entry line (flat: the pit road sits at road level).
  const pitFrom = xs.length;
  const pitTo = Math.min(PIT_SAMPLES - 1, Math.round((PIT_ENTRY_S + PAST_LINE) / PIT_SPACING));
  for (let j = 1; j <= pitTo; j++) {
    xs.push(PIT_X[j]);
    zs.push(PIT_Z[j]);
    ys.push(0.018 + LIFT);
    trackIdx.push(-1);
  }

  const count = xs.length;
  const along = new Float32Array(count);
  for (let k = 1; k < count; k++) along[k] = along[k - 1] + Math.hypot(xs[k] - xs[k - 1], zs[k] - zs[k - 1]);
  const entryAlong = along[pitFrom - 1];
  const lineAlong = entryAlong + PIT_ENTRY_S;

  // Brake point. Backwards from the entry line: the fastest you can be at each point and
  // still be down to the limit at the line (the speed plan's braking model). Forwards: the
  // first point where the plan's speed (how fast you'd be going) is above that.
  const lineK = along.findIndex((a) => a >= lineAlong);
  const canBe = new Float32Array(count).fill(Infinity);
  canBe[lineK] = limitMs;
  const entryIdxForPit = trackIdx[pitFrom - 1];
  for (let k = lineK - 1; k >= 0; k--) {
    const v = canBe[k + 1];
    const i = trackIdx[k] >= 0 ? trackIdx[k] : entryIdxForPit;
    canBe[k] = Math.sqrt(v * v + 2 * (along[k + 1] - along[k]) * brakingDecel(v, i) * BRAKE_SHARE);
  }
  let brakeFrom = lineAlong;
  let planV = 0;
  for (let k = 0; k <= lineK; k++) {
    if (trackIdx[k] >= 0) planV = PLAN.speed[trackIdx[k]]; // on the pit road: carries the last speed
    if (planV > canBe[k]) {
      brakeFrom = along[k];
      break;
    }
  }
  // A short "get ready" stretch before it (as the racing line's yellow).
  const liftFrom = Math.max(0, brakeFrom - 30);

  return {
    x: Float32Array.from(xs),
    z: Float32Array.from(zs),
    y: Float32Array.from(ys),
    along,
    count,
    length: along[count - 1],
    startIdx,
    trackCount,
    pitFrom,
    entryAlong,
    lineAlong,
    liftFrom,
    brakeFrom,
    // Circuit samples where the racing-line assist hides while the pit guide is up: from where
    // the guide leaves the line to where the pit exit rejoins the track.
    hideFrom: wrap(startIdx + trackCount - blendSamples),
    hideTo: projectToTrack(PIT_X[PIT_SAMPLES - 1], PIT_Z[PIT_SAMPLES - 1]).index,
  };
}

const cache = new Map();
/** The guide path for a pit speed limit (km/h). */
export function pitGuidePath(limitKmh = 80) {
  let path = cache.get(limitKmh);
  if (!path) {
    path = build(limitKmh / 3.6);
    cache.set(limitKmh, path);
  }
  return path;
}

// How far before the guide's start the car may be and still see it ahead (metres).
const LOOK_AHEAD = 260;

/**
 * Where the car is along the guide (metres; negative = still before its start), or null
 * when it's nowhere near it. vehicle: { x, z, zone, trackIndex }.
 */
export function pitGuideProgress(path, vehicle) {
  if (vehicle.zone === "pit") {
    const pp = projectToPitLane(vehicle.x, vehicle.z, true);
    return pp.s <= PIT_ENTRY_S + 40 ? path.entryAlong + pp.s : null;
  }
  const idx = vehicle.trackIndex;
  if (idx == null || idx < 0) return null;
  const k = wrap(idx - path.startIdx);
  if (k <= path.trackCount) return path.along[k];
  const before = wrap(path.startIdx - idx) * SAMPLE_SPACING;
  return before <= LOOK_AHEAD ? -before : null;
}

/** True for circuit samples the racing line hides while the pit guide shows. */
export function hiddenByPitGuide(path, i) {
  return wrap(i - path.hideFrom) <= wrap(path.hideTo - path.hideFrom);
}

/**
 * Should the guide show? Grand Prix only, a stop owed, the box not just used, and a reason
 * to stop now: inside the strategy's pit window, tyres going off, or the "Box, box" call.
 */
export function wantPitGuide({ mode, owed, boxArmed, inWindow, tyreCall, warn }) {
  return mode === "grandprix" && owed > 0 && boxArmed && (inWindow || tyreCall || warn);
}
