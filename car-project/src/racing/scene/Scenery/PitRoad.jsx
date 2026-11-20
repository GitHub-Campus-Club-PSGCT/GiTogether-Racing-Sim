// The pit road: entry and exit roads (the apron in front of the garages is drawn by
// PitComplex), edge lines, the outer pit walls, the pit entry / exit lines, the
// line across the pit lane at start / finish, the speed limit boards, crash
// cushions at the ends of the barrier gaps, and the team's box (Grand Prix: the player's own box, which in the
// lobby finale is their grid slot's). Every position comes from pitLane.js.
import { useEffect, useMemo } from "react";
import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import {
  PIT_X,
  PIT_Z,
  PIT_NX,
  PIT_NZ,
  PIT_HW,
  PIT_SAMPLES,
  PIT_SPACING,
  PIT_WALL,
  PIT_ENTRY_S,
  PIT_EXIT_S,
  PIT_BARRIER_GAP,
  pitPointAt,
  sessionBox,
} from "../../pitLane";
import {
  BARRIER_OFFSET,
  BARRIER_HEIGHT,
  BARRIER_THICKNESS,
  CIRCUIT_CURVE,
  SAMPLE_COUNT,
  START_CONFIG,
  projectToTrack,
} from "../../circuitDefinition";
import { useGame } from "../../store";
import { PIT } from "./layout";

const ROAD_Y = 0.018; // just under the circuit's asphalt (0.02), over the runoff (0.012)
const PAINT_Y = 0.024;
// The team's box paint (metres): long enough for the car with room to spare, bold lines.
const BOX_PAINT = { length: 7.6, width: 4.8, line: 0.32, stopBar: 0.7 };
const BOX_YELLOW = "#ffd23f";
const APRON = [PIT.xStart + 0.5, PIT.xEnd - 0.5]; // drawn by PitComplex already
const BUILDING = [PIT.building.x - PIT.building.length / 2 - 0.5, PIT.building.x + PIT.building.length / 2 + 0.5];

const onApron = (i) => PIT_X[i] > APRON[0] && PIT_X[i] < APRON[1];
const outsideCircuit = (x, z) => projectToTrack(x, z).absDistance >= BARRIER_OFFSET - 0.05;

/**
 * Strip along the pit centreline. cols(i) -> list of [lateral, height] (lateral + = left);
 * include(i) decides whether the quad from sample i to i + 1 is drawn.
 */
function pitStrip(cols, include, uvFn, faceUp = true) {
  const positions = [];
  const uvs = [];
  const indices = [];
  const per = cols(0).length;
  for (let i = 0; i < PIT_SAMPLES; i++) {
    for (const [lat, h] of cols(i)) {
      const x = PIT_X[i] + PIT_NX[i] * lat;
      const z = PIT_Z[i] + PIT_NZ[i] * lat;
      positions.push(x, h, z);
      uvs.push(...uvFn({ x, z, along: i * PIT_SPACING, h, lat }));
    }
  }
  for (let i = 0; i < PIT_SAMPLES - 1; i++) {
    if (!include(i)) continue;
    for (let c = 0; c < per - 1; c++) {
      const a = i * per + c, b = (i + 1) * per + c;
      indices.push(a, a + 1, b, a + 1, b + 1, b);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  g.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
  g.setIndex(indices);
  g.computeVertexNormals();
  // Flat strips: flip if the faces point down. (Walls use a double-sided material instead.)
  const n = g.attributes.normal;
  if (faceUp && n.count && n.getY(indices[0] ?? 0) < 0) {
    for (let t = 0; t < indices.length; t += 3) [indices[t + 1], indices[t + 2]] = [indices[t + 2], indices[t + 1]];
    g.setIndex(indices);
    g.computeVertexNormals();
  }
  g.computeBoundingSphere();
  return g;
}

// A flat bar across the lane at distance s.
function acrossLane(s, width, y = PAINT_Y) {
  const c = pitPointAt(s);
  const i = Math.min(PIT_SAMPLES - 1, Math.round(s / PIT_SPACING));
  const hw = PIT_HW[i];
  const yaw = Math.atan2(c.tx, c.tz);
  // Local X (the long side) ends up along the lane's normal: across the lane.
  return new THREE.PlaneGeometry(hw * 2, width).rotateX(-Math.PI / 2).rotateY(yaw).translate(c.x, y, c.z);
}

function useGeometry() {
  return useMemo(() => {
    // Road: entry and exit only.
    const road = pitStrip(
      (i) => [[PIT_HW[i], ROAD_Y], [0, ROAD_Y], [-PIT_HW[i], ROAD_Y]],
      (i) => !(onApron(i) && onApron(i + 1)),
      ({ x, z }) => [x / 7, z / 7],
    );
    road.setAttribute("aLine", new THREE.Float32BufferAttribute(new Array(road.attributes.position.count).fill(50), 1));

    // White edge lines on the entry / exit roads.
    const lines = [1, -1].map((side) =>
      pitStrip(
        (i) => [[side * (PIT_HW[i] - 0.45), PAINT_Y], [side * (PIT_HW[i] - 0.3), PAINT_Y]],
        (i) => !(onApron(i) && onApron(i + 1)),
        ({ along }) => [0, along / 4],
      ),
    );

    // Pit walls on the garage side (left), wherever that edge isn't the circuit or a garage front.
    const outerWall = (i) => {
      const x = PIT_X[i] + PIT_NX[i] * PIT_HW[i];
      const z = PIT_Z[i] + PIT_NZ[i] * PIT_HW[i];
      return outsideCircuit(x, z) && !(x > BUILDING[0] && x < BUILDING[1]);
    };
    // Track side (right): only where it's outside the circuit and not already the pit wall barrier.
    const innerWall = (i) => {
      const s = i * PIT_SPACING;
      if (s >= PIT_WALL.start - 1 && s <= PIT_WALL.end + 1) return false;
      return outsideCircuit(PIT_X[i] - PIT_NX[i] * PIT_HW[i], PIT_Z[i] - PIT_NZ[i] * PIT_HW[i]);
    };
    const wallFaces = (side, include) => {
      const t = BARRIER_THICKNESS;
      const H = BARRIER_HEIGHT;
      const at = (i, extra) => side * (PIT_HW[i] + extra);
      const inc = (i) => include(i) && include(i + 1);
      const uv = ({ along, h }) => [along / 2.4, h / 2.4];
      return [
        pitStrip((i) => [[at(i, 0), -1.0], [at(i, 0), H]], inc, uv, false),
        pitStrip((i) => [[at(i, 0), H], [at(i, t), H]], inc, uv),
        pitStrip((i) => [[at(i, t), H], [at(i, t), -1.0]], inc, uv, false),
      ];
    };
    const walls = [...wallFaces(1, outerWall), ...wallFaces(-1, innerWall)];

    // Pit entry and exit lines: solid white across the lane (the limiter starts / ends there).
    const bars = mergeGeometries([acrossLane(PIT_ENTRY_S, 0.5), acrossLane(PIT_EXIT_S, 0.5)]);

    // Crash cushions where the circuit barrier stops for the entry / exit road.
    const cushions = [];
    const p = new THREE.Vector3();
    const tan = new THREE.Vector3();
    for (let i = 0; i < SAMPLE_COUNT; i++) {
      const prev = PIT_BARRIER_GAP[(i - 1 + SAMPLE_COUNT) % SAMPLE_COUNT];
      const cur = PIT_BARRIER_GAP[i];
      if (prev === cur) continue;
      // Edge of a gap: put the cushion on the barrier side of it.
      const k = cur ? (i - 1 + SAMPLE_COUNT) % SAMPLE_COUNT : i;
      CIRCUIT_CURVE.getPointAt(k / SAMPLE_COUNT, p);
      CIRCUIT_CURVE.getTangentAt(k / SAMPLE_COUNT, tan).normalize();
      const off = BARRIER_OFFSET + BARRIER_THICKNESS / 2;
      cushions.push({ x: p.x + tan.z * off, z: p.z - tan.x * off, y: p.y });
    }
    return { road, lines, walls, bars, cushions };
  }, []);
}

// The team's box: a bold yellow outline with a wide stop bar at the front, and a hatched fill so it reads from
// down the pit lane. Centred where the car parks.
function boxGeometry({ x: bx, z: bz }) {
  const lw = BOX_PAINT.line;
  const { length: bw, width: bd } = BOX_PAINT;
  const outline = mergeGeometries([
    new THREE.PlaneGeometry(bw, lw).rotateX(-Math.PI / 2).translate(bx, PAINT_Y + 0.002, bz - bd / 2),
    new THREE.PlaneGeometry(bw, lw).rotateX(-Math.PI / 2).translate(bx, PAINT_Y + 0.002, bz + bd / 2),
    new THREE.PlaneGeometry(lw, bd).rotateX(-Math.PI / 2).translate(bx - bw / 2, PAINT_Y + 0.002, bz),
    new THREE.PlaneGeometry(BOX_PAINT.stopBar, bd + lw).rotateX(-Math.PI / 2).translate(bx + bw / 2, PAINT_Y + 0.002, bz),
  ]);
  const fill = new THREE.PlaneGeometry(bw - lw, bd - lw).rotateX(-Math.PI / 2).translate(bx, PAINT_Y + 0.001, bz);
  return { outline, fill };
}

// Round speed-limit board ("80") and a "Pit" board, on a post.
function boardTexture(draw) {
  const c = document.createElement("canvas");
  c.width = 256;
  c.height = 256;
  draw(c.getContext("2d"), 256, 256);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

function LimitBoards({ materials, kmh }) {
  const textures = useMemo(
    () => ({
      limit: boardTexture((g, w, h) => {
        g.fillStyle = "#f4f4f0";
        g.beginPath();
        g.arc(w / 2, h / 2, w / 2 - 4, 0, Math.PI * 2);
        g.fill();
        g.lineWidth = 26;
        g.strokeStyle = "#d0201a";
        g.beginPath();
        g.arc(w / 2, h / 2, w / 2 - 20, 0, Math.PI * 2);
        g.stroke();
        g.fillStyle = "#111";
        g.textAlign = "center";
        g.textBaseline = "middle";
        g.font = "800 104px Arial, sans-serif";
        g.fillText(String(kmh), w / 2, h / 2 + 6);
      }),
      pit: boardTexture((g, w, h) => {
        g.fillStyle = "#0c1016";
        g.fillRect(0, 0, w, h);
        g.fillStyle = "#f4f4f0";
        g.textAlign = "center";
        g.textBaseline = "middle";
        g.font = "800 96px Arial, sans-serif";
        g.fillText("PIT", w / 2, h / 2 + 4);
      }),
    }),
    [kmh],
  );
  // At the entry line (limit on) and the exit line (limit ends), on the garage side.
  const spots = [PIT_ENTRY_S, PIT_EXIT_S].map((s) => {
    const i = Math.min(PIT_SAMPLES - 1, Math.round(s / PIT_SPACING));
    const c = pitPointAt(s);
    const off = PIT_HW[i] + 1.2;
    return { x: c.x + PIT_NX[i] * off, z: c.z + PIT_NZ[i] * off, yaw: Math.atan2(-c.tx, -c.tz) };
  });
  return (
    <group>
      {spots.map((spot, k) => (
        <group key={k} position={[spot.x, 0, spot.z]} rotation={[0, spot.yaw, 0]}>
          <mesh position={[0, 1.3, 0]} material={materials.darkSteel} castShadow>
            <cylinderGeometry args={[0.06, 0.06, 2.6, 8]} />
          </mesh>
          <mesh position={[0, 2.35, 0.08]}>
            <circleGeometry args={[0.55, 40]} />
            <meshStandardMaterial map={textures.limit} roughness={0.5} />
          </mesh>
          <mesh position={[0, 1.55, 0.08]}>
            <planeGeometry args={[0.8, 0.8]} />
            <meshStandardMaterial map={textures.pit} roughness={0.5} />
          </mesh>
        </group>
      ))}
    </group>
  );
}

// Diagonal hatching for the inside of the box, yellow on transparent.
function hatchTexture() {
  const c = document.createElement("canvas");
  c.width = c.height = 128;
  const g = c.getContext("2d");
  g.strokeStyle = BOX_YELLOW;
  g.lineWidth = 22;
  for (let k = -2; k <= 2; k++) {
    g.beginPath();
    g.moveTo(k * 128 - 64, 128 + 64);
    g.lineTo(k * 128 + 128 + 64, -64);
    g.stroke();
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(BOX_PAINT.length / 1.6, BOX_PAINT.width / 1.6);
  tex.anisotropy = 8;
  return tex;
}

// The board over the team's box: "BOX" and the team name, yellow like the box paint.
function drawBoardFace(c, teamName) {
  const g = c.getContext("2d");
  g.fillStyle = BOX_YELLOW;
  g.fillRect(0, 0, c.width, c.height);
  g.fillStyle = "#111318";
  g.textAlign = "center";
  g.textBaseline = "middle";
  g.font = "800 220px 'Titillium Web', Arial, sans-serif";
  g.fillText("BOX", c.width / 2, teamName ? 150 : c.height / 2 + 8);
  if (teamName) {
    g.font = "700 76px 'Titillium Web', Arial, sans-serif";
    let name = teamName;
    while (g.measureText(name).width > c.width - 80 && name.length > 4) name = name.slice(0, -2);
    if (name !== teamName) name = name.trimEnd() + "…";
    g.fillText(name, c.width / 2, 310);
  }
}
function boardFaceTexture(teamName) {
  const c = document.createElement("canvas");
  c.width = 1024;
  c.height = 392;
  drawBoardFace(c, teamName);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  // Redraw once the game font has loaded (the first draw may use the fallback), like the name tags.
  Promise.all([document.fonts?.load("800 220px 'Titillium Web'"), document.fonts?.load("700 76px 'Titillium Web'")]).then(() => {
    drawBoardFace(c, teamName);
    tex.needsUpdate = true;
  });
  return tex;
}

/**
 * Overhead board above the team's box (Grand Prix), hung from an arm out of the garage canopy
 * and facing the cars coming down the pit lane, so the box can be seen from far off.
 */
function BoxBoard({ material, teamName, box }) {
  const face = useMemo(() => boardFaceTexture(teamName), [teamName]);
  const faceMat = useMemo(
    () => new THREE.MeshStandardMaterial({ map: face, emissive: "#ffffff", emissiveMap: face, emissiveIntensity: 0.45, roughness: 0.6 }),
    [face],
  );
  useEffect(() => () => { face.dispose(); faceMat.dispose(); }, [face, faceMat]);
  const W = 3.4, H = 1.3, Y = 4.25; // board size (across the lane, height) and centre height
  const armFrom = 75.4, armTo = box.z + W / 2 + 0.2; // the canopy edge is at z ~76
  return (
    <group position={[box.x, 0, 0]}>
      {/* Arm out of the canopy, and two hangers */}
      <mesh position={[0, 5.42, (armFrom + armTo) / 2]} material={material} castShadow>
        <boxGeometry args={[0.18, 0.18, armTo - armFrom]} />
      </mesh>
      {[-1, 1].map((k) => (
        <mesh key={k} position={[0, (5.42 + Y + H / 2) / 2, box.z + k * (W / 2 - 0.4)]} material={material}>
          <boxGeometry args={[0.06, 5.42 - (Y + H / 2), 0.06]} />
        </mesh>
      ))}
      {/* Board: dark back, the yellow face toward the oncoming cars (-X) */}
      <mesh position={[0, Y, box.z]} material={material} castShadow>
        <boxGeometry args={[0.12, H + 0.12, W + 0.12]} />
      </mesh>
      <mesh position={[-0.07, Y, box.z]} rotation={[0, -Math.PI / 2, 0]} material={faceMat}>
        <planeGeometry args={[W, H]} />
      </mesh>
    </group>
  );
}

export default function PitRoad({ mats, checker }) {
  const geo = useGeometry();
  const kmh = useGame((s) => s.session.pitSpeedKmh);
  // A spectator (the projector) has no box of its own.
  const showBox = useGame((s) => s.session.mode === "grandprix" && !s.session.spectate);
  const teamName = useGame((s) => s.session.teamName);
  const ownBox = useGame((s) => sessionBox(s.session));
  const boxGeo = useMemo(() => boxGeometry(ownBox), [ownBox]);
  useEffect(() => () => { boxGeo.outline.dispose(); boxGeo.fill.dispose(); }, [boxGeo]);
  const boxPaint = useMemo(() => new THREE.MeshStandardMaterial({ color: BOX_YELLOW, roughness: 0.55, polygonOffset: true, polygonOffsetFactor: -3 }), []);
  const hatch = useMemo(() => (showBox ? hatchTexture() : null), [showBox]);
  const boxFill = useMemo(
    () =>
      hatch &&
      new THREE.MeshStandardMaterial({ map: hatch, transparent: true, opacity: 0.5, depthWrite: false, roughness: 0.6, polygonOffset: true, polygonOffsetFactor: -3 }),
    [hatch],
  );
  const steel = useMemo(() => ({ darkSteel: new THREE.MeshStandardMaterial({ color: "#2a2f36", metalness: 0.6, roughness: 0.45 }) }), []);
  const wall = useMemo(() => {
    const m = mats.barrier.clone();
    m.side = THREE.DoubleSide;
    return m;
  }, [mats.barrier]);
  const lanePoint = pitPointAt(Math.max(0, Math.min(PIT_SAMPLES * PIT_SPACING, START_CONFIG.x - PIT_X[0])));
  return (
    <group>
      <mesh geometry={geo.road} material={mats.asphalt} receiveShadow />
      {geo.lines.map((g, i) => (
        <mesh key={`pl${i}`} geometry={g} material={mats.paint} receiveShadow />
      ))}
      {geo.walls.map((g, i) => (
        <mesh key={`pw${i}`} geometry={g} material={wall} castShadow receiveShadow />
      ))}
      <mesh geometry={geo.bars} material={mats.paint} receiveShadow />
      {/* Start / finish line carried across the pit lane */}
      <mesh position={[START_CONFIG.x, PAINT_Y, lanePoint.z]} rotation={[-Math.PI / 2, 0, 0]} receiveShadow>
        <planeGeometry args={[1.6, PIT_HW[Math.round(PIT_SAMPLES / 2)] * 2]} />
        <meshStandardMaterial map={checker} roughness={0.5} polygonOffset polygonOffsetFactor={-2} />
      </mesh>
      {showBox && <mesh geometry={boxGeo.outline} material={boxPaint} receiveShadow />}
      {showBox && <mesh geometry={boxGeo.fill} material={boxFill} receiveShadow />}
      {showBox && <BoxBoard material={steel.darkSteel} teamName={teamName} box={ownBox} />}
      {geo.cushions.map((c, i) => (
        <mesh key={`cu${i}`} position={[c.x, c.y + 0.55, c.z]} material={mats.barrier} castShadow>
          <cylinderGeometry args={[0.55, 0.55, 1.1, 16]} />
        </mesh>
      ))}
      <LimitBoards materials={steel} kmh={kmh} />
    </group>
  );
}
