import { describe, it, expect } from "vitest";
import { createDirector, stepDirector, MIN_HOLD } from "./director.js";

const car = (key, position, extra = {}) => ({ key, prog: 3 - position * 0.01, position, gapMs: position === 1 ? 0 : 3000, index: 100, ...extra });
const race = (now, sinceStart = 60) => ({ now, sinceStart, laps: 14 });
const spot = () => ({ index: 120, x: 0, y: 4, z: 0 });

describe("auto-director", () => {
  it("opens on the grid from the gantry, then the helicopter on the leader", () => {
    const d = createDirector();
    const cars = [car("a", 1), car("b", 2)];
    expect(stepDirector(d, cars, race(0, -5)).kind).toBe("gantry");
    const s = stepDirector(d, cars, race(4000, 4));
    expect(s.kind).toBe("heli");
    expect(s.key).toBe("a");
  });

  it("a battle heading into a banked corner gets the banking shot", () => {
    const d = createDirector();
    const banked = () => ({ index: 120, x: 0, y: 1, z: 0, banking: true });
    const shot = stepDirector(d, [car("a", 1), car("b", 2, { gapMs: 400 }), car("c", 3)], race(0), banked);
    expect(shot.kind).toBe("trackside");
    expect(shot.spot.banking).toBe(true);
  });

  it("goes to a close battle, showing the chaser", () => {
    const d = createDirector();
    const shot = stepDirector(d, [car("a", 1), car("b", 2, { gapMs: 400 }), car("c", 3)], race(0), spot);
    expect(shot.key).toBe("b");
    expect(shot.reason).toBe("battle");
    expect(["trackside", "chase", "tcam"]).toContain(shot.kind);
    if (shot.kind === "trackside") expect(shot.spot).toBeTruthy();
  });

  it("an overtake beats a battle elsewhere and cuts in after the minimum hold", () => {
    const d = createDirector();
    stepDirector(d, [car("a", 1), car("b", 2, { gapMs: 600 }), car("c", 3), car("e", 4)], race(0));
    // c passes e... and later a fresh overtake by e on c
    const shot = stepDirector(d, [car("a", 1), car("b", 2, { gapMs: 600 }), car("e", 3), car("c", 4)], race(MIN_HOLD + 100));
    expect(shot.key).toBe("e");
    expect(shot.reason).toBe("overtake");
  });

  it("holds a shot at least MIN_HOLD even if something bigger happens", () => {
    const d = createDirector();
    const first = stepDirector(d, [car("a", 1), car("b", 2, { gapMs: 900 }), car("c", 3), car("e", 4)], race(0));
    const again = stepDirector(d, [car("a", 1), car("b", 2, { gapMs: 900 }), car("e", 3), car("c", 4)], race(1000));
    expect(again).toBe(first);
  });

  it("pit stops go to the pit wall camera", () => {
    const d = createDirector();
    const shot = stepDirector(d, [car("a", 1), car("b", 2, { inPit: true })], race(0));
    expect(shot).toMatchObject({ key: "b", kind: "pit" });
  });

  it("never picks a car with no signal or one that's finished", () => {
    const d = createDirector();
    const shot = stepDirector(d, [car("a", 1, { lost: true }), car("b", 2, { finished: true }), car("c", 3)], race(0));
    expect(shot.key).toBe("c");
  });

  it("moves on after the longest shot, and never repeats the same car + camera back to back", () => {
    const d = createDirector();
    const cars = [car("a", 1), car("b", 2), car("c", 3)];
    let last = stepDirector(d, cars, race(0));
    for (let t = 500; t < 60000; t += 500) {
      const s = stepDirector(d, cars, race(t));
      if (s !== last) {
        expect(s.key === last.key && s.kind === last.kind).toBe(false);
        expect(t - last.cutAt).toBeGreaterThanOrEqual(MIN_HOLD);
        last = s;
      }
    }
    expect(d.history.length).toBeGreaterThan(5);
  });
});

describe("auto-director in qualifying", () => {
  const qcar = (key, position, extra = {}) => ({ key, position, best: 60000 + position * 1000, index: 100, onTrack: true, tone: null, sectorsDone: 0, closeM: Infinity, ...extra });
  const quali = (now) => ({ now, kind: "quali" });

  it("has no start: goes straight to a car on a purple lap", () => {
    const d = createDirector();
    const shot = stepDirector(d, [qcar("a", 1), qcar("b", 2, { tone: "purple", sectorsDone: 2 }), qcar("c", 3)], quali(0));
    expect(shot.key).toBe("b");
    expect(shot.reason).toBe("flying");
    expect(shot.kind).not.toBe("gantry");
  });

  it("cuts to a car that just went top after the minimum hold", () => {
    const d = createDirector();
    stepDirector(d, [qcar("a", 1), qcar("b", 2, { tone: "green" }), qcar("c", 3)], quali(0));
    const shot = stepDirector(d, [qcar("c", 1, { best: 59000 }), qcar("a", 2), qcar("b", 3, { tone: "green" })], quali(MIN_HOLD + 100));
    expect(shot.key).toBe("c");
    expect(shot.reason).toBe("pole");
  });

  it("never picks cars in the garage, done or lost", () => {
    const d = createDirector();
    const shot = stepDirector(d, [qcar("a", 1, { onTrack: false }), qcar("b", 2, { finished: true }), qcar("c", 3, { lost: true }), qcar("e", 4)], quali(0));
    expect(shot.key).toBe("e");
  });

  it("nobody on track: no shot", () => {
    const d = createDirector();
    expect(stepDirector(d, [qcar("a", 1, { onTrack: false })], quali(0))).toBe(null);
  });
});
