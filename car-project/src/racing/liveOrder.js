// Live race order for the lobby finale: who's ahead right now and by how much (the HUD order tower and the
// projector's Watch view). Same maths as the backend's services/liveOrder.js; keep the two in step.
//
// The race runs in real time, so where a car is on track already includes its driving AND its pit solve time (a team
// solving in the box is really parked while the others drive past). Time penalties can't be seen on track, so they're
// added on top, like an F1 "+5s". Each car keeps marks: the (server) time it first reached each 1/100 of a lap. The
// gap between two cars is how long ago the car ahead passed the spot the car behind is at now, interpolated.
//
//   cars: [{ key, prog, marks: number[], penMs }]   prog = laps done + share of the current lap
//   returns the same cars, best first, with behindMs (to the leader, penalties in), gapMs (to the car ahead), position
export const MARKS_PER_LAP = 100;
const FALLBACK_LAP_MS = 80000; // no marks for that spot (joined mid-race): estimate from progress

export const markIndex = (prog) => Math.max(0, Math.floor(prog * MARKS_PER_LAP));

// Remembers when the car first reached each mark up to prog (marks only move forward; a reset car doesn't rewind).
export function noteMarks(marks, prog, at) {
  const top = markIndex(prog);
  for (let i = marks.length; i <= top; i++) marks[i] = at;
  return marks;
}

// When `car` was at progress p (p <= car.prog), interpolated. null if it has no mark there.
export function timeAt(car, p, now) {
  const f = p * MARKS_PER_LAP;
  const i = Math.floor(f);
  const a = car.marks && car.marks[i];
  if (a == null) return null;
  let b = car.marks[i + 1];
  let pb = i + 1;
  if (b == null) {
    b = now;
    pb = car.prog * MARKS_PER_LAP;
  }
  if (pb <= i) return a;
  return a + (b - a) * Math.min(1, (f - i) / (pb - i));
}

export function liveOrder(cars, now) {
  const list = cars.filter((c) => Number.isFinite(c.prog));
  if (!list.length) return [];
  const leader = list.reduce((a, b) => (b.prog > a.prog ? b : a));
  const behind = (c) => {
    if (c === leader || c.prog >= leader.prog) return 0;
    const passed = timeAt(leader, c.prog, now);
    return passed != null ? Math.max(0, now - passed) : (leader.prog - c.prog) * FALLBACK_LAP_MS;
  };
  const rows = list.map((c) => ({ ...c, behindMs: behind(c) + (c.penMs || 0) - (leader.penMs || 0) }));
  // Level (e.g. everyone on the grid before lights out): grid order.
  rows.sort((a, b) => a.behindMs - b.behindMs || b.prog - a.prog || (a.grid ?? 0) - (b.grid ?? 0));
  const base = rows[0].behindMs;
  rows.forEach((r, i) => {
    r.behindMs -= base;
    r.gapMs = i === 0 ? 0 : r.behindMs - rows[i - 1].behindMs;
    r.position = i + 1;
  });
  return rows;
}
