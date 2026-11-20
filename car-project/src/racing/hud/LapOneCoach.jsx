// First-lap coaching for Qualifying: one small keycap hint at a time, shown only when it is needed and gone the
// moment the player does it. It never stops the car or the clock.
//   Accelerate (W / ↑)  right after lights out, until throttle is pressed
//   Brake (S / ↓)       when the first braking zone comes up (the corner cue says brake), until brake is pressed
//   Reset (R)           the first time the car is off the track, until it is back on
//   Steer (A / D)       a moment after the car gets going, until a steer key is pressed
//   Camera (C)          later, on a calm stretch: until C is pressed, or after a few seconds
//   Boost (Shift)       after that, with charge in the battery: until boost is used, or after a few seconds
// Time-critical hints (brake, reset) always go first. Only on lap 1 of the Qualifying race, and only once per team
// in this browser (localStorage), so a reload or a second attempt does not repeat it. The Grand Prix never shows it.
import { useEffect, useState } from "react";
import { useGame } from "../store";
import { usePresence } from "./motion";

const GAP_S = 1.5; // quiet time between two hints, so they never stack
const OPTIONAL_SHOW_S = 5; // camera / boost hints step aside after this long even if unused
const STEER_KEYS = ["a", "d", "arrowleft", "arrowright"];
const HINTS = {
  throttle: { keys: ["W", "↑"], word: "Accelerate" },
  brake: { keys: ["S", "↓"], word: "Brake" },
  reset: { keys: ["R"], word: "Reset to the track" },
  steer: { keys: ["A", "D"], word: "Steer" },
  camera: { keys: ["C"], word: "Change camera" },
  boost: { keys: ["Shift"], word: "Boost on the straights" },
};
const OPTIONAL = ["camera", "boost"];

const storageKey = (teamName) => `gt26-race-coach:${teamName ?? "player"}`;
const alreadyCoached = (teamName) => {
  try {
    return localStorage.getItem(storageKey(teamName)) === "done";
  } catch {
    return false;
  }
};
const markCoached = (teamName) => {
  try {
    localStorage.setItem(storageKey(teamName), "done");
  } catch {
    // private window etc.: it may show again next time, which is harmless
  }
};

const inBrakeZone = (cue) =>
  Boolean(cue) && !cue.pastApex && (cue.status === "brake" || (cue.brakeIn >= 0 && cue.brakeIn <= 120));

/** Which hint to show now, or null. calmSince = lap time when the last hint went away. */
function pickHint(done, t, calmSince) {
  if (!done.throttle) return "throttle";
  if (!done.brake && inBrakeZone(t.cue)) return "brake";
  if (!done.reset && t.offTrack) return "reset";
  const calm = calmSince != null && t.currentLapTime - calmSince >= GAP_S && !inBrakeZone(t.cue) && !t.offTrack;
  if (!calm) return null;
  if (!done.steer) return "steer";
  if (!done.camera) return "camera";
  if (!done.boost && t.battery > 0.5) return "boost";
  return null;
}

export default function LapOneCoach({ t }) {
  const mode = useGame((s) => s.session.mode);
  const teamName = useGame((s) => s.session.teamName);
  const gameState = useGame((s) => s.gameState);
  const cameraMode = useGame((s) => s.cameraMode);
  const [skip] = useState(() => alreadyCoached(teamName));
  // wasOff = the car has been off track this lap (the reset hint then waits for it to come back)
  const [done, setDone] = useState({ throttle: false, brake: false, reset: false, steer: false, camera: false, boost: false, wasOff: false });
  const [calmSince, setCalmSince] = useState(null); // lap time when the screen last went hint-free
  const [shownAt, setShownAt] = useState(null); // lap time the current hint appeared
  const [firstCamera] = useState(cameraMode); // the camera at lights out; any change means C was used

  const active = mode === "qualifying" && !skip && gameState === "racing" && t.lap === 1;
  const hint = active ? pickHint(done, t, calmSince) : null;

  // Track when the current hint appeared, and when the screen went quiet again.
  const [lastHint, setLastHint] = useState(null);
  if (hint !== lastHint) {
    setLastHint(hint);
    if (hint) setShownAt(t.currentLapTime);
    else setCalmSince(t.currentLapTime);
  }

  // Tick off what the player has done, from telemetry (works for keyboard and gamepad alike). Done during render,
  // guarded so it only sets state when something actually changed.
  if (active) {
    const next = {};
    if (!done.throttle && t.throttle > 0.3) next.throttle = true;
    if (done.throttle && !done.brake && t.brake > 0.3) next.brake = true;
    if (t.offTrack && !done.wasOff) next.wasOff = true;
    if (!done.reset && done.wasOff && !t.offTrack) next.reset = true; // back on track, by R or by driving
    if (!done.boost && t.boosting) next.boost = true;
    if (!done.camera && cameraMode !== firstCamera) next.camera = true;
    // Optional hints step aside after a few seconds even if unused.
    if (OPTIONAL.includes(hint) && !done[hint] && shownAt != null && t.currentLapTime - shownAt >= OPTIONAL_SHOW_S) next[hint] = true;
    if (Object.keys(next).length) setDone({ ...done, ...next });
  }

  // Steering is not in telemetry, so listen for the keys directly.
  useEffect(() => {
    if (!active || done.steer) return undefined;
    const onKey = (event) => {
      if (STEER_KEYS.includes(event.key.toLowerCase())) setDone((old) => ({ ...old, steer: true }));
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [active, done.steer]);

  // Coached once: when lap 1 is over, or every hint has been used.
  const allDone = Object.keys(HINTS).every((key) => done[key]);
  const lapOver = mode === "qualifying" && !skip && t.lap > 1;
  useEffect(() => {
    if (allDone || lapOver) markCoached(teamName);
  }, [allDone, lapOver, teamName]);

  // Keep the last hint's content while it animates out.
  const [kept, setKept] = useState(hint);
  if (hint && hint !== kept) setKept(hint);
  const { mounted, state } = usePresence(Boolean(hint), 200);
  if (!mounted || !kept) return null;
  const view = HINTS[kept];

  return (
    <div className="hud-coach" data-state={state} data-hint={kept} role="status" aria-live="polite">
      <span className="hud-coach-keys">
        {view.keys.map((key) => (
          <kbd key={key}>{key}</kbd>
        ))}
      </span>
      <span className="hud-coach-word">{view.word}</span>
    </div>
  );
}
