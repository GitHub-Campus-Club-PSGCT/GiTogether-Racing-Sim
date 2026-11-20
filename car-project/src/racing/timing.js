// Timing-screen maths for the projector's timing tower (SpectatorView): sector colours, which sectors a row shows,
// how the tower pages, and a sector clock for cars nobody reports (the lobby's NPC fillers). Pure JS, tested.
//
// A row's sectors come in the backend's shape (services/live.js sectorView):
//   sec = { cur: { lap, s: [ms|null x3] } | null,   the lap in progress (only once it's newer than the last lap)
//           last: { n, ms, valid, s: [ms x3] | null } | null,   the last lap reported
//           pb: [ms|null x3] }   personal best per sector (valid laps)
// Colours, like F1 timing: purple = fastest of the session, green = this car's personal best, yellow = slower.

export const SECTORS = 3;
export const TIMES_MS = 7000; // the tower's times page
export const SECTORS_MS = 8000; // then its sectors page

const bestOf = (a, b) => (a == null ? b : b == null ? a : Math.min(a, b));

export function sectorTone(ms, pb, sessionBest) {
  if (ms == null) return null;
  if (sessionBest == null || ms <= sessionBest) return "purple";
  if (pb == null || ms <= pb) return "green";
  return "yellow";
}

// Session best per sector from every row's personal bests (and live sectors, so a purple shows the moment it lands).
export function sessionBests(rows) {
  const best = [null, null, null];
  for (const r of rows) {
    const sec = r.sec;
    if (!sec) continue;
    for (let i = 0; i < SECTORS; i++) {
      best[i] = bestOf(best[i], sec.pb?.[i] ?? null);
      best[i] = bestOf(best[i], sec.cur?.s?.[i] ?? null);
    }
  }
  return best;
}

// The three cells a row shows: the lap in progress where it has them, the last lap's otherwise (dimmed once the new
// lap has started; a deleted lap's are muted and struck through). null where there's nothing to show yet.
//   -> [{ ms, tone: 'purple'|'green'|'yellow'|'muted', stale, deleted } | null] x3
export function sectorCells(sec, sessionBest = [null, null, null]) {
  const out = [null, null, null];
  if (!sec) return out;
  const cur = sec.cur?.s ?? null;
  const started = Boolean(cur && cur.some((v) => v != null));
  const last = sec.last?.s ? sec.last : null;
  for (let i = 0; i < SECTORS; i++) {
    const pb = sec.pb?.[i] ?? null;
    if (cur && cur[i] != null) {
      // Live: compared with the bests before this lap (pb may not hold it yet).
      out[i] = { ms: cur[i], tone: sectorTone(cur[i], pb, sessionBest[i]), stale: false, deleted: false };
    } else if (last) {
      const ms = last.s[i];
      out[i] = { ms, tone: last.valid ? sectorTone(ms, pb, sessionBest[i]) : "muted", stale: started, deleted: !last.valid };
    }
  }
  return out;
}

// The latest sector that landed (for the director): its tone, or null.
export function latestTone(sec, sessionBest) {
  const cur = sec?.cur?.s;
  if (!cur) return null;
  for (let i = SECTORS - 1; i >= 0; i--) if (cur[i] != null) return sectorTone(cur[i], sec.pb?.[i] ?? null, sessionBest[i]);
  return null;
}

// "28.412" / "1:02.418": sector and lap times, set like a timing screen.
export function formatTime(ms, digits = 3) {
  if (ms == null || !Number.isFinite(ms)) return "";
  const total = ms / 1000;
  const m = Math.floor(total / 60);
  const s = total - m * 60;
  const sec = s.toFixed(digits);
  return m > 0 ? `${m}:${sec.padStart(digits + 3, "0")}` : sec;
}

// Paging: how many rows fit (the tower never shrinks its rows), then pages of even size (13 rows in pages of 12
// would leave a lonely 13th: 7 + 6 reads better).
export function towerPages(count, fit) {
  const per = Math.max(1, Math.floor(fit));
  if (count <= per) return { pages: 1, perPage: Math.max(count, 1) };
  const pages = Math.ceil(count / per);
  return { pages, perPage: Math.ceil(count / pages) };
}

// The tower's cycle: each page shows its times for TIMES_MS, then its sectors for SECTORS_MS, then the next page.
export function nextTowerStep({ page, set }, pages) {
  if (set === "times") return { page: Math.min(page, pages - 1), set: "sectors", hold: SECTORS_MS };
  return { page: (page + 1) % Math.max(1, pages), set: "times", hold: TIMES_MS };
}

// ---- A sector clock for a car with a progress value only (NPC fillers) ----
// prog = laps done + share of the lap. Times each third of a lap on the given clock; the first, partial sector after
// joining (or a jump backwards: a reset) isn't timed. Same output shape as the backend's sec.
export function createSectorClock() {
  return { seg: null, at: null, cur: null, last: null, pb: [null, null, null] };
}

export function stepSectorClock(c, prog, t) {
  if (!Number.isFinite(prog)) return c;
  const seg = Math.floor(prog * SECTORS);
  if (c.seg == null || seg < c.seg) {
    c.seg = seg;
    c.at = null;
    return c;
  }
  if (seg === c.seg) return c;
  if (seg === c.seg + 1 && c.at != null) {
    const i = c.seg % SECTORS;
    const lap = Math.floor(c.seg / SECTORS) + 1;
    const ms = Math.round(t - c.at);
    if (!c.cur || c.cur.lap !== lap) c.cur = { lap, s: [null, null, null] };
    c.cur.s[i] = ms;
    if (i === SECTORS - 1) {
      const s = c.cur.s;
      const full = s.every((v) => v != null);
      if (full) {
        s.forEach((v, k) => (c.pb[k] = bestOf(c.pb[k], v)));
        c.last = { n: lap, ms: s[0] + s[1] + s[2], valid: true, s: [...s] };
      }
      c.cur = null;
    }
  }
  c.seg = seg;
  c.at = t;
  return c;
}

export const sectorClockView = (c) => ({ cur: c.cur ? { lap: c.cur.lap, s: [...c.cur.s] } : null, last: c.last, pb: [...c.pb] });
