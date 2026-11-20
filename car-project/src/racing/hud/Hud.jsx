// In-race HUD, laid out after modern F1 game broadcasts: lap panel (top left),
// sector bar (top right), dial cluster with battery/boost (bottom right), map.
import { useEffect, useId, useMemo, useState } from "react";
import { START_CONFIG, getCircuitSvgPath } from "../circuitDefinition";
import { PIT_X, PIT_Z, PIT_SAMPLES, sessionBox } from "../pitLane";
import { RULES } from "../rules";
import { pitWindows } from "../sim/tyreWear";
import { useGame } from "../store";
import { formatTime, formatGap } from "./format";
import { usePresence } from "./motion";
import CornerCue from "./CornerCue";
import LapOneCoach from "./LapOneCoach";
import { serverNow } from "../../lib/serverClock.js";
import { useConnection } from "../../lib/connection.js";

/** Small state flags (track limits, reverse) that pop in and out as glass lenses. */
function Flag({ show, className, children }) {
  const { mounted, state } = usePresence(show, 200);
  if (!mounted) return null;
  return (
    <div className={`hud-flag ${className}`} data-state={state}>
      {children}
    </div>
  );
}

const REV_START = 9200;
const REV_END = 11900;
const LEDS = 15;
const MAX_KMH = 360;

const formatDelta = formatGap;

/** SVG arc path, angles in degrees clockwise from 12 o'clock. */
function arc(cx, cy, r, from, to) {
  const p = (a) => {
    const rad = ((a - 90) * Math.PI) / 180;
    return [cx + r * Math.cos(rad), cy + r * Math.sin(rad)];
  };
  const [x0, y0] = p(from);
  const [x1, y1] = p(to);
  const large = to - from > 180 ? 1 : 0;
  return `M ${x0.toFixed(2)} ${y0.toFixed(2)} A ${r} ${r} 0 ${large} 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`;
}

const ARC_FROM = -135;
const ARC_TO = 135;

function Dial({ value, className, children }) {
  const v = Math.max(0, Math.min(1, value));
  return (
    <div className={`hud-dial ${className ?? ""}`}>
      <svg viewBox="0 0 120 120">
        <path d={arc(60, 60, 50, ARC_FROM, ARC_TO)} className="hud-dial-track" />
        {v > 0.002 && <path d={arc(60, 60, 50, ARC_FROM, ARC_FROM + (ARC_TO - ARC_FROM) * v)} className="hud-dial-fill" />}
      </svg>
      <div className="hud-dial-body">{children}</div>
    </div>
  );
}

function Delta({ value, big }) {
  if (value == null) return <span className={`hud-delta-pill none ${big ? "big" : ""}`}>–</span>;
  return (
    <span className={`hud-delta-pill ${value < 0 ? "faster" : "slower"} ${big ? "big" : ""}`}>{formatGap(value)}</span>
  );
}

/** "Time left" in the event round (the server's deadline; keeps running while paused, stops during a network outage). */
function RoundClock({ endsAt }) {
  const [now, setNow] = useState(serverNow); // the server's clock, like every other countdown
  const frozenAt = useConnection((s) => s.frozenAt);
  useEffect(() => {
    const id = setInterval(() => setNow(serverNow()), 500);
    return () => clearInterval(id);
  }, []);
  const left = Math.max(0, Math.ceil((new Date(endsAt).getTime() - (frozenAt ?? now)) / 1000));
  const cls = left <= 30 ? "out" : left <= 120 ? "low" : "";
  return (
    <>
      <span className="hud-k">Time left</span>
      <span className={`hud-v hud-round-clock ${cls}`}>
        {Math.floor(left / 60)}:{String(left % 60).padStart(2, "0")}
      </span>
      <span />
    </>
  );
}

const SESSION_TAG = { free: "Qualifying", qualifying: "Qualifying", grandprix: "Grand Prix" };
// Grand Prix: how many of the latest laps the timing tower lists.
const RECENT_LAPS = 3;

/** Timing tower: session + lap header, the current lap, best/last, pit stops, lap history. */
function TimingTower({ t }) {
  const session = useGame((s) => s.session);
  const best = t.bestLapTime;
  const currentLap = Math.min(t.lap, session.laps);
  const last = t.lapTimes.length ? t.lapTimes[t.lapTimes.length - 1] : null;
  // Lobby finale: the race order takes the lap list's place (and says the position itself).
  const showOrder = Boolean(session.pvp && t.order?.length);
  return (
    <div className="hud-tower hud-enter-left">
      <div className="hud-tower-head">
        <span className="hud-session-tag">{SESSION_TAG[session.mode] ?? "Qualifying"}</span>
        <span className="hud-lapcount">
          <small>Lap</small>
          <b>
            {session.openTrack ? currentLap : `${currentLap}/${session.laps}`}
          </b>
        </span>
      </div>
      <div className="hud-tower-current">
        <span className={`hud-current-time ${t.lapDeleted ? "deleted" : ""}`}>
          {formatTime(t.currentLapTime, { live: true })}
        </span>
        {t.lapDeleted ? <span className="hud-delta-pill big deleted">Deleted</span> : <Delta value={t.delta} big />}
      </div>
      <div className="hud-tower-grid">
        <span className="hud-k">Best</span>
        <span className="hud-v purple">{formatTime(best)}</span>
        <span />
        <span className="hud-k">Last</span>
        <span className="hud-v">{formatTime(last)}</span>
        <span className={`hud-v-delta ${last == null || last === best ? "" : "slower"}`}>
          {last == null || best == null || last === best ? "" : formatDelta(last - best)}
        </span>
        {session.roundEndsAt && <RoundClock endsAt={session.roundEndsAt} />}
        {t.position != null && !showOrder && (
          <>
            <span className="hud-k">Position</span>
            <span className="hud-v">
              P{t.position}/{t.field}
            </span>
            <span />
          </>
        )}
        {session.mode === "grandprix" && (
          <>
            <span className="hud-k">Stops</span>
            <span className={`hud-v hud-stops ${session.stopsDone >= session.requiredStops ? "done" : ""}`}>
              {session.stopsDone}/{session.requiredStops}
            </span>
            <span />
          </>
        )}
        {t.strikes > 0 && RULES.trackLimitWarnings != null && (
          <>
            <span className="hud-k">Limits</span>
            <span className={`hud-v hud-strikes ${t.lapDeleted ? "out" : ""}`}>
              {t.lapDeleted ? "Lap deleted" : `${t.strikes} of ${RULES.trackLimitWarnings} warnings`}
            </span>
            <span />
          </>
        )}
      </div>
      {showOrder && <OrderRows order={t.order} pvp={session.pvp} />}
      {!showOrder && t.lapTimes.length > 0 && (
        <div className="hud-history">
          {/* A race doesn't need every lap here: the Grand Prix shows the last few, qualifying all 5. */}
          {t.lapTimes.map((time, i) => {
            if ((session.mode === "grandprix" || session.openTrack) && i < t.lapTimes.length - RECENT_LAPS) return null;
            const deleted = t.lapValid[i] === false;
            const isBest = !deleted && time === best;
            return (
              <div key={i} className={`hud-history-row ${isBest ? "best" : ""} ${deleted ? "deleted" : ""}`}>
                <span>L{i + 1}</span>
                <span>{formatTime(time)}</span>
                <span>{deleted ? "Deleted" : isBest ? "Best" : best == null ? "" : formatDelta(time - best)}</span>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

/** Sector panel: three blocks coloured purple / green / yellow, live time in the current one. */
function SectorPanel({ t }) {
  const blocks = [0, 1, 2].map((i) => {
    if (i === t.sector) return { cls: "live", time: t.sectorElapsed };
    if (i > t.sector) return { cls: "", time: null };
    const time = t.sectorTimes[i];
    if (time == null) return { cls: "", time: null };
    const isBest = time <= (t.bestSectors[i] ?? Infinity) + 1e-6;
    return { cls: isBest ? "purple" : "yellow", time };
  });
  const ls = t.lastSector;
  return (
    <div className="hud-sectors hud-enter-right">
      <div className="hud-sector-blocks">
        {blocks.map((b, i) => (
          <div key={i} className={`hud-sector-block ${b.cls}`}>
            <span>S{i + 1}</span>
            <b>{b.time != null ? b.time.toFixed(b.cls === "live" ? 1 : 3) : "–"}</b>
          </div>
        ))}
      </div>
      <div className="hud-sectors-foot">
        <span>
          <small>Best lap</small> <b className="purple">{formatTime(t.bestLapTime)}</b>
        </span>
        {ls && ls.delta != null && (
          <span className="hud-last-sector">
            <small>S{ls.index + 1}</small> <Delta value={ls.delta} />
          </span>
        )}
      </div>
    </div>
  );
}

function Cluster({ t }) {
  const assists = useGame((s) => s.assists);
  const lit = Math.max(0, Math.min(LEDS, Math.round(((t.rpm - REV_START) / (REV_END - REV_START)) * LEDS)));
  const flash = t.rpm > REV_END - 150;
  const battery = t.battery ?? 1;
  const boostState = t.boosting ? "active" : battery > 0.05 ? "ready" : "charging";
  return (
    <div className="hud-cluster hud-enter-right">
      <div className="hud-pedals">
        <i className="brake" style={{ "--v": t.brake }} />
        <i className="throttle" style={{ "--v": t.throttle }} />
      </div>
      <Dial value={battery} className={`battery ${boostState}`}>
        <small>Battery</small>
        <b>{Math.round(battery * 100)}%</b>
      </Dial>
      <div className="hud-gearblock">
        <div className={`hud-leds ${flash ? "flash" : ""}`}>
          {Array.from({ length: LEDS }, (_, i) => (
            <i key={i} className={`${i < lit ? "on" : ""} ${i < 5 ? "g" : i < 10 ? "r" : "b"}`} />
          ))}
        </div>
        <div className="hud-gear">{t.gear}</div>
        <div className={`hud-boost ${boostState}`}>
          {boostState === "active" ? (
            "Overtake active"
          ) : boostState === "ready" ? (
            <>
              Overtake <kbd>Shift</kbd>
            </>
          ) : (
            "Charging"
          )}
        </div>
      </div>
      <Dial value={t.speed / MAX_KMH} className="speed">
        <small>km/h</small>
        <b>{t.speed}</b>
        <small className="rpm">{(t.rpm / 1000).toFixed(1)}k rpm</small>
      </Dial>
      <div className="hud-assists">
        {[["traction", "TC"], ["abs", "ABS"], ["stability", "ESC"], ["steering", "STR"], ["speedSteer", "SPD"]].map(([k, label]) => (
          <span key={k} className={assists[k] ? "on" : ""}>{label}</span>
        ))}
      </div>
    </div>
  );
}

function Minimap({ t }) {
  const circuitMap = useMemo(() => getCircuitSvgPath(240, 100), []);
  const mode = useGame((s) => s.session.mode);
  const ownBox = useGame((s) => sessionBox(s.session));
  const pitPath = useMemo(() => {
    let d = "";
    for (let i = 0; i < PIT_SAMPLES; i += 6) {
      const p = circuitMap.transformCoord(PIT_X[i], PIT_Z[i]);
      d += `${d ? " L" : "M"} ${p.svgX.toFixed(1)} ${p.svgZ.toFixed(1)}`;
    }
    return d;
  }, [circuitMap]);
  const box = circuitMap.transformCoord(ownBox.x, ownBox.z);
  const car = circuitMap.transformCoord(t.posX ?? START_CONFIG.x, t.posZ ?? START_CONFIG.z);
  const start = circuitMap.transformCoord(START_CONFIG.x, START_CONFIG.z);
  const heading = (Math.atan2(t.forwardZ || 0, t.forwardX || 1) * 180) / Math.PI;
  return (
    <div className="hud-map hud-enter-left">
      <svg viewBox="0 0 100 100">
        <path d={circuitMap.d} className="hud-map-edge" />
        <path d={circuitMap.d} className="hud-map-track" />
        {mode === "grandprix" && (
          <>
            <path d={pitPath} className="hud-map-pit" />
            <circle cx={box.svgX} cy={box.svgZ} r="1.6" className="hud-map-box" />
          </>
        )}
        <rect x={start.svgX - 0.6} y={start.svgZ - 3.2} width="1.2" height="6.4" fill="#fff" />
        {(t.npcDots ?? []).map(([nx, nz, color], k) => {
          const d = circuitMap.transformCoord(nx, nz);
          // Lobby finale: each car in its livery's colour.
          return <circle key={k} cx={d.svgX} cy={d.svgZ} r="2.2" className="hud-map-npc" style={color ? { fill: color } : undefined} />;
        })}
        <g transform={`translate(${car.svgX} ${car.svgZ}) rotate(${heading})`}>
          <circle r="3.4" className="hud-map-car" />
          <polygon points="5.2,0 1.6,-2 1.6,2" fill="#fff" />
        </g>
      </svg>
    </div>
  );
}

// Tyre wear colour bands (wear 0..1): fresh, used, past the cliff.
const tyreBand = (w) => (w >= 0.7 ? "worn" : w >= 0.4 ? "used" : "fresh");

// The car drawing (viewBox 0 0 120 200, nose up): each tyre's box.
const TYRES = [
  { id: "fl", x: 10, y: 30, w: 18, h: 34 },
  { id: "fr", x: 92, y: 30, w: 18, h: 34 },
  { id: "rl", x: 6, y: 144, w: 22, h: 40 },
  { id: "rr", x: 92, y: 144, w: 22, h: 40 },
];

/**
 * One tyre: dark rubber, the life left in the band colour rising from the bottom (clipped to
 * the tyre, so the colour runs edge to edge), and a hairline outline on top.
 */
function Tyre({ wear, x, y, w, h, order, clipId }) {
  return (
    <g className={`hud-tyre ${tyreBand(wear)}`}>
      <clipPath id={clipId}>
        <rect x={x} y={y} width={w} height={h} rx="5" />
      </clipPath>
      <g clipPath={`url(#${clipId})`}>
        <rect x={x} y={y} width={w} height={h} className="hud-tyre-rubber" />
        <rect
          x={x}
          y={y}
          width={w}
          height={h}
          className="hud-tyre-life"
          // A fresh set refills front to back, one tyre a beat after the other.
          style={{ transform: `scaleY(${Math.max(0, 1 - wear)})`, transitionDelay: `${order * 40}ms` }}
        />
      </g>
      <rect x={x + 0.5} y={y + 0.5} width={w - 1} height={h - 1} rx="4.5" className="hud-tyre-case" />
    </g>
  );
}

/** Our car, top down: wings, nose, sidepods, halo, suspension. A solid body, not a wireframe. */
function TyreCar({ wear }) {
  const clip = `tyre${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`; // safe inside url(#...)
  return (
    <svg viewBox="0 0 120 200" className="hud-tyres-car" aria-hidden="true">
      <g className="hud-car-arms">
        <path d="M53 42 L28 38 M53 52 L28 56 M67 42 L92 38 M67 52 L92 56" />
        <path d="M47 160 L28 156 M47 168 L28 172 M73 160 L92 156 M73 168 L92 172" />
      </g>
      <g className="hud-car-body">
        <path d="M12 14 C34 8 86 8 108 14 L108 23 C86 18 34 18 12 23 Z" />
        <path d="M8 7 h5 v20 h-5 Z M107 7 h5 v20 h-5 Z" />
        <path d="M55 14 Q60 8 65 14 L67.5 62 L52.5 62 Z" />
        <path d="M52.5 62 L67.5 62 C69 70 72 76 82 82 C89 86 90 93 90 101 L89 136 C88 147 80 153 75 161 L71 174 L49 174 L45 161 C40 153 32 147 31 136 L30 101 C30 93 31 86 38 82 C48 76 51 70 52.5 62 Z" />
        <path d="M48 174 L72 174 L75 183 L45 183 Z" />
        <path d="M30 186 H90 V196 H30 Z M25 181 h5 v17 h-5 Z M90 181 h5 v17 h-5 Z" />
      </g>
      <path d="M54 78 C54 71 66 71 66 78 L66 98 C66 103 54 103 54 98 Z" className="hud-car-cockpit" />
      <path d="M50.5 82 C50.5 67 69.5 67 69.5 82 M60 68 V63" className="hud-car-halo" />
      <path d="M60 106 V166 M37 90 h9 M74 90 h9" className="hud-car-lines" />
      {TYRES.map((t, i) => (
        <Tyre key={t.id} wear={wear[i]} order={i} clipId={`${clip}-${t.id}`} x={t.x} y={t.y} w={t.w} h={t.h} />
      ))}
    </svg>
  );
}

/** Laps of the race: done, this one, the rest; the pit windows tinted in the pit guide's blue. */
function LapStrip({ laps, lap, windows, stopsDone }) {
  return (
    <div className="hud-laps" aria-hidden="true">
      {Array.from({ length: laps }, (_, i) => {
        const n = i + 1;
        const w = windows.findIndex((win) => n >= win.from && n <= win.to);
        const cls = [
          n < lap ? "done" : n === lap ? "now" : "",
          w >= 0 ? (w < stopsDone ? "window used" : "window") : "",
        ].join(" ");
        return <i key={n} className={cls} />;
      })}
    </div>
  );
}

/**
 * Tyre wear (Grand Prix): our car with each tyre's wear, the compound, and the
 * race as a strip of laps with the pit window, so "when to pit" reads at a glance.
 */
function TyrePanel({ t }) {
  const session = useGame((s) => s.session);
  const tyreCall = useGame((s) => s.pit.tyreCall);
  const tyres = t.tyres;
  if (!tyres) return null;
  const owed = Math.max(0, session.requiredStops - session.stopsDone);
  const lap = Math.min(t.lap, session.laps);
  const windows = pitWindows(session.laps, session.requiredStops);
  let foot;
  if (owed > 0) {
    const win = windows[session.stopsDone];
    if (tyreCall || (win && lap > win.to)) foot = { cls: "call", text: "Box this lap" };
    else if (win && lap >= win.from) foot = { cls: "open", text: `Window open · box by lap ${win.to}` };
    else if (win) foot = { cls: "", text: `Pit window · laps ${win.from}–${win.to}` };
  } else {
    foot = { cls: "", text: "No stops left · bring it home" };
  }
  const compound = tyres.compound.toLowerCase();
  return (
    <div className={`hud-tyres ${compound} hud-enter-left`}>
      <div className="hud-tyres-head">
        <span className="hud-compound">
          <i>{tyres.compound[0]}</i>
          {tyres.compound}
        </span>
      </div>
      <div className="hud-tyres-body">
        <TyreCar wear={tyres.wear} />
        {TYRES.map((pos, i) => (
          <span key={pos.id} className={`hud-tyre-fig ${pos.id}`}>
            {Math.round(tyres.wear[i] * 100)}
            <small>%</small>
          </span>
        ))}
      </div>
      <LapStrip laps={session.laps} lap={lap} windows={windows} stopsDone={session.stopsDone} />
      {foot && <div className={`hud-tyres-foot ${foot.cls}`}>{foot.text}</div>}
    </div>
  );
}

/**
 * Shows a short-lived toast whenever `trigger` changes to a new non-null value.
 * The toast is marked `leaving` 160ms before it unmounts so it can fade out.
 */
function useToast(trigger, build, ms = 3200) {
  const [toast, setToast] = useState(null);
  useEffect(() => {
    if (trigger == null || trigger === 0) return undefined;
    const show = setTimeout(() => setToast({ value: build(), leaving: false }), 0);
    const leave = setTimeout(() => setToast((t) => (t ? { ...t, leaving: true } : t)), ms - 160);
    const hide = setTimeout(() => setToast(null), ms);
    return () => {
      clearTimeout(show);
      clearTimeout(leave);
      clearTimeout(hide);
    };
    // Fire only when the trigger changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [trigger]);
  return toast;
}

/**
 * Track-limit flags. A warning pops up briefly for each strike; once the lap is
 * deleted, "lap deleted" stays up until the car starts the next lap.
 */
function LimitsFlag({ t }) {
  const penalty = useGame((s) => s.session.deletedLapPenaltySec);
  const toast = useToast(t.limitEvents, () => ({ strikes: t.strikes, deleted: t.lapDeleted }), 2400);
  const v = toast?.value;
  const warnings = RULES.trackLimitWarnings;
  const warning = !!toast && !toast.leaving && !v.deleted;
  // While closing after a new lap starts, keep showing the deleted message.
  const deletedMsg = t.lapDeleted || !v || v.deleted;
  const lastWarning = v && !v.deleted && v.strikes === warnings;
  return (
    <Flag show={t.lapDeleted || warning} className={deletedMsg ? "bad" : "warn"}>
      {deletedMsg
        ? `Track limits · lap deleted${penalty ? `, +${penalty} s` : ""}`
        : `Track limits · warning ${v?.strikes ?? 0} of ${warnings}${lastWarning ? ", next one deletes the lap" : ""}`}
    </Flag>
  );
}

/** Broadcast-style banners: wipe in from the left, leave faster than they arrive. */
function Banners({ t }) {
  const penalty = useGame((s) => s.session.deletedLapPenaltySec);
  const lap = useToast(t.lapEvents, () => ({
    lap: t.lapTimes.length,
    time: t.lastLapTime,
    best: t.lastLapWasBest,
    deleted: t.lastLapDeleted,
    delta: t.lastLapWasBest || t.bestLapTime == null ? null : t.lastLapTime - t.bestLapTime,
  }));
  const reaction = useToast(t.reaction, () => t.reaction, 2600);
  const show = lap ?? (reaction ? { reaction: reaction.value, leaving: reaction.leaving } : null);
  if (!show) return null;
  if (show.reaction != null) {
    return (
      <div className="hud-banner" data-state={show.leaving ? "closed" : "open"}>
        <span className="hud-banner-tag">Reaction</span>
        <b className="hud-banner-time">{show.reaction.toFixed(3)} s</b>
      </div>
    );
  }
  const v = show.value;
  return (
    <div
      className={`hud-banner ${v.best ? "best" : ""} ${v.deleted ? "deleted" : ""}`}
      data-state={show.leaving ? "closed" : "open"}
    >
      <span className="hud-banner-tag">Lap {v.lap}</span>
      <b className="hud-banner-time">{formatTime(v.time)}</b>
      {v.deleted ? <em>Deleted · track limits{penalty ? ` · +${penalty} s` : ""}</em> : v.best ? <em>Personal best</em> : <Delta value={v.delta} />}
    </div>
  );
}

/**
 * Pit lane cues (Grand Prix): "Box, box" when a stop is due, the speed limiter, the distance
 * to the team's box, and the forced stop on the last lap.
 */
function PitFlags() {
  const pit = useGame((s) => s.pit);
  const session = useGame((s) => s.session);
  const lapsLeft = useGame((s) => s.session.laps - s.telemetry.lap + 1);
  const box = pit.toBox != null;
  let banner = null;
  if (pit.takeover && !pit.autoPit) banner = { cls: "bad", text: "Pit stop required · bringing the car in" };
  else if (pit.warn) {
    const owe = pit.owed === 1 ? "1 stop to make" : `${pit.owed} stops to make`;
    banner = { cls: "warn", text: lapsLeft <= 1 ? `Box, box · last lap, ${owe}` : `Box, box · ${owe}, ${lapsLeft} laps left` };
  } else if (pit.tyreCall) banner = { cls: "warn", text: "Tyres are going off · box this lap" };
  // The pit window opening: a short call, once per window (the chevrons and the tyre panel carry it after that).
  // Latched per stop so leaving the window or entering the pit lane never cuts it off or brings it back.
  const [windowCalled, setWindowCalled] = useState(0);
  const stopNo = session.stopsDone + 1;
  if (pit.inWindow && windowCalled < stopNo) setWindowCalled(stopNo); // React's "adjust state while rendering"
  const win = pitWindows(session.laps, session.requiredStops)[stopNo - 1];
  const windowCall = useToast(windowCalled, () => (win ? `Pit window open · box by lap ${win.to}` : "Pit window open"), 6000);
  if (!banner && windowCall && !windowCall.leaving && pit.inWindow) banner = { cls: "info", text: windowCall.value };
  return (
    <>
      <Flag show={Boolean(banner)} className={`pit ${banner?.cls ?? "warn"}`}>
        {banner?.text}
      </Flag>
      <Flag show={pit.limiter} className="info limiter">
        Pit limiter <b>{session.pitSpeedKmh} km/h</b>
      </Flag>
      <Flag show={box} className="info box">
        {pit.autoPit ? (
          <>
            Taking you to your box <b>{pit.toBox} m</b>
          </>
        ) : pit.toBox > 2 ? (
          <>
            Your box <b>{pit.toBox} m</b> · stop between the lines
          </>
        ) : (
          "Brake, you're in the box"
        )}
      </Flag>
    </>
  );
}

// Lobby finale: the live order, inside the timing tower where the lap times sit in a solo race. Position, the car's
// colours, name, gap to the car ahead (penalties included, shown as "+10s"), pit stops made (filled) and owed
// (hollow), "Pit" while in the pit lane. Your row is lifted.
function OrderRows({ order, pvp }) {
  const bySlot = new Map(pvp.slots.map((s) => [s.slot, s]));
  return (
    <div className="hud-order inline" aria-label="Race order">
      <ol>
        {order.map((row) => {
          const slot = bySlot.get(row.slot) ?? {};
          const name = row.name ?? slot.teamName;
          return (
            <li key={row.slot} className={`${row.you ? "you" : ""} ${row.lost ? "lost" : ""}`}>
              <b className="hud-order-pos">{row.position}</b>
              <i className="hud-order-swatch" style={{ background: slot.colors?.base, borderColor: slot.colors?.accent }} />
              <span className="hud-order-name">{name}</span>
              <span className="hud-order-gap">
                {row.inPit ? <em className="pit">Pit</em> : row.position === 1 ? "" : `+${(row.gapMs / 1000).toFixed(1)}`}
              </span>
              <span className="hud-order-pen">{row.penMs > 0 ? `+${Math.round(row.penMs / 1000)}s` : ""}</span>
              <span className="hud-order-stops" aria-label={`${row.stopsDone} of ${row.stops} stops`}>
                {Array.from({ length: row.stops }, (_, k) => (
                  <i key={k} className={k < row.stopsDone ? "done" : ""} />
                ))}
              </span>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

// Lobby finale: race control's messages ("10 minutes left") and penalties, each up for a few seconds.
function RaceControlFlags() {
  const msg = useGame((s) => s.raceControl);
  const pen = useGame((s) => s.penaltyNote);
  const m = useToast(msg?.at, () => msg.text, 7000);
  const p = useToast(pen?.at, () => pen, 7000);
  return (
    <>
      <Flag show={Boolean(m) && !m.leaving} className="info rc">
        <small>Race control</small> {m?.value}
      </Flag>
      <Flag show={Boolean(p) && !p.leaving} className="bad rc-pen">
        {p?.value.ms > 0 ? `Penalty +${Math.round(p.value.ms / 1000)} s` : `Penalty taken back ${Math.round(p?.value.ms / 1000)} s`}
        {p?.value.reason ? ` · ${p.value.reason}` : ""}
      </Flag>
    </>
  );
}

export default function Hud() {
  const t = useGame((s) => s.telemetry);
  const gameState = useGame((s) => s.gameState);
  const live = gameState === "racing" || gameState === "countdown";

  if (gameState === "start" || gameState === "finished") return null;

  return (
    <div className="hud">
      <div className={`hud-boost-glow ${t.boosting && gameState === "racing" ? "on" : ""}`} />
      <div className="hud-hint">
        <kbd>Esc</kbd> Menu
      </div>
      {live && <TimingTower t={t} />}
      {live && <SectorPanel t={t} />}
      {live && <Cluster t={t} />}
      {live && <Minimap t={t} />}
      {live && <TyrePanel t={t} />}
      <RaceControlFlags />
      {live && <Banners t={t} />}
      {gameState === "racing" && <CornerCue t={t} />}
      <LapOneCoach t={t} />
      {gameState === "racing" && <LimitsFlag t={t} />}
      <Flag show={t.reverse && gameState === "racing"} className="info">
        Reverse
      </Flag>
      {gameState === "racing" && <PitFlags />}
    </div>
  );
}
