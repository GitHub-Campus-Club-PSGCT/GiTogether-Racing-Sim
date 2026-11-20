// Pit lane: geometry, walls, the limiter, the box and a full lap through the pit lane.
import { describe, it, expect } from "vitest";
import {
  PIT_LENGTH,
  PIT_WALL,
  PIT_BOX,
  PIT_ENTRY_S,
  PIT_EXIT_S,
  PIT_BARRIER_GAP,
  PIT_AWARE_TRACK,
  projectToPitLane,
  pitPointAt,
  wallContact,
  inBoxZone,
  inLimiterZone,
  limitControls,
  pitPilot,
  BOX_ZONE,
  PIT_BOXES,
} from "./pitLane.js";
import { projectToTrack, CHECKPOINTS, HALF_WIDTH, BARRIER_OFFSET } from "./circuitDefinition.js";
import { createVehicle, stepVehicle, speedOf } from "./sim/vehicleSim.js";
import { createLapTracker, stepLapTracker } from "./sim/lapTracker.js";
import { autopilot } from "./sim/autopilot.js";
import { PLAN } from "./sim/speedPlan.js";

const DT = 1 / 120;
const LIMIT = 80 / 3.6;

describe("pit lane geometry", () => {
  it("runs from the last corner to before turn 1, a few hundred metres long", () => {
    expect(PIT_LENGTH).toBeGreaterThan(330);
    expect(PIT_LENGTH).toBeLessThan(400);
    expect(pitPointAt(0).x).toBeCloseTo(-150, 0);
    expect(pitPointAt(PIT_LENGTH).x).toBeCloseTo(205, 0);
  });

  it("the ends sit on the circuit's asphalt, the middle is behind the pit wall", () => {
    expect(projectToTrack(pitPointAt(0).x, pitPointAt(0).z).onTrack).toBe(true);
    expect(projectToTrack(pitPointAt(PIT_LENGTH).x, pitPointAt(PIT_LENGTH).z).onTrack).toBe(true);
    const mid = pitPointAt(PIT_BOX.s);
    expect(projectToTrack(mid.x, mid.z).absDistance).toBeGreaterThan(BARRIER_OFFSET);
  });

  it("has a pit wall along the garages and open entry / exit roads", () => {
    expect(PIT_WALL.start).toBeGreaterThan(40);
    expect(PIT_WALL.end).toBeLessThan(PIT_LENGTH - 40);
    // The barrier only opens near the pit entry and exit.
    const gaps = PIT_BARRIER_GAP.reduce((a, b) => a + b, 0);
    expect(gaps).toBeGreaterThan(40);
    expect(gaps).toBeLessThan(200);
  });

  it("the box is in the pit lane, before the start line, between entry and exit lines", () => {
    const pp = projectToPitLane(PIT_BOX.x, PIT_BOX.z);
    expect(pp.inside).toBe(true);
    expect(PIT_BOX.x).toBeLessThan(0);
    expect(PIT_BOX.s).toBeGreaterThan(PIT_ENTRY_S);
    expect(PIT_BOX.s).toBeLessThan(PIT_EXIT_S);
    expect(inBoxZone(PIT_BOX.x, PIT_BOX.z)).toBe(true);
    expect(inBoxZone(PIT_BOX.x + 30, PIT_BOX.z)).toBe(false);
  });
});

describe("walls", () => {
  const probe = (x, z, zone) => wallContact(x, z, projectToTrack(x, z), zone);

  it("the pit wall pushes a car on the circuit back onto the circuit", () => {
    const c = probe(20, 87.6, "track");
    expect(c).not.toBeNull();
    expect(c.nz).toBeGreaterThan(0.9); // towards +Z, the circuit
  });

  it("the same wall pushes a car in the pit lane back into the pit lane", () => {
    const c = probe(20, 87.6, "pit");
    expect(c).not.toBeNull();
    expect(c.nz).toBeLessThan(-0.9); // towards -Z, the pit lane
  });

  it("no wall between the circuit and the pit road at the entry", () => {
    // A point on the entry road outside the circuit's corridor.
    const p = pitPointAt(70);
    expect(projectToTrack(p.x, p.z).absDistance).toBeGreaterThan(BARRIER_OFFSET);
    expect(probe(p.x, p.z, "track")).toBeNull();
    expect(probe(p.x, p.z, "pit")).toBeNull();
  });

  it("outside both corridors there is a wall", () => {
    expect(probe(-80, 70, "track")).not.toBeNull();
    expect(probe(-80, 70, "pit")).not.toBeNull();
  });

  it("far from the pit lane, the circuit barrier works as before", () => {
    const p = projectToTrack(-400, 600);
    expect(wallContact(-400, 600, p, "track")).toEqual(
      p.absDistance > BARRIER_OFFSET ? expect.objectContaining({ pen: p.absDistance - BARRIER_OFFSET }) : null,
    );
  });
});

describe("limiter", () => {
  it("cuts throttle and brakes above the limit", () => {
    const c = limitControls({ throttle: 1, brake: 0, steer: 0, boost: true }, LIMIT + 10, LIMIT);
    expect(c.throttle).toBe(0);
    expect(c.brake).toBeGreaterThan(0.5);
    expect(c.boost).toBe(false);
  });
  it("leaves the driver alone well below the limit", () => {
    const c = limitControls({ throttle: 1, brake: 0, steer: 0.2, boost: false }, LIMIT - 5, LIMIT);
    expect(c.throttle).toBe(1);
    expect(c.steer).toBe(0.2);
  });
});

// Drive with the pit pilot from the bus-stop chicane exit into the box, then out
// along the pit lane and back onto the circuit, counting the lap at the line.
function pitStopRun(box = PIT_BOX) {
  const start = projectToTrack(-300, 168);
  const s = createVehicle({ x: start.centerPoint.x, z: start.centerPoint.z, yaw: Math.atan2(-start.tangent.x, -start.tangent.z) });
  s.vx = 40;
  s.zone = "track";
  const laps = createLapTracker({ totalLaps: 5 });
  // Pretend lap 1 is nearly done: every checkpoint passed, coming up to the line.
  laps.onGrid = false;
  for (const cp of CHECKPOINTS) laps.checkpointsPassed.add(cp.id);
  laps.currentLapTime = 80;
  laps.lastU = start.u;

  const log = { maxPitSpeed: 0, hits: 0, strikes: 0, stopped: null, lapDone: false, zones: new Set() };
  const step = (controls) => {
    let c = controls;
    if (inLimiterZone(s)) {
      c = limitControls(c, speedOf(s), LIMIT);
      log.maxPitSpeed = Math.max(log.maxPitSpeed, speedOf(s));
    }
    stepVehicle(s, c, DT, PIT_AWARE_TRACK);
    log.zones.add(s.zone);
    if (s.impact > 0) log.hits++;
    const r = stepLapTracker(laps, {
      u: s.track.u,
      speed: speedOf(s),
      dt: DT,
      checkpoints: CHECKPOINTS,
      offset: s.zone === "pit" || s.pit ? 0 : s.track.absDistance,
      halfWidth: HALF_WIDTH,
    });
    if (r.lapCompleted) log.lapDone = true;
    log.strikes = laps.limitEvents;
  };

  // In: pit pilot until parked in the box.
  for (let i = 0; i < 60 / DT; i++) {
    step(pitPilot(s, { limit: LIMIT, planSpeed: PLAN.envelope[Math.max(0, s.trackIndex)], box }));
    if (s.zone === "pit" && inBoxZone(s.x, s.z, box) && speedOf(s) < BOX_ZONE.maxSpeed) {
      log.stopped = { x: s.x, z: s.z, yaw: s.yaw };
      break;
    }
  }
  // Out: follow the pit lane to its end, then the circuit's racing line.
  for (let i = 0; i < 40 / DT && !log.lapDone; i++) {
    const pp = projectToPitLane(s.x, s.z, true);
    if (s.zone === "pit" || pp.s < projectToPitLane(205, 96.5, true).s - 5) {
      const target = pitPointAt(pp.s + 8 + Math.max(0, s.vx) * 0.4);
      const dx = target.x - s.x, dz = target.z - s.z;
      const fwd = dx * -Math.sin(s.yaw) + dz * -Math.cos(s.yaw);
      const left = dx * -Math.cos(s.yaw) + dz * Math.sin(s.yaw);
      step({ throttle: 1, brake: 0, steer: Math.max(-1, Math.min(1, Math.atan2(left, fwd) * 2.4)) });
    } else {
      step(autopilot(s));
    }
  }
  return { s, log, laps };
}

describe("a lap through the pit lane", () => {
  const { log, laps } = pitStopRun();

  it("the pit pilot parks the car in the box", () => {
    expect(log.stopped).not.toBeNull();
    expect(log.zones.has("pit")).toBe(true);
  });

  it("drives into the box straight, square to it and on its line (like an F1 stop)", () => {
    const yawErr = Math.abs(Math.atan2(Math.sin(log.stopped.yaw - PIT_BOX.yaw), Math.cos(log.stopped.yaw - PIT_BOX.yaw)));
    console.log(`box arrival: ${(yawErr * 180 / Math.PI).toFixed(2)} deg off square, ${Math.abs(log.stopped.z - PIT_BOX.z).toFixed(2)} m off the line, ${Math.abs(log.stopped.x - PIT_BOX.x).toFixed(2)} m from the mark`);
    expect(yawErr).toBeLessThan((2 * Math.PI) / 180);
    expect(Math.abs(log.stopped.z - PIT_BOX.z)).toBeLessThan(0.25);
  });

  it("the limiter holds the pit speed", () => {
    expect(log.maxPitSpeed).toBeLessThan(LIMIT + 3);
  });

  it("no walls, no track-limit strikes, and the lap counts at the line", () => {
    expect(log.hits).toBe(0);
    expect(log.strikes).toBe(0);
    expect(log.lapDone).toBe(true);
    expect(laps.lap).toBe(2);
  });
});

describe("a normal racing lap", () => {
  it("never touches the pit lane or its walls", async () => {
    const { GRID_START } = await import("./circuitDefinition.js");
    const s = createVehicle(GRID_START);
    s.zone = "track";
    const laps = createLapTracker();
    let hits = 0, pitTime = 0, done = false;
    for (let i = 0; i < 300 / DT && !done; i++) {
      stepVehicle(s, autopilot(s), DT, PIT_AWARE_TRACK);
      if (s.impact > 0) hits++;
      if (s.zone === "pit") pitTime += DT;
      const r = stepLapTracker(laps, { u: s.track.u, speed: s.vx, dt: DT, checkpoints: CHECKPOINTS, offset: s.track.absDistance, halfWidth: HALF_WIDTH });
      done = r.lapCompleted;
    }
    expect(done).toBe(true);
    expect(hits).toBe(0);
    expect(pitTime).toBe(0);
    expect(laps.limitEvents).toBe(0);
  });
});

// The lobby finale: one box per grid slot, all before the start line, every one reachable the same way.
describe.each(PIT_BOXES.map((box, slot) => [slot, box]))("grid slot %i's box", (slot, box) => {
  const { log } = pitStopRun(box);

  it("sits before the start line, in front of its own garage", () => {
    expect(box.x + BOX_ZONE.after).toBeLessThan(-1);
    for (const other of PIT_BOXES) if (other !== box) expect(Math.abs(other.x - box.x)).toBeGreaterThanOrEqual(12);
  });

  it("the pit pilot parks the car in it, square and on its line, without touching a wall", () => {
    expect(log.stopped).not.toBeNull();
    expect(Math.abs(log.stopped.z - box.z)).toBeLessThan(0.3);
    expect(Math.abs(log.stopped.x - box.x)).toBeLessThan(BOX_ZONE.before);
    expect(log.hits).toBe(0);
    expect(log.maxPitSpeed).toBeLessThan(LIMIT + 3);
  });

  it("the car drives out and the lap counts at the line", () => {
    expect(log.lapDone).toBe(true);
  });
});
