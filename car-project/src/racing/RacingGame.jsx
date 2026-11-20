// The game. Standalone it's a free time trial; the event site (features/racing/RaceView.jsx) mounts it
// with a session (mode, laps, pit stops, resume state) and hooks for laps, the pit box and the finish.
// spectate: the projector's Watch view (features/racing/SpectatorView.jsx): no player car, no HUD or menus; the scene
// is SpectatorScene (the lobby's cars and the auto-director's camera) and the page draws its own overlay.
import { Suspense, useEffect, useRef, useState } from "react";
import { Canvas, useThree } from "@react-three/fiber";
import { PerformanceMonitor } from "@react-three/drei";
import { audioEngine } from "./audio";
import { useGame } from "./store";
import GameScene from "./scene/GameScene";
import SpectatorScene from "./scene/SpectatorScene";
import PostFX from "./scene/PostFX";
import Warmup from "./scene/Warmup";
import Hud from "./hud/Hud";
import Menus from "./hud/Menus";
import Loader from "./hud/Loader";
import Curtain from "./hud/Curtain";
import useHideCursor from "./hud/useHideCursor";
import { loadWorld } from "./scene/world/worldResource";

// Start building terrain and trees in a worker right away, in parallel with downloads.
loadWorld();
import "@fontsource/titillium-web/400.css";
import "@fontsource/titillium-web/600.css";
import "@fontsource/jetbrains-mono/400.css";
import "@fontsource/jetbrains-mono/500.css";
import "./hud/hud.css";

const SHOW_UI = new URLSearchParams(window.location.search).get("ui") !== "0";

// Render resolution (device pixel ratio range). Low renders under 1x: about half the pixels of 1x.
const DPR = { high: [1, 2], medium: [1, 1.25], low: [0.7, 0.7] };
// Low graphics also caps the frame rate (a 120 Hz screen would otherwise draw twice as often).
// ?nocap=1 turns the cap off (performance testing).
const LOW_FPS = 60;
const NO_CAP = new URLSearchParams(window.location.search).has("nocap");

/** Draws a frame at most `fps` times a second (the Canvas runs on demand while this is mounted). */
function FrameCap({ fps }) {
  const invalidate = useThree((s) => s.invalidate);
  useEffect(() => {
    let id;
    let last = 0;
    const tick = (t) => {
      id = requestAnimationFrame(tick);
      if (t - last >= 1000 / fps - 2) {
        last = t;
        invalidate();
      }
    };
    id = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(id);
  }, [fps, invalidate]);
  return null;
}

/**
 * session: { mode: "free" | "qualifying" | "grandprix", laps, requiredStops, stopsDone, pitSpeedKmh,
 *            warnLapsAhead, strategyName, resume: { lapTimes, lapValid, inBox } }
 * hooks:   { onStart(), onLap({ lap, timeMs, valid }), onBoxReached(), onFinish(results), onExit() }
 * inputLocked: true while the host shows its own overlay with inputs (the pit question).
 */
// paused (spectate only): stop drawing altogether, e.g. the projector's show is on another view; the scene stays loaded.
export default function RacingGame({ session = {}, hooks = {}, inputLocked = false, spectate = false, paused: hostPaused = false }) {
  const rootRef = useRef(null);
  // Fresh session before anything reads the store (the store outlives the component).
  // A state initializer runs once per mount, before the selectors below.
  const [ready] = useState(() => {
    useGame.getState().configureSession(session, hooks);
    return true;
  });
  const quality = useGame((s) => s.quality);
  const paused = useGame((s) => s.gameState === "paused");
  const pitting = useGame((s) => s.gameState === "pitting");
  const compiled = useGame((s) => s.compiled);
  const loaderDone = useGame((s) => s.loaderDone || !s.showLoader);
  const gameState = useGame((s) => s.gameState);
  useHideCursor(spectate ? "racing" : gameState, inputLocked); // no pointer over the track while driving (or watching)

  // Hooks can change identity between renders; keep the latest without resetting the session.
  useEffect(() => {
    if (ready) useGame.getState().setHooks(hooks);
  }, [hooks, ready]);

  useEffect(() => {
    useGame.getState().setInputLocked(inputLocked);
  }, [inputLocked]);

  // Reloaded inside the pit box: skip the title and lights, go straight back into the box.
  useEffect(() => {
    if (ready && loaderDone && gameState === "start" && session.resume?.inBox) {
      useGame.setState({ gameState: "pitting" });
    }
  }, [ready, loaderDone, gameState, session.resume?.inBox]);

  // The HUD scales with the game's width (base design is 1350 px wide). Menu cards
  // scale with its height so the tallest one (pause, ~760 px) fills about 90% of it,
  // and never get wider than ~45% of it.
  useEffect(() => {
    const el = rootRef.current;
    if (!el) return undefined;
    const apply = () => {
      const w = el.clientWidth || window.innerWidth;
      const h = el.clientHeight || window.innerHeight;
      const scale = Math.min(1.45, Math.max(0.8, w / 1350));
      const fit = Math.min((h - Math.max(48, h * 0.1)) / 760, w / 1150);
      const menuScale = Math.min(1.8, Math.max(0.6, fit));
      // The title card is ~850 px tall at scale 1 (settings + controls): keep all of it on screen.
      const titleScale = Math.max(0.55, (h - Math.max(48, h * 0.1)) / 850);
      el.style.setProperty("--hud-scale", scale.toFixed(3));
      el.style.setProperty("--menu-scale", menuScale.toFixed(3));
      el.style.setProperty("--title-scale", titleScale.toFixed(3));
    };
    apply();
    const ro = new ResizeObserver(apply);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Keyboard shortcuts: pause (Esc / P), reset (R), camera (C). Off while the host has an overlay up.
  useEffect(() => {
    if (spectate) return undefined;
    const onKey = (e) => {
      const { togglePause, resetCar, cycleCamera, gameState: state, inputLocked: locked, netFrozen } = useGame.getState();
      if (locked || netFrozen || state === "pitting") return;
      const key = e.key.toLowerCase();
      if (key === "escape" || key === "p") togglePause();
      else if (key === "r") {
        resetCar();
        // Resetting from the pause menu drops you straight back into the session.
        if (state === "paused") togglePause();
      }
      else if (key === "c") cycleCamera();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [spectate]);

  // Pause/resume the audio context alongside the race.
  useEffect(
    () =>
      useGame.subscribe((s, prev) => {
        if (s.gameState === "racing" && (prev.gameState === "paused" || prev.gameState === "pitting")) audioEngine.resume();
      }),
    [],
  );

  useEffect(() => () => audioEngine.dispose(), []);

  // Nothing moves while paused, parked in the pit box or after the session ends: draw only on demand.
  const finished = gameState === "finished";
  const still = paused || pitting || finished;
  const capped = quality === "low" && !NO_CAP;
  return (
    <div className="f1-game" ref={rootRef}>
      {/* The scene eases in a touch while paused, behind the frosted pause card. */}
      <div className="scene-layer" data-zoom={paused}>
        {ready && (
          <Canvas
            frameloop={!compiled || hostPaused ? "never" : still || capped ? "demand" : "always"}
            shadows="soft"
            flat
            dpr={DPR[quality]}
            camera={{ position: [0, 7, 48], fov: 65, near: 0.2, far: 3200 }}
            gl={{ antialias: false, stencil: false, powerPreference: "high-performance" }}
          >
            <color attach="background" args={["#a8b2c0"]} />
            <PerformanceMonitor flipflops={2} onDecline={() => useGame.getState().lowerQuality()} />
            {compiled && capped && !still && <FrameCap fps={LOW_FPS} />}
            <Suspense fallback={null}>
              {spectate ? <SpectatorScene /> : <GameScene />}
              <PostFX />
              <Warmup />
            </Suspense>
          </Canvas>
        )}
      </div>
      {ready && SHOW_UI && !spectate && <Hud />}
      {ready && SHOW_UI && !spectate && <Menus />}
      {ready && SHOW_UI && !spectate && <Curtain />}
      {ready && SHOW_UI && !spectate && <Loader />}
    </div>
  );
}
