// FILE: src/lib/smoothClock.js
// WHAT: A server clock that never jumps. serverNow() (lib/serverClock.js) switches to a new correction whenever a
//       faster ping lands, so it can step a few ms at a time, and Date.now() itself can step when the PC syncs its
//       clock. Anything drawn from the clock 60x a second (the other players' cars) would visibly jump with it.
//       This one runs on performance.now() (steady) and slews toward the source by at most SLEW of real time, like
//       NTP does; only a big difference (a first sync, a sleep) is taken in one go.
// WHERE ON THE SITE: No screen. The lobby finale's live feed (features/racing/liveFeed.js).

const SLEW = 0.05; // catch up at most 50 ms per second
const JUMP_MS = 250; // further off than this: just take it

/** smoothClock(source) -> now(): ms on the source's clock, steady and never going backwards. */
export function smoothClock(source, perf = () => performance.now()) {
  let offset = null;
  let lastPerf = 0;
  let last = -Infinity;
  return function now() {
    const p = perf();
    const want = source() - p;
    if (offset === null || Math.abs(want - offset) > JUMP_MS) offset = want;
    else {
      const room = Math.max(0, p - lastPerf) * SLEW;
      offset += Math.max(-room, Math.min(room, want - offset));
    }
    lastPerf = p;
    last = Math.max(last, p + offset);
    return last;
  };
}
