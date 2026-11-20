// Tyre wear: the grip curve, per-strategy rates, and real laps on the real circuit.
import { describe, it, expect } from "vitest";
import { createVehicle, stepVehicle } from "./vehicleSim.js";
import { createLapTracker, stepLapTracker } from "./lapTracker.js";
import { autopilot } from "./autopilot.js";
import {
  gripFactor,
  wearPerLap,
  pitWindows,
  compoundFor,
  createTyres,
  fitFreshTyres,
  stepTyreWear,
  axleGrip,
  rawWear,
  wearAfterLaps,
  RAW_PER_LAP,
  NOMINAL_SHARE,
  STINT_TARGET_WEAR,
} from "./tyreWear.js";
import { BARRIER_OFFSET, GRID_START, CHECKPOINTS, HALF_WIDTH, projectToTrack } from "../circuitDefinition.js";

const DT = 1 / 120;
const circuit = { barrier: BARRIER_OFFSET, project: projectToTrack };

// Autopilot from the grid for `nLaps` laps. With `tyres`, they wear as it drives and the
// grip follows; the autopilot drives the plan scaled for the grip (like the corner cue).
// fixedWear: run the whole drive on tyres held at this wear instead.
function drive({ nLaps = 2, tyres = null, fixedWear = null } = {}) {
  const s = createVehicle(GRID_START);
  const laps = createLapTracker({ totalLaps: 20 });
  const raw = [0, 0, 0, 0], step = [0, 0, 0, 0];
  const times = [], wearAtLine = [];
  let hits = 0;
  for (let i = 0; i < (nLaps * 150) / DT && times.length < nLaps; i++) {
    let grip;
    if (fixedWear != null) grip = { front: gripFactor(fixedWear), rear: gripFactor(fixedWear) };
    else if (tyres) grip = axleGrip(tyres);
    const pace = grip ? Math.sqrt(Math.min(grip.front, grip.rear)) : 1;
    stepVehicle(s, autopilot(s, { pace }), DT, circuit, undefined, { grip });
    if (s.impact > 0) hits++;
    if (tyres) stepTyreWear(tyres, s, DT);
    // Raw wear over the first flying lap (lap 2: no standing start).
    if (times.length === 1) {
      rawWear(s, DT, step);
      for (let k = 0; k < 4; k++) raw[k] += step[k];
    }
    const r = stepLapTracker(laps, {
      u: s.track.u, speed: s.vx, dt: DT, checkpoints: CHECKPOINTS, offset: s.track.absDistance, halfWidth: HALF_WIDTH,
    });
    if (r.lapCompleted) {
      times.push(laps.lastLapTime);
      if (tyres) wearAtLine.push([...tyres.wear]);
    }
  }
  return { times, raw, hits, strikes: laps.limitEvents, wearAtLine };
}

describe("tyre wear: model", () => {
  it("grip falls gently, then off a cliff past 70%", () => {
    expect(gripFactor(0)).toBe(1);
    let prev = 1;
    for (let w = 0.05; w <= 1.0001; w += 0.05) {
      const g = gripFactor(w);
      expect(g).toBeLessThan(prev);
      prev = g;
    }
    // Slope before the cliff is much gentler than after it.
    const before = gripFactor(0.3) - gripFactor(0.6);
    const after = gripFactor(0.7) - gripFactor(1.0);
    expect(after).toBeGreaterThan(before * 4);
    expect(gripFactor(1)).toBeCloseTo(0.702, 3);
  });

  it("each strategy's planned stint ends at the cliff", () => {
    const laps = 14;
    for (const stops of [1, 2]) {
      const stint = laps / (stops + 1);
      expect(wearPerLap(laps, stops) * stint).toBeCloseTo(STINT_TARGET_WEAR, 6);
    }
    expect(wearPerLap(14, 2)).toBeGreaterThan(wearPerLap(14, 1));
    expect(wearPerLap(14, 1, 0)).toBe(0);
    expect(compoundFor(1)).toBe("Hard");
    expect(compoundFor(2)).toBe("Medium");
  });

  it("pit windows sit on an even split of the race", () => {
    expect(pitWindows(14, 1)).toEqual([{ from: 6, to: 8, ideal: 7 }]);
    expect(pitWindows(14, 2)).toEqual([{ from: 4, to: 6, ideal: 5 }, { from: 8, to: 10, ideal: 9 }]);
  });

  it("a fresh set resets the wear and starts a new stint", () => {
    const t = createTyres({ laps: 14, stops: 1, stintLaps: 5 });
    expect(Math.max(...t.wear)).toBeCloseTo(5 * t.perLap, 6);
    fitFreshTyres(t);
    expect(t.wear).toEqual([0, 0, 0, 0]);
    expect(t.stint).toBe(2);
    expect(t.stintLaps).toBe(0);
  });

  it("rebuilds the wear after a reload from the laps on the set", () => {
    const w = wearAfterLaps(3, 0.1);
    expect(Math.max(...w)).toBeCloseTo(0.3, 6);
    w.forEach((x, i) => expect(x).toBeCloseTo(0.3 * NOMINAL_SHARE[i], 6));
  });
});

describe("tyre wear: on the circuit", () => {
  const cal = drive({ nLaps: 2 });

  it("calibration: the worst tyre takes RAW_PER_LAP on a clean flying lap", () => {
    const rawMax = Math.max(...cal.raw);
    const share = cal.raw.map((x) => x / rawMax);
    console.log(`raw wear per lap (worst tyre): ${rawMax.toFixed(4)}, shares: ${share.map((x) => x.toFixed(3)).join(", ")}`);
    expect(rawMax / RAW_PER_LAP).toBeGreaterThan(0.97);
    expect(rawMax / RAW_PER_LAP).toBeLessThan(1.03);
    share.forEach((x, i) => expect(Math.abs(x - NOMINAL_SHARE[i])).toBeLessThan(0.03));
  });

  it("rears wear more than fronts, and the two sides differ", () => {
    const [fl, fr, rl, rr] = cal.raw;
    expect(rl + rr).toBeGreaterThan(fl + fr);
    expect(Math.abs(fl - fr) / (fl + fr)).toBeGreaterThan(0.02);
  });

  for (const stops of [1, 2]) {
    it(`${compoundFor(stops)}s wear about the planned rate per lap`, () => {
      const tyres = createTyres({ laps: 14, stops });
      const { wearAtLine, hits, strikes } = drive({ nLaps: 3, tyres });
      // Laps 2 and 3 are flying laps.
      const perLap = Math.max(...wearAtLine[2]) - Math.max(...wearAtLine[1]);
      console.log(`${tyres.compound}: ${(perLap * 100).toFixed(1)}% per lap (target ${(tyres.perLap * 100).toFixed(1)}%)`);
      expect(perLap).toBeGreaterThan(tyres.perLap * 0.8);
      expect(perLap).toBeLessThan(tyres.perLap * 1.2);
      expect(hits).toBe(0);
      expect(strikes).toBe(0);
    });
  }

  it("worn tyres cost lap time: a little at 40%, more at the cliff", () => {
    const lap = (w) => drive({ nLaps: 2, fixedWear: w }).times[1];
    const fresh = lap(0), mid = lap(0.4), cliff = lap(0.7), dead = lap(1);
    console.log(`flying lap: fresh ${fresh.toFixed(2)}, 40% +${(mid - fresh).toFixed(2)}, 70% +${(cliff - fresh).toFixed(2)}, 100% +${(dead - fresh).toFixed(2)}`);
    expect(mid - fresh).toBeGreaterThan(0.5);
    expect(cliff - fresh).toBeGreaterThan(1.5);
    expect(cliff - fresh).toBeLessThan(4);
    expect(dead - cliff).toBeGreaterThan(2);
  });
});
