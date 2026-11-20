import { describe, it, expect } from "vitest";
import { createRemoteCars, pushSnap, sampleCar, presentCar, renderDelay, INTERP_MS, FLAG } from "./remoteCars.js";
import { liveOrder, noteMarks, MARKS_PER_LAP } from "./liveOrder.js";
import { CIRCUIT_CURVE, SAMPLE_COUNT, projectToTrack } from "./circuitDefinition.js";

// One relayed snapshot with car slot 1. Heading -PI/2 = driving toward +x.
const snap = (st, car) => ({ st, cars: [{ s: 1, x: 0, z: 0, h: -Math.PI / 2, v: 50, st: 0, l: 1, p: 0, f: 0, a: 0, ...car }] });
// A car's own update, taken at t (sender's server clock), relayed `age` ms later.
const pose = (t, car, age = 20) => snap(t + age, { t, a: age, ...car });

describe("remote cars: the projector view (sampleCar)", () => {
  it("draws a car between two updates, renderDelay in the past", () => {
    const store = createRemoteCars();
    pushSnap(store, pose(1000, { x: 0, v: 80 }));
    pushSnap(store, pose(1050, { x: 4, v: 80 }));
    const d = renderDelay(store, 1);
    expect(d).toBeGreaterThanOrEqual(70);
    expect(d).toBeLessThanOrEqual(150);
    expect(sampleCar(store, 1, 1025 + d).x).toBeCloseTo(2, 5);
  });

  it("times the car by when the pose was taken, not when it arrived", () => {
    const store = createRemoteCars();
    pushSnap(store, pose(1000, { x: 0, v: 80 }, 10));
    pushSnap(store, pose(1050, { x: 4, v: 80 }, 70)); // a slow relay: still placed at 1050
    expect(sampleCar(store, 1, 1025 + renderDelay(store, 1)).x).toBeCloseTo(2, 5);
  });

  it("older senders (no taken-at time) are timed by the relay's age", () => {
    const store = createRemoteCars();
    pushSnap(store, snap(1000, { x: 0, v: 80, a: 0 }));
    pushSnap(store, snap(1100, { x: 4, v: 80, a: 50 })); // really at t = 1050
    expect(sampleCar(store, 1, 1025 + renderDelay(store, 1)).x).toBeCloseTo(2, 5);
  });

  it("follows a curve through the updates, with no kink at each one", () => {
    const store = createRemoteCars();
    const v = 50, w = 0.5;
    let x = 0, z = 0, h = -Math.PI / 2;
    for (let t = 1000; t <= 1300; t += 50) {
      pushSnap(store, pose(t, { x, z, h, v, r: w }));
      for (let i = 0; i < 50; i++) { x -= Math.sin(h) * v / 1000; z -= Math.cos(h) * v / 1000; h += w / 1000; }
    }
    const d = renderDelay(store, 1);
    const speeds = [];
    let prev = sampleCar(store, 1, 1050 + d);
    for (let t = 1060; t <= 1250; t += 10) {
      const p = sampleCar(store, 1, t + d);
      speeds.push(Math.hypot(p.x - prev.x, p.z - prev.z) / 0.01);
      prev = p;
    }
    for (const s of speeds) expect(Math.abs(s - v)).toBeLessThan(1);
  });

  it("carries a late car on for a while, then holds", () => {
    const store = createRemoteCars();
    pushSnap(store, pose(1000, { x: 0, v: 40, r: 0, ax: 0 }));
    const d = renderDelay(store, 1);
    expect(sampleCar(store, 1, 1100 + d).x).toBeCloseTo(4, 1);
    expect(sampleCar(store, 1, 9000).x).toBeCloseTo(40 * 0.45, 1); // stops guessing after 450 ms
  });

  it("a car parked in the box doesn't creep forward", () => {
    const store = createRemoteCars();
    pushSnap(store, pose(1000, { x: 3, v: 0.4, f: FLAG.inBox }));
    expect(sampleCar(store, 1, 2000).x).toBe(3);
  });

  it("waits longer when the updates are jittery", () => {
    const calm = createRemoteCars();
    const rough = createRemoteCars();
    for (let i = 0; i < 200; i++) {
      pushSnap(calm, pose(1000 + i * 50, { x: i * 2.5 }, 15));
      pushSnap(rough, pose(1000 + i * 50, { x: i * 2.5 }, i % 3 ? 10 : 90));
    }
    expect(renderDelay(rough, 1)).toBeGreaterThan(renderDelay(calm, 1) + 15);
    expect(renderDelay(createRemoteCars(), 1)).toBe(INTERP_MS);
  });

  it("an unknown car is null", () => {
    expect(sampleCar(createRemoteCars(), 3, 0)).toBeNull();
    expect(presentCar(createRemoteCars(), 3, 0)).toBeNull();
  });
});

describe("remote cars: present-time prediction (players' screens)", () => {
  it("on a straight, the car is drawn where it is now, not where it was", () => {
    const store = createRemoteCars();
    pushSnap(store, pose(1000, { x: 0, v: 80 }));
    pushSnap(store, pose(1050, { x: 4, v: 80, r: 0, ax: 0 }));
    expect(presentCar(store, 1, 1150).x).toBeCloseTo(12, 1); // 100 ms after the last update: 8 m further on
  });

  it("through a corner it follows the arc, using the car's own yaw rate", () => {
    const store = createRemoteCars();
    const v = 50, w = 0.5;
    let x = 0, z = 0, h = -Math.PI / 2;
    const step = (ms) => { for (let i = 0; i < ms; i++) { x -= Math.sin(h) * v / 1000; z -= Math.cos(h) * v / 1000; h += w / 1000; } };
    pushSnap(store, pose(1000, { x, z, h, v, r: w, ax: 0 }));
    step(50);
    pushSnap(store, pose(1050, { x, z, h, v, r: w, ax: 0 }));
    presentCar(store, 1, 1060);
    step(100);
    const p = presentCar(store, 1, 1150);
    expect(Math.hypot(p.x - x, p.z - z)).toBeLessThan(0.15);
  });

  it("two updates arriving together don't make an old-format car spin", () => {
    // Before: the turn rate came from the last two updates by arrival time; a burst (5 ms apart) multiplied it 10x.
    const store = createRemoteCars();
    const v = 50, w = 0.4;
    let x = 0, z = 0, h = -Math.PI / 2;
    const arrive = [1000, 1050, 1100, 1150, 1205, 1210]; // the last two land together after a hitch
    for (let i = 0; i < arrive.length; i++) {
      pushSnap(store, snap(arrive[i], { x, z, h, v, a: 0 }));
      for (let k = 0; k < 50; k++) { x -= Math.sin(h) * v / 1000; z -= Math.cos(h) * v / 1000; h += w / 1000; }
    }
    const p = presentCar(store, 1, 1220);
    expect(Math.abs(p.r)).toBeLessThan(1.2);
  });

  it("the heading is wrapped (a car on lap 10 doesn't face the wrong way)", () => {
    const store = createRemoteCars();
    pushSnap(store, pose(1000, { x: 0, v: 50, h: -Math.PI / 2 + 20 * Math.PI, r: 0, ax: 0 }));
    const p = presentCar(store, 1, 1100);
    expect(p.h).toBeCloseTo(-Math.PI / 2, 6);
    expect(p.x).toBeCloseTo(5, 3);
  });

  it("a new update that disagrees is glided in: no jump, no stall, done after the blend", () => {
    const store = createRemoteCars();
    pushSnap(store, pose(1000, { x: 0, v: 50, r: 0, ax: 0 }));
    pushSnap(store, pose(1050, { x: 2.5, v: 50, r: 0, ax: 0 }));
    const frames = [];
    for (let t = 1067; t < 1100; t += 16.7) frames.push(presentCar(store, 1, t).x);
    pushSnap(store, pose(1100, { x: 4.5, v: 50, r: 0, ax: 0 })); // really 0.5 m short of the guess
    for (let t = 1100.4; t < 1200; t += 16.7) frames.push(presentCar(store, 1, t).x);
    // Every frame still moves forward at about the car's speed: the old code froze for a frame on each update.
    for (let i = 1; i < frames.length; i++) {
      const speed = (frames[i] - frames[i - 1]) / 0.0167;
      expect(speed).toBeGreaterThan(30);
      expect(speed).toBeLessThan(70);
    }
    expect(presentCar(store, 1, 1300).x).toBeCloseTo(4.5 + 50 * 0.2, 1);
  });

  it("a reset far away jumps (and says so) instead of sliding across", () => {
    const store = createRemoteCars();
    pushSnap(store, pose(1000, { x: 0, v: 50, r: 0, ax: 0 }));
    presentCar(store, 1, 1010);
    pushSnap(store, pose(1050, { x: 300, v: 0, r: 0, ax: 0 }));
    const p = presentCar(store, 1, 1060);
    expect(p.x).toBeCloseTo(300, 3);
    expect(p.jumpedAt).toBe(1060);
  });

  it("a late car keeps following the corner instead of flying off", () => {
    const i = Math.round(2750 / 3727 * SAMPLE_COUNT); // the infield left
    const u = i / SAMPLE_COUNT;
    const p0 = CIRCUIT_CURVE.getPointAt(u);
    const t0 = CIRCUIT_CURVE.getTangentAt(u);
    const h = Math.atan2(-t0.x, -t0.z);
    const store = createRemoteCars();
    pushSnap(store, pose(1000, { x: p0.x, z: p0.z, h, v: 50, r: 0, ax: 0 })); // last turn rate 0, then silence
    const p = presentCar(store, 1, 1440);
    const straight = { x: p0.x - Math.sin(h) * 50 * 0.44, z: p0.z - Math.cos(h) * 50 * 0.44 };
    expect(projectToTrack(p.x, p.z).absDistance).toBeLessThan(projectToTrack(straight.x, straight.z).absDistance);
    expect(projectToTrack(p.x, p.z).absDistance).toBeLessThan(3);
  });

  it("a car parked in its box isn't predicted forward", () => {
    const store = createRemoteCars();
    pushSnap(store, pose(1000, { x: 3, v: 1, f: FLAG.inBox }));
    expect(presentCar(store, 1, 1200).x).toBe(3);
  });
});

describe("live order (same maths as the backend)", () => {
  it("gap = time since the leader passed the chaser's spot", () => {
    const leader = { key: "L", prog: 1.5, marks: noteMarks([], 1.5, 0) };
    leader.marks[Math.floor(1.2 * MARKS_PER_LAP)] = 90000;
    const rows = liveOrder([{ key: "C", prog: 1.2, marks: [] }, leader], 100000);
    expect(rows.map((r) => r.key)).toEqual(["L", "C"]);
    expect(rows[1].gapMs).toBeCloseTo(10000, 0);
  });

  it("penalties can swap a car behind one it leads on the road", () => {
    const leader = { key: "L", prog: 2, marks: noteMarks([], 2, 0), penMs: 15000 };
    leader.marks[Math.floor(1.9 * MARKS_PER_LAP)] = 95000;
    const rows = liveOrder([leader, { key: "C", prog: 1.9, marks: [] }], 100000);
    expect(rows.map((r) => r.key)).toEqual(["C", "L"]);
  });
});

