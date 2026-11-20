// The projector's Watch view during qualifying (the open-track time trial): every team on track comes from the live
// feed (their screens send their car while their time trial is open), the auto-director picks a story (a car on a
// purple lap, a new best, traffic), and the camera is the broadcast's (broadcast.js), like the lobby view.
// Only a few cars are drawn at once (the one on screen and its nearest neighbours; 6, or 3 on Low): a big field on
// one projector PC would cost too much, and the camera only ever sees the cars around the one it follows.
// Who's who (names, colours, sectors) is SpectatorView's: the qualifying timing rows in the spectator store.
import { useMemo, useRef, useState } from "react";
import { useFrame } from "@react-three/fiber";
import { SAMPLE_COUNT, SAMPLE_SPACING } from "../circuitDefinition";
import { liveFeed } from "../liveFeed";
import { sampleCar, FLAG } from "../remoteCars";
import { createDirector, stepDirector } from "../director";
import { latestTone, sessionBests } from "../timing";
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

const DIRECT_EVERY = 0.25; // s: the director
const DRAW_EVERY = 1; // s: which cars are drawn (the car on screen joins at once)
const DRAW_MAX = { low: 3, medium: 6, high: 6 };
const LAP_M = SAMPLE_COUNT * SAMPLE_SPACING;

// Metres along the track between two samples, either way round.
function trackGap(a, b) {
  const d = Math.abs(a - b) % SAMPLE_COUNT;
  return Math.min(d, SAMPLE_COUNT - d) * SAMPLE_SPACING;
}

export default function QualiSpectatorScene() {
  const quality = useGame((s) => s.quality);
  const roster = useSpectator((s) => s.qualiRoster); // [{ key, name, colors }]
  const byKey = useMemo(() => new Map(roster.map((r) => [r.key, r])), [roster]);
  const [drawn, setDrawn] = useState([]); // car keys mounted in 3D
  const groups = useRef(new Map());
  const cars3d = useRef(new Map());
  const tags = useRef(new Map());
  const sunRef = useRef();
  const rig = useRef({});
  const director = useMemo(() => createDirector(), []);
  const state = useRef({ timer: 0, drawTimer: DRAW_EVERY, roll: new Map(), hint: new Map(), vis: new Map(), poses: new Map(), shotRef: null, pending: null, lastStinger: -Infinity, drawn: [] });
  const max = DRAW_MAX[quality] ?? 6;

  useFrame((three, delta) => {
    const st = state.current;
    st.frames = (st.frames ?? 0) + 1;
    if (st.frames === 12) useGame.getState().setSceneReady();
    const dt = Math.min(delta, 0.1);
    const now = liveFeed.now();

    // ---- Where every car on track is right now (all of them: the director picks from the whole field) ----
    for (const r of roster) {
      const p = sampleCar(liveFeed.remote, r.key, now);
      st.poses.set(r.key, p && !(p.f & FLAG.finished) ? groundPose(st, r.key, easePlayerPose(st, r.key, p, dt)) : null);
    }

    // ---- The drawn cars ----
    for (const key of st.drawn) {
      const group = groups.current.get(key);
      const car = cars3d.current.get(key);
      const pose = st.poses.get(key);
      if (!group || !car) continue;
      group.visible = Boolean(pose);
      if (!pose) continue;
      group.position.set(pose.x, pose.y, pose.z);
      group.rotation.order = "YXZ";
      group.rotation.set(pose.pitch, pose.h, pose.roll);
      const roll = (st.roll.get(key) ?? 0) + pose.v * dt;
      st.roll.set(key, roll);
      car.setWheels(-roll / car.wheelRadius, pose.st ?? 0);
      car.setBody(pose.bodyPitch ?? 0, pose.bodyRoll ?? 0, 0);
      car.setOpacity(pose.f & FLAG.lost ? 0.35 : 1);
    }

    // ---- The director, 4x a second ----
    st.timer += dt;
    if (st.timer >= DIRECT_EVERY || !st.shotRef) {
      st.timer = 0;
      const rows = useSpectator.getState().qualiRows;
      const best = sessionBests(rows);
      const onTrack = rows.filter((r) => st.poses.get(r.key));
      const cars = onTrack.map((r) => {
        const pose = st.poses.get(r.key);
        let closeM = Infinity;
        for (const o of onTrack) {
          if (o !== r) closeM = Math.min(closeM, trackGap(pose.index, st.poses.get(o.key).index));
        }
        return {
          key: r.key, position: r.position, best: r.best, index: pose.index, onTrack: r.onTrack,
          lost: Boolean(pose.f & FLAG.lost), finished: r.done, inPit: Boolean(pose.f & FLAG.pitLane),
          tone: latestTone(r.sec, best), sectorsDone: r.sec?.cur?.s?.filter((v) => v != null).length ?? 0,
          closeM: closeM < LAP_M ? closeM : Infinity,
        };
      });
      const { auto, manualKey, manualKind } = useSpectator.getState();
      let shot;
      if (auto || manualKey == null || !st.poses.get(manualKey)) {
        shot = stepDirector(director, cars, { now, kind: "quali" }, nextTrackside);
      } else {
        const same = st.shotRef && st.shotRef.key === manualKey && st.shotRef.kind === manualKind;
        shot = same ? st.shotRef : { key: manualKey, kind: manualKind, reason: "manual", cutAt: now };
      }
      takeShot(st, rig, shot, auto, now);
    }
    landPendingCut(st, rig, now);

    // ---- Which cars are drawn: the one on screen (and the next one, during a stinger) plus its nearest ----
    st.drawTimer += dt;
    const focus = st.pending?.shot.key ?? st.shotRef?.key ?? null;
    const missing = focus != null && st.poses.get(focus) && !st.drawn.includes(focus);
    if (st.drawTimer >= DRAW_EVERY || missing) {
      st.drawTimer = 0;
      const centre = st.poses.get(focus) ?? null;
      const near = [...st.poses]
        .filter(([key, p]) => p && key !== focus)
        .map(([key, p]) => ({ key, d: centre ? Math.hypot(p.x - centre.x, p.z - centre.z) : 0 }))
        .sort((a, b) => a.d - b.d);
      const want = [...(centre ? [focus] : []), ...near.map((n) => n.key)].slice(0, max);
      // Keep cars that are still wanted where they are (no remount), add the new ones.
      const next = [...st.drawn.filter((k) => want.includes(k)), ...want.filter((k) => !st.drawn.includes(k))];
      if (next.length !== st.drawn.length || next.some((k, i) => k !== st.drawn[i])) {
        st.drawn = next;
        setDrawn(next);
      }
    }

    // ---- Camera ----
    const shot = st.shotRef;
    const target = shot ? st.poses.get(shot.key) : null;
    if (shot && target) {
      updateBroadcastCamera(three.camera, rig.current, shot, target, dt, three.clock.elapsedTime, st.cut);
      st.cut = false;
      if (sunRef.current) updateSun(sunRef.current, target.x, target.y, target.z, LIGHTS.day.dir);
    } else if (sunRef.current) {
      updateSun(sunRef.current, three.camera.position.x, 0, three.camera.position.z, LIGHTS.day.dir);
    }

    // Name tags fade with the distance from the camera.
    for (const key of st.drawn) {
      const pose = st.poses.get(key);
      const d = pose ? three.camera.position.distanceTo({ x: pose.x, y: pose.y, z: pose.z }) : Infinity;
      tags.current.get(key)?.update(Boolean(pose), d);
    }
  });

  return (
    <>
      <Lighting ref={sunRef} />
      <Terrain />
      <RaceTrack />
      <Scenery />
      {drawn.map((key) => {
        const r = byKey.get(key);
        if (!r) return null;
        return (
          <group key={key} ref={(el) => (el ? groups.current.set(key, el) : groups.current.delete(key))} visible={false}>
            <HeroCar ref={(el) => (el ? cars3d.current.set(key, el) : cars3d.current.delete(key))} livery={r.colors ?? undefined} shadows={quality === "high"} lite />
            <NameTag ref={(el) => (el ? tags.current.set(key, el) : tags.current.delete(key))} name={r.name} />
          </group>
        );
      })}
    </>
  );
}
