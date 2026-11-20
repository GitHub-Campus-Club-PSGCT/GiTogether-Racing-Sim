// =============================================================================
// TYRE WEAR (Grand Prix)
// =============================================================================
// Four tyres wear as the car drives: a little per metre, more for every bit of grip used,
// a lot for lock-ups, wheelspin and off-track moments. Worn tyres grip less (a gentle
// slope, then a cliff past 70%), so lap times drift up over a stint and a pit stop
// (fresh tyres) brings the pace back. That gives every team a best time to stop.
//
// The compound follows the strategy: One-Pit runs Hards, Two-Pit runs Mediums. Each wears
// at a rate that puts the planned stint's end right at the cliff, so both strategies get
// the same shape of race. Pure JS: GameScene steps it, the tests drive it headless.
//
// wear is 0..1 per tyre, in the order [front left, front right, rear left, rear right].

import { PEAK_SLIP } from "./tyre.js";

// Wear at the planned stop (the edge of the cliff).
export const STINT_TARGET_WEAR = 0.7;
// Grip lost before the cliff (per unit of wear) and how deep the cliff is at 100%.
export const GRIP_SLOPE = 0.14;
export const CLIFF_AT = 0.7;
export const CLIFF_DROP = 0.2;
// "Tyres are going off": the radio call from this much wear on the worst tyre.
export const TYRE_CALL_WEAR = 0.65;

// Raw wear units the hardest-worked tyre (rear left: the track turns right more than
// left) takes on a clean lap at the speed plan (autopilot), measured by tyreWear.test.js.
// Raw wear is scaled by 1 / this, so on a clean lap that tyre wears `perLap`.
export const RAW_PER_LAP = 4.989;
// Each tyre's wear on a clean lap relative to that tyre, also measured. Used to rebuild
// the wear after a page reload.
export const NOMINAL_SHARE = [0.522, 0.403, 1, 0.799];

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

/** Grip multiplier for a tyre at `wear` (0..1): gentle slope, then the cliff. */
export function gripFactor(wear) {
  const w = clamp(wear, 0, 1);
  if (w <= CLIFF_AT) return 1 - GRIP_SLOPE * w;
  return 1 - GRIP_SLOPE * CLIFF_AT - CLIFF_DROP * ((w - CLIFF_AT) / (1 - CLIFF_AT));
}

/** Compound for a strategy: more stops -> softer tyres that wear faster. */
export function compoundFor(stops) {
  return stops >= 2 ? "Medium" : "Hard";
}

/**
 * Wear per clean lap (on the hardest-worked tyre) for a race of `laps` with `stops` planned
 * stops: the planned stint ends with that tyre at STINT_TARGET_WEAR. `multiplier` (BE config race.tyreWear) tunes it; 0 = off.
 */
export function wearPerLap(laps, stops, multiplier = 1) {
  const stint = Math.max(1, laps / (Math.max(0, stops) + 1));
  return (STINT_TARGET_WEAR / stint) * Math.max(0, multiplier);
}

/**
 * The laps to stop on: each ideal stop lap (an even split of the race) ±1. The box is just
 * before the line, so stopping "on lap n" means n laps on the first set.
 */
export function pitWindows(laps, stops) {
  const out = [];
  for (let k = 1; k <= stops; k++) {
    const ideal = Math.round((k * laps) / (stops + 1));
    out.push({ from: Math.max(1, ideal - 1), to: Math.min(laps, ideal + 1), ideal });
  }
  return out;
}

/** Wear after `laps` clean laps on a fresh set (page reload: rebuild the stint so far). */
export function wearAfterLaps(laps, perLap) {
  return NOMINAL_SHARE.map((share) => clamp(share * perLap * Math.max(0, laps), 0, 1));
}

/**
 * Tyre state for a Grand Prix. stops = the strategy's stops, laps = race laps,
 * stintLaps = laps already done on this set (after a reload). startWear (testing only): the
 * first stint starts with every tyre at least this worn.
 */
export function createTyres({ laps, stops, multiplier = 1, stintLaps = 0, stint = 1, startWear = null }) {
  const perLap = wearPerLap(laps, stops, multiplier);
  let wear = wearAfterLaps(stintLaps, perLap);
  if (startWear != null && stint === 1) wear = wear.map((w) => Math.max(w, clamp(startWear, 0, 1)));
  return {
    compound: compoundFor(stops),
    perLap,
    wear,
    stint,
    stintLaps,
  };
}

/** A fresh set after a pit stop. */
export function fitFreshTyres(t) {
  t.wear = [0, 0, 0, 0];
  t.stint += 1;
  t.stintLaps = 0;
  return t;
}

/** Grip multipliers for the vehicle sim: each axle runs on its two tyres' mean. */
export function axleGrip(t) {
  return {
    front: (gripFactor(t.wear[0]) + gripFactor(t.wear[1])) / 2,
    rear: (gripFactor(t.wear[2]) + gripFactor(t.wear[3])) / 2,
  };
}

/** Worst tyre's wear (for the radio call). */
export const worstWear = (t) => Math.max(...t.wear);

/**
 * Raw wear for one step, per tyre, before calibration. `v` is the vehicle after the step.
 * Exported for the calibration test.
 */
export function rawWear(v, dt, out = [0, 0, 0, 0]) {
  const speed = Math.abs(v.vx);
  if (speed < 0.5) {
    out[0] = out[1] = out[2] = out[3] = 0;
    return out;
  }
  const g = 9.81;
  // How hard each axle works: lateral slip against the peak, longitudinal demand.
  const useFront = Math.min(1.6, Math.hypot(Math.abs(v.slipFront) / PEAK_SLIP, Math.min(v.saturationFront, 1)));
  const useRear = Math.min(1.6, Math.hypot(Math.abs(v.slipRear) / PEAK_SLIP, Math.min(v.saturationRear, 1)));
  // Braking loads the fronts, traction the rears.
  const brakeG = Math.max(0, -v.ax) / g;
  const driveG = Math.max(0, v.ax) / g;
  let front = 0.9 * (0.35 + useFront * useFront) * (1 + 0.35 * brakeG);
  let rear = 1.1 * (0.35 + useRear * useRear) * (1 + 0.6 * driveG);
  // Locked or spinning: sliding rubber.
  front += 6 * Math.max(0, v.saturationFront - 1);
  rear += 6 * Math.max(0, v.saturationRear - 1);
  // Off the asphalt: grass and gravel scrub the tyres.
  const rough = v.surface === "grass" || v.surface === "gravel" ? 1.6 : 1;
  // Cornering puts the load on the outside tyres (ay > 0 = turning left -> right side).
  const side = clamp((v.ay ?? 0) / (3 * g), -0.6, 0.6);
  const k = speed * dt * rough * 0.001;
  out[0] = front * (1 - side) * k;
  out[1] = front * (1 + side) * k;
  out[2] = rear * (1 - side) * k;
  out[3] = rear * (1 + side) * k;
  return out;
}

const scratch = [0, 0, 0, 0];

/** One sim step of wear on the car's tyres. */
export function stepTyreWear(t, v, dt) {
  if (!t || t.perLap <= 0) return t;
  rawWear(v, dt, scratch);
  const scale = t.perLap / RAW_PER_LAP;
  for (let i = 0; i < 4; i++) t.wear[i] = Math.min(1, t.wear[i] + scratch[i] * scale);
  return t;
}
