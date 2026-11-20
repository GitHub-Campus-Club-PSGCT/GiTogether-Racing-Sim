// HDRI image-based lighting, matching sun, textured sky dome and fog. Day or sunset (sun.js LIGHTS): the Grand Prix
// races at sunset.
import { useMemo, useRef, forwardRef } from "react";
import * as THREE from "three";
import { useFrame, useLoader } from "@react-three/fiber";
import { Environment, useEnvironment, useTexture } from "@react-three/drei";
import { useGame } from "../store";

import { LIGHTS, SHADOW_EXTENT, SHADOW_SIZE, lightingFor } from "./sun";
import { asset } from "../../lib/asset";

const SKY_UPPER = asset("racing/env/sky_upper.webp");
const SKY_HDR = asset("racing/env/sky_1k.hdr");

useTexture.preload(SKY_UPPER);
useEnvironment.preload({ files: SKY_HDR });

function SkyDome({ light }) {
  const ref = useRef();
  const tex = useLoader(THREE.TextureLoader, SKY_UPPER);
  const material = useMemo(() => {
    const t = tex.clone();
    t.colorSpace = THREE.SRGBColorSpace;
    t.generateMipmaps = false;
    t.minFilter = THREE.LinearFilter;
    t.wrapS = THREE.RepeatWrapping;
    t.needsUpdate = true;
    return new THREE.ShaderMaterial({
      uniforms: {
        tSky: { value: t },
        fogColor: { value: new THREE.Color(light.fog) },
        intensity: { value: light.sky.intensity },
        // Dusk: a zenith-to-horizon gradient laid over the photo sky, warmest toward the sun.
        dusk: { value: light.sky.dusk },
        zenith: { value: new THREE.Color(light.sky.zenith ?? "#000000") },
        horizon: { value: new THREE.Color(light.sky.horizon ?? "#000000") },
        glow: { value: new THREE.Color(light.sky.glow ?? "#000000") },
        sunDir: { value: light.dir.clone() },
      },
      vertexShader: /* glsl */ `
        varying vec3 vDir;
        void main() {
          vDir = normalize((modelMatrix * vec4(position, 0.0)).xyz);
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }`,
      fragmentShader: /* glsl */ `
        uniform sampler2D tSky;
        uniform vec3 fogColor;
        uniform float intensity;
        uniform float dusk;
        uniform vec3 zenith;
        uniform vec3 horizon;
        uniform vec3 glow;
        uniform vec3 sunDir;
        varying vec3 vDir;
        void main() {
          vec3 d = normalize(vDir);
          float u = atan(d.z, d.x) / 6.28318530718 + 0.5;
          float v = asin(clamp(d.y, -1.0, 1.0)) / 3.14159265359 + 0.5;
          float tv = (v - 0.45) / 0.55;
          vec3 c = texture2D(tSky, vec2(u, clamp(tv, 0.002, 0.998))).rgb * intensity;
          if (dusk > 0.0) {
            float up = clamp(d.y, 0.0, 1.0);
            float toSun = max(dot(d, normalize(sunDir)), 0.0);
            vec3 grad = mix(horizon, zenith, pow(up, 0.55));
            grad = mix(grad, glow, pow(toSun, 6.0) * (1.0 - up) * 0.9);
            // Keep the clouds' shape (their brightness), coloured by the dusk.
            float lum = dot(c, vec3(0.299, 0.587, 0.114));
            c = mix(c, grad * (0.55 + 0.75 * lum), dusk);
            c += glow * pow(toSun, 220.0) * 2.5; // the low sun itself
          }
          c = mix(fogColor, c, smoothstep(0.5, 0.535, v));
          gl_FragColor = vec4(c, 1.0);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
    });
  }, [tex, light]);

  useFrame(({ camera }) => ref.current?.position.copy(camera.position));

  return (
    <mesh ref={ref} material={material} renderOrder={-1000} frustumCulled={false}>
      <sphereGeometry args={[1500, 64, 32]} />
    </mesh>
  );
}

const Lighting = forwardRef(function Lighting(_, sunRef) {
  const quality = useGame((s) => s.quality);
  const light = LIGHTS[useGame((s) => lightingFor(s.session))];
  const size = SHADOW_SIZE[quality];
  // Low graphics: no shadow map (it renders the whole scene a second time). A soft blob under
  // the car (GameScene) keeps it on the ground.
  const shadows = quality !== "low";
  return (
    <>
      <Environment files={SKY_HDR} environmentIntensity={light.envIntensity} />
      <SkyDome light={light} />
      <fog attach="fog" args={[light.fog, light.fogNear, 2600]} />
      {light.hemi && <hemisphereLight args={[light.hemi.sky, light.hemi.ground, light.hemi.intensity]} />}
      <directionalLight
        key={size}
        ref={sunRef}
        color={light.sunColor}
        intensity={light.sunIntensity}
        castShadow={shadows}
        shadow-mapSize={[size, size]}
        shadow-camera-near={1}
        shadow-camera-far={340}
        shadow-camera-left={-SHADOW_EXTENT}
        shadow-camera-right={SHADOW_EXTENT}
        shadow-camera-top={SHADOW_EXTENT}
        shadow-camera-bottom={-SHADOW_EXTENT}
        shadow-bias={-0.00015}
        shadow-normalBias={0.035}
      />
    </>
  );
});

export default Lighting;
