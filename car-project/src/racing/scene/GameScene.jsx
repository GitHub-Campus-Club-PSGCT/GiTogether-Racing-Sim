// The live race: fixed-step simulation, lap timing, car pose, camera and audio.
// Lobby finale (session.pvp): the car starts from its own grid slot and stops in its own box, the NPC fillers run on
// the shared race clock (the same on every screen), the other players are drawn from the live feed (liveFeed.js), and
// the car's pose goes out 20x a second (hooks.onPose).
import { useEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import { useFrame, useThree } from "@react-three/fiber";
import { audioEngine } from "../audio";
import { GRID_START, CHECKPOINTS, CIRCUIT_CURVE, HALF_WIDTH, SAMPLE_COUNT, SAMPLE_SPACING, projectToTrack, surfaceTilt } from "../circuitDefinition";
import {
  PIT_AWARE_TRACK,
  BOX_ZONE,
  PIT_BOXES,
  sessionBox,
  inBoxZone,
  inLimiterZone,
  limitControls,
  pitPilot,
  pitPointAt,
  projectToPitLane,
  PIT_APPROACH_U,
  PIT_ENTRY_S,
} from "../pitLane";
import { pitGuideProgress, hiddenByPitGuide, wantPitGuide } from "../pitGuide";
import { createVehicle, resetVehicle, stepVehicle, speedOf } from "../sim/vehicleSim";
import { createLapTracker, stepLapTracker } from "../sim/lapTracker";
import { createInput } from "../sim/input";
import { autopilot } from "../sim/autopilot";
import { createGuide, stepGuide, gripSpeed, PLAN } from "../sim/speedPlan";
import { createTyres, fitFreshTyres, stepTyreWear, axleGrip, worstWear, pitWindows, TYRE_CALL_WEAR } from "../sim/tyreWear";
import { NPC_CARS, createNpcs, stepNpcs, racePosition, gridSlot, npcProgress, createLobbyNpcs, stepLobbyNpcs } from "../npc";
import { liveFeed } from "../liveFeed";
import { sampleCar, presentCar, FLAG } from "../remoteCars";
import { liveOrder, noteMarks } from "../liveOrder";
import NameTag from "./NameTag";
import { useGame } from "../store";
import RaceTrack from "./RaceTrack";
import Lighting from "./Lighting";
import { LIGHTS, lightingFor, updateSun } from "./sun";
import Terrain from "./Terrain";
import Scenery from "./Scenery";
import HeroCar from "./HeroCar";
import { updateCamera } from "./camera";
import Effects from "./Effects";
import RacingLineGuide from "./RacingLineGuide";
import PitGuide from "./PitGuide";

// The lap is inside the pit window of the next stop owed (sim/tyreWear.js pitWindows).
function inPitWindow(session, lap) {
  const win = pitWindows(session.laps, session.requiredStops)[session.stopsDone];
  return Boolean(win) && lap >= win.from && lap <= win.to;
}

const SIM_DT = 1 / 120;
const MAX_STEPS_PER_FRAME = 12;
const HUD_INTERVAL = 1 / 30;
// The circuit plus the pit lane (pitLane.js): walls, surfaces and the car's zone.
const TRACK = PIT_AWARE_TRACK;
// Last lap with a stop still owed: the car is driven into the pit lane from the
// exit of the bus-stop chicane to the pit entry.
const inTakeoverWindow = (u) => u >= PIT_APPROACH_U[0] && u <= PIT_APPROACH_U[1];
const IDLE_CONTROLS = { throttle: 0, brake: 0, steer: 0 };
const G = 9.81;

const damp = THREE.MathUtils.damp;
const clamp = THREE.MathUtils.clamp;
const wrapAngle = (a) => Math.atan2(Math.sin(a), Math.cos(a));
const lerp = THREE.MathUtils.lerp;

function createSim() {
  const { session } = useGame.getState();
  // After a page reload inside the pit box, the car starts parked in the box.
  const inBox = Boolean(session.resume?.inBox);
  const box = sessionBox(session);
  const vehicle = createVehicle(inBox ? box : session.pvp ? gridSlot(session.pvp.you) : GRID_START);
  vehicle.zone = inBox ? "pit" : "track";
  // Ghost NPC traffic (Grand Prix). After a reload they're spread out by the race time so far.
  const raced = (session.resume?.lapTimes ?? []).reduce((a, b) => a + b, 0) + (session.resume?.partialLapSec ?? 0);
  const tyreWear = session.mode === "grandprix" ? (session.tyreWear ?? 0) : 0;
  const lobbyWorld = session.pvp ? createLobbyNpcs(session, PIT_BOXES.map((b) => b.x)) : null;
  return {
    vehicle,
    box, // the team's own pit box
    // Lobby finale: the NPC fillers on the shared race clock (npc.js createLobbyNpcs), the same on every screen.
    lobbyWorld,
    npcs: lobbyWorld ? lobbyWorld.npcs : createNpcs(session.npcs ?? 0, raced, { totalLaps: session.laps, pitSpeedKmh: session.pitSpeedKmh, tyreWear }),
    marks: new Map(), // lobby finale: key -> marks for the live order (liveOrder.js)
    poseTimer: 0,
    wheelRoll: new Map(), // lobby finale: how far each other car's wheels have turned
    remoteVis: new Map(), // lobby finale: each other car's eased heading, steering and body angles
    // Tyre wear (Grand Prix): lives here, not on the vehicle, so resetting the car (R) or
    // parking it in the box doesn't fit a fresh set. New tyres only come with a pit stop.
    tyres:
      tyreWear > 0
        ? createTyres({
            laps: session.laps,
            stops: session.requiredStops,
            multiplier: tyreWear,
            stintLaps: session.resume?.stintLaps ?? 0,
            stint: (session.stopsDone ?? 0) + 1,
            startWear: session.startWear,
          })
        : null,
    laps: createLapTracker({ totalLaps: session.laps, resume: session.resume }),
    boxArmed: !inBox, // one stop per visit to the pit lane; re-armed back on the circuit
    takeover: false,
    lastPit: null,
    acc: 0,
    prev: { x: vehicle.x, z: vehicle.z, yaw: vehicle.yaw },
    hudTimer: 0,
    roll: 0,
    pitch: 0,
    clock: 0,
    frames: 0,
    cameraOverride: null,
    guide: createGuide(), // racing-line assist and corner cue (sim/speedPlan.js)
    cue: null,
  };
}

// Racing-line samples the pit guide covers: faded out from where the guide leaves the line.
const PIT_FADE = 25; // metres
function hideRacingLineForPits(guide, path) {
  for (let k = 0; k < guide.count; k++) {
    const i = (guide.from + k) % SAMPLE_COUNT;
    if (!hiddenByPitGuide(path, i)) continue;
    const d = (((i - path.hideFrom) % SAMPLE_COUNT) + SAMPLE_COUNT) % SAMPLE_COUNT * SAMPLE_SPACING;
    guide.alpha[i] *= 1 - Math.min(1, d / PIT_FADE);
  }
}

// A soft dark ellipse under the car (Low graphics has no shadow map).
let blobTexture = null;
function getBlobTexture() {
  if (blobTexture) return blobTexture;
  const c = document.createElement("canvas");
  c.width = c.height = 128;
  const g = c.getContext("2d");
  const grad = g.createRadialGradient(64, 64, 8, 64, 64, 64);
  grad.addColorStop(0, "rgba(0,0,0,0.55)");
  grad.addColorStop(0.55, "rgba(0,0,0,0.32)");
  grad.addColorStop(1, "rgba(0,0,0,0)");
  g.fillStyle = grad;
  g.fillRect(0, 0, 128, 128);
  blobTexture = new THREE.CanvasTexture(c);
  return blobTexture;
}
function BlobShadow() {
  const material = useMemo(
    () =>
      new THREE.MeshBasicMaterial({
        map: getBlobTexture(),
        transparent: true,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -6,
        toneMapped: false,
      }),
    [],
  );
  useEffect(() => () => material.dispose(), [material]);
  return (
    <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.04, 0.1]} material={material} renderOrder={1}>
      <planeGeometry args={[2.7, 6.2]} />
    </mesh>
  );
}

function syncPrev(sim) {
  sim.prev.x = sim.vehicle.x;
  sim.prev.z = sim.vehicle.z;
  sim.prev.yaw = sim.vehicle.yaw;
  sim.acc = 0;
}

// Lobby finale: everyone's live order (liveOrder.js), the player's position and the minimap dots.
// Players come from the live feed, NPC fillers from this screen's own (identical) NPCs.
function lobbyOrder(sim, session, remoteList, t, v) {
  const now = liveFeed.now();
  const racing = now >= session.pvp.lightsOutAt;
  const cars = [];
  const dots = [];
  const add = (key, prog, extra) => {
    let marks = sim.marks.get(key);
    if (!marks) {
      marks = [];
      sim.marks.set(key, marks);
    }
    if (racing) noteMarks(marks, prog, now);
    cars.push({ key, prog, marks, grid: key, ...extra });
  };
  const you = session.pvp.you;
  const mine = sampleCar(liveFeed.remote, you, now);
  add(you, t.finished ? t.totalLaps : t.onGrid ? 0 : t.lap - 1 + (v.track?.u ?? 0), {
    you: true, penMs: mine?.pen ?? 0, inPit: v.zone === "pit", stopsDone: session.stopsDone, stops: session.requiredStops,
  });
  for (const r of remoteList) {
    const p = sampleCar(liveFeed.remote, r.slot, now);
    if (!p) continue;
    add(r.slot, p.p, {
      penMs: p.pen, lost: Boolean(p.f & FLAG.lost), inPit: Boolean(p.f & FLAG.pitLane), stopsDone: p.n, stops: r.stops,
      finished: Boolean(p.f & FLAG.finished),
    });
    if (!(p.f & FLAG.finished)) dots.push([p.x, p.z, r.colors?.base ?? null]);
  }
  for (const npc of sim.npcs) {
    add(npc.slot, npcProgress(npc), { npc: true, name: npc.name, inPit: npc.phase !== "track", stopsDone: npc.stopIdx, stops: npc.plan.length });
    const colors = session.pvp.slots.find((s) => s.slot === npc.slot)?.colors;
    dots.push([npc.vehicle.x, npc.vehicle.z, colors?.base ?? null]);
  }
  const rows = liveOrder(cars, now);
  return {
    position: rows.find((r) => r.you)?.position ?? null,
    field: rows.length,
    dots,
    order: rows.map((r) => ({
      slot: r.key, name: r.name ?? null, position: r.position, gapMs: Math.round(r.gapMs), penMs: r.penMs || 0, you: Boolean(r.you),
      npc: Boolean(r.npc), lost: Boolean(r.lost), inPit: Boolean(r.inPit), finished: Boolean(r.finished),
      stopsDone: r.stopsDone ?? 0, stops: r.stops ?? 0,
    })),
  };
}

export default function GameScene() {
  const gameState = useGame((s) => s.gameState);
  const assists = useGame((s) => s.assists);
  const resetSignal = useGame((s) => s.resetSignal);
  // While paused the canvas renders on demand, so moves made then need an explicit redraw.
  const invalidate = useThree((s) => s.invalidate);
  const restartSignal = useGame((s) => s.restartSignal);
  const releaseSignal = useGame((s) => s.releaseSignal);
  const npcCount = useGame((s) => s.session.npcs ?? 0);
  const quality = useGame((s) => s.quality);
  const pvp = useGame((s) => s.session.pvp);
  // Low graphics shows 2 of the NPCs (they all still drive, so positions stay the same). In the lobby finale every
  // car is shown: they're real opponents (and the NPC fillers take their slots' places).
  const npcList = pvp
    ? pvp.slots.filter((s) => s.npc).map((s, i) => ({ ...NPC_CARS[i], livery: s.colors ?? NPC_CARS[i].livery, name: NPC_CARS[i].name, slot: s.slot }))
    : NPC_CARS.slice(0, quality === "low" ? Math.min(2, npcCount) : npcCount);
  // Lobby finale: the other players (everyone in the lobby but you and the NPCs).
  const remoteList = useMemo(() => (pvp ? pvp.slots.filter((s) => !s.npc && s.slot !== pvp.you) : []), [pvp]);
  const remoteGroups = useRef([]);
  const remoteCars = useRef([]);
  const npcTags = useRef([]);
  const remoteTags = useRef([]);

  const carRef = useRef();
  const sunRef = useRef();
  const heroRef = useRef();
  const npcGroups = useRef([]);
  const npcCars = useRef([]);
  const fxRef = useRef();
  const guideRef = useRef();
  const pitGuideRef = useRef();
  const mode = useGame((s) => s.session.mode);
  const pitKmh = useGame((s) => s.session.pitSpeedKmh);
  const cameraRig = useRef({});
  const inputRef = useRef(null);
  const simRef = useRef(null);
  if (simRef.current === null) simRef.current = createSim();

  useEffect(() => {
    const input = createInput({ isLocked: () => useGame.getState().inputLocked });
    inputRef.current = input;
    return () => input.dispose();
  }, []);

  // Debug hooks for automated screenshots and tests (?debug=1): autopilot, teleport, tyres, pit.
  // Development builds only. In a production build they'd let anyone drive with the autopilot from the console.
  useEffect(() => {
    if (!import.meta.env.DEV || !new URLSearchParams(window.location.search).has("debug")) return undefined;
    window.__f1 = {
      ready: () => simRef.current.frames > 90,
      placeAt(u, lateral = 0, speed = 0) {
        const sim = simRef.current;
        const p = CIRCUIT_CURVE.getPointAt(((u % 1) + 1) % 1);
        const t = CIRCUIT_CURVE.getTangentAt(((u % 1) + 1) % 1).normalize();
        resetVehicle(sim.vehicle, {
          x: p.x + t.z * lateral,
          z: p.z - t.x * lateral,
          yaw: Math.atan2(-t.x, -t.z),
        });
        sim.vehicle.vx = speed;
        syncPrev(sim);
        sim.cameraOverride = null;
      },
      // Jump to a screen: "start" | "countdown" | "racing" | "paused" | "finished".
      screen(name, results) {
        if (name === "finished") useGame.getState().finishRace(results ?? null);
        else useGame.getState().setGameState(name);
      },
      // Set how far the car has rolled (turns the wheels while parked).
      roll(meters) {
        simRef.current.vehicle.distance = meters;
      },
      // Paint materials whose name starts with a prefix a flat colour (debugging).
      paint(prefix, hex) {
        simRef.current.scene?.traverse((o) => {
          const mats = o.isMesh ? (Array.isArray(o.material) ? o.material : [o.material]) : [];
          for (const m of mats) {
            if (!m.name?.startsWith(prefix)) continue;
            m.color?.set(hex);
            m.map = null;
            m.metalness = 0;
            m.roughness = 1;
            m.clearcoat = 0;
            m.envMapIntensity = 0;
            m.emissive?.set(hex);
            m.emissiveIntensity = 0.6;
            m.needsUpdate = true;
          }
        });
      },
      // Override material properties by name prefix (debugging look-dev).
      tweak(prefix, props) {
        simRef.current.scene?.traverse((o) => {
          if (o.isMesh && o.material?.name?.startsWith(prefix)) Object.assign(o.material, props);
        });
      },
      scene: () => simRef.current.scene,
      materials() {
        const names = new Set();
        simRef.current.scene?.traverse((o) => o.isMesh && o.parent && names.add(`${o.material?.name}`));
        return [...names];
      },
      pose() {
        const v = simRef.current.vehicle;
        const p = projectToTrack(v.x, v.z);
        return { x: v.x, z: v.z, yaw: v.yaw, speed: Math.hypot(v.vx, v.vy), fromCentre: p.distance, state: useGame.getState().gameState };
      },
      steer(angle) {
        simRef.current.vehicle.steerAngle = angle;
      },
      // Set an assist, e.g. assist("racingLine", "full").
      assist(key, value) {
        useGame.getState().setAssist(key, value);
      },
      // Ghost NPC count, live (perf testing). They're re-placed by the race time so far.
      npcs(n) {
        const sim = simRef.current;
        const { session: ses } = useGame.getState();
        sim.npcs = createNpcs(n, sim.laps.time, {
          totalLaps: ses.laps,
          pitSpeedKmh: ses.pitSpeedKmh,
          tyreWear: ses.mode === "grandprix" ? (ses.tyreWear ?? 0) : 0,
        });
        useGame.setState((st) => ({ session: { ...st.session, npcs: n } }));
      },
      // Set the tyre wear (Grand Prix): one number for all four, or [fl, fr, rl, rr].
      tyres(wear) {
        const t = simRef.current.tyres;
        if (t) t.wear = Array.isArray(wear) ? [...wear] : [wear, wear, wear, wear];
      },
      race(auto = true) {
        simRef.current.autopilot = auto;
        useGame.getState().setGameState("racing");
      },
      // Put the car on the pit lane centreline, s metres from its start, rolling at `speed` m/s.
      placePit(s, speed = 0) {
        const sim = simRef.current;
        const c = pitPointAt(s);
        resetVehicle(sim.vehicle, { x: c.x, z: c.z, yaw: Math.atan2(-c.tx, -c.tz) });
        sim.vehicle.zone = "pit";
        sim.vehicle.vx = speed;
        syncPrev(sim);
        sim.cameraOverride = null;
      },
      // Drive into the pit box with the pit pilot (forced-stop logic), from wherever the car is.
      pit() {
        simRef.current.autopilot = false;
        simRef.current.takeover = true;
        simRef.current.boxArmed = true;
        useGame.getState().setGameState("racing");
      },
      view(position, target) {
        simRef.current.cameraOverride = position ? { position, target } : null;
      },
      // Draw calls / triangles for one whole frame (all passes).
      stats: () =>
        new Promise((resolve) => {
          const gl = simRef.current.gl;
          if (!gl) return resolve(null);
          gl.info.autoReset = false;
          requestAnimationFrame(() => {
            gl.info.reset();
            requestAnimationFrame(() => {
              const { calls, triangles, points } = gl.info.render;
              gl.info.autoReset = true;
              resolve({ calls, triangles, points });
            });
          });
        }),
      measureFps: (ms) =>
        new Promise((resolve) => {
          let n = 0;
          const t0 = performance.now();
          const tick = () => {
            n++;
            if (performance.now() - t0 < ms) requestAnimationFrame(tick);
            else resolve(Math.round((n * 1000) / (performance.now() - t0)));
          };
          requestAnimationFrame(tick);
        }),
    };
    return () => {
      delete window.__f1;
    };
  }, []);

  // R / reset button: put the car back on the centreline facing along the track
  // (or along the pit lane, if that's where it is).
  useEffect(() => {
    if (!resetSignal) return;
    const sim = simRef.current;
    const v = sim.vehicle;
    if (v.zone === "pit") {
      const pp = projectToPitLane(v.x, v.z, true);
      const c = pitPointAt(pp.s);
      resetVehicle(v, { x: c.x, z: c.z, yaw: Math.atan2(-c.tx, -c.tz) });
      v.zone = "pit";
    } else {
      const p = projectToTrack(v.x, v.z);
      resetVehicle(v, {
        x: p.centerPoint.x,
        z: p.centerPoint.z,
        yaw: Math.atan2(-p.tangent.x, -p.tangent.z),
      });
      v.zone = "track";
    }
    syncPrev(sim);
    invalidate();
  }, [resetSignal, invalidate]);

  // Released from the pit box: the stop counts, the box is disarmed until the car
  // is back on the circuit (so it can't trigger again on the way out), new tyres.
  useEffect(() => {
    if (!releaseSignal) return;
    const sim = simRef.current;
    sim.boxArmed = false;
    sim.takeover = false;
    sim.autoPit = false;
    // The stop is done: a fresh set of tyres.
    if (sim.tyres) fitFreshTyres(sim.tyres);
  }, [releaseSignal]);

  // While paused the canvas renders on demand: redraw when an assist changes, so a
  // racing-line setting changed in the pause menu shows straight away.
  useEffect(() => {
    invalidate();
  }, [assists, invalidate]);

  // Full restart: new car state and lap timing.
  useEffect(() => {
    if (!restartSignal) return;
    simRef.current = createSim();
    fxRef.current?.clearSkids();
  }, [restartSignal]);

  useFrame((state, delta) => {
    const car = carRef.current;
    if (!car) return;
    const sim = simRef.current;
    const v = sim.vehicle;
    const dt = Math.min(delta, 0.1);
    const isRacing = gameState === "racing";
    const onGrid = gameState === "countdown"; // engine running, car held by the clutch
    const { session, hooks } = useGame.getState();
    const pitLimit = session.pitSpeedKmh / 3.6;
    const owed = Math.max(0, session.requiredStops - session.stopsDone);
    const live = isRacing || onGrid;
    sim.clock += dt;
    sim.frames++;
    if (sim.frames === 12) useGame.getState().setSceneReady();
    sim.gl = state.gl;
    sim.scene = state.scene;

    let controls =
      live && inputRef.current
        ? inputRef.current.update(dt, { speed: speedOf(v), speedSensitive: assists.speedSteer })
        : IDLE_CONTROLS;
    if (isRacing && sim.autopilot) controls = autopilot(v);

    // Last lap and a stop still owed: the car drives itself into the pit lane.
    if (
      isRacing && session.mode === "grandprix" && owed > 0 && !sim.takeover && sim.boxArmed &&
      sim.laps.lap >= session.laps && v.zone === "track" && v.track && inTakeoverWindow(v.track.u)
    ) {
      sim.takeover = true;
    }
    // Past the pit entry line with a stop owed: the car drives itself to the box (like the
    // F1 games), so nobody overshoots it. The player drives out again after the stop.
    if (isRacing && session.mode === "grandprix" && owed > 0 && !sim.takeover && sim.boxArmed && v.zone === "pit") {
      const pp = v.pit ?? projectToPitLane(v.x, v.z);
      if (pp && pp.s >= PIT_ENTRY_S && pp.s < sim.box.s - 2) {
        sim.takeover = true;
        sim.autoPit = true;
      }
    }
    // Grip left on the worn tyres (1 = fresh, or no wear this session).
    const tyreGrip = sim.tyres ? axleGrip(sim.tyres) : null;
    const gripMin = tyreGrip ? Math.min(tyreGrip.front, tyreGrip.rear) : 1;
    if (isRacing && sim.takeover) {
      controls = pitPilot(v, { limit: pitLimit, planSpeed: gripSpeed(PLAN.envelope[Math.max(0, v.trackIndex)] ?? 60, gripMin), box: sim.box });
    }
    // Pit lane speed limiter, on automatically between the entry and exit lines.
    if (isRacing && inLimiterZone(v)) controls = limitControls(controls, speedOf(v), pitLimit);

    // Reaction time: from lights out to the first real throttle input.
    if (isRacing && sim.lightsOutAt == null) {
      sim.lightsOutAt = sim.clock;
      // Lobby finale: the lights went out for everyone at the same moment. Starting after that (still on the
      // title screen, a slow page) is real time lost: lap 1's clock started at lights out too.
      const late = session.pvp && !session.resume ? (liveFeed.now() - session.pvp.lightsOutAt) / 1000 : 0;
      if (late > 0.25) {
        sim.laps.currentLapTime += late;
        sim.laps.time += late;
      }
    }
    if (isRacing && sim.reaction == null && controls.throttle > 0.3) {
      sim.reaction = sim.clock - sim.lightsOutAt;
    }

    // ---- Fixed-step simulation -------------------------------------------
    if (onGrid) {
      for (sim.acc += dt; sim.acc >= SIM_DT; sim.acc -= SIM_DT) {
        stepVehicle(v, controls, SIM_DT, TRACK, assists, { hold: true });
        if (!session.pvp) stepNpcs(sim.npcs, SIM_DT, { hold: true });
      }
      syncPrev(sim);
    } else if (isRacing) {
      sim.acc += dt;
      let steps = 0;
      while (sim.acc >= SIM_DT && steps < MAX_STEPS_PER_FRAME) {
        sim.prev.x = v.x;
        sim.prev.z = v.z;
        sim.prev.yaw = v.yaw;
        stepVehicle(v, controls, SIM_DT, TRACK, assists, sim.tyres ? { grip: axleGrip(sim.tyres) } : undefined);
        if (sim.tyres) stepTyreWear(sim.tyres, v, SIM_DT);
        if (!session.pvp) stepNpcs(sim.npcs, SIM_DT);
        if (v.drivetrain.shifted) sim.shifted = true;
        if (v.impact > 0) {
          audioEngine.playImpact(Math.min(1, v.impact / 20));
          sim.impact = Math.max(sim.impact ?? 0, v.impact);
          sim.impactSide = Math.sign(v.track.distance) > 0 ? -1 : 1;
        }
        const lap = stepLapTracker(sim.laps, {
          u: v.track.u,
          speed: speedOf(v),
          dt: SIM_DT,
          checkpoints: CHECKPOINTS,
          // The pit lane is not a track-limits violation.
          offset: v.zone === "pit" || v.pit ? 0 : v.track.absDistance,
          halfWidth: HALF_WIDTH,
        });
        // A sector done: straight to the projector's timing tower (the lap report carries all three again).
        if (lap.sector) hooks.onSector?.({ lap: lap.sector.lap, i: lap.sector.index, ms: Math.round(lap.sector.time * 1000) });
        if (lap.lapCompleted || lap.finished) {
          if (sim.tyres) sim.tyres.stintLaps += 1;
          const t = sim.laps;
          const n = t.lapTimes.length;
          const sectors = t.lapSectors ? t.lapSectors.map((x) => Math.round(x * 1000)) : undefined;
          hooks.onLap?.({ lap: n, timeMs: Math.round(t.lapTimes[n - 1] * 1000), valid: t.lapValid[n - 1] !== false, sectors });
        }
        if (lap.finished) {
          useGame.getState().finishRace(lap.results);
          hooks.onFinish?.(lap.results);
          break;
        }
        // Back on the circuit: the box can be used again on the next visit.
        if (v.zone === "track") sim.boxArmed = true;
        // Stopped in the team's box with a stop owed: park and hand over to the site.
        if (
          session.mode === "grandprix" && owed > 0 && sim.boxArmed && v.zone === "pit" &&
          inBoxZone(v.x, v.z, sim.box) && speedOf(v) < BOX_ZONE.maxSpeed
        ) {
          resetVehicle(v, sim.box);
          v.zone = "pit";
          syncPrev(sim);
          sim.takeover = false;
          sim.boxArmed = false;
          useGame.getState().enterBox();
          hooks.onBoxReached?.();
          break;
        }
        sim.acc -= SIM_DT;
        steps++;
      }
      if (steps === MAX_STEPS_PER_FRAME) sim.acc = 0;
    } else {
      syncPrev(sim);
    }

    // ---- Lobby finale: NPC fillers on the shared race clock ------------------
    // They step from lights out whatever this screen is doing (paused, in the box, on the title screen), so every
    // screen in the lobby sees them in the same place. Before lights out they wait on the grid.
    let npcAlpha = 1;
    if (session.pvp) npcAlpha = stepLobbyNpcs(sim.lobbyWorld, (liveFeed.now() - session.pvp.lightsOutAt) / 1000);

    // ---- Interpolated pose -----------------------------------------------
    const alpha = sim.acc / SIM_DT;
    const x = lerp(sim.prev.x, v.x, alpha);
    const z = lerp(sim.prev.z, v.z, alpha);
    const yaw = lerp(sim.prev.yaw, v.yaw, alpha);
    const speed = speedOf(v);

    sim.roll = damp(sim.roll, clamp((-v.ay / G) * 0.014, -0.05, 0.05), 6, dt);
    sim.pitch = damp(sim.pitch, clamp((v.ax / G) * 0.008, -0.035, 0.02), 8, dt);
    const rough = v.surface !== "asphalt" && speed > 8;
    const suspY = rough ? Math.sin(sim.clock * 36) * 0.016 * Math.min(1, speed / 78) : 0;

    // Ground height, slope and banking under the (interpolated) car position.
    const under = projectToTrack(x, z, v.trackIndex);
    const ground = under.height;
    const tilt = surfaceTilt(under, yaw);
    sim.groundPitch = damp(sim.groundPitch ?? 0, tilt.pitch, 12, dt);
    sim.groundRoll = damp(sim.groundRoll ?? 0, tilt.roll, 12, dt);
    car.position.set(x, ground, z);
    car.rotation.order = "YXZ";
    car.rotation.set(sim.groundPitch, yaw, sim.groundRoll);

    const braking = isRacing && controls.brake > 0.1;
    sim.discHeat = clamp(
      (sim.discHeat ?? 0) + (braking ? controls.brake * speed * 0.0016 : 0) - (sim.discHeat ?? 0) * 0.35 * dt,
      0,
      1,
    );
    const hero = heroRef.current;
    if (hero) {
      hero.setWheels(-v.distance / hero.wheelRadius, v.steerAngle);
      hero.setBody(sim.pitch, sim.roll, suspY);
      hero.setBrake(braking);
      hero.setDiscHeat(sim.discHeat);
    }

    // ---- Ghost NPC cars: interpolated pose, wheels, fade when the player is close ----
    for (let k = 0; k < sim.npcs.length; k++) {
      const npc = sim.npcs[k];
      const group = npcGroups.current[k];
      const car3d = npcCars.current[k];
      if (!group || !car3d) continue;
      const nv = npc.vehicle;
      const live = session.pvp ? true : isRacing || onGrid;
      const a = session.pvp ? npcAlpha : alpha;
      const nx = live ? lerp(npc.prev.x, nv.x, a) : nv.x;
      const nz = live ? lerp(npc.prev.z, nv.z, a) : nv.z;
      const nyaw = live ? lerp(npc.prev.yaw, nv.yaw, a) : nv.yaw;
      group.visible = !sim.lobbyWorld?.catchingUp;
      npcTags.current[k]?.update(group.visible, Math.hypot(nx - x, nz - z));
      const under = projectToTrack(nx, nz, nv.trackIndex);
      const ntilt = surfaceTilt(under, nyaw);
      group.position.set(nx, under.height, nz);
      group.rotation.order = "YXZ";
      group.rotation.set(ntilt.pitch, nyaw, ntilt.roll);
      car3d.setWheels(-nv.distance / car3d.wheelRadius, nv.steerAngle);
      // Ghosts: see-through when the player is right there (you drive through them).
      const gap = Math.hypot(nx - x, nz - z);
      car3d.setOpacity(gap < 7 ? 0.3 : gap < 14 ? 0.3 + (0.7 * (gap - 7)) / 7 : 1);
    }

    // ---- Lobby finale: the other players, from the live feed ---------------
    if (session.pvp) {
      const now = liveFeed.now();
      for (let k = 0; k < remoteList.length; k++) {
        const group = remoteGroups.current[k];
        const car3d = remoteCars.current[k];
        if (!group || !car3d) continue;
        const slot = remoteList[k].slot;
        // Drawn where it is now (predicted), so a rival alongside looks alongside.
        const p = presentCar(liveFeed.remote, slot, now);
        const show = Boolean(p) && !(p.f & FLAG.finished);
        group.visible = show;
        remoteTags.current[k]?.update(show, p ? Math.hypot(p.x - x, p.z - z) : Infinity);
        if (!show) continue;
        // Smoothing that's only for the eye (remoteCars.js already keeps the path itself smooth): heading carried on
        // with the car's yaw rate and eased onto the solve, steering eased, the body pitched to the slope and rolled
        // by its cornering like the player's car.
        let vis = sim.remoteVis.get(slot);
        if (!vis || p.jumpedAt !== vis.jumpedAt) {
          vis = { h: p.h, st: p.st ?? 0, pitch: 0, roll: 0, bodyPitch: 0, hint: -1, jumpedAt: p.jumpedAt };
          sim.remoteVis.set(slot, vis);
        }
        vis.h += (p.r ?? 0) * dt;
        vis.h += wrapAngle(p.h - vis.h) * (1 - Math.exp(-18 * dt));
        vis.st = damp(vis.st, p.st ?? 0, 14, dt);
        const under = projectToTrack(p.x, p.z, vis.hint);
        vis.hint = under.index;
        const rtilt = surfaceTilt(under, vis.h);
        vis.pitch = damp(vis.pitch, rtilt.pitch, 12, dt);
        vis.groundRoll = damp(vis.groundRoll ?? 0, rtilt.roll, 12, dt);
        vis.roll = damp(vis.roll, clamp((-(p.v * (p.r ?? 0)) / G) * 0.014, -0.05, 0.05), 6, dt);
        vis.bodyPitch = damp(vis.bodyPitch, clamp(((p.ax ?? 0) / G) * 0.008, -0.035, 0.02), 8, dt);
        group.position.set(p.x, under.height, p.z);
        group.rotation.order = "YXZ";
        group.rotation.set(vis.pitch, vis.h, vis.groundRoll);
        const roll = (sim.wheelRoll.get(slot) ?? 0) + p.v * dt;
        sim.wheelRoll.set(slot, roll);
        car3d.setWheels(-roll / car3d.wheelRadius, vis.st);
        car3d.setBody(vis.bodyPitch, vis.roll, 0);
        // Lost (no updates for a while): faded. Otherwise see-through only when you're right on top of it.
        const gap = Math.hypot(p.x - x, p.z - z);
        const near = gap < 7 ? 0.3 : gap < 14 ? 0.3 + (0.7 * (gap - 7)) / 7 : 1;
        // Just jumped (a reset or a reload): fade in where it is rather than flash across.
        const fadeIn = p.jumpedAt ? Math.min(1, (now - p.jumpedAt) / 300) : 1;
        car3d.setOpacity((p.f & FLAG.lost ? Math.min(near, 0.35) : near) * fadeIn);
      }
    }

    // ---- This car's pose to everyone else: the lobby finale, and qualifying (for the projector's broadcast) ----
    if (session.pvp || session.livePose) {
      const now = liveFeed.now();
      // sendHz a second (backend config; RaceView sends it on the live connection).
      const POSE_EVERY = 1 / (session.pvp?.sendHz || session.sendHz || 30);
      sim.poseTimer += dt;
      if (sim.poseTimer >= POSE_EVERY) {
        // Keep the remainder so updates stay evenly spaced (resetting to 0 made the gaps drift with the frame rate).
        sim.poseTimer = Math.min(sim.poseTimer - POSE_EVERY, POSE_EVERY);
        const t = sim.laps;
        let f = 0;
        if (v.zone === "pit") f |= FLAG.pitLane;
        if (gameState === "pitting") f |= FLAG.inBox | FLAG.solving;
        if (gameState === "finished") f |= FLAG.finished;
        if (gameState === "paused" || useGame.getState().netFrozen) f |= FLAG.frozen;
        hooks.onPose?.({
          // t = when this pose was taken (server clock), r/ax = the car's own yaw rate and acceleration, so other
          // screens can time and extend it exactly (remoteCars.js). Heading wrapped: it grows a turn every lap.
          t: Math.round(now), x, z, h: wrapAngle(yaw), v: speed, st: v.steerAngle, r: v.yawRate, ax: v.ax,
          l: t.lap,
          p: t.finished ? t.totalLaps : t.onGrid ? 0 : t.lap - 1 + (v.track?.u ?? 0),
          f,
          c: sim.tyres ? (sim.tyres.compound === "Hard" ? 1 : 2) : 0,
          w: sim.tyres ? worstWear(sim.tyres) : 0,
          n: session.stopsDone,
        });
      }
    }

    // ---- Chase camera ----------------------------------------------------
    if (sim.cameraOverride) {
      state.camera.up.set(0, 1, 0);
      state.camera.position.set(...sim.cameraOverride.position);
      state.camera.lookAt(...sim.cameraOverride.target);
    } else {
      updateCamera(state.camera, cameraRig.current, {
        x,
        y: ground,
        z,
        yaw,
        pitch: sim.groundPitch,
        roll: sim.groundRoll,
        speed,
        rough,
        dt,
        time: sim.clock,
        mode: useGame.getState().cameraMode,
        boost: v.boosting,
        orbit: gameState === "start",
      });
    }

    if (sunRef.current) updateSun(sunRef.current, x, ground, z, LIGHTS[lightingFor(session)].dir);

    // ---- Effects -----------------------------------------------------------
    fxRef.current?.update({
      x,
      y: ground,
      z,
      yaw,
      speed,
      dt,
      slipRear: isRacing ? v.slipRear : 0,
      slipFront: isRacing ? v.slipFront : 0,
      satRear: isRacing ? v.saturationRear : 0,
      satFront: isRacing ? v.saturationFront : 0,
      surface: v.surface,
      impact: sim.impact ?? 0,
      impactSide: sim.impactSide ?? 1,
    });
    sim.impact = 0;

    // ---- Audio -------------------------------------------------------------
    const drifting = Math.abs(v.slipRear) > 0.12 && speed > 10;
    const slip =
      Math.max(0, Math.abs(v.slipRear) - 0.1) * 5 +
      Math.max(0, v.saturationFront - 1) * 2 +
      Math.max(0, v.saturationRear - 1) * 2;
    audioEngine.update({
      rpm: v.drivetrain.rpm,
      throttle: controls.throttle,
      speed,
      slip: v.surface === "grass" || v.surface === "gravel" ? 0 : slip,
      kerb: v.surface === "kerb",
      offroad: v.surface === "grass" || v.surface === "gravel",
      shifted: sim.shifted,
      boost: v.boosting,
      isRunning: live,
    });
    sim.shifted = false;

    // ---- Pit guide (Grand Prix): the blue path into the pits, when a stop makes sense ----
    if (pitGuideRef.current) {
      const path = pitGuideRef.current.path;
      const win = pitWindows(session.laps, session.requiredStops)[session.stopsDone];
      const lapsLeft = session.laps - sim.laps.lap + 1;
      const show =
        isRacing &&
        wantPitGuide({
          mode: session.mode,
          owed,
          boxArmed: sim.boxArmed,
          inWindow: Boolean(win) && sim.laps.lap >= win.from,
          tyreCall: Boolean(sim.tyres) && worstWear(sim.tyres) >= TYRE_CALL_WEAR,
          warn: lapsLeft <= owed + session.warnLapsAhead,
        });
      const along = pitGuideProgress(path, v);
      sim.pitGuide = { path, show, along };
      pitGuideRef.current.update({ show, carAlong: along, dt, time: sim.clock });
    }

    // ---- HUD telemetry (~15 Hz) -----------------------------------------
    sim.hudTimer += dt;
    if (sim.hudTimer >= HUD_INTERVAL) {
      sim.hudTimer = 0;
      const t = sim.laps;

      // Racing-line assist and corner cue, from the speed plan. Also stepped while
      // paused (the car is still), so the line stays behind the menu and follows a
      // setting changed there.
      const lineMode = assists.racingLine ?? "off";
      const guiding = (live || gameState === "paused") && (lineMode !== "off" || assists.cornerCue);
      sim.cue = guiding
        ? stepGuide(sim.guide, {
            index: v.trackIndex,
            speed: v.reverse ? 0 : v.vx,
            offTrack: !v.track?.onTrack && !v.track?.onKerb,
            mode: lineMode,
            grip: gripMin,
          })
        : null;
      // While the pit guide leads into the pits, the racing line steps aside from where the
      // guide leaves it (and stays hidden in the pit lane).
      if (guiding && lineMode !== "off" && sim.pitGuide && (v.zone === "pit" || (sim.pitGuide.show && sim.pitGuide.along != null && sim.pitGuide.along <= sim.pitGuide.path.entryAlong))) {
        hideRacingLineForPits(sim.guide, sim.pitGuide.path);
      }
      guideRef.current?.update(sim.guide, guiding && lineMode !== "off");
      const result = sim.guide.result;
      // Position against the ghost NPCs (Grand Prix): race progress = laps done + share of this lap.
      let race = null;
      if (session.pvp) {
        race = lobbyOrder(sim, session, remoteList, t, v);
      } else if (sim.npcs.length) {
        const progress = t.finished ? t.totalLaps : t.onGrid ? 0 : t.lap - 1 + (v.track?.u ?? 0);
        race = racePosition(progress, sim.npcs);
        race.dots = sim.npcs.map((n) => [n.vehicle.x, n.vehicle.z]);
      }

      // Pit-lane HUD state (only pushed when it changes).
      if (session.mode !== "free") {
        const pp = v.zone === "pit" ? (v.pit ?? projectToPitLane(v.x, v.z)) : null;
        const lapsLeft = session.laps - t.lap + 1;
        const pitState = {
          zone: v.zone ?? "track",
          limiter: isRacing && inLimiterZone(v),
          toBox: pp && pp.within && owed > 0 && sim.boxArmed && pp.s <= sim.box.s + 6 ? Math.max(0, Math.round(sim.box.s - pp.s)) : null,
          owed,
          warn: session.mode === "grandprix" && owed > 0 && v.zone === "track" && lapsLeft <= owed + session.warnLapsAhead,
          takeover: sim.takeover,
          autoPit: sim.takeover && Boolean(sim.autoPit), // the car driving itself to the box (not the forced stop)
          // Worn tyres with a stop still owed: "Tyres are going off, box this lap".
          tyreCall: Boolean(sim.tyres) && owed > 0 && v.zone === "track" && worstWear(sim.tyres) >= TYRE_CALL_WEAR,
          // Inside the strategy's pit window for the next stop: "Pit window open" (once per window, in the HUD).
          inWindow: session.mode === "grandprix" && owed > 0 && sim.boxArmed && v.zone === "track" && inPitWindow(session, t.lap),
        };
        const key = JSON.stringify(pitState);
        if (key !== sim.lastPit) {
          const prev = sim.lastPit ? JSON.parse(sim.lastPit) : null;
          sim.lastPit = key;
          useGame.getState().setPit(pitState);
          // Radio once per call: "box, box" when it starts, and the tyre call once per stint.
          if (pitState.warn && !prev?.warn) audioEngine.playRadio();
          else if (pitState.tyreCall && !prev?.tyreCall && sim.tyreCallStint !== sim.tyres.stint) {
            sim.tyreCallStint = sim.tyres.stint;
            if (!pitState.warn) audioEngine.playRadio();
          }
        }
      }
      useGame.getState().setTelemetry({
        speed: Math.round(speed * 3.6),
        lap: t.lap,
        gear: v.reverse ? "R" : v.drivetrain.gear,
        rpm: Math.round(v.drivetrain.rpm),
        throttle: controls.throttle,
        brake: controls.brake,
        time: t.time,
        currentLapTime: t.currentLapTime,
        bestLapTime: t.bestLapTime,
        lastLapTime: t.lastLapTime,
        sector: t.sector,
        sectorTimes: [...t.sectorTimes],
        bestSectors: [...t.bestSectors],
        posX: x,
        posZ: z,
        forwardX: -Math.sin(yaw),
        forwardZ: -Math.cos(yaw),
        offTrack: v.surface === "grass" || v.surface === "gravel",
        isDrifting: drifting,
        reverse: v.reverse,
        delta: t.delta,
        lapEvents: t.lapEvents,
        lastLapWasBest: t.lastLapWasBest,
        surface: v.surface,
        reaction: sim.reaction ?? null,
        position: race?.position ?? null,
        field: race?.field ?? null,
        npcDots: race?.dots ?? null,
        order: race?.order ?? null, // lobby finale: the live order (HUD order tower)
        sectorElapsed: t.currentLapTime - t.sectorStart,
        lastSector: t.lastSector,
        battery: v.battery,
        boosting: v.boosting,
        tyres: sim.tyres
          ? {
              wear: sim.tyres.wear.map((w) => Math.round(w * 100) / 100),
              compound: sim.tyres.compound,
              stint: sim.tyres.stint,
              stintLaps: sim.tyres.stintLaps,
            }
          : null,
        lapTimes: [...t.lapTimes],
        lapValid: [...t.lapValid],
        strikes: t.strikes,
        lapDeleted: t.lapDeleted,
        limitEvents: t.limitEvents,
        lastLapDeleted: t.lastLapDeleted,
        cue:
          sim.cue && assists.cornerCue && isRacing
            ? {
                corner: sim.cue.corner,
                status: sim.cue.status,
                kind: sim.cue.kind,
                direction: sim.cue.direction,
                target: Math.round(sim.cue.target * 3.6),
                pastApex: sim.cue.pastApex,
                toApex: sim.cue.toApex,
                brakeIn: sim.cue.brakeIn,
              }
            : null,
        cornerResult: result
          ? {
              seq: sim.guide.resultSeq,
              corner: result.id,
              target: Math.round(result.target * 3.6),
              speed: Math.round(result.speed * 3.6),
              wide: result.wide,
            }
          : null,
      });
    }
  });

  return (
    <>
      <Lighting ref={sunRef} />
      <Terrain />
      <RaceTrack />
      <Scenery />
      <Effects ref={fxRef} />
      <RacingLineGuide ref={guideRef} />
      {mode === "grandprix" && <PitGuide ref={pitGuideRef} limitKmh={pitKmh} />}
      <group ref={carRef}>
        {/* Low graphics: the light car model and a soft blob instead of a real shadow. */}
        <HeroCar ref={heroRef} lite={quality === "low"} />
        {quality === "low" && <BlobShadow />}
      </group>
      {npcList.map((car, k) => (
        <group key={car.id} ref={(el) => (npcGroups.current[k] = el)}>
          <HeroCar ref={(h) => (npcCars.current[k] = h)} livery={car.livery} shadows={quality === "high"} lite />
          {pvp && <NameTag ref={(el) => (npcTags.current[k] = el)} name={car.name} />}
        </group>
      ))}
      {remoteList.map((car, k) => (
        <group key={`r${car.slot}`} ref={(el) => (remoteGroups.current[k] = el)} visible={false}>
          <HeroCar ref={(h) => (remoteCars.current[k] = h)} livery={car.colors} shadows={quality === "high"} lite />
          <NameTag ref={(el) => (remoteTags.current[k] = el)} name={car.teamName} />
        </group>
      ))}
    </>
  );
}
