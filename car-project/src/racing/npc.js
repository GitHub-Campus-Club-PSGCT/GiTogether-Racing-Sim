// =============================================================================
// GHOST NPC CARS (Grand Prix traffic)
// =============================================================================
// A few AI cars that drive the racing line (sim/autopilot.js) at their own pace and
// make real pit stops at their own garages, like a race. They're ghosts: no collisions
// with the player or each other, and they don't affect anyone's score. They give the
// finale some company and the HUD a position ("P3/5"). Pure JS: GameScene steps them,
// the tests drive them headless.
//
// Pit stops: everything (NPCs included) freezes while the player sits in their own box
// solving, so NPC stops are just normal stops in race time: a clean one ~2.4 s, a
// fumbled one 20-40 s. Each car's strategy and stop times are fixed, so every team sees
// exactly the same traffic.
//
// Tyre wear (sim/tyreWear.js): their tyres wear like the player's, on the compound their
// strategy runs (1 stop = Hard, 2 = Medium), so they slow down over a stint and pick the pace
// back up after a stop. Simplified: they lap at a pace scaled for the grip left.

import { CIRCUIT_CURVE, GRID, START_CONFIG, projectToTrack } from "./circuitDefinition.js";
import { createVehicle, resetVehicle, stepVehicle, speedOf } from "./sim/vehicleSim.js";
import { autopilot } from "./sim/autopilot.js";
import { PLAN } from "./sim/speedPlan.js";
import {
  PIT_AWARE_TRACK,
  PIT_APPROACH_U,
  BOX_ZONE,
  pitBoxAt,
  inBoxZone,
  inLimiterZone,
  limitControls,
  pitPilot,
  pitExitPilot,
} from "./pitLane.js";
import { gripFactor, wearPerLap, NOMINAL_SHARE } from "./sim/tyreWear.js";

// The rear axle limits a worn car: its two tyres' share of the worst tyre's wear.
const REAR_SHARE = (NOMINAL_SHARE[2] + NOMINAL_SHARE[3]) / 2;

// pace = share of the speed plan; lapSec = its flying lap (measured, npc.test.js checks it).
// garage = x of the garage they pit at. stops = when (share of the race) and how long (s).
// Liveries are plain colour schemes (no real teams), in the same spirit as the garages.
export const NPC_CARS = [
  {
    id: "n1", name: "Car 2", pace: 0.72, lapSec: 87.3, garage: -8,
    livery: { base: "#eef0f2", accent: "#1d3f73", pin: "#10161f" },
    stops: [{ at: 0.5, sec: 2.4 }],
  },
  {
    id: "n2", name: "Car 3", pace: 0.64, lapSec: 97.0, garage: -32,
    livery: { base: "#1d3f73", accent: "#eef0f2", pin: "#9aa4b2" },
    stops: [{ at: 0.35, sec: 3.1 }, { at: 0.7, sec: 24 }],
  },
  {
    id: "n3", name: "Car 4", pace: 0.58, lapSec: 106.1, garage: -44,
    livery: { base: "#3a4049", accent: "#ffd23f", pin: "#eef0f2" },
    stops: [{ at: 0.55, sec: 38 }],
  },
  {
    id: "n4", name: "Car 5", pace: 0.53, lapSec: 115.5, garage: -56,
    livery: { base: "#d9dde2", accent: "#b8161d", pin: "#20262f" },
    stops: [{ at: 0.3, sec: 2.8 }, { at: 0.65, sec: 6.5 }],
  },
];

// Grid box k (0 = pole, the player's), alternating sides like the painted boxes.
export function gridSlot(k) {
  return {
    x: START_CONFIG.x - GRID.firstBox - k * GRID.spacing - 3.2,
    z: START_CONFIG.z + (k % 2 === 0 ? -GRID.offset : GRID.offset),
    yaw: START_CONFIG.yaw,
  };
}

/**
 * count: how many NPCs (up to NPC_CARS.length). raceTime (s): time already raced before a
 * page reload; the cars are then spread out where they'd be by now. totalLaps: race length
 * (their stop laps are a share of it). pitSpeedKmh: the pit lane limit. tyreWear: the wear
 * multiplier (BE config race.tyreWear; 0 = no wear, the default here).
 * Lobby finale: slots = the grid slot of each NPC (they fill the lobby's empty slots) and boxes = the x of each one's
 * pit box (its slot's box). Without them NPC i starts from grid box i + 1 and pits at its own garage.
 */
export function createNpcs(count, raceTime = 0, { totalLaps = 14, pitSpeedKmh = 80, tyreWear = 0, slots = null, boxes = null } = {}) {
  return NPC_CARS.slice(0, Math.max(0, count)).map((car, i) => {
    const npc = {
      ...car,
      slot: slots ? slots[i] : i + 1,
      box: pitBoxAt(boxes ? boxes[i] : car.garage),
      limit: pitSpeedKmh / 3.6,
      // The lap each stop is made on (the car pits at the end of that lap), at least lap 2.
      plan: car.stops.map((st) => ({ lap: Math.max(2, Math.round(st.at * totalLaps)), sec: st.sec })),
      stopIdx: 0,
      perLap: wearPerLap(totalLaps, car.stops.length, tyreWear),
      stintStart: 0, // race progress (laps) when this set of tyres went on
      phase: "track", // track -> in (pit lane) -> box (stopped) -> out -> track
      boxTimer: 0,
      // laps = -1 on the grid: crossing the line the first time starts lap 1, like the player.
      vehicle: createVehicle(gridSlot(slots ? slots[i] : i + 1)),
      laps: -1,
      lastU: null,
      prev: null,
    };
    npc.vehicle.zone = "track";
    if (raceTime > 0) placeByTime(npc, raceTime);
    npc.prev = { x: npc.vehicle.x, z: npc.vehicle.z, yaw: npc.vehicle.yaw };
    return npc;
  });
}

// Where this car would be after `raceTime` seconds at its pace: on the racing line, at plan
// speed, with the stops it would have made by then counted as done. (Approximate on purpose.)
function placeByTime(npc, raceTime) {
  const progress = raceTime / npc.lapSec;
  const laps = Math.floor(progress);
  const u = progress - laps;
  const p = CIRCUIT_CURVE.getPointAt(u);
  const t = CIRCUIT_CURVE.getTangentAt(u).normalize();
  resetVehicle(npc.vehicle, { x: p.x, z: p.z, yaw: Math.atan2(-t.x, -t.z) });
  npc.vehicle.zone = "track";
  const proj = projectToTrack(p.x, p.z);
  npc.vehicle.vx = (PLAN.envelope[proj.index] ?? 40) * npc.pace;
  npc.laps = laps;
  npc.lastU = u;
  while (npc.stopIdx < npc.plan.length && npc.plan[npc.stopIdx].lap <= laps) npc.stopIdx += 1;
  npc.stintStart = npc.stopIdx > 0 ? npc.plan[npc.stopIdx - 1].lap : 0;
}

/** Wear on this NPC's worst tyre (0..1). */
export function npcWear(npc) {
  return Math.min(1, Math.max(0, npcProgress(npc) - npc.stintStart) * npc.perLap);
}

// Pace for the grip the tyres have left (corner speed goes with the square root of grip).
function paceNow(npc) {
  if (!npc.perLap) return npc.pace;
  return npc.pace * Math.sqrt(gripFactor(npcWear(npc) * REAR_SHARE));
}

// What one NPC does this step.
function controlsFor(npc, dt) {
  const v = npc.vehicle;
  const pace = paceNow(npc);
  const planSpeed = (PLAN.envelope[Math.max(0, v.trackIndex)] ?? 60) * pace;
  const stop = npc.plan[npc.stopIdx];

  if (npc.phase === "track") {
    // On the lap of a planned stop, take the pit lane once past the bus-stop chicane.
    const u = v.track?.u ?? 0;
    if (stop && npc.laps + 1 === stop.lap && u >= PIT_APPROACH_U[0] && u <= PIT_APPROACH_U[1]) npc.phase = "in";
    else return autopilot(v, { pace });
  }
  if (npc.phase === "in") {
    if (v.zone === "pit" && inBoxZone(v.x, v.z, npc.box) && speedOf(v) < BOX_ZONE.maxSpeed) {
      resetVehicle(v, npc.box);
      v.zone = "pit";
      npc.phase = "box";
      npc.boxTimer = stop.sec;
    } else {
      return pitPilot(v, { limit: npc.limit, planSpeed, box: npc.box });
    }
  }
  if (npc.phase === "box") {
    npc.boxTimer -= dt;
    if (npc.boxTimer > 0) return { throttle: 0, brake: 1, steer: 0, boost: false };
    npc.phase = "out";
    npc.stopIdx += 1;
    npc.stintStart = npcProgress(npc); // fresh tyres
  }
  // out
  const out = pitExitPilot(v, { limit: npc.limit });
  if (out) return out;
  npc.phase = "track";
  return autopilot(v, { pace });
}

/** One fixed step for every NPC. hold = still on the grid (lights not out yet). */
export function stepNpcs(npcs, dt, { hold = false } = {}) {
  for (const npc of npcs) {
    const v = npc.vehicle;
    npc.prev.x = v.x;
    npc.prev.z = v.z;
    npc.prev.yaw = v.yaw;
    if (hold) {
      stepVehicle(v, { throttle: 0.2, brake: 0, steer: 0 }, dt, PIT_AWARE_TRACK, undefined, { hold: true });
      continue;
    }
    let c = controlsFor(npc, dt);
    if (inLimiterZone(v)) c = limitControls(c, speedOf(v), npc.limit);
    // Parked in the box: held in place like on the grid. (Holding the brake at a standstill
    // would otherwise engage reverse after a moment and roll it out of the box.)
    stepVehicle(v, c, dt, PIT_AWARE_TRACK, undefined, { hold: npc.phase === "box" });
    const u = v.track ? v.track.u : null;
    if (u != null) {
      // Counts a lap when the line is crossed forwards (same test as the lap tracker),
      // on the circuit or through the pit lane.
      if (npc.lastU != null && npc.lastU > 0.85 && u < 0.15) npc.laps += 1;
      npc.lastU = u;
    }
  }
}

/** Race progress in laps (laps done + share of the current lap). Cars still on the grid are 0. */
export function npcProgress(npc) {
  if (npc.laps < 0) return 0;
  return npc.laps + (npc.lastU ?? 0);
}

/**
 * Player position against the NPCs: 1 + how many NPCs have more race progress.
 * playerProgress = laps done + share of the current lap.
 */
export function racePosition(playerProgress, npcs) {
  let ahead = 0;
  for (const npc of npcs) if (npcProgress(npc) > playerProgress) ahead += 1;
  return { position: ahead + 1, field: npcs.length + 1 };
}

// ---- Lobby finale (session.pvp) -------------------------------------------------
// The NPC fillers take the lobby's empty grid slots and pit at those slots' boxes. They run on the shared race clock
// (seconds since the lobby's lights out), not on any one player's sim, so every screen in the lobby (and the
// projector) steps them identically from the grid and sees them in the same place.
const LOBBY_DT = 1 / 120;
const STEPS_PER_FRAME = 24;
const CATCHUP_STEPS = 1800; // a few seconds of race per frame while catching up (after a reload mid-race)
const CATCHING_UP = 240; // more than 2 s behind: hidden until caught up

/** NPC fillers for a lobby finale session (session.pvp.slots with npc: true). */
export function createLobbyNpcs(session, boxX) {
  const slots = session.pvp.slots.filter((s) => s.npc).map((s) => s.slot);
  const npcs = createNpcs(slots.length, 0, {
    totalLaps: session.laps,
    pitSpeedKmh: session.pitSpeedKmh,
    tyreWear: session.tyreWear ?? 0,
    slots,
    boxes: slots.map((k) => boxX[k]),
  });
  return { npcs, steps: 0, catchingUp: false };
}

/**
 * Steps a lobby's NPCs up to raceSec (seconds since lights out) within a per-frame budget. Returns the interpolation
 * factor between each NPC's prev and current pose for drawing at raceSec. world.catchingUp is true while far behind.
 */
export function stepLobbyNpcs(world, raceSec) {
  const target = Math.max(0, Math.floor(raceSec / LOBBY_DT));
  let budget = target - world.steps > CATCHING_UP ? CATCHUP_STEPS : STEPS_PER_FRAME;
  while (world.steps < target && budget-- > 0) {
    stepNpcs(world.npcs, LOBBY_DT);
    world.steps++;
  }
  world.catchingUp = target - world.steps > CATCHING_UP;
  return raceSec > 0 ? Math.min(1, Math.max(0, raceSec / LOBBY_DT - world.steps + 1)) : 1;
}
