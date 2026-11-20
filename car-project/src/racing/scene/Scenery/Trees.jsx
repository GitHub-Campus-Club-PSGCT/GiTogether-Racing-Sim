// Impostor trees: camera-facing cards that pick one of 8 pre-rendered views
// (scripts/bake-impostors.mjs) and relight it with the baked normals.
import { useLayoutEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import { useTexture } from "@react-three/drei";
import { useLoader } from "@react-three/fiber";
import { useGame } from "../../store";
import { useWorld } from "../world/worldResource";
import { TREE_STRIDE } from "../world/worldBuild";
import { LIGHTS, lightingFor } from "../sun";
import { asset } from "../../../lib/asset";

const TYPES = [
  { id: "island_tree_01", frameWorld: 5.0274 },
  { id: "tree_small_02", frameWorld: 4.5567 },
];

// Queue the impostor atlases at startup (they'd otherwise start only after the world is built).
useTexture.preload(TYPES.flatMap((t) => [asset(`racing/trees/${t.id}_albedo.webp`), asset(`racing/trees/${t.id}_normal.webp`)]));

const vertexShader = /* glsl */ `
  attribute float aYaw;
  uniform float frameWorld;
  varying vec2 vUv;
  varying float vFrameAz;
  varying float vH;
  #include <fog_pars_vertex>
  void main() {
    vec3 base = (modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
    float s = length(instanceMatrix[0].xyz);
    vec3 toCam = cameraPosition - base;
    toCam.y = 0.0;
    toCam = normalize(toCam + vec3(1e-4, 0.0, 0.0));
    vec3 right = vec3(toCam.z, 0.0, -toCam.x);
    float step = 6.28318530718 / 8.0;
    float az = atan(toCam.x, toCam.z) - aYaw;
    float k = mod(floor(az / step + 0.5), 8.0);
    vFrameAz = k * step + aYaw;
    float size = frameWorld * s;
    vec3 world = base + right * (position.x * size) + vec3(0.0, position.y * size, 0.0);
    vUv = vec2((k + position.x + 0.5) / 8.0, position.y);
    vH = position.y;
    vec4 mvPosition = viewMatrix * vec4(world, 1.0);
    gl_Position = projectionMatrix * mvPosition;
    #include <fog_vertex>
  }`;

const fragmentShader = /* glsl */ `
  uniform sampler2D albedoMap;
  uniform sampler2D normalMap;
  uniform vec3 sunDir;
  uniform vec3 sunTint;
  uniform vec3 ambSky;
  uniform vec3 ambGround;
  varying vec2 vUv;
  varying float vFrameAz;
  varying float vH;
  #include <fog_pars_fragment>
  void main() {
    vec4 a = texture2D(albedoMap, vUv);
    if (a.a < 0.45) discard;
    vec3 n = texture2D(normalMap, vUv).xyz * 2.0 - 1.0;
    float c = cos(vFrameAz), s = sin(vFrameAz);
    vec3 N = normalize(n.x * vec3(c, 0.0, -s) + n.y * vec3(0.0, 1.0, 0.0) + n.z * vec3(s, 0.0, c));
    float wrap = clamp((dot(N, sunDir) + 0.35) / 1.35, 0.0, 1.0);
    vec3 sun = sunTint * wrap;
    vec3 amb = mix(ambGround, ambSky, N.y * 0.5 + 0.5);
    float ao = mix(0.6, 1.0, smoothstep(0.05, 0.75, vH));
    gl_FragColor = vec4(a.rgb * (sun + amb) * ao, 1.0);
    #include <fog_fragment>
  }`;

// The trees light themselves (impostors), so they follow the time of day here (sun.js LIGHTS).
const TREE_LIGHT = {
  day: { sun: [1.7, 1.615, 1.479], sky: [0.459, 0.567, 0.743], ground: [0.135, 0.149, 0.095] },
  sunset: { sun: [1.55, 0.98, 0.6], sky: [0.36, 0.34, 0.5], ground: [0.13, 0.1, 0.1] },
};

function TreeSet({ type, items }) {
  const ref = useRef();
  const lightKey = useGame((s) => lightingFor(s.session));
  const [albedo, normal] = useLoader(THREE.TextureLoader, [
    asset(`racing/trees/${type.id}_albedo.webp`),
    asset(`racing/trees/${type.id}_normal.webp`),
  ]);
  const material = useMemo(() => {
    const al = albedo.clone();
    al.colorSpace = THREE.SRGBColorSpace;
    al.needsUpdate = true;
    const nm = normal.clone();
    nm.colorSpace = THREE.NoColorSpace;
    nm.needsUpdate = true;
    return new THREE.ShaderMaterial({
      uniforms: THREE.UniformsUtils.merge([
        THREE.UniformsLib.fog,
        {
          albedoMap: { value: al },
          normalMap: { value: nm },
          sunDir: { value: LIGHTS[lightKey].dir.clone() },
          sunTint: { value: new THREE.Vector3(...TREE_LIGHT[lightKey].sun) },
          ambSky: { value: new THREE.Vector3(...TREE_LIGHT[lightKey].sky) },
          ambGround: { value: new THREE.Vector3(...TREE_LIGHT[lightKey].ground) },
          frameWorld: { value: type.frameWorld },
        },
      ]),
      vertexShader,
      fragmentShader,
      fog: true,
      side: THREE.DoubleSide,
    });
  }, [albedo, normal, type, lightKey]);
  const geometry = useMemo(() => {
    const g = new THREE.PlaneGeometry(1, 1).translate(0, 0.5, 0);
    g.setAttribute("aYaw", new THREE.InstancedBufferAttribute(Float32Array.from(items, (t) => t.yaw), 1));
    return g;
  }, [items]);

  useLayoutEffect(() => {
    const m = new THREE.Matrix4();
    items.forEach((t, i) => {
      m.makeScale(t.scale, t.scale, t.scale).setPosition(t.x, t.y, t.z);
      ref.current.setMatrixAt(i, m);
    });
    ref.current.instanceMatrix.needsUpdate = true;
  }, [items]);

  return <instancedMesh ref={ref} args={[geometry, material, items.length]} frustumCulled={false} />;
}

export default function Trees() {
  const world = useWorld();
  const byType = useMemo(() => {
    const lists = TYPES.map(() => []);
    const d = world.trees;
    for (let k = 0; k < d.length; k += TREE_STRIDE) {
      lists[d[k + 5]].push({ x: d[k], y: d[k + 1], z: d[k + 2], scale: d[k + 3], yaw: d[k + 4] });
    }
    return lists;
  }, [world]);
  return (
    <group>
      {TYPES.map((type, i) => (
        <TreeSet key={type.id} type={type} items={byType[i]} />
      ))}
    </group>
  );
}
