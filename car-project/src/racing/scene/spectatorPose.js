// What the projector's two scenes share (SpectatorScene for a lobby, QualiSpectatorScene for the qualifying time
// trial): a player's car eased for the eye, placed on the track, and the director's cuts behind the stinger.
import { projectToTrack, surfaceTilt } from "../circuitDefinition";
import { useSpectator } from "../spectatorStore";

// The GiTogether stinger (SpectatorView): at most this often, on a cut to a new car; the cut lands at its midpoint.
export const STINGER_EVERY = 20000;
export const STINGER_MID = 320;

const wrapAngle = (a) => Math.atan2(Math.sin(a), Math.cos(a));
const ease = (rate, dt) => 1 - Math.exp(-rate * dt); // a critically damped step toward the target

// For the eye only (the path is already smooth, remoteCars.js): heading carried on with the car's turn rate and eased
// onto the update, steering eased, a little body roll in corners and pitch under braking, like the players' screens.
// Every camera reads this eased pose. st.vis keeps the state per car key.
export function easePlayerPose(st, key, p, dt) {
  const pose = { ...p };
  let vis = st.vis.get(key);
  const jumped = vis && (Math.hypot(p.x - vis.x, p.z - vis.z) > 25 || Math.abs(wrapAngle(p.h - vis.h)) > 1.2);
  if (!vis || jumped) {
    vis = { h: p.h, st: p.st ?? 0, roll: 0, pitch: 0 };
    st.vis.set(key, vis);
  }
  vis.h += (p.r ?? 0) * dt;
  vis.h += wrapAngle(p.h - vis.h) * ease(18, dt);
  vis.st += ((p.st ?? 0) - vis.st) * ease(14, dt);
  vis.roll += (Math.max(-0.05, Math.min(0.05, -(p.v * (p.r ?? 0)) / 9.81 * 0.014)) - vis.roll) * ease(6, dt);
  vis.pitch += (Math.max(-0.035, Math.min(0.02, ((p.ax ?? 0) / 9.81) * 0.008)) - vis.pitch) * ease(8, dt);
  vis.x = p.x;
  vis.z = p.z;
  pose.h = vis.h;
  pose.st = vis.st;
  pose.bodyRoll = vis.roll;
  pose.bodyPitch = vis.pitch;
  return pose;
}

// Height, track sample and surface tilt under the pose (st.hint speeds up the track search per car key).
export function groundPose(st, key, pose) {
  const under = projectToTrack(pose.x, pose.z, st.hint.get(key) ?? -1);
  st.hint.set(key, under.index);
  pose.y = under.height;
  pose.index = under.index;
  const tilt = surfaceTilt(under, pose.h);
  pose.pitch = tilt.pitch;
  pose.roll = tilt.roll;
  return pose;
}

// The director's shot changed: a new car (not just another camera on the same one), and a while since the last one,
// gets the stinger with the cut behind it, like a broadcast. Other cuts are straight cuts. Returns true on a cut now.
export function takeShot(st, rig, shot, auto, now) {
  const changed = shot && (!st.shotRef || shot.cutAt !== st.shotRef.cutAt || shot.key !== st.shotRef.key || shot.kind !== st.shotRef.kind);
  if (!changed || st.pending) return false;
  const newCar = st.shotRef && shot.key !== st.shotRef.key;
  if (auto && newCar && now - st.lastStinger >= STINGER_EVERY) {
    st.lastStinger = now;
    st.pending = { shot, at: now + STINGER_MID };
    useSpectator.setState({ stinger: now });
    return false;
  }
  st.shotRef = shot;
  st.cut = true;
  rig.current = {};
  useSpectator.setState({ shot });
  return true;
}

// The stinger covers the screen: now's the moment to cut.
export function landPendingCut(st, rig, now) {
  if (!st.pending || now < st.pending.at) return;
  st.shotRef = st.pending.shot;
  st.pending = null;
  st.cut = true;
  rig.current = {};
  useSpectator.setState({ shot: st.shotRef });
}
