// The auto-director for the projector's Watch view: picks which car to show and how, like a TV race director.
// Pure JS (no three.js, no React), so the tests drive it with made-up races.
//
// Every half second it scores what each car is doing:
//   overtake    the car just gained a place                                     (the best story)
//   battle      within a second of the car ahead, more if closing in            (show the chaser, the leader in view)
//   pit         in the pit lane / sitting in its box solving                    (pit wall camera)
//   leader      leading, more on the final laps
//   fresh tyres catching a car on old ones, undercut (pitted earlier and now ahead): part of the battle score
// A shot lasts 4-9 s, holds at least MIN_HOLD unless something much bigger happens, and never shows the same car with
// the same camera twice in a row. The start gets the gantry then the helicopter. Cars that are lost (no signal) or
// finished are never picked.
//
//   cars: [{ key, prog, position, gapMs (to the car ahead), inPit, inBox, lost, finished, index (track sample),
//            stopsDone, wear }]
//   race: { now (ms), sinceStart (s since lights out, negative before), laps }
//   nextSpot(index) -> a trackside spot the car reaches soon, or null
// stepDirector(director, cars, race, nextSpot) returns the current shot { key, kind, spot?, cutAt, reason }.
//
// Qualifying (race.kind = 'quali', an open-track time trial, nobody racing anybody) has its own stories:
//   pole / improved   just went top / found time on its best lap                (the best story, a few seconds)
//   flying            on a lap with purple / green sectors, more in the last sector
//   close             caught up with another car on track (a traffic story)
//   top               a top-3 car on track
// Quali cars: [{ key, position, best, index, onTrack, lost, finished, inPit, tone ('purple'|'green'|'yellow'|null,
// the latest live sector), sectorsDone (0-2 this lap), closeM (metres to the nearest car on track) }]

export const MIN_HOLD = 3000;
const SHOT_MIN = 4000;
const SHOT_MAX = 9000;
const THINK_EVERY = 500;
const OVERTAKE_MEMORY = 4000;
const MUCH_BIGGER = 1.6;

export function createDirector() {
  return { shot: null, lastThink: -Infinity, prev: new Map(), gained: new Map(), improved: new Map(), turn: 0, history: [] };
}

const IMPROVED_MEMORY = 5000;

function scoreQualiCar(car, race, improvedAt) {
  if (car.lost || car.finished || !car.onTrack) return { score: -1 };
  let best = { score: 4, reason: "quiet" };
  const take = (score, reason) => {
    if (score > best.score) best = { score, reason };
  };
  if (improvedAt != null && race.now - improvedAt < IMPROVED_MEMORY) take(car.position === 1 ? 92 : 80 - car.position, car.position === 1 ? "pole" : "improved");
  if (car.inPit) return { score: Math.min(best.score, 6), reason: best.reason === "quiet" ? "outlap" : best.reason };
  const hot = car.tone === "purple" ? 2 : car.tone === "green" ? 1 : 0;
  if (hot) take(44 + hot * 10 + (car.sectorsDone ?? 0) * 6, "flying");
  if (Number.isFinite(car.closeM) && car.closeM < 60) take(38 + (60 - car.closeM) / 4, "close");
  if (car.position <= 3 && car.best != null) take(22 - car.position, "top");
  return best;
}

function scoreCar(car, prev, race, gainedAt) {
  if (car.lost || car.finished) return { score: -1 };
  let best = { score: 4, reason: "quiet" };
  const take = (score, reason) => {
    if (score > best.score) best = { score, reason };
  };
  if (gainedAt != null && race.now - gainedAt < OVERTAKE_MEMORY) take(90, "overtake");
  if (car.inBox) take(42, "box");
  else if (car.inPit) take(52, "pit");
  if (car.position > 1 && Number.isFinite(car.gapMs) && car.gapMs < 1000 && !car.inPit) {
    let s = 60 + (1000 - car.gapMs) / 25;
    if (prev && Number.isFinite(prev.gapMs) && car.gapMs < prev.gapMs - 40) s += 12; // closing in
    take(s, "battle");
  }
  if (car.position === 1) take(race.sinceStart > 0 && car.prog > race.laps - 1 ? 58 : 22, "leader");
  return best;
}

// Which camera tells this story best. Alternates between the good options so cuts feel varied.
function pickKind(reason, car, turn, nextSpot, last) {
  const spot = nextSpot ? nextSpot(car.index) : null;
  let options;
  if (reason === "pit" || reason === "box") options = ["pit"];
  else if (reason === "pole" || reason === "improved") options = ["chase", "tcam", "heli"];
  else if (reason === "flying") options = spot ? ["trackside", "tcam", "chase"] : ["tcam", "chase", "heli"];
  else if (reason === "close") options = spot ? ["trackside", "chase", "far"] : ["chase", "far", "heli"];
  else if (reason === "battle" || reason === "overtake") options = spot ? ["trackside", "chase", "tcam"] : ["chase", "tcam", "far"];
  else if (reason === "leader") options = spot ? ["trackside", "heli", "chase"] : ["heli", "chase", "far"];
  else options = spot ? ["heli", "trackside", "far"] : ["heli", "far", "chase"];
  // Coming up to a banked corner: the banking shot is the one to show (pit stories still go to the pit camera).
  if (spot?.banking && options[0] !== "pit" && !(last && last.key === car.key && last.kind === "trackside")) {
    return { kind: "trackside", spot };
  }
  // Never the same car with the same camera twice in a row.
  const fresh = options.filter((k) => !(last && last.key === car.key && last.kind === k));
  const kind = (fresh.length ? fresh : options)[turn % (fresh.length || options.length)];
  return { kind, spot: kind === "trackside" ? spot : null };
}

export function stepDirector(d, cars, race, nextSpot = null) {
  const quali = race.kind === "quali";
  for (const car of cars) {
    const prev = d.prev.get(car.key);
    // Note who gained a place since last time (for "overtake"), or found time on their best lap (qualifying).
    if (quali) {
      if (prev && car.best != null && (prev.best == null || car.best < prev.best)) d.improved.set(car.key, race.now);
    } else if (prev && race.sinceStart > 3 && car.position < prev.position && !car.inPit) d.gained.set(car.key, race.now);
  }
  if (race.now - d.lastThink < THINK_EVERY && d.shot) return d.shot;
  d.lastThink = race.now;

  const live = cars.filter((c) => !c.lost && !c.finished);
  const held = d.shot ? race.now - d.shot.cutAt : Infinity;
  let next = null;

  if (quali) {
    // No start in a time trial: straight to the stories.
  } else if (race.sinceStart < 1.5 && cars.length) {
    // The start: the grid from the gantry, until the lights go out and the field gets going.
    next = { key: live[0]?.key ?? cars[0].key, kind: "gantry", reason: "start" };
  } else if (race.sinceStart < 9 && live.length) {
    const leader = live.find((c) => c.position === 1) ?? live[0];
    next = { key: leader.key, kind: "heli", reason: "start" };
  }
  if (!next && live.length && (quali || race.sinceStart >= 9)) {
    const scored = live
      .map((car) => ({ car, ...(quali ? scoreQualiCar(car, race, d.improved.get(car.key)) : scoreCar(car, d.prev.get(car.key), race, d.gained.get(car.key))) }))
      .filter((s) => s.score >= 0)
      .sort((a, b) => b.score - a.score);
    if (!scored.length) {
      for (const car of cars) d.prev.set(car.key, { position: car.position, gapMs: car.gapMs, best: car.best });
      return d.shot;
    }
    const top = scored[0];
    const current = d.shot ? scored.find((s) => s.car.key === d.shot.key) : null;
    const currentScore = current ? current.score : -1;
    const timeUp = held >= SHOT_MAX;
    const canCut = held >= MIN_HOLD;
    const bigger = top.score > Math.max(currentScore, 1) * MUCH_BIGGER && top.car.key !== d.shot?.key;
    // A fresh overtake elsewhere is worth cutting to as soon as the minimum hold is up.
    const urgentReason = quali ? top.reason === "pole" || top.reason === "improved" : top.reason === "overtake";
    const urgent = urgentReason && top.car.key !== d.shot?.key && d.shot?.reason !== top.reason;
    const stale = held >= SHOT_MIN && (top.car.key !== d.shot?.key || top.reason !== d.shot?.reason);
    if (!d.shot || !current || timeUp || (canCut && (bigger || urgent || stale))) {
      // Time's up on the same story: give the next best car a turn.
      let choice = top;
      if (timeUp && top.car.key === d.shot?.key && scored[1] && scored[1].score > 10) choice = scored[1];
      d.turn += 1;
      next = { key: choice.car.key, reason: choice.reason, ...pickKind(choice.reason, choice.car, d.turn, nextSpot, d.shot) };
    }
  }

  for (const car of cars) d.prev.set(car.key, { position: car.position, gapMs: car.gapMs, best: car.best });

  if (next && (!d.shot || next.key !== d.shot.key || next.kind !== d.shot.kind)) {
    d.shot = { ...next, cutAt: race.now };
    d.history.push(d.shot);
    if (d.history.length > 20) d.history.shift();
  }
  return d.shot;
}
