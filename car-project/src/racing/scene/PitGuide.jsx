// Pit guide (Grand Prix): the blue chevron path into the pit lane (pitGuide.js), drawn in
// the same language as the racing-line assist: paint on the road, soft edges, chevrons.
// The chevrons drift toward the pits, and the strip turns yellow then red where you brake
// for the pit limit. Driven imperatively from GameScene, like RacingLineGuide.
import { forwardRef, useEffect, useImperativeHandle, useMemo } from "react";
import * as THREE from "three";
import { pitGuidePath } from "../pitGuide";

// The HUD's blue (hud.css --blue), and the racing line's yellow and red, toned down a
// little so the strip reads as paint on the road, not a light.
const BLUE = "#4a8cf0";
const YELLOW = "#e6bd3a";
const RED = "#d6444a";
const WIDTH = 1.25; // metres (the racing line is 0.95)
const FLOW = 7; // m/s the chevrons drift toward the pits

function createGeometry(path) {
  const { x, z, y, along, count } = path;
  const positions = new Float32Array(count * 2 * 3);
  const uvs = new Float32Array(count * 2 * 2);
  for (let k = 0; k < count; k++) {
    const a = Math.max(0, k - 1), b = Math.min(count - 1, k + 1);
    const tx = x[b] - x[a], tz = z[b] - z[a];
    const len = Math.hypot(tx, tz) || 1;
    const nx = tz / len, nz = -tx / len; // left normal
    for (let c = 0; c < 2; c++) {
      const lat = (c === 0 ? 1 : -1) * (WIDTH / 2);
      positions.set([x[k] + nx * lat, y[k], z[k] + nz * lat], (k * 2 + c) * 3);
      uvs.set([c, along[k]], (k * 2 + c) * 2);
    }
  }
  const indices = [];
  for (let k = 0; k < count - 1; k++) {
    const v = k * 2;
    indices.push(v, v + 2, v + 1, v + 1, v + 2, v + 3);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  g.setAttribute("uv", new THREE.BufferAttribute(uvs, 2));
  g.setIndex(indices);
  g.computeBoundingSphere();
  return g;
}

function createMaterial(path) {
  const m = new THREE.MeshBasicMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: -4,
    polygonOffsetUnits: -4,
    fog: true,
  });
  const uniforms = {
    uBlue: { value: new THREE.Color(BLUE) },
    uYellow: { value: new THREE.Color(YELLOW) },
    uRed: { value: new THREE.Color(RED) },
    uCar: { value: -1e4 },
    uOpacity: { value: 0 },
    uTime: { value: 0 },
    uMarks: { value: new THREE.Vector4(path.liftFrom, path.brakeFrom, path.lineAlong, path.length) },
  };
  m.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nvarying vec2 vStrip;")
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nvStrip = uv;");
    shader.fragmentShader = shader.fragmentShader
      .replace(
        "#include <common>",
        "#include <common>\nuniform vec3 uBlue; uniform vec3 uYellow; uniform vec3 uRed;\n" +
          "uniform float uCar; uniform float uOpacity; uniform float uTime; uniform vec4 uMarks;\nvarying vec2 vStrip;",
      )
      .replace(
        "vec4 diffuseColor = vec4( diffuse, opacity );",
        /* glsl */ `
        float along = vStrip.y;
        float across = abs(vStrip.x - 0.5) * 2.0;
        float edge = 1.0 - smoothstep(0.72, 1.0, across);
        // Blue, a yellow lead-in, red braking down to the entry line, blue again under the limiter.
        float lift = smoothstep(uMarks.x, uMarks.x + 8.0, along);
        float brake = smoothstep(uMarks.y - 3.0, uMarks.y + 3.0, along) * (1.0 - smoothstep(uMarks.z - 3.0, uMarks.z + 3.0, along));
        vec3 col = mix(uBlue, uYellow, lift * (1.0 - smoothstep(uMarks.z - 3.0, uMarks.z + 3.0, along)));
        col = mix(col, uRed, brake);
        // Chevrons pointing down the path, drifting toward the pits.
        float f = fract((along - uTime * ${FLOW.toFixed(1)} + across * 0.55) / 2.6);
        float chevron = smoothstep(0.0, 0.06, f) * (1.0 - smoothstep(0.38, 0.44, f));
        // Shown ahead of the car, gone behind it; soft at both ends of the path.
        float vis = smoothstep(uCar - 12.0, uCar + 2.0, along) * (1.0 - smoothstep(uCar + 170.0, uCar + 240.0, along));
        vis *= smoothstep(0.0, 12.0, along) * (1.0 - smoothstep(uMarks.w - 12.0, uMarks.w, along));
        float a = uOpacity * vis * edge * (0.62 + 0.3 * chevron);
        if (a < 0.003) discard;
        vec4 diffuseColor = vec4(col * (0.85 + 0.25 * chevron), a);
        `,
      );
  };
  m.customProgramCacheKey = () => "pit-guide";
  m.userData.uniforms = uniforms;
  return m;
}

const PitGuide = forwardRef(function PitGuide({ limitKmh = 80 }, ref) {
  const path = useMemo(() => pitGuidePath(limitKmh), [limitKmh]);
  const geometry = useMemo(() => createGeometry(path), [path]);
  const material = useMemo(() => createMaterial(path), [path]);
  const mesh = useMemo(() => {
    const m = new THREE.Mesh(geometry, material);
    m.renderOrder = 2; // after the road and its paint, like the racing line
    m.visible = false;
    m.frustumCulled = false;
    m.name = "pit-guide";
    return m;
  }, [geometry, material]);

  useEffect(
    () => () => {
      geometry.dispose();
      material.dispose();
    },
    [geometry, material],
  );

  useImperativeHandle(
    ref,
    () => ({
      path,
      /**
       * Every frame: show = the guide is wanted, carAlong = where the car is on the path
       * (pitGuide.js pitGuideProgress, null = nowhere near). Fades in and out gently.
       */
      update({ show, carAlong, dt, time }) {
        const u = material.userData.uniforms;
        const target = show && carAlong != null ? 1 : 0;
        u.uOpacity.value += (target - u.uOpacity.value) * (1 - Math.exp(-dt * (target ? 2.5 : 4)));
        if (carAlong != null) u.uCar.value = carAlong;
        u.uTime.value = time;
        mesh.visible = u.uOpacity.value > 0.004;
      },
    }),
    [path, material, mesh],
  );

  return <primitive object={mesh} />;
});

export default PitGuide;
