// FILE: src/lib/connection.js
// WHAT: Network outage pause. Notices when the backend can't be reached during a round and freezes the round
//       (useConnection().frozenAt is set). The backend moves the deadline forward by the frozen time.
// WHERE ON THE SITE: No screen itself. RoundGuard shows the "Connection lost" overlay; every countdown, the
//                    coding auto-submit, the race and the pit solve clock stop while frozen.
// USED BY: services/api.js (feeds it), components/rounds/RoundGuard.jsx, hooks/useSecondsLeft.js,
//          components/round/RoundScreen.jsx, features/racing RaceView + PitStopPanel + hud/Hud

/*
 * How it fits together (the backend side is applyOutage in services/rounds.js):
 *   - During a round RoundGuard pings the backend every few seconds. Every response from the backend counts as
 *     "reachable" (noteOk); a request that never gets an answer, or the browser's 'offline' event, is a failure.
 *   - After minMs (10 s) with failures and no answer, the round freezes. frozenAt = the server time it froze:
 *     minMs after the last answer, or the first failure if that came later (a laptop waking from sleep never
 *     froze while it slept, so that time isn't paused).
 *   - While frozen every request carries X-Offline-Ms = how long it's been frozen. The backend credits that
 *     (never more than its own silence minus minMs) by moving the deadline forward.
 *   - RoundGuard unfreezes once a ping brings back the moved deadline, so the clock carries on from the same
 *     number it stopped at.
 * Nothing here is trusted by the backend beyond that: it caps the credit by what it saw itself.
 */
import { create } from 'zustand';
import { serverNow } from './serverClock.js';

// Same numbers as the backend's EVENT.outage (GET /config sends them; these are the fallback).
export const OUTAGE_DEFAULTS = { pingMs: 5000, minMs: 10000 };

// frozenAt: server time (ms) the round froze, or null while connected.
export const useConnection = create(() => ({ frozenAt: null }));

let settings = OUTAGE_DEFAULTS;
let lastOkAt = serverNow(); // last answer from the backend (server clock)
let failingSince = null; // first failure since that answer, or null
let watching = false; // only a round page freezes (RoundGuard)
let tickId = null;

const frozenAt = () => useConnection.getState().frozenAt;

function check() {
  if (!watching || frozenAt() !== null || failingSince === null) return;
  if (serverNow() - lastOkAt < settings.minMs) return;
  useConnection.setState({ frozenAt: Math.max(lastOkAt + settings.minMs, failingSince) });
}

// The backend answered (any HTTP status). Doesn't unfreeze by itself: RoundGuard does, with the new deadline.
export function noteOk() {
  lastOkAt = serverNow();
  failingSince = null;
}

// A request got no answer (offline, DNS, timeout, server down).
export function noteFailed() {
  if (failingSince === null) failingSince = serverNow();
  check();
}

export function unfreeze() {
  if (frozenAt() !== null) useConnection.setState({ frozenAt: null });
}

// ms frozen so far, for the X-Offline-Ms header, or null while connected.
export function offlineMs() {
  const at = frozenAt();
  return at === null ? null : Math.max(0, Math.round(serverNow() - at));
}

// "Now" for a countdown: the moment it froze while frozen, so the clock stands still.
export function clockNow() {
  return frozenAt() ?? serverNow();
}

// RoundGuard: start watching while a round is open. Returns the stop function.
export function watchConnection(config) {
  settings = { ...OUTAGE_DEFAULTS, ...(config ?? {}) };
  watching = true;
  lastOkAt = serverNow();
  failingSince = null;
  const onOffline = () => noteFailed();
  window.addEventListener('offline', onOffline);
  clearInterval(tickId);
  tickId = setInterval(check, 1000);
  return () => {
    watching = false;
    clearInterval(tickId);
    window.removeEventListener('offline', onOffline);
    unfreeze();
  };
}

// For tests.
export function resetConnection() {
  settings = OUTAGE_DEFAULTS;
  lastOkAt = serverNow();
  failingSince = null;
  watching = false;
  clearInterval(tickId);
  useConnection.setState({ frozenAt: null });
}
