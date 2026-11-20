// Global UI / game state. The 3D scene only subscribes to the slices it needs,
// so frequent telemetry updates re-render the HUD and nothing else.
import { create } from "zustand";
import { START_CONFIG } from "./circuitDefinition";
import { DEFAULT_ASSISTS } from "./sim/vehicleSim";
import { TOTAL_LAPS } from "./sim/lapTracker";

// Event session, set by <RacingGame> from its props (features/racing/RaceView.jsx in the site).
// mode "free" = the standalone game; "qualifying" / "grandprix" = an event round.
export const FREE_SESSION = {
  mode: "free",
  laps: TOTAL_LAPS,
  requiredStops: 0, // grandprix: pit stops the strategy needs
  stopsDone: 0,
  pitSpeedKmh: 80,
  warnLapsAhead: 1, // "Box, box" from this many laps before the last chance to stop
  strategyName: null,
  teamName: null, // shown on the team's garage in the Grand Prix
  roundEndsAt: null, // event round deadline (ms), shown as "Time left" in the HUD
  deletedLapPenaltySec: 0, // grandprix: time added for every lap deleted for track limits
  npcs: 0, // grandprix: ghost cars on track (npc.js)
  tyreWear: 0, // grandprix: tyre wear multiplier (sim/tyreWear.js); 0 = tyres never wear
  startWear: null, // testing only (RaceView, dev builds): first stint starts on tyres this worn (0..1)
  // after a page reload: { lapTimes: [s], lapValid: [bool], inBox: bool, stintLaps: laps on this set of tyres }
  resume: null,
  // Lobby finale (RaceView, FINALE_MODE=pvp): { lobby, lightsOutAt (server ms), you (grid slot),
  //   slots: [{ slot, npc, teamName, colors: { base, accent, pin }, stops }] }. null = solo / qualifying / free.
  pvp: null,
  openTrack: false, // open-track qualifying: no lap limit, the round clock ends it, the best lap counts
};

// Pit-lane state for the HUD (written by GameScene at telemetry rate).
export const INITIAL_PIT = {
  zone: "track", // where the car is: "track" | "pit"
  limiter: false, // speed limiter on (between the pit entry and exit lines)
  toBox: null, // metres to the box while in the pit lane, before it
  owed: 0, // stops still owed
  warn: false, // show "Box, box"
  takeover: false, // autopilot driving into the pit (last lap, stop owed; or autoPit)
  autoPit: false, // the car driving itself from the pit entry line to the box (any stop)
  tyreCall: false, // "Tyres are going off": worn tyres and a stop still owed
};

export const INITIAL_TELEMETRY = {
  speed: 0,
  lap: 1,
  gear: 1,
  rpm: 4000,
  throttle: 0,
  brake: 0,
  time: 0,
  currentLapTime: 0,
  bestLapTime: null,
  lastLapTime: null,
  sector: 0,
  sectorTimes: [null, null, null],
  bestSectors: [null, null, null],
  posX: START_CONFIG.x,
  posZ: START_CONFIG.z,
  forwardX: START_CONFIG.forwardX,
  forwardZ: START_CONFIG.forwardZ,
  offTrack: false,
  isDrifting: false,
  reverse: false,
  strikes: 0,
  lapDeleted: false,
  limitEvents: 0,
  lapValid: [],
  lastLapDeleted: false,
  delta: null,
  lapEvents: 0,
  lastLapWasBest: false,
  surface: "asphalt",
  reaction: null,
  sectorElapsed: 0,
  lastSector: null,
  battery: 1,
  boosting: false,
  lapTimes: [],
  cue: null, // next corner for the corner speed cue (sim/speedPlan.js stepGuide)
  cornerResult: null, // { seq, target, speed, wide } for the last corner done
  tyres: null, // grandprix: { wear: [fl, fr, rl, rr] 0..1, compound, stint, stintLaps } (sim/tyreWear.js)
};

// Graphics quality: ?q=... wins, then the player's last choice (remembered in this browser), then
// "medium": "high" renders at 2x pixel density and costs ~2.5x the GPU time on a retina screen for
// a small visual gain.
const QUALITIES = ["high", "medium", "low"];
const QUALITY_KEY = "gt26-race-quality";
const urlQuality = () => {
  const q = new URLSearchParams(window.location.search).get("q");
  return QUALITIES.includes(q) ? q : null;
};
const savedQuality = () => {
  try {
    const q = localStorage.getItem(QUALITY_KEY);
    return QUALITIES.includes(q) ? q : null;
  } catch {
    return null;
  }
};
const saveQuality = (q) => {
  try {
    localStorage.setItem(QUALITY_KEY, q);
  } catch {
    // private window etc.: fine, it just isn't remembered
  }
};

export const useGame = create((set) => ({
  // "start" | "countdown" | "racing" | "paused" | "pitting" | "finished"
  // pitting = parked in the pit box: sim and race clock frozen, the site shows the question.
  gameState: "start",
  session: FREE_SESSION,
  // Callbacks from the host page: { onStart, onLap, onBoxReached, onFinish, onExit }. Not reactive.
  hooks: {},
  // True while the host page has an overlay with its own inputs (pit question): no driving keys, no shortcuts.
  inputLocked: false,
  // True while a network outage has the round frozen (RaceView, lib/connection.js): racing is held in "paused"
  // and the pause menu can't resume until the connection is back.
  netFrozen: false,
  pit: INITIAL_PIT,
  endReason: null, // null | "finished" | "timeup" (round timer) | "closed" (race control ended the round)
  releaseSignal: 0, // bumped when the car leaves the pit box
  results: null,
  // Grand Prix, once the round is over: the team's finale as the server scores it (RaceView fetches it):
  // { finaleTimeMs, raceTimeMs, solveMs, testPenaltyMs, limitPenaltyMs, missedPenaltyMs, deletedLaps,
  //   missedStops, lapsDone, laps, pits: [{ index, title, kind, passed, total, correct, solveMs, penaltyMs }] }
  debrief: null,
  // Lobby finale: race control's latest message { text, at } and a penalty just given { ms, reason, at } (HUD).
  raceControl: null,
  penaltyNote: null,
  muted: false,
  quality: urlQuality() ?? savedQuality() ?? "medium", // "high" | "medium" | "low"
  assists: { ...DEFAULT_ASSISTS },
  cameraMode: "chase", // "chase" | "far" | "tcam"
  startLights: 0, // 0-5 red lights lit on the start gantry
  warmup: 0, // 0..1: textures uploaded to the GPU before the first frame
  compiled: false, // shaders compiled in the background (rendering waits for this)
  sceneReady: false, // the 3D scene has rendered its first frames
  loaderDone: false, // the player has dismissed the loading screen
  showLoader: new URLSearchParams(window.location.search).get("ui") !== "0",
  resetSignal: 0,
  restartSignal: 0,
  telemetry: INITIAL_TELEMETRY,

  setGameState: (gameState) => set({ gameState }),
  setStartLights: (startLights) => set({ startLights }),
  setSceneReady: () => set({ sceneReady: true }),
  setCompiled: () => set({ compiled: true }),
  setWarmup: (warmup) => set({ warmup }),
  setLoaderDone: () => set({ loaderDone: true }),
  cycleCamera: () =>
    set((s) => {
      const modes = ["chase", "far", "tcam"];
      return { cameraMode: modes[(modes.indexOf(s.cameraMode) + 1) % modes.length] };
    }),
  setTelemetry: (telemetry) => set({ telemetry }),
  setMuted: (muted) => set({ muted }),
  // Picked in the menu: remembered for next time. (Automatic step-downs aren't saved.)
  setQuality: (quality) => {
    saveQuality(quality);
    set({ quality });
  },
  lowerQuality: () =>
    set((s) => ({ quality: s.quality === "high" ? "medium" : "low" })),
  toggleAssist: (key) => set((s) => ({ assists: { ...s.assists, [key]: !s.assists[key] } })),
  setAssist: (key, value) => set((s) => ({ assists: { ...s.assists, [key]: value } })),

  // Fresh session: called by <RacingGame> on mount. The world, textures and audio stay cached.
  configureSession: (session, hooks = {}) =>
    set((s) => ({
      session: { ...FREE_SESSION, ...session },
      hooks,
      quality: urlQuality() ?? savedQuality() ?? "medium",
      gameState: "start",
      results: null,
      debrief: null,
      raceControl: null,
      penaltyNote: null,
      telemetry: INITIAL_TELEMETRY,
      pit: { ...INITIAL_PIT, owed: Math.max(0, (session.requiredStops ?? 0) - (session.stopsDone ?? 0)) },
      inputLocked: false,
      endReason: null,
      startLights: 0,
      sceneReady: false,
      compiled: false,
      loaderDone: s.loaderDone && s.session.mode === (session.mode ?? "free"),
      restartSignal: 0,
      resetSignal: 0,
      releaseSignal: 0,
    })),
  setHooks: (hooks) => set({ hooks }),
  setInputLocked: (inputLocked) => set({ inputLocked }),
  setPit: (pit) => set({ pit }),
  // Car stopped in the box (GameScene) -> freeze everything until the host releases it.
  enterBox: () => set((s) => (s.gameState === "racing" ? { gameState: "pitting" } : {})),
  // Host says the stop is over: count it and give the car back.
  releaseFromBox: () =>
    set((s) =>
      s.gameState === "pitting"
        ? {
            gameState: "racing",
            releaseSignal: s.releaseSignal + 1,
            session: { ...s.session, stopsDone: s.session.stopsDone + 1 },
          }
        : {},
    ),
  // Host ends the session from outside (round timer ran out).
  endSession: (reason) => set((s) => (s.gameState === "finished" ? {} : { gameState: "finished", endReason: reason })),

  togglePause: () =>
    set((s) => {
      if (s.gameState === "racing") return { gameState: "paused" };
      if (s.gameState === "paused" && !s.netFrozen) return { gameState: "racing" };
      return {};
    }),
  resetCar: () =>
    set((s) =>
      s.gameState === "racing" || s.gameState === "paused" ? { resetSignal: s.resetSignal + 1 } : {},
    ),
  finishRace: (results) => set({ results, gameState: "finished", endReason: "finished" }),
  restartRace: () =>
    set((s) => ({
      results: null,
      telemetry: INITIAL_TELEMETRY,
      restartSignal: s.restartSignal + 1,
      gameState: "countdown",
    })),
}));
