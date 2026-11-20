// The projector's Watch view: what the 3D scene (SpectatorScene) and the broadcast overlay (SpectatorView) share.
import { create } from "zustand";

export const useSpectator = create(() => ({
  auto: true, // the auto-director picks the car and the camera
  manualKey: null, // a car (grid slot) picked by hand, when auto is off
  manualKind: "chase", // the camera for a hand-picked car (C cycles it)
  shot: null, // what's on screen: { key, kind, reason, cutAt }
  stinger: 0, // bumped to play the GiTogether stinger (a cut or a lobby change happens behind it)
  order: [], // the lobby's live order for the overlay (players + NPCs): [{ key, position, gapMs, penMs, ... }]
  leaderLap: 0,
  npcSectors: {}, // the lobby's NPC fillers' sectors, timed by the scene: { slot: sec } (timing.js shape)
  qualiRoster: [], // qualifying: the teams the scene can draw [{ key (team id), name, colors }]
  qualiRows: [], // qualifying: the timing rows (position, best, sec...) from the server, for the director
}));
