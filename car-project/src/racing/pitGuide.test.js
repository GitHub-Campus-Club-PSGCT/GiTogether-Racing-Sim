// The blue pit guide: a drivable path from the chicane exit into the pit entry.
import { describe, it, expect } from "vitest";
import { pitGuidePath, pitGuideProgress, hiddenByPitGuide, wantPitGuide } from "./pitGuide.js";
import { projectToTrack, BARRIER_OFFSET, SAMPLE_COUNT } from "./circuitDefinition.js";
import { projectToPitLane, PIT_ENTRY_S, PIT_X, PIT_Z } from "./pitLane.js";

const path = pitGuidePath(80);

describe("pit guide", () => {
  it("runs from the circuit into the pit road, ending just past the entry line", () => {
    console.log(
      `pit guide: ${path.length.toFixed(0)} m, pit road from ${path.entryAlong.toFixed(0)} m, line at ${path.lineAlong.toFixed(0)} m, ` +
        `lift ${path.liftFrom.toFixed(0)} m, brake ${path.brakeFrom.toFixed(0)} m`,
    );
    expect(path.count).toBeGreaterThan(100);
    expect(path.length).toBeGreaterThan(path.lineAlong);
    expect(path.length - path.lineAlong).toBeLessThan(20);
    // Smooth: no jumps between points.
    for (let k = 1; k < path.count; k++) {
      expect(Math.hypot(path.x[k] - path.x[k - 1], path.z[k] - path.z[k - 1])).toBeLessThan(3);
    }
  });

  it("stays on the drivable road the whole way", () => {
    for (let k = 0; k < path.count; k++) {
      const onCircuit = projectToTrack(path.x[k], path.z[k]).absDistance < BARRIER_OFFSET - 1;
      const pp = projectToPitLane(path.x[k], path.z[k]);
      const onPitRoad = Boolean(pp && pp.inside);
      expect(onCircuit || onPitRoad, `point ${k}`).toBe(true);
    }
  });

  it("brakes before the entry line, with a yellow lead-in", () => {
    expect(path.brakeFrom).toBeLessThan(path.lineAlong);
    expect(path.liftFrom).toBeLessThan(path.brakeFrom);
  });

  it("places the car along it, on the circuit and in the pit lane", () => {
    const trackCar = { x: path.x[20], z: path.z[20], zone: "track", trackIndex: (path.startIdx + 20) % SAMPLE_COUNT };
    expect(pitGuideProgress(path, trackCar)).toBeCloseTo(path.along[20], 0);
    const lineS = PIT_ENTRY_S;
    const pitCar = { x: PIT_X[Math.round(lineS)], z: PIT_Z[Math.round(lineS)], zone: "pit", trackIndex: 0 };
    expect(Math.abs(pitGuideProgress(path, pitCar) - path.lineAlong)).toBeLessThan(2);
    // Before the start: negative, then nothing far away.
    const before = { zone: "track", trackIndex: (path.startIdx - 50 + SAMPLE_COUNT) % SAMPLE_COUNT };
    expect(pitGuideProgress(path, before)).toBeLessThan(0);
    const far = { zone: "track", trackIndex: (path.startIdx + Math.round(SAMPLE_COUNT / 2)) % SAMPLE_COUNT };
    expect(pitGuideProgress(path, far)).toBeNull();
  });

  it("hides the racing line from where it leaves it to the pit exit", () => {
    expect(hiddenByPitGuide(path, path.hideFrom)).toBe(true);
    expect(hiddenByPitGuide(path, path.startIdx)).toBe(false);
    expect(hiddenByPitGuide(path, (path.hideTo + 40) % SAMPLE_COUNT)).toBe(false);
  });

  it("only shows when a stop makes sense", () => {
    const base = { mode: "grandprix", owed: 1, boxArmed: true, inWindow: false, tyreCall: false, warn: false };
    expect(wantPitGuide(base)).toBe(false);
    expect(wantPitGuide({ ...base, inWindow: true })).toBe(true);
    expect(wantPitGuide({ ...base, tyreCall: true })).toBe(true);
    expect(wantPitGuide({ ...base, warn: true })).toBe(true);
    expect(wantPitGuide({ ...base, inWindow: true, owed: 0 })).toBe(false);
    expect(wantPitGuide({ ...base, inWindow: true, mode: "qualifying" })).toBe(false);
  });
});
