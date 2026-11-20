// The projector's Watch view in 3D: the circuit with one lobby's cars and no player car. The other players come from
// the live feed (liveFeed.js), the NPC fillers run on the shared race clock exactly like on the players' screens
// (npc.js), and the camera is the auto-director's (director.js + broadcast.js), or a car picked by hand.
// The session (store) carries the lobby; switching lobby swaps session.pvp and everything here follows.
// In qualifying (session.quali) the scene is QualiSpectatorScene instead: the time trial's cars, no lobby.
import { useEffect, useMemo, useRef } from "react";
import { useFrame } from "@react-three/fiber";
import { PIT_BOXES } from "../pitLane";
import { NPC_CARS, createLobbyNpcs, stepLobbyNpcs, npcProgress } from "../npc";
import { liveFeed } from "../liveFeed";
import { sampleCar, FLAG } from "../remoteCars";
import { liveOrder, noteMarks } from "../liveOrder";
import { createDirector, stepDirector } from "../director";
import { useGame } from "../store";
import { useSpectator } from "../spectatorStore";
import Lighting from "./Lighting";
import { LIGHTS, updateSun } from "./sun";
import Terrain from "./Terrain";
import RaceTrack from "./RaceTrack";
import Scenery from "./Scenery";
import HeroCar from "./HeroCar";
import NameTag from "./NameTag";
import { nextTrackside, updateBroadcastCamera } from "./broadcast";
import { easePlayerPose, groundPose, takeShot, landPendingCut } from "./spectatorPose";
import { createSectorClock, stepSectorClock, sectorClockView } from "../timing";
import QualiSpectatorScene from "./QualiSpectatorScene";

const ORDER_EVERY = 0.25; // s: live order + director
const lerp = (a, b, t) => a + (b - a) * t;

export default function SpectatorScene() {
  const quali = useGame((s) => Boolean(s.session.quali));
  return quali ? <QualiSpectatorScene /> : <LobbySpectatorScene />;
}

function LobbySpectatorScene() {
  const pvp = useGame((s) => s.session.pvp);
  const quality = useGame((s) => s.quality);
  const sunRef = useRef();
  const groups = useRef([]);
  const cars3d = useRef([]);
  const tags = useRef([]);
  const rig = useRef({});
  const state = useRef({ timer: 0, roll: new Map(), hint: new Map(), vis: new Map(), marks: new Map(), clocks: new Map(), shotRef: null, poses: new Map(), pending: null, lastStinger: -Infinity });

  // One entry per grid slot: a player (from the live feed) or an NPC filler (simulated here).
  const slots = useMemo(() => {
    if (!pvp) return [];
    let n = 0;
    return pvp.slots.map((s) => (s.npc ? { ...s, npcIndex: n++, name: NPC_CARS[n - 1].name } : { ...s, name: s.teamName }));
  }, [pvp]);
  const world = useMemo(() => {
    if (!pvp) return null;
    const { session } = useGame.getState();
    return createLobbyNpcs(session, PIT_BOXES.map((b) => b.x));
  }, [pvp]);
  const director = useMemo(() => createDirector(), [pvp]); // eslint-disable-line react-hooks/exhaustive-deps -- a new lobby, a new director

  // A new lobby starts with a clean slate (marks, wheel rotation, shot).
  useEffect(() => {
    state.current.marks = new Map();
    state.current.roll = new Map();
    state.current.hint = new Map();
    state.current.vis = new Map();
    state.current.clocks = new Map();
    state.current.shotRef = null;
    state.current.pending = null;
    useSpectator.setState({ shot: null, order: [], npcSectors: {} });
  }, [pvp]);

  useFrame((three, delta) => {
    const st0 = state.current;
    st0.frames = (st0.frames ?? 0) + 1;
    if (st0.frames === 12) useGame.getState().setSceneReady();
    if (!pvp || !world) return;
    const dt = Math.min(delta, 0.1);
    const now = liveFeed.now();
    const raceSec = (now - pvp.lightsOutAt) / 1000;
    const alpha = stepLobbyNpcs(world, raceSec);
    const st = state.current;
    const { session } = useGame.getState();

    // ---- Where every car is right now ----
    for (let k = 0; k < slots.length; k++) {
      const slot = slots[k];
      let pose = null;
      if (slot.npc) {
        const npc = world.npcs[slot.npcIndex];
        if (npc && !world.catchingUp) {
          const v = npc.vehicle;
          pose = {
            x: lerp(npc.prev.x, v.x, alpha), z: lerp(npc.prev.z, v.z, alpha), h: lerp(npc.prev.yaw, v.yaw, alpha),
            v: Math.hypot(v.vx, v.vy), st: v.steerAngle, p: npcProgress(npc), f: npc.phase === "track" ? 0 : npc.phase === "box" ? FLAG.inBox | FLAG.pitLane : FLAG.pitLane,
            n: npc.stopIdx, distance: v.distance,
          };
        }
      } else {
        const p = sampleCar(liveFeed.remote, slot.slot, now);
        if (p && !(p.f & FLAG.finished)) pose = easePlayerPose(st, slot.slot, p, dt);
      }
      const group = groups.current[k];
      const car = cars3d.current[k];
      if (pose) groundPose(st, slot.slot, pose);
      // NPC fillers' sectors, timed here on the race clock (players' come from their own screens via the server).
      if (slot.npc && pose && raceSec > 0) {
        let clock = st.clocks.get(slot.slot);
        if (!clock) st.clocks.set(slot.slot, (clock = createSectorClock()));
        stepSectorClock(clock, pose.p, now);
      }
      st.poses.set(slot.slot, pose);
      if (!group || !car) continue;
      group.visible = Boolean(pose);
      if (!pose) continue;
      group.position.set(pose.x, pose.y, pose.z);
      group.rotation.order = "YXZ";
      group.rotation.set(pose.pitch, pose.h, pose.roll);
      const roll = slot.npc ? pose.distance : (st.roll.get(slot.slot) ?? 0) + pose.v * dt;
      if (!slot.npc) st.roll.set(slot.slot, roll);
      car.setWheels(-roll / car.wheelRadius, pose.st ?? 0);
      if (!slot.npc) car.setBody(pose.bodyPitch ?? 0, pose.bodyRoll ?? 0, 0);
      car.setOpacity(pose.f & FLAG.lost ? 0.35 : 1);
    }

    // ---- Live order + the director, 4x a second ----
    st.timer += dt;
    if (st.timer >= ORDER_EVERY || !st.shotRef) {
      st.timer = 0;
      const rows = [];
      for (const slot of slots) {
        const pose = st.poses.get(slot.slot);
        if (!pose) continue;
        let marks = st.marks.get(slot.slot);
        if (!marks) st.marks.set(slot.slot, (marks = []));
        if (raceSec > 0) noteMarks(marks, pose.p, now);
        rows.push({
          key: slot.slot, grid: slot.slot, prog: pose.p, marks, penMs: pose.pen ?? 0, index: pose.index,
          inPit: Boolean(pose.f & FLAG.pitLane), inBox: Boolean(pose.f & FLAG.inBox), lost: Boolean(pose.f & FLAG.lost),
          finished: Boolean(pose.f & FLAG.finished), stopsDone: pose.n ?? 0,
        });
      }
      const order = liveOrder(rows, now);
      const { auto, manualKey, manualKind } = useSpectator.getState();
      let shot;
      if (auto || manualKey == null || !st.poses.get(manualKey)) {
        shot = stepDirector(director, order, { now, sinceStart: raceSec, laps: session.laps }, nextTrackside);
      } else {
        const same = st.shotRef && st.shotRef.key === manualKey && st.shotRef.kind === manualKind;
        shot = same ? st.shotRef : { key: manualKey, kind: manualKind, reason: "manual", cutAt: now };
      }
      if (shot && shot.kind === "pit") shot = { ...shot, box: PIT_BOXES[shot.key] };
      const leader = order[0];
      const npcSectors = {};
      for (const [key, clock] of st.clocks) npcSectors[key] = sectorClockView(clock);
      useSpectator.setState({
        npcSectors,
        order: order.map((r) => ({
          key: r.key, position: r.position, gapMs: Math.round(r.gapMs), penMs: r.penMs, inPit: r.inPit, lost: r.lost,
          finished: r.finished, stopsDone: r.stopsDone, lap: Math.min(session.laps, Math.max(1, Math.floor(r.prog) + 1)),
        })),
        leaderLap: leader ? Math.min(session.laps, Math.floor(leader.prog) + 1) : 0,
      });
      takeShot(st, rig, shot, auto, now);
    }
    landPendingCut(st, rig, now);

    // ---- Camera ----
    const shot = st.shotRef;
    const target = shot ? st.poses.get(shot.key) : null;
    if (shot && target) {
      updateBroadcastCamera(three.camera, rig.current, shot, target, dt, three.clock.elapsedTime, st.cut);
      st.cut = false;
      if (sunRef.current) updateSun(sunRef.current, target.x, target.y, target.z, LIGHTS.sunset.dir);
    } else if (sunRef.current) {
      updateSun(sunRef.current, three.camera.position.x, 0, three.camera.position.z, LIGHTS.sunset.dir);
    }

    // Name tags fade with the distance from the camera (the camera is what the room sees).
    for (let k = 0; k < slots.length; k++) {
      const pose = st.poses.get(slots[k].slot);
      const d = pose ? three.camera.position.distanceTo({ x: pose.x, y: pose.y, z: pose.z }) : Infinity;
      tags.current[k]?.update(Boolean(pose), d);
    }
  });

  if (!pvp) return null;
  return (
    <>
      <Lighting ref={sunRef} />
      <Terrain />
      <RaceTrack />
      <Scenery />
      {slots.map((slot, k) => (
        <group key={`${pvp.lobby}-${slot.slot}`} ref={(el) => (groups.current[k] = el)} visible={false}>
          <HeroCar ref={(h) => (cars3d.current[k] = h)} livery={slot.colors ?? undefined} shadows={quality === "high"} lite />
          <NameTag ref={(el) => (tags.current[k] = el)} name={slot.name} />
        </group>
      ))}
    </>
  );
}
