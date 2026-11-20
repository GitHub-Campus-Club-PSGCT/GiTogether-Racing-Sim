// Ghost NPC cars: they lap cleanly at their pace, and the position maths works.
import { describe, it, expect } from "vitest";
import { NPC_CARS, createNpcs, stepNpcs, npcProgress, npcWear, racePosition, gridSlot } from "./npc.js";
import { autopilot } from "./sim/autopilot.js";
import { createVehicle } from "./sim/vehicleSim.js";
import { GRID_START, projectToTrack } from "./circuitDefinition.js";

const DT = 1 / 120;

describe("NPC cars", () => {
  // Drive every NPC from the grid for a few minutes; record lap completion times.
  const npcs = createNpcs(NPC_CARS.length);
  const done = npcs.map(() => []);
  let hits = 0;
  for (let i = 0; i < 260 / DT; i++) {
    const before = npcs.map((n) => n.laps);
    stepNpcs(npcs, DT);
    npcs.forEach((n, k) => {
      if (n.vehicle.impact > 0) hits++;
      if (n.laps !== before[k]) done[k].push(i * DT);
    });
  }

  it("start on the grid behind the player", () => {
    const fresh = createNpcs(4);
    for (const n of fresh) {
      expect(n.vehicle.x).toBeLessThan(GRID_START.x);
      expect(projectToTrack(n.vehicle.x, n.vehicle.z).onTrack).toBe(true);
      expect(npcProgress(n)).toBe(0);
    }
    expect(gridSlot(1).z).not.toBe(gridSlot(2).z); // alternate sides
  });

  it("lap without touching a wall, at the flying lap time in NPC_CARS", () => {
    expect(hits).toBe(0);
    npcs.forEach((n, k) => {
      // done[k][0] = crossing the line from the grid (start of lap 1), [1] = end of lap 1, [2] = end of lap 2.
      expect(done[k].length).toBeGreaterThanOrEqual(3);
      const flying = done[k][2] - done[k][1];
      expect(Math.abs(flying - n.lapSec) / n.lapSec, `${n.name} flying lap ${flying.toFixed(1)}`).toBeLessThan(0.03);
    });
  });

  it("are ordered by pace, from about 1:27 to about 1:56", () => {
    const laps = NPC_CARS.map((c) => c.lapSec);
    expect([...laps].sort((a, b) => a - b)).toEqual(laps);
    expect(laps[0]).toBeGreaterThan(85);
    expect(laps[laps.length - 1]).toBeLessThan(120);
  });

  it("after a reload they're spread out where they'd be by now", () => {
    const later = createNpcs(4, 600); // 10 minutes in
    later.forEach((n) => {
      expect(npcProgress(n)).toBeCloseTo(600 / n.lapSec, 1);
      expect(projectToTrack(n.vehicle.x, n.vehicle.z).onTrack).toBe(true);
    });
  });

  it("position counts the NPCs with more race progress", () => {
    const fake = [{ laps: 2, lastU: 0.5 }, { laps: 1, lastU: 0.9 }, { laps: -1, lastU: 0.99 }];
    expect(racePosition(2.6, fake)).toEqual({ position: 1, field: 4 });
    expect(racePosition(2.2, fake)).toEqual({ position: 2, field: 4 });
    expect(racePosition(0.1, fake)).toEqual({ position: 3, field: 4 });
  });

  it("autopilot with no options is unchanged (pace 1)", () => {
    const a = createVehicle(GRID_START);
    a.vx = 30;
    expect(autopilot(a)).toEqual(autopilot(a, { pace: 1 }));
  });
});

describe("NPC pit stops", () => {
  // 4-lap race: Car 2 (one stop at half distance) pits at the end of lap 2.
  const [npc] = createNpcs(1, 0, { totalLaps: 4 });
  const log = { phases: new Set(), boxTime: 0, hits: 0, lapEnds: [], boxAt: null };
  for (let i = 0; i < 330 / DT && npc.laps < 3; i++) {
    const before = npc.laps;
    stepNpcs([npc], DT);
    log.phases.add(npc.phase);
    if (npc.phase === "box") {
      log.boxTime += DT;
      log.boxAt ??= { x: npc.vehicle.x, z: npc.vehicle.z };
    }
    if (npc.vehicle.impact > 0) log.hits++;
    if (npc.laps !== before) log.lapEnds.push(i * DT);
  }

  it("plans the stop on the right lap", () => {
    expect(npc.plan).toEqual([{ lap: 2, sec: 2.4 }]);
  });

  it("drives the pit lane, parks at its own garage for its stop time, and rejoins", () => {
    expect([...log.phases]).toEqual(expect.arrayContaining(["track", "in", "box", "out"]));
    expect(log.boxAt.x).toBeCloseTo(NPC_CARS[0].garage, 0);
    expect(log.boxTime).toBeGreaterThan(2.3);
    expect(log.boxTime).toBeLessThan(2.6);
    expect(npc.stopIdx).toBe(1);
    expect(npc.phase).toBe("track");
    expect(log.hits).toBe(0);
  });

  it("the pit lap is slower than a flying lap, and the next lap is back to pace", () => {
    // lapEnds: [start of lap 1, end of lap 1, end of lap 2 (through the pits), end of lap 3]
    const lap2 = log.lapEnds[2] - log.lapEnds[1];
    const lap3 = log.lapEnds[3] - log.lapEnds[2];
    expect(lap2).toBeGreaterThan(NPC_CARS[0].lapSec + 8);
    expect(Math.abs(lap3 - NPC_CARS[0].lapSec) / NPC_CARS[0].lapSec).toBeLessThan(0.08);
  });

  it("every car's garage box is in the pit lane, and stops are 2.4 s to 40 s", () => {
    for (const car of NPC_CARS) {
      expect(car.garage).not.toBe(-20); // that's the player's
      for (const st of car.stops) {
        expect(st.sec).toBeGreaterThanOrEqual(2.4);
        expect(st.sec).toBeLessThanOrEqual(40);
      }
    }
  });
});

describe("all NPCs over a short race", () => {
  // 6 laps so every car makes every stop, including the slow 24 s and 38 s ones.
  const npcs = createNpcs(4, 0, { totalLaps: 6 });
  const hits = [0, 0, 0, 0];
  const parked = npcs.map(() => []);
  for (let i = 0; i < 720 / DT; i++) {
    stepNpcs(npcs, DT);
    npcs.forEach((n, k) => {
      if (n.vehicle.impact > 0) hits[k]++;
      if (n.phase === "box") parked[k].push(n.vehicle.x);
    });
  }

  it("every car makes every planned stop and stays put in its box", () => {
    npcs.forEach((n, k) => {
      expect(n.stopIdx, n.name).toBe(n.plan.length);
      expect(Math.max(...parked[k]) - Math.min(...parked[k]), n.name).toBeLessThan(0.05);
      expect(parked[k].length * DT, n.name).toBeCloseTo(n.plan.reduce((a, p) => a + p.sec, 0), 0);
    });
  });

  it("nobody touches a wall", () => {
    expect(hits).toEqual([0, 0, 0, 0]);
  });
});

describe("NPC tyre wear", () => {
  // Car 2 (one stop, Hards) over a 6-lap race with wear on: it stops on lap 3.
  const [npc] = createNpcs(1, 0, { totalLaps: 6, tyreWear: 1 });
  const lapAt = [];
  let worstBeforeStop = 0, hits = 0, wearAfterStop = null;
  for (let i = 0; i < 640 / DT && npc.laps < 6; i++) {
    const before = npc.laps;
    const phase = npc.phase;
    stepNpcs([npc], DT);
    if (npc.vehicle.impact > 0) hits++;
    if (npc.stopIdx === 0) worstBeforeStop = Math.max(worstBeforeStop, npcWear(npc));
    if (phase === "box" && npc.phase === "out") wearAfterStop = npcWear(npc);
    if (npc.laps !== before) lapAt.push(i * DT);
  }
  const lapTimes = lapAt.slice(1).map((t, k) => t - lapAt[k]);

  it("wears through a stint and gets fresh tyres at the stop", () => {
    expect(worstBeforeStop).toBeGreaterThan(0.5);
    expect(wearAfterStop).toBeCloseTo(0, 6);
    expect(hits).toBe(0);
  });

  it("slows down on worn tyres and picks the pace back up after the stop", () => {
    // lapTimes[k] = lap k + 1. The stop is on lap 3 and the pit exit runs into lap 4 (the box
    // is just before the line), so compare lap 2 (second lap on the first set) with lap 5
    // (second lap on the new set), and lap 5 with lap 6 (one more lap of wear).
    console.log(`Car 2 with wear: ${lapTimes.map((t) => t.toFixed(1)).join(", ")}`);
    expect(Math.abs(lapTimes[4] - lapTimes[1])).toBeLessThan(0.5);
    expect(lapTimes[5]).toBeGreaterThan(lapTimes[4]);
  });

  it("is off unless asked for", () => {
    const [plain] = createNpcs(1, 0, { totalLaps: 6 });
    expect(plain.perLap).toBe(0);
  });
});
