// Lap tracker resume after a reload: the abandoned part of a lap is kept, and an in-lap resumed in the
// pit box ends at the line on the way out.
import { describe, it, expect } from "vitest";
import { createLapTracker, stepLapTracker } from "./lapTracker.js";
import { CHECKPOINTS } from "../circuitDefinition.js";

const DT = 0.05;
// Drive along u from `from` to `to` (wrapping past 1) at a steady pace; returns the steps' results.
function drive(t, from, to, seconds) {
  const span = (to - from + 1) % 1 || 1;
  const steps = Math.round(seconds / DT);
  const out = [];
  for (let i = 1; i <= steps; i++) {
    const u = (from + (span * i) / steps) % 1;
    out.push(stepLapTracker(t, { u, speed: 40, dt: DT, checkpoints: CHECKPOINTS }));
  }
  return out;
}

describe("lap tracker resume", () => {
  it("keeps the time already driven on a lap abandoned by a reload", () => {
    const t = createLapTracker({ totalLaps: 5, resume: { lapTimes: [72], lapValid: [true], partialLapSec: 30 } });
    expect(t.lap).toBe(2);
    expect(t.currentLapTime).toBeCloseTo(30, 6);
    // Standing restart from the grid (just before the line), then a full lap.
    drive(t, 0.97, 0.02, 2);
    const res = drive(t, 0.02, 0.02, 70);
    expect(res.some((r) => r.lapCompleted)).toBe(true);
    expect(t.lapTimes[1]).toBeGreaterThan(30 + 70 - 1);
  });

  it("an in-lap resumed in the pit box ends at the line on the way out", () => {
    const t = createLapTracker({ totalLaps: 5, resume: { lapTimes: [72], lapValid: [true], partialLapSec: 64, inBox: true } });
    // Out of the box (just before the line) and across it.
    const res = drive(t, 0.985, 0.02, 4);
    expect(res.some((r) => r.lapCompleted)).toBe(true);
    expect(t.lapTimes).toHaveLength(2);
    expect(t.lapTimes[1]).toBeGreaterThan(64);
    expect(t.lapTimes[1]).toBeLessThan(64 + 5);
  });

  it("without the saved time (another computer) the box resume restarts the lap as before", () => {
    const t = createLapTracker({ totalLaps: 5, resume: { lapTimes: [72], lapValid: [true], inBox: true } });
    const res = drive(t, 0.985, 0.02, 4);
    expect(res.some((r) => r.lapCompleted)).toBe(false);
    expect(t.lapTimes).toHaveLength(1);
  });
});
