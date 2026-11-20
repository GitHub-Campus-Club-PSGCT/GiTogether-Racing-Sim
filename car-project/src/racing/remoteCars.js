// The other players' cars in a lobby finale, from the live connection's snapshots (src/services/live.js).
// Plain JS (no React): GameScene and the spectator view read it every frame. Measured with scripts/netsim.mjs.
//
// Every update is timed where it was TAKEN (the sender's server-clock time `t`), never when it arrived, and carries the
// car's own yaw rate `r` and acceleration `ax` from its physics, so nothing has to be guessed from noisy differences.
// Older senders (no t/r/ax) still work: the time comes from the relay's age and r/ax are fitted over a few updates.
//
// Two ways to draw a car:
//   presentCar   players' screens. Where the car is NOW: dead reckoning from the newest update (constant turn rate and
//                acceleration), and when a new update lands the drawn car glides onto the new path with projective
//                velocity blending (Murphy, "Believable Dead Reckoning", Game Engine Gems 2): position AND velocity
//                stay continuous, and it's fully on the new path after BLEND_MS. A late car follows the corner.
//   sampleCar    the projector. A little in the past (renderDelay, sized to the jitter actually seen), between the two
//                updates around that moment with a cubic Hermite curve through their positions and velocities, so the
//                motion has no kinks. Past the newest update it dead-reckons like presentCar.
import { CURVATURE, projectToTrack } from "./circuitDefinition.js";

// Bit flags a car sends with its position (backend services/live.js FLAG).
export const FLAG = { pitLane: 1, inBox: 2, solving: 4, finished: 8, frozen: 16, lost: 32 };

/** The projector's default delay (before any jitter has been measured). */
export const INTERP_MS = 90;
const DELAY_MIN_MS = 70;
const DELAY_MAX_MS = 150;
const KEEP_MS = 2000;
const BLEND_MS = 110; // ~2 updates: long enough to hide a correction, short enough to stay accurate
const PREDICT_MAX_MS = 450; // never guess further than this (a stalled car stays put after)
const FOLLOW_TRACK_AFTER_MS = 120; // a late car: steer the guess along the corner instead of its last turn rate
const STEP_MS = 25; // dead-reckoning integration step
const TELEPORT_M = 25; // further off than this (a reset, a reload, a pit release): jump there instead of gliding
const MAX_YAW_RATE = 3;
const MAX_ACCEL = 60;

const wrapAngle = (a) => Math.atan2(Math.sin(a), Math.cos(a));
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const frozenFlags = FLAG.inBox | FLAG.finished | FLAG.frozen;

export function createRemoteCars() {
  return { cars: new Map() }; // slot -> car state (samples, stats, what was drawn last)
}

// Yaw rate and acceleration from the last few updates, for senders that don't send them. A least-squares slope over
// ~150 ms is far less noisy than two updates 50 ms apart.
function fitRates(samples) {
  const n = samples.length;
  const last = samples[n - 1];
  const pts = [];
  for (let i = n - 1; i >= 0 && last.t - samples[i].t <= 160; i--) pts.unshift(samples[i]);
  if (pts.length < 2 || last.t - pts[0].t < 30) return { r: 0, ax: 0 };
  let h = pts[0].h;
  const hs = pts.map((p, i) => (i === 0 ? h : (h += wrapAngle(p.h - pts[i - 1].h))));
  const ts = pts.map((p) => (p.t - last.t) / 1000);
  const mt = ts.reduce((s, x) => s + x, 0) / ts.length;
  const slope = (ys) => {
    const my = ys.reduce((s, y) => s + y, 0) / ys.length;
    let num = 0;
    let den = 0;
    for (let i = 0; i < ts.length; i++) {
      num += (ts[i] - mt) * (ys[i] - my);
      den += (ts[i] - mt) ** 2;
    }
    return den > 0 ? num / den : 0;
  };
  return { r: slope(hs), ax: slope(pts.map((p) => p.v)) };
}

// snap = { st: server time, cars: [{ s, x, z, h, v, st, l, p, f, c, w, n, pen, a, t?, r?, ax? }] }
export function pushSnap(store, snap) {
  for (const c of snap.cars) {
    const t = Number.isFinite(c.t) ? c.t : snap.st - (c.a || 0); // when the car was really there (server clock)
    let car = store.cars.get(c.s);
    if (!car) {
      car = { samples: [], interval: 50, ageMean: 25, ageDev: 8 };
      store.cars.set(c.s, car);
    }
    const s = car.samples;
    const last = s[s.length - 1];
    if (last && t <= last.t) {
      // Same update again (the car hasn't sent a new one): only the flags can change (e.g. lost).
      last.f = c.f;
      continue;
    }
    const sample = {
      t, x: c.x, z: c.z, h: wrapAngle(c.h), v: c.v, st: c.st, l: c.l, p: c.p, f: c.f, c: c.c, w: c.w, n: c.n, pen: c.pen || 0,
      r: Number.isFinite(c.r) ? c.r : null,
      ax: Number.isFinite(c.ax) ? c.ax : null,
    };
    s.push(sample);
    while (s.length > 2 && s[1].t < t - KEEP_MS) s.shift();
    if (sample.r === null || sample.ax === null) {
      const fit = fitRates(s);
      if (sample.r === null) sample.r = fit.r;
      if (sample.ax === null) sample.ax = fit.ax;
    }
    sample.r = clamp(sample.r, -MAX_YAW_RATE, MAX_YAW_RATE);
    sample.ax = clamp(sample.ax, -MAX_ACCEL, MAX_ACCEL);
    // How regular the updates are, for the projector's delay: the gap between updates and how old they are when
    // relayed (that includes the trip to the server and its 40 Hz tick).
    if (last) car.interval += (clamp(t - last.t, 10, 200) - car.interval) * 0.05;
    const age = clamp(snap.st - t, 0, 300);
    car.ageMean += (age - car.ageMean) * 0.05;
    car.ageDev += (Math.abs(age - car.ageMean) - car.ageDev) * 0.05;
  }
}

export function forgetCar(store, slot) {
  store.cars.delete(slot);
}

/** How far in the past the projector draws car `slot` (ms): enough to almost always have the next update. */
export function renderDelay(store, slot) {
  const car = store.cars.get(slot);
  if (!car) return INTERP_MS;
  return clamp(car.interval + car.ageMean + 2.5 * car.ageDev + 10, DELAY_MIN_MS, DELAY_MAX_MS);
}

// ---- Dead reckoning ----
// From update `s`, `ms` later: constant yaw rate and acceleration, integrated in short steps. After
// FOLLOW_TRACK_AFTER_MS the yaw rate eases onto the corner's own (speed x track curvature), so a car whose updates
// stall keeps following the track instead of flying off on its last turn rate.
function project(s, ms) {
  let { x, z, h, v } = s;
  if (s.f & frozenFlags || ms <= 0) return { x, z, h, v, r: s.f & frozenFlags ? 0 : s.r };
  let r = s.r;
  let done = 0;
  let hint = -1;
  ms = Math.min(ms, PREDICT_MAX_MS);
  while (done < ms) {
    const step = Math.min(STEP_MS, ms - done) / 1000;
    if (done >= FOLLOW_TRACK_AFTER_MS) {
      const at = projectToTrack(x, z, hint);
      hint = at.index;
      const k = Math.min(1, (done - FOLLOW_TRACK_AFTER_MS) / 150);
      // Yaw increases turning left; CURVATURE is + for a left-hander.
      r += (clamp(v * CURVATURE[at.index], -MAX_YAW_RATE, MAX_YAW_RATE) - r) * k;
    }
    const v1 = Math.max(0, v + s.ax * step);
    const vm = (v + v1) / 2;
    const hm = h + (r * step) / 2;
    x -= Math.sin(hm) * vm * step;
    z -= Math.cos(hm) * vm * step;
    h += r * step;
    v = v1;
    done += step * 1000;
  }
  return { x, z, h, v, r };
}

const velOf = (p) => ({ x: -Math.sin(p.h) * p.v, z: -Math.cos(p.h) * p.v });

// ---- Players' screens ----

/** Where car `slot` is at server time `now`, predicted (players' screens). null if never seen. */
export function presentCar(store, slot, now) {
  const car = store.cars.get(slot);
  if (!car || !car.samples.length) return null;
  const latest = car.samples[car.samples.length - 1];
  const target = project(latest, now - latest.t);
  const shown = car.shown;

  if (car.basis !== latest.t) {
    car.basis = latest.t;
    const far = shown && Math.hypot(shown.x - target.x, shown.z - target.z) > TELEPORT_M;
    if (!shown || far || latest.f & FLAG.inBox) {
      // First sight, a reset or a teleport, or parked in the box: be there. (`jumpedAt` lets the scene hide it.)
      car.blend = null;
      if (shown && far) car.jumpedAt = now;
    } else {
      // Glide from what's on screen (position + velocity, carried on to this frame) onto the new path. Starting from
      // the last frame's position as-is would draw the car in the same place twice: a stutter on every update.
      const since = Math.max(0, now - shown.at) / 1000;
      car.blend = {
        at: now, x: shown.x + shown.vx * since, z: shown.z + shown.vz * since, h: shown.h + shown.r * since,
        vx: shown.vx, vz: shown.vz, r: shown.r,
      };
    }
  }

  let out;
  const b = car.blend;
  const tau = b ? Math.max(0, now - b.at) : Infinity;
  if (!b || tau >= BLEND_MS) {
    const vel = velOf(target);
    out = { x: target.x, z: target.z, h: target.h, vx: vel.x, vz: vel.z, r: target.r, v: target.v };
    car.blend = null;
  } else {
    const k = tau / BLEND_MS;
    const vt = velOf(target);
    const s = tau / 1000;
    // Projective velocity blending: carry the old motion on with a velocity that blends toward the new one, then
    // blend that position toward the new path.
    const bvx = b.vx + (vt.x - b.vx) * k;
    const bvz = b.vz + (vt.z - b.vz) * k;
    const ax = b.x + bvx * s;
    const az = b.z + bvz * s;
    const ah = b.h + b.r * s;
    out = {
      x: ax + (target.x - ax) * k,
      z: az + (target.z - az) * k,
      h: ah + wrapAngle(target.h - ah) * k,
      // Velocity of the blended path (what the next blend starts from).
      vx: bvx + (vt.x - bvx) * k + (target.x - ax) / (BLEND_MS / 1000),
      vz: bvz + (vt.z - bvz) * k + (target.z - az) / (BLEND_MS / 1000),
      r: b.r + (target.r - b.r) * k,
      v: target.v,
    };
    if (latest.f & frozenFlags) {
      out.vx = out.vz = 0;
    }
  }
  out.h = wrapAngle(out.h);
  out.at = now;
  car.shown = out;
  return { ...latest, x: out.x, z: out.z, h: out.h, v: out.v, r: out.r, stale: Math.max(0, now - latest.t), jumpedAt: car.jumpedAt ?? null };
}

// ---- The projector ----

// Cubic Hermite between updates a and b (positions + velocities), k in 0..1 across [a.t, b.t].
function hermite(a, b, k) {
  const span = (b.t - a.t) / 1000;
  const va = velOf(a);
  const vb = velOf(b);
  const k2 = k * k;
  const k3 = k2 * k;
  const h00 = 2 * k3 - 3 * k2 + 1;
  const h10 = k3 - 2 * k2 + k;
  const h01 = -2 * k3 + 3 * k2;
  const h11 = k3 - k2;
  const hb = a.h + wrapAngle(b.h - a.h);
  return {
    x: h00 * a.x + h10 * span * va.x + h01 * b.x + h11 * span * vb.x,
    z: h00 * a.z + h10 * span * va.z + h01 * b.z + h11 * span * vb.z,
    h: wrapAngle(h00 * a.h + h10 * span * a.r + h01 * hb + h11 * span * b.r),
  };
}

// Where car `slot` is at server time `now` (drawn renderDelay in the past). null if never seen.
export function sampleCar(store, slot, now) {
  const car = store.cars.get(slot);
  if (!car || !car.samples.length) return null;
  const at = now - renderDelay(store, slot);
  const s = car.samples;
  const latest = s[s.length - 1];
  if (at >= latest.t) {
    // Past the newest update: dead-reckon on (along the corner if it's late), then hold.
    const p = project(latest, at - latest.t);
    return { ...latest, x: p.x, z: p.z, h: wrapAngle(p.h), v: p.v, r: p.r, stale: at - latest.t };
  }
  let i = s.length - 1;
  while (i > 0 && s[i - 1].t > at) i--;
  const a = s[Math.max(0, i - 1)];
  const b = s[i];
  if (a === b || b.t === a.t) return { ...b, stale: 0 };
  const k = clamp((at - a.t) / (b.t - a.t), 0, 1);
  // A big gap (a reset, the pit box) or a frozen car: no curve, just the plain blend.
  const smooth = b.t - a.t < 400 && !((a.f | b.f) & frozenFlags) && Math.hypot(b.x - a.x, b.z - a.z) < TELEPORT_M;
  const pos = smooth
    ? hermite(a, b, k)
    : { x: a.x + (b.x - a.x) * k, z: a.z + (b.z - a.z) * k, h: wrapAngle(a.h + wrapAngle(b.h - a.h) * k) };
  return {
    ...b,
    ...pos,
    v: a.v + (b.v - a.v) * k,
    r: a.r + (b.r - a.r) * k,
    st: a.st + (b.st - a.st) * k,
    p: a.p + (b.p - a.p) * k,
    stale: 0,
  };
}
