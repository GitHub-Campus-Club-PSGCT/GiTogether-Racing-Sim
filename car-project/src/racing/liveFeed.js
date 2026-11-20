// Live data for the lobby finale, shared between the host page and the 3D scene without going through React
// (it changes 20+ times a second). The host page (RaceView, or the projector's spectator view) fills it from the live
// connection; GameScene / SpectatorScene read it every frame.
//   remote   the other cars (remoteCars.js), fed with every snapshot
//   now()    the server's clock (ms); the host page passes lib/serverClock.js serverNow, used through a
//            smoothClock so the drawn cars never jump when the clock correction changes
import { createRemoteCars } from "./remoteCars.js";
import { smoothClock } from "../lib/smoothClock.js";

export const liveFeed = {
  remote: createRemoteCars(),
  now: () => Date.now(),
};

/** A fresh feed for a new session. now = the server clock. */
export function resetLiveFeed(now) {
  liveFeed.remote = createRemoteCars();
  if (now) liveFeed.now = smoothClock(now);
}
