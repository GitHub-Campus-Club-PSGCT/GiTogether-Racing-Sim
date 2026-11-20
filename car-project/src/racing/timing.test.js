import { describe, expect, it } from "vitest";
import {
  sectorTone, sessionBests, sectorCells, latestTone, formatTime, towerPages, nextTowerStep,
  createSectorClock, stepSectorClock, sectorClockView, TIMES_MS, SECTORS_MS,
} from "./timing";

describe("sector colours", () => {
  it("purple for the session best, green for a personal best, yellow otherwise", () => {
    expect(sectorTone(20000, 21000, 20500)).toBe("purple");
    expect(sectorTone(20500, 20500, 20500)).toBe("purple");
    expect(sectorTone(20800, 21000, 20500)).toBe("green");
    expect(sectorTone(21200, 21000, 20500)).toBe("yellow");
    expect(sectorTone(21200, null, 20500)).toBe("green"); // first timed lap
    expect(sectorTone(null, 1, 1)).toBe(null);
  });

  it("session bests take personal bests and live sectors", () => {
    const rows = [
      { sec: { pb: [20000, 22000, null], cur: null } },
      { sec: { pb: [21000, 21500, 19000], cur: { lap: 4, s: [19900, null, null] } } },
      { sec: null },
    ];
    expect(sessionBests(rows)).toEqual([19900, 21500, 19000]);
  });
});

describe("sector cells", () => {
  const best = [20000, 21000, 22000];
  it("shows the last lap until the next lap's first sector lands, then dims the rest", () => {
    const last = { n: 3, ms: 64000, valid: true, s: [20500, 21000, 22500] };
    const before = sectorCells({ cur: null, last, pb: [20000, 21000, 22500] }, best);
    expect(before.map((c) => c.tone)).toEqual(["yellow", "purple", "green"]);
    expect(before.every((c) => !c.stale)).toBe(true);
    const during = sectorCells({ cur: { lap: 4, s: [19800, null, null] }, last, pb: [20000, 21000, 22500] }, [19800, 21000, 22000]);
    expect(during[0]).toEqual({ ms: 19800, tone: "purple", stale: false, deleted: false });
    expect(during[1].stale).toBe(true);
    expect(during[2].ms).toBe(22500);
  });

  it("mutes a deleted lap and leaves empty cells empty", () => {
    const cells = sectorCells({ cur: null, last: { n: 1, ms: 64000, valid: false, s: [1, 2, 3] }, pb: [null, null, null] }, best);
    expect(cells.every((c) => c.tone === "muted" && c.deleted)).toBe(true);
    expect(sectorCells({ cur: null, last: null, pb: [null, null, null] }, best)).toEqual([null, null, null]);
    expect(sectorCells(null, best)).toEqual([null, null, null]);
  });

  it("latest tone is the newest live sector's", () => {
    expect(latestTone({ cur: { lap: 2, s: [20000, 21500, null] }, pb: [20000, 21000, null] }, best)).toBe("yellow");
    expect(latestTone({ cur: null }, best)).toBe(null);
  });
});

describe("format", () => {
  it("sets sector and lap times", () => {
    expect(formatTime(28412)).toBe("28.412");
    expect(formatTime(87412)).toBe("1:27.412");
    expect(formatTime(62005)).toBe("1:02.005");
    expect(formatTime(null)).toBe("");
  });
});

describe("tower paging", () => {
  it("one page when everything fits, even pages otherwise", () => {
    expect(towerPages(5, 12)).toEqual({ pages: 1, perPage: 5 });
    expect(towerPages(13, 12)).toEqual({ pages: 2, perPage: 7 });
    expect(towerPages(45, 12)).toEqual({ pages: 4, perPage: 12 });
    expect(towerPages(0, 12)).toEqual({ pages: 1, perPage: 1 });
  });

  it("cycles times then sectors per page", () => {
    let step = { page: 0, set: "times" };
    const seen = [];
    for (let k = 0; k < 6; k++) {
      step = nextTowerStep(step, 3);
      seen.push(`${step.page}:${step.set}:${step.hold}`);
    }
    expect(seen).toEqual([
      `0:sectors:${SECTORS_MS}`, `1:times:${TIMES_MS}`, `1:sectors:${SECTORS_MS}`,
      `2:times:${TIMES_MS}`, `2:sectors:${SECTORS_MS}`, `0:times:${TIMES_MS}`,
    ]);
  });
});

describe("sector clock (NPC fillers)", () => {
  it("times each third of a lap, skipping the partial first one", () => {
    const c = createSectorClock();
    stepSectorClock(c, 0.1, 0); // joined mid-S1: not timed
    stepSectorClock(c, 0.34, 5000); // S1 boundary: clock starts
    stepSectorClock(c, 0.67, 26000); // S2 = 21 s
    expect(sectorClockView(c).cur).toEqual({ lap: 1, s: [null, 21000, null] });
    stepSectorClock(c, 1.01, 48000); // S3 = 22 s: lap 1 had no S1, so no full lap
    expect(c.last).toBe(null);
    stepSectorClock(c, 1.34, 68000);
    stepSectorClock(c, 1.67, 89000);
    stepSectorClock(c, 2.0, 111000);
    expect(c.last).toEqual({ n: 2, ms: 63000, valid: true, s: [20000, 21000, 22000] });
    expect(c.pb).toEqual([20000, 21000, 22000]);
    expect(c.cur).toBe(null);
  });

  it("a jump backwards restarts the clock", () => {
    const c = createSectorClock();
    stepSectorClock(c, 0.34, 0);
    stepSectorClock(c, 0.2, 1000);
    stepSectorClock(c, 0.34, 2000);
    expect(c.cur).toBe(null);
  });
});
