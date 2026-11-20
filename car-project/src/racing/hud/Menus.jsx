import { useCallback, useEffect, useState } from "react";
import { audioEngine } from "../audio";
import { useGame } from "../store";
import { liveFeed } from "../liveFeed";
import { CIRCUIT_LENGTH } from "../circuitDefinition";
import { formatTime, formatGap } from "./format";
import GlassLayer from "./GlassLayer";
import { useCountUp, usePresence } from "./motion";

// F1-style start: five red lights come on one per second, hold for a random
// moment, then all go out together. The race starts the instant they go out.
// Lobby finale: the lights run on the server clock instead, so they go out at the lobby's lights out on every
// screen at once (light 1 five seconds before, light 5 one second before). Until then a line counts down.
function StartLightsLayer({ open, onComplete, lightsOutAt }) {
  const { mounted, state } = usePresence(open, 240);
  if (!mounted) return null;
  return (
    <div className="lights-layer" data-state={state}>
      <StartLights onComplete={onComplete} active={open} lightsOutAt={lightsOutAt} />
    </div>
  );
}

const clock = (ms) => {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

function StartLights({ onComplete, active, lightsOutAt = null }) {
  const [lit, setLit] = useState(0);
  const [waitMs, setWaitMs] = useState(lightsOutAt ? lightsOutAt - liveFeed.now() : 0);

  // Lobby finale: "Lights out in 0:42" until the lights start coming on.
  useEffect(() => {
    if (!active || !lightsOutAt) return undefined;
    const id = setInterval(() => setWaitMs(lightsOutAt - liveFeed.now()), 250);
    return () => clearInterval(id);
  }, [active, lightsOutAt]);

  useEffect(() => {
    if (!active) return undefined;
    const setLights = useGame.getState().setStartLights;
    const timers = [];
    // Solo: lights from now on. Lobby: lights timed so the last one goes out exactly at lights out.
    const out = lightsOutAt ? lightsOutAt - liveFeed.now() : null;
    for (let i = 1; i <= 5; i++) {
      timers.push(
        setTimeout(() => {
          setLit(i);
          setLights(i);
          audioEngine.playBeep(false);
        }, out != null ? Math.max(0, out - (6 - i) * 1000) : i * 1000),
      );
    }
    const hold = out != null ? Math.max(0, out) : 5000 + 400 + Math.random() * 1200;
    timers.push(
      setTimeout(() => {
        setLit(0);
        setLights(0);
        audioEngine.playBeep(true);
        onComplete();
      }, hold),
    );
    return () => {
      timers.forEach(clearTimeout);
      setLights(0);
    };
  }, [onComplete, active]);

  return (
    <div className="f1-countdown-overlay">
      <div className="f1-start-lights lights-card">
        {Array.from({ length: 5 }, (_, i) => (
          <div key={i} className="f1-start-pod">
            <span className={i < lit ? "on" : ""} />
            <span className={i < lit ? "on" : ""} />
          </div>
        ))}
      </div>
      {lightsOutAt && waitMs > 5000 && <p className="lights-wait">Lights out in {clock(waitMs)}</p>}
    </div>
  );
}

const ASSISTS = [
  ["steering", "Steering assist"],
  ["speedSteer", "Speed-sensitive steering"],
  ["traction", "Traction control"],
  ["abs", "ABS"],
  ["stability", "Stability control"],
  ["cornerCue", "Corner speed cue"],
];

function Segmented({ value, options, onChange }) {
  const index = Math.max(0, options.findIndex(([v]) => v === value));
  return (
    <div className="menu-seg" style={{ "--n": options.length, "--i": index }}>
      <span className="menu-seg-thumb" aria-hidden="true" />
      {options.map(([v, label]) => (
        <button key={v} type="button" className={value === v ? "on" : ""} onClick={() => onChange(v)}>
          {label}
        </button>
      ))}
    </div>
  );
}

function Settings({ inSession = false }) {
  const quality = useGame((s) => s.quality);
  const setQuality = useGame((s) => s.setQuality);
  const assists = useGame((s) => s.assists);
  const toggleAssist = useGame((s) => s.toggleAssist);
  const setAssist = useGame((s) => s.setAssist);
  const cameraMode = useGame((s) => s.cameraMode);
  const muted = useGame((s) => s.muted);
  const setMuted = useGame((s) => s.setMuted);
  const setCamera = (mode) => useGame.setState({ cameraMode: mode });
  const setSound = (on) => {
    setMuted(!on);
    audioEngine.setMuted(!on);
  };
  return (
    <div className="menu-settings">
      <div className="menu-setting">
        <span>Graphics</span>
        <Segmented value={quality} onChange={setQuality} options={[["low", "Low"], ["medium", "Medium"], ["high", "High"]]} />
      </div>
      {inSession && (
        <div className="menu-setting">
          <span>Camera</span>
          <Segmented value={cameraMode} onChange={setCamera} options={[["chase", "Chase"], ["far", "Far"], ["tcam", "T-cam"]]} />
        </div>
      )}
      <div className="menu-setting">
        <span>Sound</span>
        <Segmented value={muted ? "off" : "on"} onChange={(v) => setSound(v === "on")} options={[["on", "On"], ["off", "Off"]]} />
      </div>
      <div className="menu-setting">
        <span>Racing line</span>
        <Segmented
          value={assists.racingLine}
          onChange={(v) => setAssist("racingLine", v)}
          options={[["off", "Off"], ["corners", "Corners"], ["full", "Full"]]}
        />
      </div>
      <div className="menu-assists" role="group" aria-labelledby="menu-assists-label">
        <span id="menu-assists-label" className="menu-assists-label">
          Assists
        </span>
        {ASSISTS.map(([key, label]) => (
          <label key={key} className={`menu-toggle ${assists[key] ? "on" : ""}`}>
            <span>{label}</span>
            <input type="checkbox" role="switch" checked={assists[key]} onChange={() => toggleAssist(key)} />
            <i aria-hidden="true" />
          </label>
        ))}
      </div>
    </div>
  );
}

function Controls() {
  return (
    <div className="menu-controls">
      <span><kbd>W</kbd><kbd>↑</kbd> Throttle</span>
      <span><kbd>S</kbd><kbd>↓</kbd> Brake / reverse</span>
      <span><kbd>A</kbd><kbd>D</kbd> Steer</span>
      <span><kbd>Shift</kbd> Boost</span>
      <span><kbd>C</kbd> Camera</span>
      <span><kbd>R</kbd> Reset</span>
      <span><kbd>Esc</kbd> Pause</span>
      <span className="menu-pad">Gamepad supported</span>
    </div>
  );
}

// Title card text per session mode. The event round names follow the site.
const TITLE = {
  free: ["GiTogether", "Qualifying"],
  qualifying: ["GiTogether", "Qualifying"],
  grandprix: ["GiTogether", "Grand Prix"],
};

// Same line as the original game: "5 laps · 4.66 km lap". Lobby finale: "Lobby 3 · grid slot 2 · 14 laps".
function sessionLine(session) {
  if (session.pvp) return `Lobby ${session.pvp.lobby} · grid slot ${session.pvp.you + 1} · ${session.laps} laps`;
  if (session.openTrack) return `Open track · as many laps as you like, the best one counts`;
  return `${session.laps} laps · ${(CIRCUIT_LENGTH / 1000).toFixed(2)} km lap`;
}

// Lobby finale, on the title card: time to lights out, or that the race is already on.
function LobbyCountdown({ lightsOutAt }) {
  const [left, setLeft] = useState(lightsOutAt - liveFeed.now());
  useEffect(() => {
    const id = setInterval(() => setLeft(lightsOutAt - liveFeed.now()), 250);
    return () => clearInterval(id);
  }, [lightsOutAt]);
  return <p className="menu-sub menu-lights">{left > 0 ? <>Lights out in <b>{clock(left)}</b></> : "The race is on. Every second counts from lights out"}</p>;
}

function SessionSummary() {
  const t = useGame((s) => s.telemetry);
  const laps = useGame((s) => s.session.laps);
  const openTrack = useGame((s) => s.session.openTrack);
  const last = t.lapTimes.length ? t.lapTimes[t.lapTimes.length - 1] : null;
  return (
    <div className="menu-summary">
      <div>
        <span>Lap</span>
        <b>
          {openTrack ? t.lap : `${Math.min(t.lap, laps)}/${laps}`}
        </b>
      </div>
      <div>
        <span>Best</span>
        <b className="purple">{formatTime(t.bestLapTime)}</b>
      </div>
      <div>
        <span>Last</span>
        <b>{formatTime(last)}</b>
      </div>
    </div>
  );
}

// Penalty / solve times: whole seconds under a minute ("+5 s"), m:ss above ("+5:00").
const fmtSpan = (ms) => {
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

/** One pit question's result: a status dot, its title, tests passed and the time it took. */
function PitResult({ pit, i }) {
  let state, text;
  if (pit.kind === "mcq") {
    state = pit.correct ? "good" : "bad";
    text = pit.correct ? "Correct" : "Wrong answer";
  } else {
    state = pit.total > 0 && pit.passed === pit.total ? "good" : pit.passed > 0 ? "part" : "bad";
    text = `${pit.passed}/${pit.total} tests`;
  }
  return (
    <div className="menu-pit" style={{ "--i": i }}>
      <i className={`menu-dot ${state}`} />
      <span className="menu-pit-name">
        <small>Stop {pit.index + 1}</small>
        {pit.title || "Pit question"}
      </span>
      <b>{text}</b>
      <em>
        {fmtSpan(pit.solveMs)}
        {pit.penaltyMs > 0 && <span className="menu-pen"> +{fmtSpan(pit.penaltyMs)}</span>}
      </em>
    </div>
  );
}

/**
 * Grand Prix debrief: the finale time exactly as it's scored (driving + pit solve time +
 * penalties), a few stats, and how each pit question went. No lap list: it's a race.
 */
function GrandPrixResults({ timeUp, closed }) {
  const results = useGame((s) => s.results);
  const t = useGame((s) => s.telemetry);
  const d = useGame((s) => s.debrief);
  const laps = useGame((s) => s.session.laps);
  const openTrack = useGame((s) => s.session.openTrack);
  const finale = useCountUp(d ? d.finaleTimeMs / 1000 : null, 900, 200);
  const best = results?.bestLap ?? t.bestLapTime;
  const penaltyMs = d ? d.testPenaltyMs + d.limitPenaltyMs + d.missedPenaltyMs + (d.adjustmentsMs ?? 0) : 0;
  const penalties = [];
  if (d?.deletedLaps) penalties.push([`${d.deletedLaps} ${d.deletedLaps === 1 ? "lap" : "laps"} deleted for track limits`, d.limitPenaltyMs]);
  if (d?.missedStops) penalties.push([`${d.missedStops} ${d.missedStops === 1 ? "stop" : "stops"} missed`, d.missedPenaltyMs]);
  // Race control's penalties (and any taken back), with their reasons.
  for (const a of d?.adjustments ?? []) penalties.push([`Race control · ${a.reason}`, a.ms]);
  return (
    <>
      <h2>{closed ? "Round closed" : timeUp ? "Time's up" : "Race complete"}</h2>
      {timeUp && (
        <p className="menu-sub">
          {closed ? "Race control closed the round." : "The clock ran out."} Every lap you finished counts.
        </p>
      )}
      <div className="menu-finale">
        <span>Finale time</span>
        <b>{d ? formatTime(finale) : "–:––.–––"}</b>
        <p>
          {d ? (
            <>
              Driving {formatTime(d.raceTimeMs / 1000)}
              <i>·</i>Pit stops {fmtSpan(d.solveMs)}
              {penaltyMs > 0 && (
                <>
                  <i>·</i>
                  <span className="menu-pen">Penalties +{fmtSpan(penaltyMs)}</span>
                </>
              )}
            </>
          ) : (
            "Adding up your pit stops"
          )}
        </p>
      </div>
      <div className="menu-results">
        <div>
          <span>Best lap</span>
          <b className="purple">{formatTime(best)}</b>
        </div>
        <div>
          <span>Top speed</span>
          <b>{results?.topSpeed != null ? `${results.topSpeed} km/h` : "–"}</b>
        </div>
        <div>
          <span>Laps</span>
          <b>
            {openTrack ? (d?.lapsDone ?? t.lapTimes.length) : `${d?.lapsDone ?? t.lapTimes.length}/${laps}`}
          </b>
        </div>
      </div>
      {d && d.pits.length > 0 && (
        <div className="menu-pits">
          {d.pits.map((pit, i) => (
            <PitResult key={pit.index} pit={pit} i={i} />
          ))}
        </div>
      )}
      {penalties.length > 0 && (
        <div className="menu-penalties">
          {penalties.map(([label, ms], k) => (
            <div key={`${label}-${k}`}>
              <span>{label}</span>
              <b className={ms > 0 ? "menu-pen" : ""}>{ms > 0 ? "+" : "−"}{fmtSpan(Math.abs(ms))}</b>
            </div>
          ))}
        </div>
      )}
    </>
  );
}

function Results() {
  const results = useGame((s) => s.results);
  const t = useGame((s) => s.telemetry);
  const endReason = useGame((s) => s.endReason);
  const mode = useGame((s) => s.session.mode);
  const total = useCountUp(results?.totalTime ?? null, 800, 260);
  const bestLap = useCountUp(results?.bestLap ?? t.bestLapTime ?? null, 800, 340);
  const best = results?.bestLap ?? t.bestLapTime;
  const openTrack = useGame((s) => s.session.openTrack);
  const closed = endReason === "closed";
  const timeUp = endReason === "timeup" || closed;
  if (mode === "grandprix") return <GrandPrixResults timeUp={timeUp} closed={closed} />;
  // Open-track qualifying: any number of laps, so no lap list (it would run off the card), just the count.
  const showLaps = timeUp || openTrack;
  let heading = "Session complete";
  if (closed) heading = "Round closed";
  else if (timeUp) heading = "Time's up";
  else if (mode === "grandprix") heading = "Race complete";
  return (
    <>
      <div className="menu-eyebrow">{timeUp ? "Session closed" : endReason === "ended" ? "Session ended" : "Chequered flag"}</div>
      <h2>{heading}</h2>
      {timeUp && (
        <p className="menu-sub">
          {closed ? "Race control closed the round." : "The clock ran out."} Every lap you finished is saved.
        </p>
      )}
      <div className="menu-results">
        <div>
          <span>Best lap</span>
          <b className="purple">{formatTime(bestLap)}</b>
        </div>
        <div>
          <span>{showLaps ? "Laps" : "Total time"}</span>
          <b>{showLaps ? t.lapTimes.length : formatTime(total)}</b>
        </div>
        <div>
          <span>Top speed</span>
          <b>{results?.topSpeed != null ? `${results.topSpeed} km/h` : "–"}</b>
        </div>
      </div>
      {!openTrack && t.lapTimes.length > 0 && (
        <div className="menu-laps">
          {t.lapTimes.map((time, i) => {
            const deleted = t.lapValid[i] === false;
            const isBest = !deleted && time === best;
            return (
              <div
                key={i}
                className={`menu-lap ${isBest ? "best" : ""} ${deleted ? "deleted" : ""}`}
                style={{ "--i": i }}
              >
                <span>Lap {i + 1}</span>
                <b>{formatTime(time)}</b>
                <em>{deleted ? "Deleted" : isBest ? "Best" : best == null ? "" : formatGap(time - best)}</em>
              </div>
            );
          })}
        </div>
      )}
      <div className="menu-sectors">
        {t.bestSectors.map((s, i) => (
          <span key={i}>
            S{i + 1} <b>{s != null ? s.toFixed(3) : "–"}</b>
          </span>
        ))}
      </div>
    </>
  );
}

/**
 * The pause menu. Open-track qualifying also offers "End session" (the host page's hooks.onEndEarly), behind a
 * confirmation in the same card: ending early is final, and the next round is a wait away. Lives inside the layer, so
 * the confirmation is gone the next time the menu opens.
 */
function PauseCard({ event, onResume, onRestart, onReset }) {
  const openTrack = useGame((s) => s.session.openTrack);
  const endEarly = useGame((s) => s.hooks.onEndEarly);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const canEnd = event && openTrack && typeof endEarly === "function";

  const end = async () => {
    setBusy(true);
    setError("");
    try {
      await endEarly();
    } catch (err) {
      setError(err?.message || "Couldn't end the session. Try again.");
      setBusy(false);
    }
  };

  if (confirming) {
    return (
      <>
        <h2 className="menu-swap">End your session now?</h2>
        <p className="menu-sub menu-swap">
          Your best lap so far counts, the lap you're on doesn't. After that it's a wait until the Grand Prix starts :)
        </p>
        <div className="menu-buttons menu-swap">
          <button type="button" className="menu-secondary" onClick={() => setConfirming(false)} disabled={busy}>
            Keep driving
          </button>
          <button type="button" className="menu-primary" onClick={end} disabled={busy}>
            {busy ? "Ending…" : "End session"}
          </button>
        </div>
        {error && <p className="menu-sub menu-swap" role="alert">{error}</p>}
      </>
    );
  }

  return (
    <>
      <h2>Paused</h2>
      <SessionSummary />
      <div className="menu-buttons">
        <button type="button" className="menu-primary" onClick={onResume}>
          Resume
        </button>
        {!event && (
          <button type="button" className="menu-secondary" onClick={onRestart}>
            Restart
          </button>
        )}
        {canEnd && (
          <button type="button" className="menu-secondary" onClick={() => setConfirming(true)}>
            End session
          </button>
        )}
      </div>
      <Settings inSession />
      <div className="menu-footer">
        <button type="button" className="menu-link" onClick={onReset}>
          Reset car to track <kbd>R</kbd>
        </button>
        <span>
          <kbd>Esc</kbd> to resume
        </span>
      </div>
    </>
  );
}

// Lobby finale: true once the lobby's lights have gone out (re-checked every quarter second).
function useLightsOut(lightsOutAt) {
  const [out, setOut] = useState(() => lightsOutAt != null && liveFeed.now() >= lightsOutAt);
  useEffect(() => {
    if (lightsOutAt == null) return undefined;
    const id = setInterval(() => setOut(liveFeed.now() >= lightsOutAt), 250);
    return () => clearInterval(id);
  }, [lightsOutAt]);
  return out;
}

export default function Menus() {
  const gameState = useGame((s) => s.gameState);
  const loaderDone = useGame((s) => s.loaderDone || !s.showLoader);
  const muted = useGame((s) => s.muted);
  const setGameState = useGame((s) => s.setGameState);
  const togglePause = useGame((s) => s.togglePause);
  const restart = useGame((s) => s.restartRace);
  const resetCar = useGame((s) => s.resetCar);
  const session = useGame((s) => s.session);
  const resumeLap = useGame((s) => s.telemetry.lap);
  const event = session.mode !== "free"; // an event round: one attempt, no restarts
  const [titleTop, titleBottom] = TITLE[session.mode] ?? TITLE.free;
  const resuming = event && (session.resume?.lapTimes?.length ?? 0) > 0;

  const pvp = session.pvp;
  const pvpStarted = useLightsOut(pvp?.lightsOutAt ?? null);
  const start = () => {
    audioEngine.init();
    audioEngine.resume();
    audioEngine.setMuted(muted);
    // Lobby finale after lights out (a late start, or a reload mid-race): straight into the race.
    if (pvp && liveFeed.now() >= pvp.lightsOutAt) {
      setGameState("racing");
      useGame.getState().hooks.onStart?.();
      return;
    }
    setGameState("countdown");
  };
  // Lights out: the race clock starts, and the host page is told.
  const handleCountdownComplete = useCallback(() => {
    setGameState("racing");
    useGame.getState().hooks.onStart?.();
  }, [setGameState]);
  const exit = () => useGame.getState().hooks.onExit?.();
  const resetAndResume = () => {
    resetCar();
    togglePause();
  };

  return (
    <>
      <StartLightsLayer open={gameState === "countdown"} onComplete={handleCountdownComplete} lightsOutAt={pvp?.lightsOutAt ?? null} />

      <GlassLayer
        open={gameState === "start" && loaderDone}
        scrim={false}
        align="left"
        className="menu-title"
        cardClassName="menu-panel"
      >
        <h1>
          {titleTop}
          <br />
          {titleBottom}
        </h1>
        <p className="menu-sub">{sessionLine(session)}</p>
        {pvp && !resuming && <LobbyCountdown lightsOutAt={pvp.lightsOutAt} />}
        {resuming && <p className="menu-sub">Picking up from lap {resumeLap}. The lap you were on when the page closed starts again.</p>}
        <button type="button" className="menu-primary" onClick={start}>
          {resuming ? "Resume session" : pvp ? (pvpStarted ? "Join the race" : "Start engine") : "Start session"}
        </button>
        <Settings />
        <Controls />
      </GlassLayer>

      <GlassLayer open={gameState === "paused"} cardClassName="menu-panel">
        <PauseCard event={event} onResume={togglePause} onRestart={restart} onReset={resetAndResume} />
      </GlassLayer>

      <GlassLayer open={gameState === "finished"} cardClassName="menu-panel wide">
        <Results />
        {event ? (
          <button type="button" className="menu-primary" onClick={exit}>
            Back to hub
          </button>
        ) : (
          <button type="button" className="menu-primary" onClick={restart}>
            New session
          </button>
        )}
      </GlassLayer>
    </>
  );
}
