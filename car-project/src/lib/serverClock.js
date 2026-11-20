// FILE: src/lib/serverClock.js
// WHAT: serverNow(): the backend's clock, read from the laptop's clock plus a measured correction.
// WHERE ON THE SITE: No screen. Every countdown (hub, coding, race, timing tower), the coding auto-submit and the
//                    pit stop's solve timer use it, so they all end exactly at the server's deadline.
// USED BY: services/api.js (feeds it), hooks/useSecondsLeft, hooks/useLockout, round/RoundScreen,
//          features/racing PitStopPanel + hud/Hud

/*
 * Deadlines come from the server (e.g. "coding ends at 10:30:00"). Comparing them with the laptop's own clock
 * goes wrong when that clock is off: 20 s fast = the countdown hits 0 and auto-submits 20 s early.
 *
 * Every backend response carries X-Server-Time (the server's clock when it sent the response). For each one:
 *   offset = server time - the laptop time halfway through the request
 * A quick round trip pins the moment down best, so we use the offset from the fastest of the last few responses.
 */

const SAMPLES_KEPT = 8;
const samples = []; // { roundTripMs, offsetMs }, newest last
let offsetMs = 0;

// Called by api.js after every response. header = the X-Server-Time value; sentAt / receivedAt = laptop clock.
export function noteServerTime(header, sentAt, receivedAt) {
  const serverMs = Number(header);
  if (!header || !Number.isFinite(serverMs)) return;
  const roundTripMs = Math.max(0, receivedAt - sentAt);
  samples.push({ roundTripMs, offsetMs: serverMs - (sentAt + receivedAt) / 2 });
  if (samples.length > SAMPLES_KEPT) samples.shift();
  let best = samples[0];
  for (const sample of samples) if (sample.roundTripMs < best.roundTripMs) best = sample;
  offsetMs = best.offsetMs;
}

// The server's time now, in ms since epoch. Same as Date.now() until the first response arrives.
export function serverNow() {
  return Date.now() + offsetMs;
}

// For tests.
export function resetServerClock() {
  samples.length = 0;
  offsetMs = 0;
}
